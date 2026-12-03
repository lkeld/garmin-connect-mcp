using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Updates;

namespace GarminConnectMCP.Core.Services;

/// <summary>Operating-system features the view-models need, implemented by the WPF app.</summary>
public interface IPlatformServices
{
    void CopyText(string text);

    void OpenUrl(string url);

    void OpenFolder(string path);

    /// <summary>True when this app can quit and reopen the AI app (Claude Desktop: <c>Claude.exe</c>).</summary>
    bool CanRestartApp(string clientId);

    /// <summary>True when the AI app is running now.</summary>
    bool IsAppRunning(string clientId);

    /// <summary>
    /// Quits the AI app. <paramref name="force"/> false asks it to close (like clicking its close button)
    /// and waits; true ends it immediately — only after the user agreed. Returns true once it is no
    /// longer running.
    /// </summary>
    Task<bool> QuitAppAsync(string clientId, bool force, CancellationToken cancellationToken = default);

    /// <summary>Opens the AI app. Returns false when it could not be found.</summary>
    bool LaunchApp(string clientId);

    /// <summary>Forgets the sign-in web view's cookies ("trust this browser"), used by Sign Out.</summary>
    Task ClearSignInDataAsync();

    /// <summary>
    /// True when an AI app still runs this app's engine from before the last update (it keeps the old
    /// version until the AI app restarts). Blocking: call it off the UI thread.
    /// </summary>
    bool IsPreviousEngineRunning();
}

/// <summary>Starts a verified update installer (<c>…-setup.exe /S /UPDATE</c>), detached from this process.</summary>
public interface IUpdateInstaller
{
    /// <summary>Returns false when the installer could not be started (the update stays pending).</summary>
    bool Start(string installerPath, InstallerRelaunch relaunch);
}

public sealed record ConfirmRequest(string Title, string Message, string ConfirmText, string CancelText = "Cancel", bool IsDestructive = false);

public interface IDialogService
{
    Task<bool> ConfirmAsync(ConfirmRequest request);

    Task ShowMessageAsync(string title, string message, string buttonText = "OK");
}

/// <summary>Hosts Garmin's sign-in page (docs/DESKTOP_APPS.md section 3).</summary>
public interface ISignInWindow
{
    Task<SignInWindowResult> ShowAsync(SsoConfig config, CancellationToken cancellationToken = default);
}

public enum SignInWindowOutcome
{
    Authenticated,
    Cancelled,
    Failed,
}

public sealed record SignInWindowResult(SignInWindowOutcome Outcome, string? Ticket = null, string? ServiceUrl = null, string? Message = null)
{
    public static SignInWindowResult Cancelled() => new(SignInWindowOutcome.Cancelled);

    public static SignInWindowResult Failed(string message) => new(SignInWindowOutcome.Failed, Message: message);

    public static SignInWindowResult Authenticated(string ticket, string? serviceUrl) =>
        new(SignInWindowOutcome.Authenticated, ticket, serviceUrl);
}

/// <summary>Everything the view-models depend on.</summary>
public sealed class AppServices
{
    public required EngineApi Engine { get; init; }

    public required IPlatformServices Platform { get; init; }

    public required IDialogService Dialogs { get; init; }

    public required ISignInWindow SignInWindow { get; init; }

    public IAppLog Log { get; init; } = NullLog.Instance;

    /// <summary>The keep-alive scheduled task, when this platform has one.</summary>
    public BackgroundAgent? Agent { get; init; }

    /// <summary>Version shown in the About section (matches package.json and the engine).</summary>
    public string AppVersion { get; init; } = "0.0.0";

    /// <summary>Pause before the wizard moves on after a successful sign-in.</summary>
    public TimeSpan AutoAdvanceDelay { get; init; } = TimeSpan.FromSeconds(1.2);

    /// <summary>How long "Copied" confirmations stay visible.</summary>
    public TimeSpan FeedbackDuration { get; init; } = TimeSpan.FromSeconds(2);

    public TimeProvider Time { get; init; } = TimeProvider.System;
}

/// <summary>
/// Names shared with the installer (packaging/windows/installer.nsi). The app holds
/// <see cref="UiMutexName"/> while its window is open, so the installer knows whether to reopen it
/// after an update; the installer holds <see cref="SetupMutexName"/> while it runs.
/// </summary>
public static class AppIdentity
{
    public const string UiMutexName = @"Local\GarminConnectMCP.App";

    public const string SetupMutexName = @"Local\GarminConnectMCP.Setup";

    public const string BackgroundUpdateMutexName = @"Local\GarminConnectMCP.BackgroundUpdate";

    /// <summary>Signalled by a second launch so the running window comes to the front.</summary>
    public const string ActivateEventName = @"Local\GarminConnectMCP.Activate";

    /// <summary>Install folder below %LOCALAPPDATA%\Programs (no spaces: some AI apps launch servers unquoted).</summary>
    public const string InstallFolderName = "GarminConnectMCP";

    /// <summary>Per-user app data below %LOCALAPPDATA% (sign-in web view profile, logs, app state).</summary>
    public const string LocalDataFolderName = "Garmin Connect MCP";

    public const string AppExecutableName = "Garmin Connect MCP.exe";
}
