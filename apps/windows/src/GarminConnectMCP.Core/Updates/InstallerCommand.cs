namespace GarminConnectMCP.Core.Updates;

/// <summary>Whether the installer reopens the app after a silent update.</summary>
public enum InstallerRelaunch
{
    /// <summary>The installer decides: it reopens the app only if the app's window was open.</summary>
    Auto,

    /// <summary>Reopen the app (it is installing while the app is idle and has just exited).</summary>
    Always,

    /// <summary>Do not reopen it (the user closed the app).</summary>
    Never,
}

/// <summary>Command line of the per-user NSIS installer in update mode (packaging/windows/installer.nsi).</summary>
public static class InstallerCommand
{
    public const string SilentFlag = "/S";
    public const string UpdateFlag = "/UPDATE";
    public const string RelaunchFlag = "/RELAUNCH";
    public const string NoRelaunchFlag = "/NORELAUNCH";

    public static string Arguments(InstallerRelaunch relaunch) => relaunch switch
    {
        InstallerRelaunch.Always => $"{SilentFlag} {UpdateFlag} {RelaunchFlag}",
        InstallerRelaunch.Never => $"{SilentFlag} {UpdateFlag} {NoRelaunchFlag}",
        _ => $"{SilentFlag} {UpdateFlag}",
    };

    /// <summary>The engine downloads <c>Garmin-Connect-MCP-&lt;version&gt;-windows-&lt;arch&gt;-setup.exe</c>.</summary>
    public static bool IsInstallerPath(string? path) =>
        !string.IsNullOrWhiteSpace(path) && path.Trim().EndsWith(".exe", StringComparison.OrdinalIgnoreCase);
}
