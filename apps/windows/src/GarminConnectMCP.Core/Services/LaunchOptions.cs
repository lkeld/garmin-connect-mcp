namespace GarminConnectMCP.Core.Services;

/// <summary>Command-line and environment switches (docs/DESKTOP_APPS.md sections 5 and 7).</summary>
public sealed record LaunchOptions
{
    public const string ScreenshotVariable = "GARMIN_MCP_UI_SCREENSHOT_DIR";
    public const string AutotestVariable = "GARMIN_MCP_UI_AUTOTEST";
    public const string BackgroundUpdateFlag = "--background-update";
    public const string AfterUpdateFlag = "--after-update";
    public const string KeepaliveFlag = "--keepalive";
    public const string RegisterAgentFlag = "--register-background-agent";
    public const string UnregisterAgentFlag = "--unregister-background-agent";

    /// <summary>Set to 0/false/off/no to switch silent updates off (docs/DESKTOP_APPS.md section 5).</summary>
    public const string AutoUpdateVariable = "GARMIN_MCP_AUTO_UPDATE";

    /// <summary><c>--screenshot &lt;dir&gt;</c>: render every screen with sample data into PNGs, then exit.</summary>
    public string? ScreenshotDirectory { get; init; }

    /// <summary><c>GARMIN_MCP_UI_AUTOTEST=signin</c>: sign in through the (fake) Garmin page unattended, then exit.</summary>
    public string? Autotest { get; init; }

    /// <summary>
    /// <c>--background-update</c>: no window; check for an update, download and verify it, start the
    /// installer silently, exit. The engine uses this so copies whose app is never opened stay current.
    /// </summary>
    public bool BackgroundUpdate { get; init; }

    /// <summary><c>--after-update</c>: started by the installer after a silent update (do not steal focus).</summary>
    public bool AfterUpdate { get; init; }

    /// <summary>
    /// <c>--keepalive</c>: run by the per-user scheduled task at logon and hourly; runs
    /// <c>garmin-connect-mcp keepalive</c> without a console window and exits.
    /// </summary>
    public bool Keepalive { get; init; }

    /// <summary><c>--register-background-agent</c>: create the keep-alive task unless the person switched it off.</summary>
    public bool RegisterBackgroundAgent { get; init; }

    /// <summary><c>--unregister-background-agent</c>: remove the keep-alive task (uninstalling, tests).</summary>
    public bool UnregisterBackgroundAgent { get; init; }

    /// <summary>False when <c>GARMIN_MCP_AUTO_UPDATE</c> switches silent updates off.</summary>
    public bool AutoUpdate { get; init; } = true;

    /// <summary>A mode without a window: no single-instance lock, no UI.</summary>
    public bool IsHeadless => BackgroundUpdate || Keepalive || RegisterBackgroundAgent || UnregisterBackgroundAgent;

    public bool IsScreenshotMode => ScreenshotDirectory is not null;

    public bool IsSignInAutotest => string.Equals(Autotest, "signin", StringComparison.OrdinalIgnoreCase);

    public static LaunchOptions Parse(IReadOnlyList<string> args, Func<string, string?>? environment = null)
    {
        ArgumentNullException.ThrowIfNull(args);
        var read = environment ?? Environment.GetEnvironmentVariable;
        string? screenshots = null;
        var backgroundUpdate = false;
        var afterUpdate = false;
        var keepalive = false;
        var register = false;
        var unregister = false;
        for (var index = 0; index < args.Count; index++)
        {
            var argument = args[index];
            if (argument.StartsWith("--screenshot=", StringComparison.OrdinalIgnoreCase))
            {
                screenshots = argument["--screenshot=".Length..];
            }
            else if (string.Equals(argument, "--screenshot", StringComparison.OrdinalIgnoreCase) || string.Equals(argument, "--screenshots", StringComparison.OrdinalIgnoreCase))
            {
                screenshots = index + 1 < args.Count && !args[index + 1].StartsWith("--", StringComparison.Ordinal) ? args[++index] : "screenshots";
            }
            else if (string.Equals(argument, BackgroundUpdateFlag, StringComparison.OrdinalIgnoreCase))
            {
                backgroundUpdate = true;
            }
            else if (string.Equals(argument, AfterUpdateFlag, StringComparison.OrdinalIgnoreCase))
            {
                afterUpdate = true;
            }
            else if (string.Equals(argument, KeepaliveFlag, StringComparison.OrdinalIgnoreCase))
            {
                keepalive = true;
            }
            else if (string.Equals(argument, RegisterAgentFlag, StringComparison.OrdinalIgnoreCase))
            {
                register = true;
            }
            else if (string.Equals(argument, UnregisterAgentFlag, StringComparison.OrdinalIgnoreCase))
            {
                unregister = true;
            }
        }

        screenshots ??= read(ScreenshotVariable);
        var autotest = read(AutotestVariable)?.Trim();
        return new LaunchOptions
        {
            ScreenshotDirectory = string.IsNullOrWhiteSpace(screenshots) ? null : Path.GetFullPath(screenshots.Trim().Trim('"')),
            Autotest = string.IsNullOrEmpty(autotest) ? null : autotest,
            BackgroundUpdate = backgroundUpdate,
            AfterUpdate = afterUpdate,
            Keepalive = keepalive,
            RegisterBackgroundAgent = register,
            UnregisterBackgroundAgent = unregister,
            AutoUpdate = IsEnabled(read(AutoUpdateVariable)),
        };
    }

    /// <summary>Unset or anything but 0/false/off/no means on (same rule as the engine).</summary>
    public static bool IsEnabled(string? value) =>
        value?.Trim().ToLowerInvariant() is not ("0" or "false" or "off" or "no");
}
