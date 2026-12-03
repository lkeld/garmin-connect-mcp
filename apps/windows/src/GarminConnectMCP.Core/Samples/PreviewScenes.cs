using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Core.ViewModels;

namespace GarminConnectMCP.Core.Samples;

public enum PreviewKind
{
    /// <summary>The main window's content (<see cref="PreviewScene.Shell"/>).</summary>
    Window,

    /// <summary>The Garmin sign-in window's frame (the web page itself is not rendered).</summary>
    SignInWindow,

    /// <summary>A confirmation dialog (<see cref="PreviewScene.Dialog"/>).</summary>
    Dialog,
}

public enum SignInPreviewState
{
    Loading,
    Offline,
    RuntimeMissing,
}

/// <summary>One screen rendered by <c>--screenshot</c>.</summary>
public sealed record PreviewScene(string Name, PreviewKind Kind)
{
    public ShellViewModel? Shell { get; init; }

    public ConfirmRequest? Dialog { get; init; }

    public SignInPreviewState SignInState { get; init; } = SignInPreviewState.Loading;
}

/// <summary>
/// Every screen with sample data, in the states people see (docs/DESKTOP_APPS.md section 7). Each
/// scene runs against its own in-memory <see cref="SampleEngine"/>; nothing touches the real engine,
/// the network or the user's files.
/// </summary>
public static class PreviewScenes
{
    public const string SampleInstallerPath = @"C:\Users\Jordan\AppData\Roaming\Garmin Connect MCP\updates\Garmin-Connect-MCP-1.1.0-windows-x64-setup.exe";

    public static async Task<IReadOnlyList<PreviewScene>> CreateAsync(string appVersion = SampleData.SampleVersion)
    {
        var scenes = new List<PreviewScene>
        {
            Window("01-welcome", await OnboardingAsync(SampleData.FirstRun(), OnboardingStep.Welcome, appVersion)),
            Window("02-sign-in", await OnboardingAsync(SampleData.FirstRun(), OnboardingStep.SignIn, appVersion)),
            Window("03-sign-in-password", await OnboardingAsync(SampleData.FirstRun(), OnboardingStep.SignIn, appVersion, async onboarding =>
            {
                onboarding.SignIn.ShowPasswordFormCommand.Execute(null);
                onboarding.SignIn.Email = "jordan@example.com";
                await Task.CompletedTask;
            })),
            Window("04-sign-in-code", await OnboardingAsync(SampleData.FirstRun(), OnboardingStep.SignIn, appVersion, async onboarding =>
            {
                onboarding.SignIn.ShowPasswordFormCommand.Execute(null);
                onboarding.SignIn.Email = "mfa@example.com";
                onboarding.SignIn.Password = "secret";
                await onboarding.SignIn.SignInWithPasswordCommand.ExecuteAsync(null);
            })),
            Window("05-sign-in-error", await OnboardingAsync(SampleData.FirstRun(), OnboardingStep.SignIn, appVersion, async onboarding =>
            {
                onboarding.SignIn.ShowPasswordFormCommand.Execute(null);
                onboarding.SignIn.Email = "bad@example.com";
                onboarding.SignIn.Password = "wrong";
                await onboarding.SignIn.SignInWithPasswordCommand.ExecuteAsync(null);
            })),
            Window("06-signed-in", await OnboardingAsync(SampleData.FirstRun(), OnboardingStep.SignIn, appVersion,
                onboarding => onboarding.SignIn.SignInWithGarminCommand.ExecuteAsync(null))),
            Window("07-permissions", await OnboardingAsync(Connected(SampleData.FirstRun()), OnboardingStep.Permissions, appVersion)),
            Window("08-connect-apps", await OnboardingAsync(Connected(SampleData.FirstRun()), OnboardingStep.ConnectApps, appVersion, async onboarding =>
            {
                await onboarding.Apps.LoadAsync();
                foreach (var id in new[] { ClientIds.ClaudeDesktop, "chatgpt-codex" })
                {
                    await onboarding.Apps.Clients.Single(row => row.Id == id).ConnectCommand.ExecuteAsync(null);
                }
            })),
            Window("09-connect-apps-empty", await OnboardingAsync(NoApps(Connected(SampleData.FirstRun())), OnboardingStep.ConnectApps, appVersion,
                onboarding => onboarding.Apps.LoadAsync())),
            Window("10-done", await OnboardingAsync(WithConnected(Connected(SampleData.FirstRun()), ClientIds.ClaudeDesktop, "cursor"), OnboardingStep.Success, appVersion, async onboarding =>
            {
                await onboarding.Apps.LoadAsync();
                onboarding.Success.Refresh();
            })),
            Window("11-main", await MainAsync(SampleData.SignedIn(), appVersion, async main =>
            {
                main.Clients.IsDeveloperToolsExpanded = true;
                await main.TestConnectionCommand.ExecuteAsync(null);
            })),
            Window("12-main-update-ready", await MainAsync(UpdateReady(), appVersion, main => main.Updates.CheckAsync(force: false))),
            Window("13-main-needs-sign-in", await MainAsync(SampleData.NeedsSignIn(), appVersion)),
            Window("14-main-finish-update", await MainAsync(SampleData.SignedIn(), appVersion, previousVersion: "0.9.0", previousEngineRunning: true)),
            Window("15-main-updated", await MainAsync(SampleData.SignedIn(), appVersion, previousVersion: "0.9.0")),
            new("16-sign-in-window-offline", PreviewKind.SignInWindow) { SignInState = SignInPreviewState.Offline },
            new("17-sign-in-window-no-webview2", PreviewKind.SignInWindow) { SignInState = SignInPreviewState.RuntimeMissing },
            new("18-restart-claude", PreviewKind.Dialog) { Dialog = AppRestart.ConfirmRestart("Claude", AppRestart.LoadGarminQuestion("Claude")) },
            new("19-sign-out", PreviewKind.Dialog) { Dialog = MainViewModel.SignOutConfirmation },
        };
        return scenes;
    }

    /// <summary>Services around a fresh in-memory engine that never opens anything real.</summary>
    public static (AppServices Services, UpdateManager Updates, SampleEngine Engine) CreateServices(SampleEngineState state, string appVersion = SampleData.SampleVersion, bool previousEngineRunning = false)
    {
        var engine = new SampleEngine(state);
        var stateFile = Path.Combine(Path.GetTempPath(), "garmin-connect-mcp-preview", Guid.NewGuid().ToString("N") + ".json");
        var services = new AppServices
        {
            Engine = new EngineApi(engine),
            Platform = new PreviewPlatform { PreviousEngineRunning = previousEngineRunning },
            Agent = new BackgroundAgent(new PreviewScheduledTasks(), new AppStateStore(stateFile)),
            Dialogs = new PreviewDialogs(),
            SignInWindow = new PreviewSignInWindow(),
            AppVersion = appVersion,
            // Keep "Signed in as …" on screen instead of moving on to the next step.
            AutoAdvanceDelay = TimeSpan.FromDays(1),
            FeedbackDuration = TimeSpan.Zero,
        };
        return (services, new UpdateManager(services, new PreviewInstaller(), _ => true), engine);
    }

    private static PreviewScene Window(string name, ShellViewModel shell) => new(name, PreviewKind.Window) { Shell = shell };

    private static async Task<ShellViewModel> OnboardingAsync(SampleEngineState state, OnboardingStep step, string appVersion, Func<OnboardingViewModel, Task>? arrange = null)
    {
        var (services, updates, _) = CreateServices(state, appVersion);
        var shell = new ShellViewModel(services, updates);
        var onboarding = shell.ShowOnboarding(await services.Engine.GetStatusAsync(), step);
        if (arrange is not null) await arrange(onboarding);
        return shell;
    }

    private static async Task<ShellViewModel> MainAsync(SampleEngineState state, string appVersion, Func<MainViewModel, Task>? arrange = null, string? previousVersion = null, bool previousEngineRunning = false)
    {
        var (services, updates, _) = CreateServices(state, appVersion, previousEngineRunning);
        var shell = new ShellViewModel(services, updates, previousVersion: previousVersion);
        var main = await shell.ShowMainAsync();
        if (arrange is not null) await arrange(main);
        return shell;
    }

    private static SampleEngineState Connected(SampleEngineState state)
    {
        state.Connected = true;
        return state;
    }

    private static SampleEngineState NoApps(SampleEngineState state)
    {
        foreach (var client in state.Clients) client.Installed = false;
        return state;
    }

    private static SampleEngineState WithConnected(SampleEngineState state, params string[] ids)
    {
        foreach (var client in state.Clients.Where(client => ids.Contains(client.Id))) client.Configured = client.Installed = true;
        return state;
    }

    private static SampleEngineState UpdateReady()
    {
        var state = SampleData.WithUpdate();
        state.InstallerPath = SampleInstallerPath;
        return state;
    }
}

/// <summary>Does nothing; used for previews.</summary>
public sealed class PreviewPlatform : IPlatformServices
{
    /// <summary>Pretend an AI app still runs the engine from before an update (and Claude is open).</summary>
    public bool PreviousEngineRunning { get; set; }

    public void CopyText(string text)
    {
    }

    public void OpenUrl(string url)
    {
    }

    public void OpenFolder(string path)
    {
    }

    public bool CanRestartApp(string clientId) => clientId == ClientIds.ClaudeDesktop;

    public bool IsAppRunning(string clientId) => PreviousEngineRunning && clientId == ClientIds.ClaudeDesktop;

    public Task<bool> QuitAppAsync(string clientId, bool force, CancellationToken cancellationToken = default) => Task.FromResult(true);

    public bool LaunchApp(string clientId) => true;

    public Task ClearSignInDataAsync() => Task.CompletedTask;

    public bool IsPreviousEngineRunning() => PreviousEngineRunning;
}

/// <summary>An in-memory keep-alive task; used for previews.</summary>
public sealed class PreviewScheduledTasks : IScheduledTaskService
{
    private bool _exists;

    public bool IsSupported => true;

    public bool Exists() => _exists;

    public bool Create() => _exists = true;

    public bool Delete()
    {
        _exists = false;
        return true;
    }
}

/// <summary>Answers "no" to every question; used for previews.</summary>
public sealed class PreviewDialogs : IDialogService
{
    public Task<bool> ConfirmAsync(ConfirmRequest request) => Task.FromResult(false);

    public Task ShowMessageAsync(string title, string message, string buttonText = "OK") => Task.CompletedTask;
}

/// <summary>Signs in immediately with the fake ticket from scripts/fake-garmin.mjs; used for previews.</summary>
public sealed class PreviewSignInWindow : ISignInWindow
{
    public Task<SignInWindowResult> ShowAsync(SsoConfig config, CancellationToken cancellationToken = default) =>
        Task.FromResult(SignInWindowResult.Authenticated("ST-0424242-fakeTicket-cas", config.ServiceUrl));
}

/// <summary>Never starts anything; used for previews.</summary>
public sealed class PreviewInstaller : IUpdateInstaller
{
    public bool Start(string installerPath, InstallerRelaunch relaunch) => false;
}
