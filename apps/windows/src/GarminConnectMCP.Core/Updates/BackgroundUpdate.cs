using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.Updates;

public enum BackgroundUpdateOutcome
{
    /// <summary><c>GARMIN_MCP_AUTO_UPDATE=0</c>: silent updates are switched off.</summary>
    Disabled,
    UpToDate,

    /// <summary>A release exists but this copy was not installed by the setup program.</summary>
    NotSupported,

    /// <summary>The app's window is open; it installs updates itself when idle or closed.</summary>
    DeferredToApp,
    InstallerStarted,
    Failed,
}

public sealed record BackgroundUpdateResult(BackgroundUpdateOutcome Outcome, string Message)
{
    /// <summary>Process exit code for <c>--background-update</c>: 0 unless something went wrong.</summary>
    public int ExitCode => Outcome == BackgroundUpdateOutcome.Failed ? 1 : 0;
}

/// <summary>
/// <c>Garmin Connect MCP.exe --background-update</c>: no window. Checks for a newer release, downloads
/// and verifies it (engine <c>download-update</c>), then starts the installer silently and exits. The
/// installer reopens the app only if its window was open.
/// </summary>
public static class BackgroundUpdate
{
    public static async Task<BackgroundUpdateResult> RunAsync(
        EngineApi engine,
        IUpdateInstaller installer,
        Func<bool> isAppOpen,
        IAppLog? log = null,
        Func<string, bool>? fileExists = null,
        CancellationToken cancellationToken = default,
        bool autoUpdate = true)
    {
        if (!autoUpdate)
        {
            log?.Info("background update: switched off (GARMIN_MCP_AUTO_UPDATE)");
            return new BackgroundUpdateResult(BackgroundUpdateOutcome.Disabled, "silent updates are switched off");
        }

        ArgumentNullException.ThrowIfNull(engine);
        ArgumentNullException.ThrowIfNull(installer);
        ArgumentNullException.ThrowIfNull(isAppOpen);
        log ??= NullLog.Instance;
        fileExists ??= File.Exists;

        var result = await RunCoreAsync(engine, installer, isAppOpen, fileExists, cancellationToken).ConfigureAwait(false);
        if (result.Outcome == BackgroundUpdateOutcome.Failed) log.Warn($"background update: {result.Message}");
        else log.Info($"background update: {result.Outcome}: {result.Message}");
        return result;
    }

    private static async Task<BackgroundUpdateResult> RunCoreAsync(EngineApi engine, IUpdateInstaller installer, Func<bool> isAppOpen, Func<string, bool> fileExists, CancellationToken cancellationToken)
    {
        if (isAppOpen()) return Deferred("Garmin Connect MCP is open and installs updates itself.");

        UpdateCheck check;
        try
        {
            check = await engine.CheckForUpdateAsync(force: true, cancellationToken).ConfigureAwait(false);
        }
        catch (EngineException exception)
        {
            return new(BackgroundUpdateOutcome.Failed, $"the update check failed: {exception.Message}");
        }

        if (!string.IsNullOrWhiteSpace(check.Error)) return new(BackgroundUpdateOutcome.Failed, $"the update check failed: {check.Error.Trim()}");
        if (!check.Available || string.IsNullOrWhiteSpace(check.LatestVersion)) return new(BackgroundUpdateOutcome.UpToDate, $"version {check.CurrentVersion} is up to date");
        if (!UpdateManager.CanSelfUpdate(check))
        {
            return new(BackgroundUpdateOutcome.NotSupported, $"version {check.LatestVersion} is available, but this copy was installed as \"{check.InstallKind}\". {check.HowToUpdate}".Trim());
        }

        DownloadedUpdate downloaded;
        try
        {
            downloaded = await engine.DownloadUpdateAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (EngineException exception)
        {
            return new(BackgroundUpdateOutcome.Failed, $"downloading version {check.LatestVersion} failed: {exception.Message}");
        }

        if (!downloaded.Verified || !InstallerCommand.IsInstallerPath(downloaded.Path) || !fileExists(downloaded.Path))
        {
            return new(BackgroundUpdateOutcome.Failed, "the downloaded update could not be verified");
        }

        // The app may have been opened while the download ran; it will install the update itself.
        if (isAppOpen()) return Deferred($"version {downloaded.Version} is downloaded; the open app will install it");

        bool started;
        try
        {
            started = installer.Start(downloaded.Path, InstallerRelaunch.Auto);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            return new(BackgroundUpdateOutcome.Failed, $"the installer could not be started: {exception.Message}");
        }

        return started
            ? new(BackgroundUpdateOutcome.InstallerStarted, $"installing version {downloaded.Version}")
            : new(BackgroundUpdateOutcome.Failed, "the installer could not be started");
    }

    private static BackgroundUpdateResult Deferred(string message) => new(BackgroundUpdateOutcome.DeferredToApp, message);
}
