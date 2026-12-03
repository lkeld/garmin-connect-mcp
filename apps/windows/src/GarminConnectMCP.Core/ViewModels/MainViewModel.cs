using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Text;
using GarminConnectMCP.Core.Updates;

namespace GarminConnectMCP.Core.ViewModels;

/// <summary>The main window after onboarding (docs/DESKTOP_APPS.md section 1, "Main window").</summary>
public sealed partial class MainViewModel : ObservableObject
{
    public const string HelpUrl = "https://github.com/lkeld/garmin-connect-mcp#readme";

    public static readonly ConfirmRequest SignOutConfirmation = new(
        "Sign out of Garmin?",
        "Your AI apps will lose access until you sign in again.",
        "Sign Out",
        "Cancel",
        IsDestructive: true);

    private readonly AppServices _services;

    public MainViewModel(AppServices services, UpdateManager updates)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        Updates = updates ?? throw new ArgumentNullException(nameof(updates));
        Clients = new ClientsViewModel(services);
        Permissions = new PermissionsViewModel(services, PermissionLevels.Write, saveOnChange: true);
        Clients.ConnectionsChanged += (_, _) => OnPropertyChanged(nameof(FinishUpdateTitle));
    }

    public string WindowTitle => "Garmin Connect MCP";

    public ClientsViewModel Clients { get; }

    public PermissionsViewModel Permissions { get; }

    public UpdateManager Updates { get; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Account), nameof(AccountName), nameof(Initials), nameof(AccountSubtitle), nameof(IsConnected),
        nameof(NeedsSignIn), nameof(AccountStatusText), nameof(ReauthReason), nameof(HasReauthReason), nameof(DataFolder))]
    public partial EngineStatus? Status { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasLoadError))]
    public partial string? LoadError { get; set; }

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(SignInAgainCommand), nameof(SignOutCommand), nameof(TestConnectionCommand))]
    public partial bool IsSigningIn { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasSignInError))]
    public partial string? SignInError { get; set; }

    [ObservableProperty]
    public partial bool IsTesting { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasTestResult))]
    public partial string? TestResult { get; set; }

    [ObservableProperty]
    public partial bool TestFailed { get; set; }

    [ObservableProperty]
    public partial bool IsCheckingForUpdates { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasUpdateStatus))]
    public partial string? UpdateStatus { get; set; }

    [ObservableProperty]
    public partial bool DiagnosticsCopied { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasAboutError))]
    public partial string? AboutError { get; set; }

    /// <summary>"Updated to version X" on the first launch after an update (when nothing else needs doing).</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasUpdatedNotice))]
    public partial string? UpdatedNotice { get; set; }

    /// <summary>An AI app still runs the engine from before the update; it needs a restart to use the new one.</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ShowRestartClaudeForUpdate), nameof(FinishUpdateTitle), nameof(HasUpdatedNotice))]
    public partial bool RestartToFinishUpdate { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ShowRestartClaudeForUpdate))]
    public partial bool ClaudeIsRunning { get; set; }

    /// <summary>The "Keep Garmin connected in the background" switch (the keep-alive scheduled task).</summary>
    [ObservableProperty]
    public partial bool KeepConnectedInBackground { get; set; }

    [ObservableProperty]
    public partial bool IsBackgroundAgentAvailable { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasBackgroundAgentError))]
    public partial string? BackgroundAgentError { get; set; }

    public AccountInfo? Account => Status?.Account.Account;

    public string AccountName => Account?.BestName ?? "Not signed in";

    public string Initials => Display.Initials(Account?.FullName ?? Account?.DisplayName);

    public string AccountSubtitle => $"Garmin Connect · {Regions.DisplayName(Account?.Region ?? Status?.Settings.Region)}";

    public bool NeedsSignIn => Status is { } status && (!status.Account.Connected || status.Account.NeedsReauth);

    public bool IsConnected => Status is { Account.Connected: true } && !NeedsSignIn;

    public string AccountStatusText => Status is null ? "" : NeedsSignIn ? "Sign-in needed" : "Connected";

    public string? ReauthReason => NeedsSignIn ? Status?.Account.ReauthReason ?? Status?.Account.Error : null;

    public bool HasReauthReason => !string.IsNullOrWhiteSpace(ReauthReason);

    public string? DataFolder => string.IsNullOrWhiteSpace(Status?.DataDir) ? null : Status!.DataDir;

    public bool HasLoadError => !string.IsNullOrEmpty(LoadError);

    public bool HasSignInError => !string.IsNullOrEmpty(SignInError);

    public bool HasTestResult => !string.IsNullOrEmpty(TestResult);

    public bool HasUpdateStatus => !string.IsNullOrEmpty(UpdateStatus);

    public bool HasAboutError => !string.IsNullOrEmpty(AboutError);

    public bool HasUpdatedNotice => !string.IsNullOrEmpty(UpdatedNotice) && !RestartToFinishUpdate;

    public bool HasBackgroundAgentError => !string.IsNullOrEmpty(BackgroundAgentError);

    public string FinishUpdateTitle =>
        Clients.AllRows.Any(row => row.Id == ClientIds.ClaudeDesktop && row.IsConnected)
            ? "Restart Claude to finish updating"
            : "Restart your AI apps to finish updating";

    public string FinishUpdateText =>
        $"Garmin Connect MCP {_services.AppVersion} is installed, but your AI app is still using the previous version until it restarts.";

    public bool ShowRestartClaudeForUpdate =>
        RestartToFinishUpdate && ClaudeIsRunning && _services.Platform.CanRestartApp(ClientIds.ClaudeDesktop);

    public string BackgroundAgentTitle => "Keep Garmin connected in the background";

    public string BackgroundAgentText =>
        "Starts quietly when you sign in to Windows, keeps your Garmin sign-in fresh and installs updates, so your AI apps can always reach Garmin.";

    public string VersionText => $"Version {_services.AppVersion}";

    /// <summary>True while anything is running; a pending update waits until this is false.</summary>
    public bool IsBusy =>
        IsSigningIn || IsTesting || IsCheckingForUpdates || Permissions.IsSaving || Clients.IsLoading || Clients.AllRows.Any(row => row.IsBusy);

    public string AboutText => "Unofficial app · not affiliated with Garmin. Garmin Connect MCP runs an MCP server on this computer that your AI apps start when they need it.";

    /// <summary>Raised after Sign Out; the app returns to onboarding (sign-in step).</summary>
    public event EventHandler? SignedOut;

    /// <summary>
    /// First load: silently re-points AI apps at this engine (the app may have moved or been
    /// updated), then loads status, settings and clients.
    /// </summary>
    public async Task InitializeAsync(string? previousVersion = null)
    {
        if (previousVersion is not null)
        {
            UpdatedNotice = $"Garmin Connect MCP was updated to version {_services.AppVersion}.";
        }

        try
        {
            var repaired = await _services.Engine.RepairClientsAsync();
            if (repaired.Count > 0) _services.Log.Info($"repaired {repaired.Count} AI app configuration(s)");
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"repair-clients failed: {exception.Code}");
        }

        await RefreshAsync();
        await RefreshBackgroundStateAsync(registerAgent: true);
    }

    /// <summary>
    /// Background agent (registered on every launch unless switched off) and whether an AI app still runs
    /// the engine from before an update. Both run processes, so they run off the UI thread.
    /// </summary>
    public async Task RefreshBackgroundStateAsync(bool registerAgent = false)
    {
        try
        {
            var agent = _services.Agent;
            if (agent is not null)
            {
                var (available, on) = await Task.Run(() => (agent.IsAvailable, registerAgent ? agent.EnsureRegistered() : agent.IsOn));
                _updatingAgentState = true;
                try
                {
                    IsBackgroundAgentAvailable = available;
                    KeepConnectedInBackground = on;
                }
                finally
                {
                    _updatingAgentState = false;
                }
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("checking the background agent failed", exception);
        }

        await RefreshFinishUpdateAsync(force: true);
    }

    private static readonly TimeSpan FinishUpdateRecheck = TimeSpan.FromSeconds(15);
    private DateTimeOffset _lastFinishUpdateCheck = DateTimeOffset.MinValue;

    /// <summary>
    /// Whether an AI app still runs the engine from before an update (and whether Claude is open to restart).
    /// Called when the window is activated, at most every 15 seconds unless forced.
    /// </summary>
    public async Task RefreshFinishUpdateAsync(bool force = false)
    {
        var now = _services.Time.GetUtcNow();
        if (!force && now - _lastFinishUpdateCheck < FinishUpdateRecheck) return;
        _lastFinishUpdateCheck = now;
        try
        {
            var platform = _services.Platform;
            var (stale, claudeRunning) = await Task.Run(() => (platform.IsPreviousEngineRunning(), platform.IsAppRunning(ClientIds.ClaudeDesktop)));
            RestartToFinishUpdate = stale;
            ClaudeIsRunning = claudeRunning;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("checking for AI apps that still run the previous version failed", exception);
        }
    }

    private bool _updatingAgentState;

    partial void OnKeepConnectedInBackgroundChanged(bool value)
    {
        if (_updatingAgentState || _services.Agent is null) return;
        _ = ApplyBackgroundAgentAsync(value);
    }

    private async Task ApplyBackgroundAgentAsync(bool on)
    {
        var agent = _services.Agent!;
        BackgroundAgentError = null;
        bool isOn;
        try
        {
            isOn = await Task.Run(() => agent.SetOn(on));
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Error("changing the background agent failed", exception);
            isOn = !on;
        }

        if (isOn != on) BackgroundAgentError = "Couldn't change this setting. Please try again.";
        _updatingAgentState = true;
        try
        {
            KeepConnectedInBackground = isOn;
        }
        finally
        {
            _updatingAgentState = false;
        }
    }

    public async Task RefreshAsync()
    {
        try
        {
            Status = await _services.Engine.GetStatusAsync();
            Permissions.Load(Status.Settings.Permissions);
            LoadError = null;
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"status failed: {exception.Code}");
            LoadError = exception.Message;
        }

        await Clients.LoadAsync();
        OnPropertyChanged(nameof(FinishUpdateTitle));
    }

    private bool CanSignInAgain() => !IsSigningIn;

    /// <summary>"Sign In Again" (needs sign-in): Garmin's page in the same region as before.</summary>
    [RelayCommand(CanExecute = nameof(CanSignInAgain))]
    private async Task SignInAgainAsync()
    {
        var region = Account?.Region ?? Status?.Settings.Region ?? Regions.Global;
        IsSigningIn = true;
        SignInError = null;
        try
        {
            var config = await _services.Engine.GetSsoConfigAsync(region);
            var result = await _services.SignInWindow.ShowAsync(config);
            if (result.Outcome == SignInWindowOutcome.Cancelled) return;
            if (result.Outcome == SignInWindowOutcome.Failed || string.IsNullOrWhiteSpace(result.Ticket))
            {
                SignInError = result.Message ?? "Couldn't reach Garmin. Check your connection.";
                return;
            }

            await _services.Engine.LoginWithTicketAsync(result.Ticket, region, result.ServiceUrl ?? config.ServiceUrl);
            await RefreshAsync();
        }
        catch (EngineException exception)
        {
            SignInError = Display.ErrorMessage(exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Error("sign in again failed", exception);
            SignInError = "Something went wrong while signing in. Please try again.";
        }
        finally
        {
            IsSigningIn = false;
        }
    }

    private bool CanTestConnection() => !IsSigningIn;

    [RelayCommand(CanExecute = nameof(CanTestConnection))]
    private async Task TestConnectionAsync()
    {
        IsTesting = true;
        TestFailed = false;
        TestResult = "Contacting Garmin…";
        try
        {
            TestResult = Display.LatencyAndActivity(await _services.Engine.TestConnectionAsync());
        }
        catch (EngineException exception)
        {
            TestFailed = true;
            TestResult = exception.Message;
            if (exception.Code is EngineErrorCodes.ReauthRequired or EngineErrorCodes.NotConnected) await RefreshAsync();
        }
        finally
        {
            IsTesting = false;
        }
    }

    private bool CanSignOut() => !IsSigningIn;

    [RelayCommand(CanExecute = nameof(CanSignOut))]
    private async Task SignOutAsync()
    {
        var confirmed = await _services.Dialogs.ConfirmAsync(SignOutConfirmation);
        if (!confirmed) return;
        try
        {
            await _services.Engine.LogoutAsync();
        }
        catch (EngineException exception)
        {
            await _services.Dialogs.ShowMessageAsync("Couldn't sign out", exception.Message);
            return;
        }

        try
        {
            await _services.Platform.ClearSignInDataAsync();
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("clearing sign-in browser data failed", exception);
        }

        SignedOut?.Invoke(this, EventArgs.Empty);
    }

    [RelayCommand]
    private async Task CheckForUpdatesAsync()
    {
        IsCheckingForUpdates = true;
        UpdateStatus = "Checking for updates…";
        try
        {
            var check = await Updates.CheckAsync(force: true);
            UpdateStatus = DescribeUpdateCheck(check);
        }
        finally
        {
            IsCheckingForUpdates = false;
        }
    }

    private string DescribeUpdateCheck(UpdateCheck? check)
    {
        if (check is null) return $"Couldn't check for updates. {Updates.LastError}".Trim();
        if (Updates.IsReady) return $"Version {Updates.PendingVersion} is ready. It installs automatically when Garmin Connect MCP is idle or closed.";
        if (Updates.Stage == UpdateStage.Installing) return $"Installing version {Updates.PendingVersion}…";
        if (check.Available && Updates.Stage == UpdateStage.Failed) return $"Version {check.LatestVersion} is available, but it couldn't be downloaded. {Updates.LastError}".Trim();
        if (check.Available && !UpdateManager.CanSelfUpdate(check)) return $"Version {check.LatestVersion} is available. {check.HowToUpdate}".Trim();
        if (!string.IsNullOrWhiteSpace(check.Error)) return $"Couldn't check for updates: {check.Error.Trim()}";
        return $"You're up to date ({_services.AppVersion}).";
    }

    [RelayCommand]
    private void OpenDataFolder()
    {
        AboutError = null;
        if (DataFolder is null) return;
        try
        {
            _services.Platform.OpenFolder(DataFolder);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("opening the data folder failed", exception);
            AboutError = $"Couldn't open {DataFolder}.";
        }
    }

    [RelayCommand]
    private async Task CopyDiagnosticsAsync()
    {
        AboutError = null;
        try
        {
            _services.Platform.CopyText(await _services.Engine.GetDiagnosticsJsonAsync());
        }
        catch (EngineException exception)
        {
            AboutError = exception.Message;
            return;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("copying diagnostics failed", exception);
            AboutError = "Couldn't copy the diagnostics. Please try again.";
            return;
        }

        DiagnosticsCopied = true;
        await Task.Delay(_services.FeedbackDuration, _services.Time);
        DiagnosticsCopied = false;
    }

    [RelayCommand]
    private void OpenHelp()
    {
        try
        {
            _services.Platform.OpenUrl(HelpUrl);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("opening help failed", exception);
        }
    }

    /// <summary>"Restart Claude" in the "finish updating" notice: Claude then starts the updated engine.</summary>
    [RelayCommand]
    private async Task RestartClaudeAsync()
    {
        const string name = "Claude";
        switch (await AppRestart.RestartAsync(_services, ClientIds.ClaudeDesktop, name, AppRestart.NewVersionQuestion(name)))
        {
            case RestartOutcome.Restarted:
                UpdatedNotice = null;
                break;
            case RestartOutcome.Failed:
                await _services.Dialogs.ShowMessageAsync("Couldn't restart Claude", AppRestart.FailureMessage(name));
                break;
        }

        await RefreshFinishUpdateAsync(force: true);
    }

    [RelayCommand]
    private void DismissUpdatedNotice() => UpdatedNotice = null;
}
