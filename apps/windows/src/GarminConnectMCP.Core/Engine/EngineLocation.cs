namespace GarminConnectMCP.Core.Engine;

/// <summary>How to start the engine: an executable plus arguments placed before <c>app &lt;action&gt;</c>.</summary>
public sealed record EngineLocation(string FileName, IReadOnlyList<string> PrefixArguments)
{
    /// <summary>Absolute path to an engine binary, for development and tests (see docs/DESKTOP_APPS.md).</summary>
    public const string OverrideVariable = "GARMIN_MCP_ENGINE";

    public static string ExecutableName => OperatingSystem.IsWindows() ? "garmin-connect-mcp.exe" : "garmin-connect-mcp";

    public EngineLocation(string fileName) : this(fileName, Array.Empty<string>())
    {
    }

    /// <summary>
    /// <c>GARMIN_MCP_ENGINE</c> when set, otherwise the engine installed next to the app executable.
    /// </summary>
    public static EngineLocation Resolve(string appDirectory, Func<string, string?>? environment = null)
    {
        ArgumentNullException.ThrowIfNull(appDirectory);
        var read = environment ?? Environment.GetEnvironmentVariable;
        var configured = read(OverrideVariable)?.Trim().Trim('"');
        if (!string.IsNullOrEmpty(configured)) return new EngineLocation(Path.GetFullPath(configured));
        return new EngineLocation(Path.Combine(appDirectory, ExecutableName));
    }
}
