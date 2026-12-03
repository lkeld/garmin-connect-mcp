namespace GarminConnectMCP.Core.Updates;

/// <summary>What the app looks like right now, sampled by the window every few seconds.</summary>
/// <param name="SinceLastInputInApp">Time since the last keyboard or mouse input in this app.</param>
/// <param name="SinceLastInputSystemWide">Time since the last input anywhere on this computer.</param>
/// <param name="IsMinimized">The main window is minimized.</param>
/// <param name="IsBusy">Something is running (sign-in, test, connecting an app…).</param>
/// <param name="HasOpenDialog">A dialog or the sign-in window is open.</param>
/// <param name="IsOnboarding">The first-run wizard is showing.</param>
public sealed record IdleSnapshot(
    TimeSpan SinceLastInputInApp,
    TimeSpan SinceLastInputSystemWide,
    bool IsMinimized,
    bool IsBusy,
    bool HasOpenDialog,
    bool IsOnboarding);

/// <summary>
/// When a downloaded update may restart the app without bothering anyone: nothing is in progress and
/// either nobody is using the computer, or the app has been parked minimized in the taskbar.
/// </summary>
public static class IdlePolicy
{
    /// <summary>No input anywhere for this long: the person has stepped away.</summary>
    public static readonly TimeSpan AwayThreshold = TimeSpan.FromMinutes(3);

    /// <summary>Minimized and untouched for this long: restarting it in the taskbar goes unnoticed.</summary>
    public static readonly TimeSpan MinimizedThreshold = TimeSpan.FromMinutes(1);

    public static bool IsIdle(IdleSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        if (snapshot.IsBusy || snapshot.HasOpenDialog || snapshot.IsOnboarding) return false;
        if (snapshot.SinceLastInputSystemWide >= AwayThreshold) return true;
        return snapshot.IsMinimized && snapshot.SinceLastInputInApp >= MinimizedThreshold;
    }
}
