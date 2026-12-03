using System.Text.Json;
using System.Text.Json.Nodes;

namespace GarminConnectMCP.Core.Engine;

/// <summary>Typed access to every engine action used by the app (docs/DESKTOP_APPS.md section 2).</summary>
public sealed class EngineApi
{
    /// <summary>Local actions (settings, clients, status) normally finish in well under a second.</summary>
    public static readonly TimeSpan QuickTimeout = TimeSpan.FromSeconds(45);

    /// <summary>Actions that talk to Garmin or GitHub.</summary>
    public static readonly TimeSpan NetworkTimeout = TimeSpan.FromMinutes(2);

    /// <summary>The engine itself allows 15 minutes for a release download.</summary>
    public static readonly TimeSpan DownloadTimeout = TimeSpan.FromMinutes(16);

    private readonly IEngineTransport _transport;

    public EngineApi(IEngineTransport transport)
    {
        _transport = transport ?? throw new ArgumentNullException(nameof(transport));
    }

    public Task<EngineStatus> GetStatusAsync(CancellationToken cancellationToken = default) =>
        InvokeAsync<EngineStatus>("status", null, QuickTimeout, cancellationToken);

    public Task<SsoConfig> GetSsoConfigAsync(string region, CancellationToken cancellationToken = default) =>
        InvokeAsync<SsoConfig>("sso-config", new JsonObject { ["region"] = Regions.Normalize(region) }, QuickTimeout, cancellationToken);

    public async Task<AccountInfo> LoginWithTicketAsync(string ticket, string region, string? serviceUrl, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(ticket);
        var input = new JsonObject { ["ticket"] = ticket.Trim(), ["region"] = Regions.Normalize(region) };
        if (!string.IsNullOrWhiteSpace(serviceUrl)) input["serviceUrl"] = serviceUrl;
        var result = await InvokeAsync<AccountEnvelope>("login-ticket", input, NetworkTimeout, cancellationToken).ConfigureAwait(false);
        return result.Account ?? throw MissingField("account");
    }

    public async Task<PasswordLoginResult> LoginWithPasswordAsync(string email, string password, string region, CancellationToken cancellationToken = default)
    {
        var input = new JsonObject { ["email"] = email.Trim(), ["password"] = password, ["region"] = Regions.Normalize(region) };
        var result = await InvokeAsync<PasswordLoginResult>("login-password", input, NetworkTimeout, cancellationToken).ConfigureAwait(false);
        if (result.NeedsMfa)
        {
            if (string.IsNullOrEmpty(result.Challenge)) throw MissingField("challenge");
        }
        else if (result.Account is null)
        {
            throw MissingField("account");
        }

        return result;
    }

    public async Task<AccountInfo> SubmitMfaAsync(string challenge, string code, CancellationToken cancellationToken = default)
    {
        var input = new JsonObject { ["challenge"] = challenge, ["code"] = code.Trim() };
        var result = await InvokeAsync<AccountEnvelope>("login-mfa", input, NetworkTimeout, cancellationToken).ConfigureAwait(false);
        return result.Account ?? throw MissingField("account");
    }

    public Task LogoutAsync(CancellationToken cancellationToken = default) =>
        _transport.InvokeAsync("logout", null, QuickTimeout, cancellationToken);

    public Task<EngineSettings> GetSettingsAsync(CancellationToken cancellationToken = default) =>
        InvokeAsync<EngineSettings>("settings", null, QuickTimeout, cancellationToken);

    public Task<EngineSettings> SetPermissionsAsync(string permissions, CancellationToken cancellationToken = default) =>
        InvokeAsync<EngineSettings>("set-settings", new JsonObject { ["permissions"] = PermissionLevels.Normalize(permissions) }, QuickTimeout, cancellationToken);

    public Task<EngineSettings> CompleteOnboardingAsync(CancellationToken cancellationToken = default) =>
        InvokeAsync<EngineSettings>("complete-onboarding", null, QuickTimeout, cancellationToken);

    public async Task<IReadOnlyList<ClientInfo>> GetClientsAsync(CancellationToken cancellationToken = default)
    {
        var result = await InvokeAsync<ClientsEnvelope>("clients", null, QuickTimeout, cancellationToken).ConfigureAwait(false);
        return result.Clients ?? Array.Empty<ClientInfo>();
    }

    public Task<ClientChange> ConnectClientAsync(string id, CancellationToken cancellationToken = default) =>
        InvokeAsync<ClientChange>("connect-client", new JsonObject { ["id"] = id }, NetworkTimeout, cancellationToken);

    public Task<ClientChange> DisconnectClientAsync(string id, CancellationToken cancellationToken = default) =>
        InvokeAsync<ClientChange>("disconnect-client", new JsonObject { ["id"] = id }, NetworkTimeout, cancellationToken);

    public async Task<IReadOnlyList<ClientChange>> RepairClientsAsync(CancellationToken cancellationToken = default)
    {
        var result = await InvokeAsync<RepairEnvelope>("repair-clients", null, NetworkTimeout, cancellationToken).ConfigureAwait(false);
        return result.Repaired ?? Array.Empty<ClientChange>();
    }

    /// <summary>The <c>{"mcpServers":{"garmin":…}}</c> snippet for other apps, pretty-printed.</summary>
    public async Task<string> GetManualConfigJsonAsync(CancellationToken cancellationToken = default)
    {
        var result = await _transport.InvokeAsync("manual-config", null, QuickTimeout, cancellationToken).ConfigureAwait(false);
        if (result.ValueKind != JsonValueKind.Object || !result.TryGetProperty("config", out var config) || config.ValueKind != JsonValueKind.Object)
        {
            throw MissingField("config");
        }

        return JsonSerializer.Serialize(config, EngineJson.Pretty);
    }

    public Task<ConnectionTestResult> TestConnectionAsync(CancellationToken cancellationToken = default) =>
        InvokeAsync<ConnectionTestResult>("test", null, NetworkTimeout, cancellationToken);

    /// <summary>Support information (no secrets), pretty-printed for the clipboard.</summary>
    public async Task<string> GetDiagnosticsJsonAsync(CancellationToken cancellationToken = default)
    {
        var result = await _transport.InvokeAsync("diagnostics", null, QuickTimeout, cancellationToken).ConfigureAwait(false);
        return JsonSerializer.Serialize(result, EngineJson.Pretty);
    }

    public Task<UpdateCheck> CheckForUpdateAsync(bool force, CancellationToken cancellationToken = default) =>
        InvokeAsync<UpdateCheck>("check-update", new JsonObject { ["force"] = force }, NetworkTimeout, cancellationToken);

    public Task<DownloadedUpdate> DownloadUpdateAsync(CancellationToken cancellationToken = default) =>
        InvokeAsync<DownloadedUpdate>("download-update", null, DownloadTimeout, cancellationToken);

    private async Task<T> InvokeAsync<T>(string action, JsonObject? input, TimeSpan timeout, CancellationToken cancellationToken)
        where T : class
    {
        var element = await _transport.InvokeAsync(action, input, timeout, cancellationToken).ConfigureAwait(false);
        if (element.ValueKind != JsonValueKind.Object) throw MissingField("result");
        try
        {
            return element.Deserialize<T>(EngineJson.Options) ?? throw MissingField("result");
        }
        catch (JsonException exception)
        {
            throw new EngineException(EngineErrorCodes.InvalidResponse,
                "Garmin Connect MCP gave an unexpected answer. Try again; if it keeps happening, reinstall the app.",
                $"{action}: {exception.Message}", exception);
        }
    }

    private static EngineException MissingField(string field) =>
        new(EngineErrorCodes.InvalidResponse, "Garmin Connect MCP gave an unexpected answer. Try again; if it keeps happening, reinstall the app.",
            $"missing \"{field}\"");

    private sealed record AccountEnvelope
    {
        public AccountInfo? Account { get; init; }
    }

    private sealed record ClientsEnvelope
    {
        public IReadOnlyList<ClientInfo>? Clients { get; init; }
    }

    private sealed record RepairEnvelope
    {
        public IReadOnlyList<ClientChange>? Repaired { get; init; }
    }
}
