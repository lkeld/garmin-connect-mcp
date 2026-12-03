using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.Updates;

public enum UpdateStage
{
    /// <summary>Nothing to do (up to date, never checked, or this copy cannot update itself).</summary>
    None,
    Checking,
    Downloading,

    /// <summary>A verified installer is waiting for the app to be idle or closed.</summary>
    Ready,
    Installing,

    /// <summary>The last download or installer start failed; the next check tries again.</summary>
    Failed,
}

public enum UpdateInstallTrigger
{
    /// <summary>Nobody is using the app: install, then reopen it.</summary>
    Idle,

    /// <summary>The app is closing: install, do not reopen it.</summary>
    Closing,

    /// <summary>The person chose "Install now": install, then reopen it.</summary>
    Manual,
}

/// <summary>
/// Silent, automatic updates (docs/DESKTOP_APPS.md section 5, without prompts): check on launch and
/// every 6 hours; when a newer release exists, download it with <c>download-update</c> (the engine
/// verifies its checksum and Ed25519 signature) and install it when the app is idle or closing by
/// running the installer with <c>/S /UPDATE</c>. The only UI is a small, non-blocking notice.
/// </summary>
public sealed partial class UpdateManager : ObservableObject
{
    public static readonly TimeSpan CheckInterval = TimeSpan.FromHours(6);

    private const string SetupInstallKind = "windows-setup";
    private readonly AppServices _services;
    private readonly IUpdateInstaller _installer;
    private readonly Func<string, bool> _fileExists;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public UpdateManager(AppServices services, IUpdateInstaller installer, Func<string, bool>? fileExists = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        _installer = installer ?? throw new ArgumentNullException(nameof(installer));
        _fileExists = fileExists ?? File.Exists;
    }

    /// <summary>
    /// False when <c>GARMIN_MCP_AUTO_UPDATE=0</c>: updates still download and show "Install now", but
    /// never install by themselves when the app is idle or closing.
    /// </summary>
    public bool AutoInstall { get; init; } = true;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsReady), nameof(IsNoticeVisible), nameof(NoticeText), nameof(ShowProgress), nameof(CanInstallNow), nameof(PendingVersion))]
    [NotifyCanExecuteChangedFor(nameof(InstallNowCommand))]
    public partial UpdateStage Stage { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Notes), nameof(HasNotes), nameof(PendingVersion), nameof(NoticeText))]
    public partial UpdateCheck? LastCheck { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsReady), nameof(PendingVersion), nameof(NoticeText), nameof(CanInstallNow))]
    [NotifyCanExecuteChangedFor(nameof(InstallNowCommand))]
    public partial DownloadedUpdate? Downloaded { get; set; }

    [ObservableProperty]
    public partial bool IsNotesExpanded { get; set; }

    /// <summary>The last problem (offline, download rejected…), for the About section. Never shown as a prompt.</summary>
    public string? LastError { get; private set; }

    public bool IsReady => Stage == UpdateStage.Ready && Downloaded is not null;

    public string? PendingVersion => Downloaded?.Version is { Length: > 0 } version ? version : LastCheck?.LatestVersion;

    public bool IsNoticeVisible => Stage is UpdateStage.Downloading or UpdateStage.Installing || IsReady;

    public bool ShowProgress => Stage is UpdateStage.Downloading or UpdateStage.Installing;

    public bool CanInstallNow => IsReady;

    /// <summary>The small notice in the main window.</summary>
    public string NoticeText => Stage switch
    {
        UpdateStage.Downloading => $"Downloading Garmin Connect MCP {PendingVersion}…",
        UpdateStage.Ready when Downloaded is not null => AutoInstall
            ? $"Version {PendingVersion} is ready. It installs automatically when Garmin Connect MCP is idle or closed."
            : $"Version {PendingVersion} is ready to install.",
        UpdateStage.Installing => $"Installing version {PendingVersion}… Garmin Connect MCP will reopen in a moment.",
        _ => "",
    };

    /// <summary>Release notes of the pending update ("What's new").</summary>
    public string? Notes => string.IsNullOrWhiteSpace(LastCheck?.Notes) ? null : LastCheck!.Notes!.Trim();

    public bool HasNotes => Notes is not null;

    /// <summary>Raised after the installer started. For <see cref="UpdateInstallTrigger.Idle"/> and
    /// <see cref="UpdateInstallTrigger.Manual"/> the app must exit now so the installer can replace it.</summary>
    public event EventHandler<UpdateInstallTrigger>? InstallerStarted;

    /// <summary>True when this copy was installed by the setup program and the release has a setup asset for it.</summary>
    public static bool CanSelfUpdate(UpdateCheck check)
    {
        ArgumentNullException.ThrowIfNull(check);
        return string.Equals(check.InstallKind, SetupInstallKind, StringComparison.OrdinalIgnoreCase) && check.Asset is not null;
    }

    /// <summary>
    /// Runs <c>check-update</c> and, when a newer release can be installed, downloads it right away.
    /// Never throws for engine problems (they are logged); returns null when the check itself failed.
    /// </summary>
    public async Task<UpdateCheck?> CheckAsync(bool force, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            if (Stage == UpdateStage.Installing) return LastCheck;
            var wasReady = IsReady;
            if (!wasReady) Stage = UpdateStage.Checking;
            UpdateCheck check;
            try
            {
                check = await _services.Engine.CheckForUpdateAsync(force, cancellationToken);
            }
            catch (EngineException exception)
            {
                LastError = exception.Message;
                _services.Log.Warn($"update check failed: {exception.Code}");
                Stage = wasReady ? UpdateStage.Ready : UpdateStage.None;
                return null;
            }

            LastCheck = check;
            LastError = string.IsNullOrWhiteSpace(check.Error) ? null : check.Error.Trim();
            if (!check.Available || string.IsNullOrWhiteSpace(check.LatestVersion))
            {
                Stage = wasReady ? UpdateStage.Ready : UpdateStage.None;
                return check;
            }

            if (wasReady && Downloaded is { } ready && string.Equals(ready.Version, check.LatestVersion, StringComparison.Ordinal) && _fileExists(ready.Path))
            {
                Stage = UpdateStage.Ready;
                return check;
            }

            if (!CanSelfUpdate(check))
            {
                _services.Log.Info($"update {check.LatestVersion} available, but this copy ({check.InstallKind}) cannot install it itself");
                Stage = UpdateStage.None;
                return check;
            }

            await DownloadAsync(check, cancellationToken);
            return check;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task DownloadAsync(UpdateCheck check, CancellationToken cancellationToken)
    {
        Downloaded = null;
        Stage = UpdateStage.Downloading;
        _services.Log.Info($"downloading update {check.LatestVersion}");
        try
        {
            var downloaded = await _services.Engine.DownloadUpdateAsync(cancellationToken);
            if (!downloaded.Verified || !InstallerCommand.IsInstallerPath(downloaded.Path) || !_fileExists(downloaded.Path))
            {
                LastError = "The downloaded update could not be verified, so it will not be installed.";
                _services.Log.Warn("downloaded update rejected (not verified or not an installer)");
                Stage = UpdateStage.Failed;
                return;
            }

            Downloaded = downloaded;
            Stage = UpdateStage.Ready;
            _services.Log.Info($"update {downloaded.Version} downloaded and verified");
        }
        catch (EngineException exception)
        {
            LastError = exception.Message;
            _services.Log.Warn($"update download failed: {exception.Code}");
            Stage = UpdateStage.Failed;
        }
    }

    /// <summary>True when the pending update should be installed now (see <see cref="IdlePolicy"/>).</summary>
    public bool ShouldInstallWhenIdle(IdleSnapshot snapshot) => AutoInstall && IsReady && IdlePolicy.IsIdle(snapshot);

    /// <summary>
    /// Starts the installer for the pending update. Returns false (nothing changes for the person
    /// using the app) when no verified update is waiting or the installer could not be started.
    /// </summary>
    public bool TryInstall(UpdateInstallTrigger trigger)
    {
        if (!IsReady || Downloaded is not { } update) return false;
        if (!AutoInstall && trigger != UpdateInstallTrigger.Manual) return false;
        if (!_fileExists(update.Path))
        {
            _services.Log.Warn("the downloaded installer disappeared; downloading again on the next check");
            Downloaded = null;
            Stage = UpdateStage.None;
            return false;
        }

        var relaunch = trigger == UpdateInstallTrigger.Closing ? InstallerRelaunch.Never : InstallerRelaunch.Always;
        bool started;
        try
        {
            started = _installer.Start(update.Path, relaunch);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            _services.Log.Error("starting the installer failed", exception);
            started = false;
        }

        if (!started)
        {
            LastError = "Couldn't start the installer. Garmin Connect MCP will try again later.";
            Stage = UpdateStage.Failed;
            return false;
        }

        _services.Log.Info($"installing update {update.Version} ({trigger})");
        Stage = UpdateStage.Installing;
        InstallerStarted?.Invoke(this, trigger);
        return true;
    }

    [RelayCommand(CanExecute = nameof(CanInstallNow))]
    private void InstallNow() => TryInstall(UpdateInstallTrigger.Manual);

    [RelayCommand]
    private void ToggleNotes() => IsNotesExpanded = !IsNotesExpanded;

    /// <summary>
    /// Checks now (reusing the engine's result if it checked in the last 6 hours) and then every
    /// <see cref="CheckInterval"/> until cancelled.
    /// </summary>
    public async Task RunPeriodicChecksAsync(CancellationToken cancellationToken)
    {
        try
        {
            await CheckAsync(force: false, cancellationToken);
            using var timer = new PeriodicTimer(CheckInterval, _services.Time);
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                await CheckAsync(force: true, cancellationToken);
            }
        }
        catch (OperationCanceledException)
        {
            // The app is closing.
        }
        catch (Exception exception)
        {
            _services.Log.Error("periodic update checks stopped", exception);
        }
    }
}
