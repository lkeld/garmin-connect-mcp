using System.Text.RegularExpressions;

namespace GarminConnectMCP.Core.Services;

/// <summary>A way to start an app: an executable (or <c>explorer.exe</c>) plus arguments.</summary>
public sealed record LaunchTarget(string FileName, string? Arguments = null);

/// <summary>
/// Finding and reopening Claude Desktop on Windows. Its process is <c>Claude.exe</c>, but so is the
/// Claude Code CLI (<c>%USERPROFILE%\.local\bin\claude.exe</c>), which must never be closed by us.
/// Pure string logic (Windows paths) so it is testable anywhere.
/// </summary>
public static partial class ClaudeDesktop
{
    /// <summary>Process name without ".exe" (Windows matches it case-insensitively).</summary>
    public const string ProcessName = "Claude";

    /// <summary>Package family of the Microsoft Store (MSIX) build.</summary>
    public const string StorePackageFamily = "Claude_pzs8sxrjxfjjc";

    private static readonly string[] CliMarkers = [@"\.local\bin\", @"\node_modules\", @"\npm\", @"\.claude\", @"\.bun\", @"\scoop\shims\"];
    private static readonly string[] DesktopMarkers = [@"\AnthropicClaude\", @"\Programs\Claude\", @"\WindowsApps\Claude_", @"\WindowsApps\AnthropicPBC"];

    /// <summary>True when a running <c>claude.exe</c> at <paramref name="path"/> is Claude Desktop.</summary>
    public static bool IsDesktopExecutable(string? path, Func<string, bool> fileExists)
    {
        ArgumentNullException.ThrowIfNull(fileExists);
        if (string.IsNullOrWhiteSpace(path)) return false;
        var normalized = path.Trim().Replace('/', '\\');
        if (!normalized.EndsWith(@"\claude.exe", StringComparison.OrdinalIgnoreCase)) return false;
        if (CliMarkers.Any(marker => normalized.Contains(marker, StringComparison.OrdinalIgnoreCase))) return false;
        if (DesktopMarkers.Any(marker => normalized.Contains(marker, StringComparison.OrdinalIgnoreCase))) return true;
        // Any other Electron install of Claude has resources\app.asar next to the executable.
        var directory = normalized[..normalized.LastIndexOf('\\')];
        return fileExists(directory + @"\resources\app.asar");
    }

    /// <summary>
    /// Ways to open Claude Desktop again, best first: the Squirrel launcher (always starts the newest
    /// version), a per-user install, the path it was running from, then the Store app.
    /// </summary>
    public static IReadOnlyList<LaunchTarget> LaunchCandidates(string localAppData, IEnumerable<string> lastRunningPaths, Func<string, bool> fileExists, Func<string, string?>? readFile = null)
    {
        ArgumentNullException.ThrowIfNull(fileExists);
        var candidates = new List<LaunchTarget>();
        var root = localAppData.TrimEnd('\\', '/');
        foreach (var known in new[] { root + @"\AnthropicClaude\claude.exe", root + @"\Programs\Claude\Claude.exe" })
        {
            if (fileExists(known)) candidates.Add(new LaunchTarget(known));
        }

        string? storeAppId = null;
        foreach (var path in lastRunningPaths.Where(path => !string.IsNullOrWhiteSpace(path)).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var normalized = path.Replace('/', '\\');
            var store = StorePackage(normalized);
            if (store is null)
            {
                if (fileExists(normalized) && candidates.All(candidate => !string.Equals(candidate.FileName, normalized, StringComparison.OrdinalIgnoreCase)))
                {
                    candidates.Add(new LaunchTarget(normalized));
                }

                continue;
            }

            // Store apps cannot be started from their install folder; use their AppUserModelID.
            var manifest = readFile?.Invoke(store.Value.Root + @"\AppxManifest.xml");
            storeAppId ??= $"{store.Value.Family}!{ApplicationId(manifest) ?? "Claude"}";
        }

        candidates.Add(new LaunchTarget("explorer.exe", $"shell:AppsFolder\\{storeAppId ?? StorePackageFamily + "!Claude"}"));
        return candidates;
    }

    private static (string Root, string Family)? StorePackage(string path)
    {
        var match = StorePathPattern().Match(path);
        if (!match.Success) return null;
        return (match.Groups["root"].Value, $"{match.Groups["name"].Value}_{match.Groups["publisher"].Value}");
    }

    private static string? ApplicationId(string? manifest)
    {
        if (string.IsNullOrEmpty(manifest)) return null;
        var match = ApplicationIdPattern().Match(manifest);
        return match.Success ? match.Groups["id"].Value : null;
    }

    // ...\WindowsApps\Claude_0.14.1.0_x64__pzs8sxrjxfjjc\app\Claude.exe
    [GeneratedRegex(@"^(?<root>.*\\WindowsApps\\(?<name>[^\\_]+)_[^\\]*__(?<publisher>[a-z0-9]{13}))\\", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex StorePathPattern();

    [GeneratedRegex(@"<Application\b[^>]*\bId=""(?<id>[A-Za-z0-9.]+)""", RegexOptions.CultureInvariant)]
    private static partial Regex ApplicationIdPattern();
}
