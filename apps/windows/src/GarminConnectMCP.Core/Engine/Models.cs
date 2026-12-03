using System.Text.Json;

namespace GarminConnectMCP.Core.Engine;

// Shapes of the engine's `app <action>` results (src/app/protocol.ts). Every property has a safe
// default so that a newer or older engine with extra/missing fields still deserializes.

public sealed record EngineStatus
{
    public string? App { get; init; }
    public string Version { get; init; } = "";
    public string? Platform { get; init; }
    public string? Arch { get; init; }
    public string DataDir { get; init; } = "";
    public EngineCommand? Engine { get; init; }
    public AccountStatus Account { get; init; } = new();
    public EngineSettings Settings { get; init; } = new();
    public IReadOnlyList<string> OverriddenSettings { get; init; } = Array.Empty<string>();
}

public sealed record EngineCommand
{
    public string Command { get; init; } = "";
    public IReadOnlyList<string> Args { get; init; } = Array.Empty<string>();
}

public sealed record AccountStatus
{
    public bool Connected { get; init; }
    public bool NeedsReauth { get; init; }
    public string? ReauthReason { get; init; }
    public AccountInfo? Account { get; init; }
    public string? TokenExpiresAt { get; init; }
    public string? SignedInAt { get; init; }
    public string? SecretStore { get; init; }
    public string? Error { get; init; }
}

public sealed record AccountInfo
{
    public string? DisplayName { get; init; }
    public string? FullName { get; init; }
    public string? ProfileImageUrl { get; init; }
    public string Region { get; init; } = Regions.Global;
    public string? Subject { get; init; }

    /// <summary>The best name to show: full name, then display name.</summary>
    public string BestName => !string.IsNullOrWhiteSpace(FullName) ? FullName.Trim()
        : !string.IsNullOrWhiteSpace(DisplayName) ? DisplayName.Trim()
        : "your Garmin account";
}

public sealed record EngineSettings
{
    public string Permissions { get; init; } = PermissionLevels.Write;
    public string Region { get; init; } = Regions.Global;
    public string? SecretStore { get; init; }
    public int MaxResponseChars { get; init; }
    public bool RawApi { get; init; }
    public string? DownloadsDir { get; init; }
    public bool OnboardingCompleted { get; init; }
}

public sealed record SsoConfig
{
    public string Region { get; init; } = Regions.Global;
    public string SignInUrl { get; init; } = "";
    public string ServiceUrl { get; init; } = "";
    public string? ClientId { get; init; }
    public string MessageHandlerName { get; init; } = "GMNEventHandler";
    public string WebView2BridgeScript { get; init; } = "";
    public IReadOnlyList<string> Events { get; init; } = Array.Empty<string>();
    public string TicketQueryParameter { get; init; } = "ticket";
    public IReadOnlyList<string> AllowedHosts { get; init; } = Array.Empty<string>();
}

public sealed record PasswordLoginResult
{
    /// <summary><c>success</c> or <c>mfa</c>.</summary>
    public string Status { get; init; } = "";
    public AccountInfo? Account { get; init; }
    public string? Method { get; init; }
    public string? Challenge { get; init; }

    public bool NeedsMfa => string.Equals(Status, "mfa", StringComparison.OrdinalIgnoreCase);
}

public sealed record ClientInfo
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    /// <summary>1 = main list, 2 = developer tools (shown only when installed, below tier 1).</summary>
    public int Tier { get; init; } = 1;
    public bool Installed { get; init; }
    public bool Configured { get; init; }
    public bool UpToDate { get; init; }
    public string? ServerName { get; init; }
    public string? ConfigPath { get; init; }
    /// <summary><c>required</c>, <c>automatic</c>, <c>session</c> or <c>refresh</c>.</summary>
    public string Restart { get; init; } = RestartKinds.Automatic;
    public string? RestartHint { get; init; }
    public string? Error { get; init; }
}

/// <summary>Result of <c>connect-client</c> / <c>disconnect-client</c>: the new status plus what changed.</summary>
public sealed record ClientChange
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public int Tier { get; init; } = 1;
    public bool Installed { get; init; }
    public bool Configured { get; init; }
    public bool UpToDate { get; init; }
    public string? ServerName { get; init; }
    public string? ConfigPath { get; init; }
    public string Restart { get; init; } = RestartKinds.Automatic;
    public string? RestartHint { get; init; }
    public string? Error { get; init; }
    public bool Changed { get; init; }
    public string? BackupPath { get; init; }
    public string? Method { get; init; }

    public ClientInfo ToClientInfo() => new()
    {
        Id = Id, Name = Name, Tier = Tier, Installed = Installed, Configured = Configured, UpToDate = UpToDate, ServerName = ServerName,
        ConfigPath = ConfigPath, Restart = Restart, RestartHint = RestartHint, Error = Error,
    };
}

public sealed record ConnectionTestResult
{
    public bool Ok { get; init; }
    public double LatencyMs { get; init; }
    public string? Name { get; init; }
    public string? TimeZone { get; init; }
    public TodaySummary? Today { get; init; }
    public ActivitySummary? LastActivity { get; init; }
}

public sealed record TodaySummary
{
    public string? Date { get; init; }
    public double? Steps { get; init; }
    public double? RestingHeartRate { get; init; }
}

public sealed record ActivitySummary
{
    public long? ActivityId { get; init; }
    public string? Name { get; init; }
    public string? Type { get; init; }
    public string? Start { get; init; }
    public double? DistanceKm { get; init; }
    public double? DurationMin { get; init; }
}

public sealed record UpdateCheck
{
    public string CurrentVersion { get; init; } = "";
    public string? LatestVersion { get; init; }
    public bool Available { get; init; }
    public string? InstallKind { get; init; }
    public string? Notes { get; init; }
    public string? ReleasedAt { get; init; }
    public UpdateAsset? Asset { get; init; }
    public string? HowToUpdate { get; init; }
    public string? CheckedAt { get; init; }
    public string? Error { get; init; }
}

public sealed record UpdateAsset
{
    public string Key { get; init; } = "";
    public string Name { get; init; } = "";
    public string Url { get; init; } = "";
    public long Size { get; init; }
    public string? Sha256 { get; init; }
}

public sealed record DownloadedUpdate
{
    public string Path { get; init; } = "";
    public string Version { get; init; } = "";
    public string? Asset { get; init; }
    public bool Verified { get; init; }
}

public static class Regions
{
    public const string Global = "global";
    public const string China = "china";

    public static string Normalize(string? region) =>
        string.Equals(region?.Trim(), China, StringComparison.OrdinalIgnoreCase) ? China : Global;

    /// <summary>"International" or "China" as shown in the UI.</summary>
    public static string DisplayName(string? region) => Normalize(region) == China ? "China" : "International";
}

public static class PermissionLevels
{
    public const string Read = "read";
    public const string Write = "write";
    public const string Full = "full";

    public static string Normalize(string? value) => value?.Trim().ToLowerInvariant() switch
    {
        Read => Read,
        Full => Full,
        _ => Write,
    };
}

public static class RestartKinds
{
    /// <summary>The app must be restarted (Claude Desktop): the app offers a Restart button.</summary>
    public const string Required = "required";
    public const string Automatic = "automatic";
    /// <summary>Start a new session (CLI tools).</summary>
    public const string Session = "session";
    /// <summary>Refresh the app's MCP settings (for example ChatGPT: Settings → MCP servers → Restart).</summary>
    public const string Refresh = "refresh";
}

/// <summary>Ids from src/clients/registry.ts that the app treats specially.</summary>
public static class ClientIds
{
    public const string ClaudeDesktop = "claude-desktop";
}

internal static class EngineJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.AllowReadingFromString,
        ReadCommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
    };

    public static readonly JsonSerializerOptions Pretty = new() { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
}
