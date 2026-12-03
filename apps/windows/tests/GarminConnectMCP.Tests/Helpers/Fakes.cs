using System.Text.Json;
using System.Text.Json.Nodes;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;

namespace GarminConnectMCP.Tests.Helpers;

/// <summary>Shared, ordered record of what happened (engine calls, dialogs, platform actions).</summary>
internal sealed class EventLog
{
    private readonly List<string> _entries = new();

    public IReadOnlyList<string> Entries
    {
        get
        {
            lock (_entries) return _entries.ToList();
        }
    }

    public void Add(string entry)
    {
        lock (_entries) _entries.Add(entry);
    }
}

/// <summary>Wraps a transport and logs each action as "engine:&lt;action&gt;".</summary>
internal sealed class RecordingTransport(IEngineTransport inner, EventLog log) : IEngineTransport
{
    public async Task<JsonElement> InvokeAsync(string action, JsonObject? input, TimeSpan timeout, CancellationToken cancellationToken)
    {
        log.Add($"engine:{action}");
        return await inner.InvokeAsync(action, input, timeout, cancellationToken);
    }
}

/// <summary>Returns a fixed JSON result for every action (for malformed-answer tests).</summary>
internal sealed class FixedTransport(string resultJson) : IEngineTransport
{
    public Task<JsonElement> InvokeAsync(string action, JsonObject? input, TimeSpan timeout, CancellationToken cancellationToken) =>
        Task.FromResult(JsonDocument.Parse(resultJson).RootElement.Clone());
}

internal sealed class FakePlatform(EventLog log) : IPlatformServices
{
    public List<string> Copied { get; } = new();

    public List<string> OpenedUrls { get; } = new();

    public List<string> OpenedFolders { get; } = new();

    public bool CanRestart { get; set; } = true;

    public bool Running { get; set; }

    public bool GracefulQuitWorks { get; set; } = true;

    public bool ForceQuitWorks { get; set; } = true;

    public bool LaunchWorks { get; set; } = true;

    /// <summary>An AI app still runs the engine from before an update (cleared when Claude is relaunched).</summary>
    public bool PreviousEngineRunning { get; set; }

    public int ClearSignInDataCalls { get; private set; }

    public void CopyText(string text)
    {
        log.Add("copy");
        Copied.Add(text);
    }

    public void OpenUrl(string url)
    {
        log.Add($"open-url:{url}");
        OpenedUrls.Add(url);
    }

    public void OpenFolder(string path)
    {
        log.Add($"open-folder:{path}");
        OpenedFolders.Add(path);
    }

    public bool CanRestartApp(string clientId) => CanRestart && clientId == ClientIds.ClaudeDesktop;

    public bool IsAppRunning(string clientId) => Running && clientId == ClientIds.ClaudeDesktop;

    public Task<bool> QuitAppAsync(string clientId, bool force, CancellationToken cancellationToken = default)
    {
        log.Add(force ? $"force-quit:{clientId}" : $"quit:{clientId}");
        var works = force ? ForceQuitWorks : GracefulQuitWorks;
        if (works) Running = false;
        return Task.FromResult(works);
    }

    public bool LaunchApp(string clientId)
    {
        log.Add($"launch:{clientId}");
        if (LaunchWorks)
        {
            Running = true;
            PreviousEngineRunning = false;
        }

        return LaunchWorks;
    }

    public bool IsPreviousEngineRunning() => PreviousEngineRunning;

    public Task ClearSignInDataAsync()
    {
        log.Add("clear-sign-in-data");
        ClearSignInDataCalls++;
        return Task.CompletedTask;
    }
}

internal sealed class FakeScheduledTasks : IScheduledTaskService
{
    public bool IsSupported { get; set; } = true;

    public bool Present { get; set; }

    public bool CreateWorks { get; set; } = true;

    public int Creates { get; private set; }

    public bool Exists() => Present;

    public bool Create()
    {
        Creates++;
        if (CreateWorks) Present = true;
        return CreateWorks;
    }

    public bool Delete()
    {
        Present = false;
        return true;
    }
}

internal sealed class FakeInstaller(EventLog log) : IUpdateInstaller
{
    public bool Works { get; set; } = true;

    public List<(string Path, InstallerRelaunch Relaunch)> Started { get; } = new();

    public bool Start(string installerPath, InstallerRelaunch relaunch)
    {
        log.Add($"run-installer:{relaunch}");
        if (Works) Started.Add((installerPath, relaunch));
        return Works;
    }
}

internal sealed class FakeDialogs(EventLog log) : IDialogService
{
    private readonly Queue<bool> _answers = new();

    public List<ConfirmRequest> Confirmations { get; } = new();

    public List<(string Title, string Message)> Messages { get; } = new();

    /// <summary>Answer used when no queued answer is left.</summary>
    public bool DefaultAnswer { get; set; } = true;

    public FakeDialogs Answer(params bool[] answers)
    {
        foreach (var answer in answers) _answers.Enqueue(answer);
        return this;
    }

    public Task<bool> ConfirmAsync(ConfirmRequest request)
    {
        var answer = _answers.Count > 0 ? _answers.Dequeue() : DefaultAnswer;
        log.Add($"confirm:{request.Title}:{(answer ? "yes" : "no")}");
        Confirmations.Add(request);
        return Task.FromResult(answer);
    }

    public Task ShowMessageAsync(string title, string message, string buttonText = "OK")
    {
        log.Add($"message:{title}");
        Messages.Add((title, message));
        return Task.CompletedTask;
    }
}

internal sealed class FakeSignInWindow(EventLog log) : ISignInWindow
{
    private readonly Queue<SignInWindowResult> _results = new();

    public List<SsoConfig> Shown { get; } = new();

    public FakeSignInWindow Returns(params SignInWindowResult[] results)
    {
        foreach (var result in results) _results.Enqueue(result);
        return this;
    }

    public Task<SignInWindowResult> ShowAsync(SsoConfig config, CancellationToken cancellationToken = default)
    {
        log.Add("sign-in-window");
        Shown.Add(config);
        return Task.FromResult(_results.Count > 0 ? _results.Dequeue() : SignInWindowResult.Cancelled());
    }
}

/// <summary>A ready-to-use set of services around a <see cref="SampleEngine"/>.</summary>
internal sealed class TestHarness
{
    public const string FakeTicket = "ST-0424242-fakeTicket-cas";

    public TestHarness(SampleEngineState? state = null)
    {
        Engine = new SampleEngine(state ?? SampleData.FirstRun());
        Platform = new FakePlatform(Log);
        Dialogs = new FakeDialogs(Log);
        SignInWindow = new FakeSignInWindow(Log);
        Installer = new FakeInstaller(Log);
        Tasks = new FakeScheduledTasks();
        var stateFile = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "gcm-tests-state", Guid.NewGuid().ToString("N") + ".json");
        Services = new AppServices
        {
            Agent = new BackgroundAgent(Tasks, new AppStateStore(stateFile)),
            Engine = new EngineApi(new RecordingTransport(Engine, Log)),
            Platform = Platform,
            Dialogs = Dialogs,
            SignInWindow = SignInWindow,
            AppVersion = "1.0.0",
            AutoAdvanceDelay = TimeSpan.Zero,
            FeedbackDuration = TimeSpan.Zero,
        };
        Updates = new UpdateManager(Services, Installer, path => ExistingFiles.Contains(path));
    }

    /// <summary>Paths the update manager treats as existing (the downloaded installer).</summary>
    public HashSet<string> ExistingFiles { get; } = new(StringComparer.OrdinalIgnoreCase) { Core.Samples.PreviewScenes.SampleInstallerPath };

    public FakeInstaller Installer { get; }

    public FakeScheduledTasks Tasks { get; }

    public UpdateManager Updates { get; }

    public EventLog Log { get; } = new();

    public SampleEngine Engine { get; }

    public SampleEngineState State => Engine.State;

    public FakePlatform Platform { get; }

    public FakeDialogs Dialogs { get; }

    public FakeSignInWindow SignInWindow { get; }

    public AppServices Services { get; }

    public IReadOnlyList<string> EngineCalls => Log.Entries.Where(entry => entry.StartsWith("engine:", StringComparison.Ordinal)).Select(entry => entry["engine:".Length..]).ToList();

    public Task<EngineStatus> StatusAsync() => Services.Engine.GetStatusAsync();

    public static SignInWindowResult Ticket(string ticket = FakeTicket) =>
        SignInWindowResult.Authenticated(ticket, "https://mobile.integration.garmin.com/gcm/ios");
}

/// <summary>Locates the fake engine executable built next to the tests.</summary>
internal static class FakeEngineProcess
{
    public static EngineLocation Location()
    {
        var directory = AppContext.BaseDirectory;
        var apphost = Path.Combine(directory, OperatingSystem.IsWindows() ? "GarminConnectMCP.FakeEngine.exe" : "GarminConnectMCP.FakeEngine");
        if (File.Exists(apphost)) return new EngineLocation(apphost);
        return new EngineLocation(DotNetHost(), [Path.Combine(directory, "GarminConnectMCP.FakeEngine.dll")]);
    }

    public static ProcessEngineTransport Transport(IReadOnlyDictionary<string, string?>? environment = null) =>
        new(Location(), environment: environment);

    private static string DotNetHost()
    {
        var configured = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH");
        if (!string.IsNullOrEmpty(configured) && File.Exists(configured)) return configured;
        var runtime = System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory();
        var root = Path.GetFullPath(Path.Combine(runtime, "..", "..", ".."));
        var host = Path.Combine(root, OperatingSystem.IsWindows() ? "dotnet.exe" : "dotnet");
        return File.Exists(host) ? host : "dotnet";
    }
}

/// <summary>A temporary directory deleted at the end of a test.</summary>
internal sealed class TempDirectory : IDisposable
{
    public TempDirectory()
    {
        Path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "gcm-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path);
    }

    public string Path { get; }

    public string File(string name) => System.IO.Path.Combine(Path, name);

    public void Dispose()
    {
        try
        {
            Directory.Delete(Path, recursive: true);
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }
}
