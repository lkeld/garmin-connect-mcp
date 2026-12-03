using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using GarminConnectMCP.Core.Engine;

namespace GarminConnectMCP.Core.Samples;

public sealed class SampleClient
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public int Tier { get; set; } = 1;
    public bool Installed { get; set; }
    public bool Configured { get; set; }
    public bool UpToDate { get; set; } = true;
    public string Restart { get; set; } = RestartKinds.Automatic;
    public string? RestartHint { get; set; }
    public string? Error { get; set; }
}

/// <summary>Makes the next <see cref="Times"/> calls of an action fail with this error.</summary>
public sealed class SampleFailure
{
    public string Code { get; set; } = "error";
    public string Message { get; set; } = "Something went wrong.";
    public int Times { get; set; } = 1;
}

/// <summary>Everything the sample engine remembers (JSON-serializable so a fake engine process can persist it).</summary>
public sealed class SampleEngineState
{
    public string Version { get; set; } = "1.0.0";
    public bool Connected { get; set; }
    public bool NeedsReauth { get; set; }
    public string? ReauthReason { get; set; }
    public string FullName { get; set; } = "Jordan Lee";
    public string DisplayName { get; set; } = "jordanlee";
    public string Region { get; set; } = Regions.Global;
    public string Permissions { get; set; } = PermissionLevels.Write;
    public bool OnboardingCompleted { get; set; }
    public string SecretStore { get; set; } = "dpapi";
    public string DataDir { get; set; } = @"C:\Users\Jordan\AppData\Roaming\Garmin Connect MCP";
    public string EngineCommand { get; set; } = @"C:\Users\Jordan\AppData\Local\Programs\GarminConnectMCP\garmin-connect-mcp.exe";
    public List<SampleClient> Clients { get; set; } = DefaultClients();
    public string? LatestVersion { get; set; }
    public string? ReleaseNotes { get; set; }
    public string InstallKind { get; set; } = "windows-setup";
    public string? InstallerPath { get; set; }
    public string? PendingChallenge { get; set; }
    public string MfaCode { get; set; } = "123456";
    public Dictionary<string, SampleFailure> Failures { get; set; } = new(StringComparer.Ordinal);

    /// <summary>Actions received, in order (inputs are deliberately not recorded).</summary>
    public List<string> Calls { get; set; } = new();

    /// <summary>The Windows entries of src/clients/registry.ts (same ids, names, tiers, restart kinds and hints).</summary>
    public static List<SampleClient> DefaultClients() =>
    [
        new() { Id = "claude-desktop", Name = "Claude Desktop", Installed = true, Restart = RestartKinds.Required, RestartHint = "Quit Claude completely (closing the window is not enough) and open it again." },
        new() { Id = "chatgpt-codex", Name = "ChatGPT & Codex", Installed = true, Restart = RestartKinds.Required, RestartHint = "In ChatGPT open Settings \u2192 MCP servers and press Restart (or start a new Codex session). Use Codex or Work mode for local tools." },
        new() { Id = "claude-code", Name = "Claude Code", Restart = RestartKinds.Session, RestartHint = "Start a new Claude Code session to load Garmin." },
        new() { Id = "vscode", Name = "VS Code (GitHub Copilot)", Installed = true, Restart = RestartKinds.Automatic, RestartHint = "Start a new Copilot chat; Garmin starts automatically when needed." },
        new() { Id = "cursor", Name = "Cursor", Installed = true, Restart = RestartKinds.Automatic, RestartHint = "Cursor picks up the change; check Settings \u2192 MCP if Garmin is switched off." },
        new() { Id = "devin-desktop", Name = "Devin Desktop (Windsurf)", Restart = RestartKinds.Refresh, RestartHint = "Open the MCP servers list in Devin Desktop and refresh it." },
        new() { Id = "zed", Name = "Zed", Restart = RestartKinds.Automatic, RestartHint = "Zed reloads its settings automatically." },
        new() { Id = "cline", Name = "Cline", Restart = RestartKinds.Automatic, RestartHint = "Cline reloads its MCP settings automatically." },
        new() { Id = "goose", Name = "Goose", Restart = RestartKinds.Session, RestartHint = "Start a new Goose session to load Garmin." },
        new() { Id = "lm-studio", Name = "LM Studio", Restart = RestartKinds.Automatic, RestartHint = "LM Studio loads the change; enable Garmin under Program \u2192 Integrations if needed." },
        new() { Id = "jan", Name = "Jan", Restart = RestartKinds.Required, RestartHint = "Quit Jan and open it again, then use a model with tool support." },
        new() { Id = "anythingllm", Name = "AnythingLLM", Restart = RestartKinds.Refresh, RestartHint = "In AnythingLLM open Agent Skills and press Refresh, then use agent mode." },
        new() { Id = "kiro", Name = "Kiro", Tier = 2, Restart = RestartKinds.Automatic, RestartHint = "Kiro reloads MCP settings when the file is saved." },
        new() { Id = "kilo", Name = "Kilo Code", Tier = 2, Restart = RestartKinds.Automatic, RestartHint = "Kilo Code reloads its settings on the next request." },
        new() { Id = "opencode", Name = "opencode", Tier = 2, Restart = RestartKinds.Session, RestartHint = "Restart opencode (or run `opencode reload`)." },
        new() { Id = "warp", Name = "Warp", Tier = 2, Restart = RestartKinds.Automatic, RestartHint = "Warp starts Garmin automatically." },
        new() { Id = "junie", Name = "JetBrains Junie", Tier = 2, Restart = RestartKinds.Session, RestartHint = "Start a new Junie session." },
        new() { Id = "gemini-cli", Name = "Gemini CLI", Tier = 2, Installed = true, Restart = RestartKinds.Session, RestartHint = "Restart Gemini CLI in a trusted folder." },
    ];
}

/// <summary>
/// An in-memory engine with realistic behaviour, used for screenshots (sample data) and tests.
/// Mirrors scripts/fake-garmin.mjs: <c>bad@example.com</c> → invalid credentials, <c>captcha@example.com</c>
/// → CAPTCHA, <c>mfa@example.com</c> → verification code <c>123456</c>.
/// </summary>
public sealed partial class SampleEngine : IEngineTransport
{
    /// <summary>Same bridge script the real engine returns for WebView2.</summary>
    public const string BridgeScript = "(function(){if(window.GMNEventHandler)return;window.GMNEventHandler={handleEvent:function(m){try{window.chrome.webview.postMessage(typeof m==='string'?m:JSON.stringify(m));}catch(e){}}};})();";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly TimeSpan _latency;

    public SampleEngine(SampleEngineState? state = null, TimeSpan latency = default)
    {
        State = state ?? new SampleEngineState();
        _latency = latency;
    }

    public SampleEngineState State { get; }

    public async Task<JsonElement> InvokeAsync(string action, JsonObject? input, TimeSpan timeout, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (_latency > TimeSpan.Zero) await Task.Delay(_latency, cancellationToken).ConfigureAwait(false);
        var result = Handle(action, input);
        return result is null ? JsonDocument.Parse("null").RootElement.Clone() : JsonSerializer.SerializeToElement(result, Json);
    }

    /// <summary>Runs one action against <see cref="State"/>. Throws <see cref="EngineException"/> like the engine's error envelope.</summary>
    public JsonNode? Handle(string action, JsonObject? input)
    {
        State.Calls.Add(action);
        if (State.Failures.TryGetValue(action, out var failure) && failure.Times > 0)
        {
            failure.Times--;
            throw new EngineException(failure.Code, failure.Message);
        }

        input ??= new JsonObject();
        return action switch
        {
            "status" => Status(),
            "sso-config" => SsoConfig(Regions.Normalize(Text(input, "region") ?? State.Region)),
            "login-ticket" => LoginTicket(input),
            "login-password" => LoginPassword(input),
            "login-mfa" => LoginMfa(input),
            "logout" => Logout(),
            "settings" => Settings(),
            "set-settings" => SetSettings(input),
            "complete-onboarding" => CompleteOnboarding(),
            "clients" => Node(new { clients = State.Clients.Select(ClientObject).ToList(), engine = EngineObject() }),
            "connect-client" => ChangeClient(input, connect: true),
            "disconnect-client" => ChangeClient(input, connect: false),
            "repair-clients" => Repair(),
            "manual-config" => Node(new { config = new { mcpServers = new { garmin = new { command = State.EngineCommand, args = new[] { "serve" } } } }, engine = EngineObject() }),
            "test" => Test(),
            "diagnostics" => Diagnostics(),
            "check-update" => Node(UpdateCheckObject()),
            "download-update" => DownloadUpdate(),
            _ => throw new EngineException("error", $"Unknown app action \"{action}\"."),
        };
    }

    private JsonNode? Status() => Node(new
    {
        app = "Garmin Connect MCP",
        version = State.Version,
        platform = "win32",
        arch = "x64",
        dataDir = State.DataDir,
        engine = EngineObject(),
        account = new
        {
            connected = State.Connected,
            needsReauth = State.Connected && State.NeedsReauth,
            reauthReason = State.Connected && State.NeedsReauth ? State.ReauthReason ?? "Garmin asked you to sign in again" : null,
            account = State.Connected ? AccountObject() : null,
            tokenExpiresAt = State.Connected ? "2026-12-03T06:38:38.000Z" : null,
            signedInAt = State.Connected ? "2026-12-03T05:38:38.365Z" : null,
            secretStore = State.Connected ? State.SecretStore : null,
            error = (string?)null,
        },
        settings = SettingsObject(),
        overriddenSettings = Array.Empty<string>(),
    });

    private JsonNode? SsoConfig(string region)
    {
        var domain = region == Regions.China ? "garmin.cn" : "garmin.com";
        var service = $"https://mobile.integration.{domain}/gcm/ios";
        return Node(new
        {
            region,
            signInUrl = $"https://sso.{domain}/mobile/sso/en_US/sign-in?clientId=GCM_IOS_DARK&service={Uri.EscapeDataString(service)}",
            serviceUrl = service,
            clientId = "GCM_IOS_DARK",
            messageHandlerName = "GMNEventHandler",
            webView2BridgeScript = BridgeScript,
            events = new[] { "PAGE_LOAD", "COMMUNICATION", "USER_AUTHENTICATED", "USER_EXIT", "SESSION_EXPIRED" },
            ticketQueryParameter = "ticket",
            allowedHosts = new[] { $"sso.{domain}", $"static.{domain}", $"www.{domain}", "www.google.com", "www.gstatic.com", "www.recaptcha.net", "appleid.apple.com", "accounts.google.com" },
        });
    }

    private JsonNode? LoginTicket(JsonObject input)
    {
        var ticket = Text(input, "ticket") ?? "";
        if (!TicketPattern().IsMatch(ticket)) throw new EngineException(EngineErrorCodes.InvalidTicket, "The Garmin sign-in ticket is not in the expected format");
        SignIn(Regions.Normalize(Text(input, "region")));
        return Node(new { account = AccountObject() });
    }

    private JsonNode? LoginPassword(JsonObject input)
    {
        var email = Text(input, "email")?.Trim() ?? "";
        var password = Text(input, "password") ?? "";
        if (email.Length < 3 || password.Length == 0) throw new EngineException(EngineErrorCodes.InvalidInput, "email: Too small: expected string to have >=3 characters");
        switch (email.ToLowerInvariant())
        {
            case "bad@example.com":
                throw new EngineException(EngineErrorCodes.InvalidCredentials, "Garmin did not accept that email and password. Passwords are case-sensitive.");
            case "captcha@example.com":
                throw new EngineException(EngineErrorCodes.CaptchaRequired, "Garmin wants to confirm you are human. Sign in with the Garmin Connect MCP desktop app (it shows Garmin's own sign-in page), or try again later.");
            case "mfa@example.com":
                State.PendingChallenge = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
                State.Region = Regions.Normalize(Text(input, "region"));
                return Node(new { status = "mfa", method = "email", challenge = State.PendingChallenge });
        }

        SignIn(Regions.Normalize(Text(input, "region")));
        return Node(new { status = "success", account = AccountObject() });
    }

    private JsonNode? LoginMfa(JsonObject input)
    {
        var challenge = Text(input, "challenge");
        if (State.PendingChallenge is null || challenge != State.PendingChallenge)
        {
            throw new EngineException(EngineErrorCodes.MfaExpired, "The verification step expired. Start the sign-in again.");
        }

        var code = (Text(input, "code") ?? "").Replace(" ", "", StringComparison.Ordinal);
        if (code != State.MfaCode) throw new EngineException(EngineErrorCodes.InvalidMfa, "Garmin did not accept that verification code. Check it and try again.");
        State.PendingChallenge = null;
        SignIn(State.Region);
        return Node(new { account = AccountObject() });
    }

    private JsonNode? Logout()
    {
        State.Connected = false;
        State.NeedsReauth = false;
        return Node(new { signedOut = true });
    }

    private JsonNode? Settings() => Node(SettingsObject());

    private JsonNode? SetSettings(JsonObject input)
    {
        foreach (var (key, value) in input)
        {
            switch (key)
            {
                case "permissions":
                    var permissions = value?.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;
                    if (permissions is not (PermissionLevels.Read or PermissionLevels.Write or PermissionLevels.Full))
                    {
                        throw new EngineException(EngineErrorCodes.InvalidInput, "permissions: Invalid option: expected one of \"read\"|\"write\"|\"full\"");
                    }

                    State.Permissions = permissions;
                    break;
                case "region":
                    State.Region = Regions.Normalize(value?.ToString());
                    break;
                case "onboardingCompleted":
                    State.OnboardingCompleted = value?.GetValueKind() == JsonValueKind.True;
                    break;
                default:
                    throw new EngineException(EngineErrorCodes.InvalidInput, $"input: Unrecognized key: \"{key}\"");
            }
        }

        return Settings();
    }

    private JsonNode? CompleteOnboarding()
    {
        State.OnboardingCompleted = true;
        return Settings();
    }

    private JsonNode? ChangeClient(JsonObject input, bool connect)
    {
        var id = Text(input, "id") ?? "";
        var client = State.Clients.FirstOrDefault(entry => entry.Id == id)
            ?? throw new EngineException("error", $"Unknown AI app \"{id}\". Known: {string.Join(", ", State.Clients.Select(entry => entry.Id))}");
        if (client.Error is not null) throw new EngineException("error", $"{client.Name}: {client.Error}");
        bool changed;
        if (connect)
        {
            changed = !(client.Configured && client.UpToDate);
            client.Configured = true;
            client.UpToDate = true;
            client.Installed = true;
        }
        else
        {
            changed = client.Configured;
            client.Configured = false;
            client.UpToDate = false;
        }

        return ChangeObject(client, changed);
    }

    private JsonNode? Repair()
    {
        var repaired = new JsonArray();
        foreach (var client in State.Clients.Where(entry => entry.Configured && !entry.UpToDate && entry.Error is null))
        {
            client.UpToDate = true;
            repaired.Add(ChangeObject(client, changed: true));
        }

        return new JsonObject { ["repaired"] = repaired };
    }

    private JsonNode? Test()
    {
        if (!State.Connected) throw new EngineException(EngineErrorCodes.NotConnected, "Garmin Connect MCP is not signed in to Garmin. Open the app and sign in.");
        if (State.NeedsReauth) throw new EngineException(EngineErrorCodes.ReauthRequired, "Your Garmin sign-in has expired. Open Garmin Connect MCP and sign in again.");
        return Node(new
        {
            ok = true,
            latencyMs = 182,
            name = State.FullName,
            timeZone = "Australia/Brisbane",
            today = new { date = "2026-12-03", steps = 8421, restingHeartRate = 52 },
            lastActivity = new { activityId = 9001, name = "Morning Run", type = "running", start = "2026-12-02 06:01:00", distanceKm = 10.01, durationMin = 49.3 },
        });
    }

    private JsonNode? Diagnostics() => Node(new
    {
        version = State.Version,
        platform = "win32 x64",
        runtime = "bun",
        dataDir = State.DataDir,
        engine = EngineObject(),
        connected = State.Connected,
        needsReauth = State.NeedsReauth,
        secretStore = State.Connected ? State.SecretStore : null,
        permissions = State.Permissions,
        clients = State.Clients.Select(client => new { id = client.Id, installed = client.Installed, configured = client.Configured, upToDate = client.UpToDate, error = client.Error }).ToList(),
        recentLog = Array.Empty<string>(),
    });

    private object UpdateCheckObject()
    {
        var available = State.LatestVersion is not null && Compare(State.LatestVersion, State.Version) > 0;
        var setup = State.InstallKind == "windows-setup";
        return new
        {
            currentVersion = State.Version,
            installKind = State.InstallKind,
            howToUpdate = setup ? "Open the Garmin Connect MCP app and choose Install update." : "Run `garmin-connect-mcp update`.",
            checkedAt = "2026-12-03T05:38:39.624Z",
            latestVersion = State.LatestVersion ?? State.Version,
            available,
            notes = State.ReleaseNotes,
            releasedAt = "2026-12-01T00:00:00.000Z",
            asset = available && setup ? new
            {
                key = "windows-x64-setup",
                name = SetupName(State.LatestVersion!),
                url = $"https://github.com/lkeld/garmin-connect-mcp/releases/download/v{State.LatestVersion}/{SetupName(State.LatestVersion!)}",
                size = 98_765_432,
                sha256 = new string('a', 64),
            } : null,
        };
    }

    private JsonNode? DownloadUpdate()
    {
        var available = State.LatestVersion is not null && Compare(State.LatestVersion, State.Version) > 0;
        if (!available) throw new EngineException("error", "No update is available");
        if (State.InstallKind != "windows-setup")
        {
            throw new EngineException("error", $"This copy was installed as \"{State.InstallKind}\". Run `garmin-connect-mcp update`.");
        }

        var path = State.InstallerPath ?? $@"{State.DataDir}\updates\{SetupName(State.LatestVersion!)}";
        return Node(new { path, version = State.LatestVersion, asset = "windows-x64-setup", verified = true });
    }

    private void SignIn(string region)
    {
        State.Connected = true;
        State.NeedsReauth = false;
        State.ReauthReason = null;
        State.Region = region;
    }

    private object AccountObject() => new
    {
        displayName = State.DisplayName,
        fullName = State.FullName,
        profileImageUrl = (string?)null,
        region = State.Region,
        subject = "profile:42",
    };

    private object SettingsObject() => new
    {
        version = 1,
        permissions = State.Permissions,
        region = State.Region,
        secretStore = State.Connected ? State.SecretStore : null,
        maxResponseChars = 40000,
        rawApi = false,
        downloadsDir = (string?)null,
        onboardingCompleted = State.OnboardingCompleted,
    };

    private object EngineObject() => new { command = State.EngineCommand, args = new[] { "serve" } };

    private static object ClientObject(SampleClient client) => new
    {
        id = client.Id,
        name = client.Name,
        tier = client.Tier,
        installed = client.Installed,
        configPath = $@"C:\Users\Jordan\AppData\Roaming\{client.Name}\config.json",
        restart = client.Restart,
        restartHint = client.RestartHint ?? $"Restart {client.Name} to load Garmin.",
        configured = client.Configured,
        upToDate = client.Configured && client.UpToDate,
        serverName = client.Configured ? "garmin" : null,
        error = client.Error,
    };

    private static JsonNode? ChangeObject(SampleClient client, bool changed)
    {
        var node = Node(ClientObject(client))!.AsObject();
        node["changed"] = changed;
        node["backupPath"] = null;
        node["method"] = "file";
        return node;
    }

    private static string SetupName(string version) => $"Garmin-Connect-MCP-{version}-windows-x64-setup.exe";

    private static int Compare(string left, string right)
    {
        static Version Parse(string value) => Version.TryParse(value.Split('-', 2)[0], out var parsed) ? parsed : new Version(0, 0, 0);
        return Parse(left).CompareTo(Parse(right));
    }

    private static string? Text(JsonObject input, string name) =>
        input.TryGetPropertyValue(name, out var value) && value?.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;

    private static JsonNode? Node(object value) => JsonSerializer.SerializeToNode(value, Json);

    [GeneratedRegex(@"^ST-[A-Za-z0-9._-]{4,512}$")]
    private static partial Regex TicketPattern();
}
