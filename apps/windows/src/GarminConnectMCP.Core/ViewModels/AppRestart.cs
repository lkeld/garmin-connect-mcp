using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.ViewModels;

public enum QuitOutcome
{
    /// <summary>The app was not running.</summary>
    NotRunning,

    /// <summary>The user agreed and the app has quit.</summary>
    Quit,

    /// <summary>The user said no; nothing was changed.</summary>
    Cancelled,

    /// <summary>The app could not be stopped.</summary>
    Failed,
}

public enum RestartOutcome
{
    Restarted,
    Cancelled,
    Failed,
}

/// <summary>
/// Quitting and reopening an AI app (Claude Desktop). Always asks before quitting a running app,
/// closes it gracefully first and only ends it forcefully after asking again.
/// </summary>
public static class AppRestart
{
    /// <summary>Asks (with <paramref name="question"/>) and quits the app if it is running.</summary>
    public static async Task<QuitOutcome> QuitWithConsentAsync(AppServices services, string clientId, string shortName, string question)
    {
        ArgumentNullException.ThrowIfNull(services);
        if (!services.Platform.IsAppRunning(clientId)) return QuitOutcome.NotRunning;
        var confirmed = await services.Dialogs.ConfirmAsync(ConfirmRestart(shortName, question));
        if (!confirmed) return QuitOutcome.Cancelled;
        if (await services.Platform.QuitAppAsync(clientId, force: false)) return QuitOutcome.Quit;

        var force = await services.Dialogs.ConfirmAsync(new ConfirmRequest(
            $"{shortName} is still running",
            $"{shortName} didn't close. Force it to quit? Anything you haven't sent yet may be lost.",
            "Force Quit",
            "Cancel",
            IsDestructive: true));
        if (!force) return QuitOutcome.Cancelled;
        return await services.Platform.QuitAppAsync(clientId, force: true) ? QuitOutcome.Quit : QuitOutcome.Failed;
    }

    /// <summary>The Restart button: quit (with consent) if running, then open the app again.</summary>
    public static async Task<RestartOutcome> RestartAsync(AppServices services, string clientId, string shortName, string question)
    {
        try
        {
            var quit = await QuitWithConsentAsync(services, clientId, shortName, question);
            if (quit == QuitOutcome.Cancelled) return RestartOutcome.Cancelled;
            if (quit == QuitOutcome.Failed) return RestartOutcome.Failed;
            return services.Platform.LaunchApp(clientId) ? RestartOutcome.Restarted : RestartOutcome.Failed;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            services.Log.Error($"restart {clientId} failed", exception);
            return RestartOutcome.Failed;
        }
    }

    /// <summary>"Restart Claude?" — "Claude needs to restart to load Garmin. Restart Claude now?" [Restart Claude] [Not Now].</summary>
    public static ConfirmRequest ConfirmRestart(string shortName, string question) =>
        new($"Restart {shortName}?", question, $"Restart {shortName}", "Not Now");

    public static string LoadGarminQuestion(string shortName) =>
        $"{shortName} needs to restart to load Garmin. Restart {shortName} now?";

    public static string NewVersionQuestion(string shortName) =>
        $"{shortName} needs to restart to use the new version of Garmin Connect MCP. Restart {shortName} now?";

    public static string FailureMessage(string shortName) =>
        $"Couldn't restart {shortName}. Quit it completely (also from the system tray) and open it again.";
}
