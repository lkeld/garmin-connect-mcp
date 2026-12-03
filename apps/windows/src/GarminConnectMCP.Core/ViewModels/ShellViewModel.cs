using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;

namespace GarminConnectMCP.Core.ViewModels;

/// <summary>Shown while the engine reports its status.</summary>
public sealed class LoadingViewModel
{
    public string Text => "Loading…";
}

/// <summary>Shown when the engine could not be started or answered with an error at launch.</summary>
public sealed class StartupErrorViewModel(string message, IAsyncRelayCommand retry)
{
    public string Title => "Something went wrong";

    public string Message { get; } = message;

    public IAsyncRelayCommand RetryCommand { get; } = retry;
}

/// <summary>Result of the unattended sign-in test (<c>GARMIN_MCP_UI_AUTOTEST=signin</c>).</summary>
public sealed record AutotestResult(int ExitCode, string Message);

/// <summary>
/// The single window's content: loading, an error, the first-run wizard or the main window
/// (docs/DESKTOP_APPS.md section 1). Also runs the unattended sign-in test used by CI.
/// </summary>
public sealed partial class ShellViewModel : ObservableObject
{
    public const string AppTitle = "Garmin Connect MCP";

    private readonly AppServices _services;
    private readonly bool _autotestSignIn;
    private string? _previousVersion;
    private bool _autotestFinished;

    public ShellViewModel(AppServices services, UpdateManager updates, bool autotestSignIn = false, string? previousVersion = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        Updates = updates ?? throw new ArgumentNullException(nameof(updates));
        _autotestSignIn = autotestSignIn;
        _previousVersion = previousVersion;
        Current = new LoadingViewModel();
    }

    public UpdateManager Updates { get; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(WindowTitle), nameof(Main), nameof(Onboarding), nameof(IsMainVisible))]
    public partial object Current { get; set; }

    public string WindowTitle => Current is OnboardingViewModel onboarding ? onboarding.WindowTitle : AppTitle;

    public MainViewModel? Main => Current as MainViewModel;

    public OnboardingViewModel? Onboarding => Current as OnboardingViewModel;

    public bool IsMainVisible => Current is MainViewModel;

    /// <summary>True while work is in progress (or the app is not on its main window yet).</summary>
    public bool IsBusy => Current is not MainViewModel main || main.IsBusy;

    /// <summary>Raised once when the sign-in autotest has an answer (exit code 0 = signed in).</summary>
    public event EventHandler<AutotestResult>? AutotestFinished;

    /// <summary>The first wizard step for this status (Welcome, or straight to the step that is missing).</summary>
    public static OnboardingStep StartStep(EngineStatus status)
    {
        ArgumentNullException.ThrowIfNull(status);
        var connected = status.Account.Connected;
        var completed = status.Settings.OnboardingCompleted;
        if (connected && !completed) return status.Account.NeedsReauth ? OnboardingStep.SignIn : OnboardingStep.Permissions;
        return completed ? OnboardingStep.SignIn : OnboardingStep.Welcome;
    }

    public static bool NeedsOnboarding(EngineStatus status)
    {
        ArgumentNullException.ThrowIfNull(status);
        return !status.Settings.OnboardingCompleted || !status.Account.Connected;
    }

    /// <summary>Loads the engine status and shows the right screen.</summary>
    public async Task StartAsync()
    {
        Current = new LoadingViewModel();
        EngineStatus status;
        try
        {
            status = await _services.Engine.GetStatusAsync();
        }
        catch (EngineException exception)
        {
            _services.Log.Error($"startup failed: {exception.Code} {exception.Details}");
            Current = new StartupErrorViewModel(exception.Message, RetryCommand);
            FinishAutotest(1, $"the engine failed at startup: {exception.Message}");
            return;
        }

        if (_autotestSignIn)
        {
            await RunSignInAutotestAsync(status);
            return;
        }

        if (NeedsOnboarding(status))
        {
            // App launch re-points AI apps at this engine (moved or updated app), quietly.
            await RepairQuietlyAsync();
            ShowOnboarding(status, StartStep(status));
        }
        else
        {
            await ShowMainAsync();
        }
    }

    [RelayCommand]
    private Task RetryAsync() => StartAsync();

    /// <summary>Shows the wizard at <paramref name="step"/>.</summary>
    public OnboardingViewModel ShowOnboarding(EngineStatus status, OnboardingStep step)
    {
        var onboarding = new OnboardingViewModel(_services, status, step);
        onboarding.Completed += async (_, _) =>
        {
            try
            {
                await ShowMainAsync();
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                _services.Log.Error("opening the main window failed", exception);
            }
        };
        Current = onboarding;
        return onboarding;
    }

    /// <summary>Shows the main window (and, on the first launch after an update, the "updated" notice).</summary>
    public async Task<MainViewModel> ShowMainAsync()
    {
        var main = new MainViewModel(_services, Updates);
        main.SignedOut += async (_, _) =>
        {
            try
            {
                await ShowSignInAfterSignOutAsync();
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                _services.Log.Error("returning to sign-in failed", exception);
            }
        };
        var previousVersion = _previousVersion;
        _previousVersion = null;
        Current = main;
        await main.InitializeAsync(previousVersion);
        return main;
    }

    private async Task ShowSignInAfterSignOutAsync()
    {
        EngineStatus status;
        try
        {
            status = await _services.Engine.GetStatusAsync();
        }
        catch (EngineException exception)
        {
            Current = new StartupErrorViewModel(exception.Message, RetryCommand);
            return;
        }

        ShowOnboarding(status, OnboardingStep.SignIn);
    }

    private async Task RepairQuietlyAsync()
    {
        try
        {
            var repaired = await _services.Engine.RepairClientsAsync();
            if (repaired.Count > 0) _services.Log.Info($"repaired {repaired.Count} AI app configuration(s)");
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"repair-clients failed: {exception.Code}");
        }
    }

    /// <summary>Opens Garmin's sign-in page straight away; the (fake) page signs in by itself in CI.</summary>
    private async Task RunSignInAutotestAsync(EngineStatus status)
    {
        if (status.Account is { Connected: true, NeedsReauth: false })
        {
            FinishAutotest(0, $"already signed in as {status.Account.Account?.BestName}");
            return;
        }

        var onboarding = ShowOnboarding(status, OnboardingStep.SignIn);
        var signIn = onboarding.SignIn;
        signIn.SignedIn += (_, account) => FinishAutotest(0, $"signed in as {account.BestName}");
        _services.Log.Info("autotest: opening Garmin's sign-in page");
        await signIn.SignInWithGarminCommand.ExecuteAsync(null);
        if (signIn.Stage != SignInStage.Success)
        {
            FinishAutotest(1, signIn.ErrorMessage ?? "the sign-in window closed without signing in");
        }
    }

    private void FinishAutotest(int exitCode, string message)
    {
        if (!_autotestSignIn || _autotestFinished) return;
        _autotestFinished = true;
        _services.Log.Info($"autotest finished ({exitCode}): {message}");
        AutotestFinished?.Invoke(this, new AutotestResult(exitCode, message));
    }
}
