using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Threading;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Services;
using GarminConnectMCP.Views;

namespace GarminConnectMCP;

/// <summary>
/// Entry point. Modes: the normal app (one window, single instance), <c>--screenshot &lt;dir&gt;</c>, the CI
/// sign-in autotest (<c>GARMIN_MCP_UI_AUTOTEST=signin</c>) and windowless modes: <c>--background-update</c>,
/// <c>--keepalive</c>, <c>--register-background-agent</c> and <c>--unregister-background-agent</c>.
/// </summary>
public partial class App : Application
{
    private static readonly TimeSpan AutotestTimeout = TimeSpan.FromMinutes(3);
    private static readonly TimeSpan KeepaliveTimeout = TimeSpan.FromMinutes(5);
    private readonly CancellationTokenSource _lifetime = new();
    private IAppLog _log = NullLog.Instance;
    private SingleInstance? _instance;
    private ShellWindow? _window;
    private AppStateStore? _state;
    private bool _autotest;
    private int _exitCode;

    /// <summary>%LOCALAPPDATA%\Garmin Connect MCP: logs, app state and the sign-in web view's profile.</summary>
    public static string LocalDataDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppIdentity.LocalDataFolderName);

    /// <summary>The version from package.json (set at build time).</summary>
    public static string Version { get; } = ReadVersion();

    private static string StatePath => Path.Combine(LocalDataDirectory, "app-state.json");

    private static string AppPath => Environment.ProcessPath ?? Path.Combine(AppContext.BaseDirectory, AppIdentity.AppExecutableName);

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        var options = LaunchOptions.Parse(e.Args);
        var logName = options.IsHeadless ? "background.log" : "app.log";
        _log = new FileLog(Path.Combine(LocalDataDirectory, "logs", logName));
        _autotest = options.IsSignInAutotest;
        DispatcherUnhandledException += OnDispatcherUnhandledException;
        TaskScheduler.UnobservedTaskException += OnUnobservedTaskException;
        AppDomain.CurrentDomain.UnhandledException += OnDomainUnhandledException;
        SessionEnding += (_, _) =>
        {
            if (_window is not null) _window.SkipInstallOnClose = true;
        };
        _log.Info($"Garmin Connect MCP {Version} starting{(e.Args.Length > 0 ? " (" + string.Join(' ', e.Args) + ")" : "")}");

        try
        {
            if (options.IsScreenshotMode) _ = RunScreenshotsAsync(options.ScreenshotDirectory!);
            else if (options.BackgroundUpdate) _ = RunBackgroundUpdateAsync(options.AutoUpdate);
            else if (options.Keepalive) _ = RunKeepaliveAsync();
            else if (options.RegisterBackgroundAgent || options.UnregisterBackgroundAgent) RunAgentRegistration(options.RegisterBackgroundAgent);
            else StartApp(options);
        }
        catch (Exception exception)
        {
            // Never leave a process without a window behind (it would also hold the single-instance lock).
            _log.Error("startup failed", exception);
            Shutdown(1);
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _lifetime.Cancel();
        _instance?.Dispose();
        _log.Info($"exiting ({e.ApplicationExitCode})");
        base.OnExit(e);
    }

    private void StartApp(LaunchOptions options)
    {
        _instance = SingleInstance.TryAcquire();
        if (_instance is null)
        {
            _log.Info("already running; bringing the open window to the front");
            SingleInstance.ActivateRunningCopy();
            Shutdown(0);
            return;
        }

        var state = new AppStateStore(StatePath);
        _state = state;
        var services = CreateServices(options.IsSignInAutotest, state);
        var updates = new UpdateManager(services, new UpdateInstaller(_log)) { AutoInstall = options.AutoUpdate };
        var previousVersion = state.RecordLaunch(Version);
        var resume = options.AfterUpdate ? state.TakeResumeState(TimeSpan.FromMinutes(30)) : null;
        var shell = new ShellViewModel(services, updates, options.IsSignInAutotest, previousVersion);

        var window = new ShellWindow(shell, watchForIdle: !options.IsSignInAutotest)
        {
            SkipInstallOnClose = options.IsSignInAutotest,
            // After a silent update the app comes back the way it was; it only takes focus after "Install now".
            ShowActivated = !options.AfterUpdate || resume?.Activate == true,
            WindowState = resume?.Minimized == true ? WindowState.Minimized : WindowState.Normal,
        };
        _window = window;
        MainWindow = window;
        window.Closed += (_, _) => Shutdown(_exitCode);
        _instance.ActivationRequested += (_, _) => Dispatcher.InvokeAsync(() => _window?.BringToFront());
        updates.InstallerStarted += OnInstallerStarted;
        shell.AutotestFinished += OnAutotestFinished;
        if (options.IsSignInAutotest) StartAutotestTimeout();

        window.Show();
        _ = RunAsync(shell, updates, checkForUpdates: !options.IsSignInAutotest);
        UpdateInstaller.RemoveLeftovers(AppContext.BaseDirectory, _log);
    }

    private AppServices CreateServices(bool autotest, AppStateStore state)
    {
        var browser = new SignInBrowser(Path.Combine(LocalDataDirectory, "WebView2"), _log);
        return new AppServices
        {
            Engine = new EngineApi(new ProcessEngineTransport(EngineLocation.Resolve(AppContext.BaseDirectory), _log)),
            Platform = new WindowsPlatformServices(browser, _log),
            Dialogs = new DialogService(),
            SignInWindow = new SignInWindowService(browser, _log, autotest),
            // The CI sign-in test must not leave a scheduled task behind.
            Agent = autotest ? null : new BackgroundAgent(new WindowsScheduledTask(AppPath, _log), state, _log),
            Log = _log,
            AppVersion = Version,
        };
    }

    private async Task RunAsync(ShellViewModel shell, UpdateManager updates, bool checkForUpdates)
    {
        try
        {
            await shell.StartAsync();
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _log.Error("startup failed", exception);
        }

        // Launch check, then every 6 hours; downloads happen quietly and install when idle or closing.
        if (checkForUpdates) await updates.RunPeriodicChecksAsync(_lifetime.Token);
    }

    private void OnInstallerStarted(object? sender, UpdateInstallTrigger trigger)
    {
        // On Closing the window is already going away; otherwise step aside so the installer can replace the app.
        if (trigger == UpdateInstallTrigger.Closing) return;
        _log.Info("closing so the installer can update the app");
        _state?.SaveResumeState(minimized: _window?.WindowState == WindowState.Minimized, activate: trigger == UpdateInstallTrigger.Manual);
        _window?.CloseForUpdate();
    }

    private void OnAutotestFinished(object? sender, AutotestResult result)
    {
        _log.Info($"autotest result {result.ExitCode}: {result.Message}");
        _ = ExitSoonAsync(result.ExitCode);
    }

    private async Task ExitSoonAsync(int exitCode)
    {
        // Let the engine finish writing and the log flush before leaving.
        await Task.Delay(TimeSpan.FromSeconds(1));
        _exitCode = exitCode;
        Shutdown(exitCode);
    }

    private void StartAutotestTimeout()
    {
        var timer = new DispatcherTimer(DispatcherPriority.Normal, Dispatcher) { Interval = AutotestTimeout };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            _log.Error($"autotest timed out after {AutotestTimeout.TotalSeconds:0} s");
            Shutdown(2);
        };
        timer.Start();
    }

    /// <summary><c>--background-update</c>: started invisibly by the engine; installs a verified update and exits.</summary>
    private async Task RunBackgroundUpdateAsync(bool autoUpdate)
    {
        var exitCode = 1;
        try
        {
            using var gate = SingleInstance.TryAcquireNamed(AppIdentity.BackgroundUpdateMutexName);
            if (gate is null)
            {
                _log.Info("background update: another one is already running");
                exitCode = 0;
            }
            else
            {
                var engine = new EngineApi(new ProcessEngineTransport(EngineLocation.Resolve(AppContext.BaseDirectory), _log));
                var result = await BackgroundUpdate.RunAsync(engine, new UpdateInstaller(_log), NativeMethods.IsAppWindowOpen, _log,
                    cancellationToken: _lifetime.Token, autoUpdate: autoUpdate);
                exitCode = result.ExitCode;
            }
        }
        catch (Exception exception)
        {
            _log.Error("background update failed", exception);
        }

        Shutdown(exitCode);
    }

    /// <summary>
    /// <c>--keepalive</c>: the scheduled task's action. Runs <c>garmin-connect-mcp keepalive</c> (refresh the Garmin
    /// sign-in, check for updates) without a console window, then exits with its exit code.
    /// </summary>
    private async Task RunKeepaliveAsync()
    {
        var exitCode = 1;
        try
        {
            var engine = EngineLocation.Resolve(AppContext.BaseDirectory);
            var startInfo = new ProcessStartInfo(engine.FileName)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = AppContext.BaseDirectory,
            };
            foreach (var argument in engine.PrefixArguments) startInfo.ArgumentList.Add(argument);
            startInfo.ArgumentList.Add("keepalive");
            using var process = Process.Start(startInfo) ?? throw new InvalidOperationException("The engine did not start.");
            process.StandardInput.Close();
            var output = process.StandardOutput.ReadToEndAsync();
            var errors = process.StandardError.ReadToEndAsync();
            using var timeout = new CancellationTokenSource(KeepaliveTimeout);
            try
            {
                await process.WaitForExitAsync(timeout.Token);
            }
            catch (OperationCanceledException)
            {
                process.Kill(entireProcessTree: true);
                _log.Warn("keepalive timed out");
                Shutdown(2);
                return;
            }

            exitCode = process.ExitCode;
            _log.Info($"keepalive ({exitCode}): {(await output).Trim()}");
            var stderr = (await errors).Trim();
            if (stderr.Length > 0) _log.Warn($"keepalive stderr: {stderr[..Math.Min(stderr.Length, 2000)]}");
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or IOException or AggregateException)
        {
            _log.Error("keepalive failed", exception);
        }

        Shutdown(exitCode);
    }

    /// <summary>
    /// <c>--register-background-agent</c> (installer, every update; respects "switched off") and
    /// <c>--unregister-background-agent</c> (uninstaller): create or remove the keep-alive task.
    /// </summary>
    private void RunAgentRegistration(bool register)
    {
        var agent = new BackgroundAgent(new WindowsScheduledTask(AppPath, _log), new AppStateStore(StatePath), _log);
        var exitCode = 0;
        if (register)
        {
            if (!agent.EnsureRegistered() && !agent.TurnedOff) exitCode = 1;
        }
        else
        {
            agent.Unregister();
            if (agent.IsOn) exitCode = 1;
        }

        _log.Info($"background agent {(register ? "registration" : "removal")}: {(agent.IsOn ? "on" : "off")}");
        Shutdown(exitCode);
    }

    private async Task RunScreenshotsAsync(string directory)
    {
        var exitCode = 1;
        try
        {
            exitCode = await ScreenshotRenderer.RenderAllAsync(this, directory, _log);
        }
        catch (Exception exception)
        {
            _log.Error("screenshots failed", exception);
        }

        Shutdown(exitCode);
    }

    private void OnDispatcherUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        _log.Error("unhandled exception on the UI thread", e.Exception);
        // Keep a running app alive (every user action reports its own expected errors), but never leave a
        // windowless process behind, and fail the CI autotest.
        e.Handled = true;
        if (_autotest) Shutdown(3);
        else if (_window is not { IsLoaded: true } && !ScreenshotRenderer.IsActive) Shutdown(1);
    }

    private void OnUnobservedTaskException(object? sender, UnobservedTaskExceptionEventArgs e)
    {
        _log.Error("unobserved task exception", e.Exception);
        e.SetObserved();
    }

    private void OnDomainUnhandledException(object sender, UnhandledExceptionEventArgs e) =>
        _log.Error("fatal unhandled exception", e.ExceptionObject as Exception);

    private static string ReadVersion()
    {
        var assembly = typeof(App).Assembly;
        var informational = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        if (string.IsNullOrWhiteSpace(informational)) return assembly.GetName().Version?.ToString(3) ?? "0.0.0";
        var metadata = informational.IndexOf('+', StringComparison.Ordinal);
        return metadata >= 0 ? informational[..metadata] : informational;
    }
}
