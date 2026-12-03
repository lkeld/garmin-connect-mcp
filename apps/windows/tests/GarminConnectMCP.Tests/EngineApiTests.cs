using System.Text.Json;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class EngineApiTests
{
    private static EngineApi Api(SampleEngineState? state = null) => new(new SampleEngine(state ?? SampleData.FirstRun()));

    [Fact]
    public async Task Status_maps_account_and_settings()
    {
        var status = await Api(SampleData.SignedIn()).GetStatusAsync();
        Assert.True(status.Account.Connected);
        Assert.False(status.Account.NeedsReauth);
        Assert.Equal("Jordan Lee", status.Account.Account!.FullName);
        Assert.Equal("Jordan Lee", status.Account.Account.BestName);
        Assert.Equal("dpapi", status.Account.SecretStore);
        Assert.True(status.Settings.OnboardingCompleted);
        Assert.Equal(@"C:\Users\Jordan\AppData\Roaming\Garmin Connect MCP", status.DataDir);
        Assert.Equal(["serve"], status.Engine!.Args);
    }

    [Fact]
    public async Task Sso_config_carries_everything_the_sign_in_window_needs()
    {
        var config = await Api().GetSsoConfigAsync(Regions.China);
        Assert.StartsWith("https://sso.garmin.cn/mobile/sso/en_US/sign-in?clientId=GCM_IOS_DARK", config.SignInUrl);
        Assert.Equal("https://mobile.integration.garmin.cn/gcm/ios", config.ServiceUrl);
        Assert.Equal("GMNEventHandler", config.MessageHandlerName);
        Assert.Contains("window.chrome.webview.postMessage", config.WebView2BridgeScript);
        Assert.Equal("ticket", config.TicketQueryParameter);
        Assert.Contains("sso.garmin.cn", config.AllowedHosts);
    }

    [Fact]
    public async Task Password_sign_in_can_ask_for_a_code()
    {
        var api = Api();
        var first = await api.LoginWithPasswordAsync("mfa@example.com", "secret", Regions.Global);
        Assert.True(first.NeedsMfa);
        Assert.Equal("email", first.Method);
        var wrong = await Assert.ThrowsAsync<EngineException>(() => api.SubmitMfaAsync(first.Challenge!, "000000"));
        Assert.Equal(EngineErrorCodes.InvalidMfa, wrong.Code);
        var account = await api.SubmitMfaAsync(first.Challenge!, "123 456");
        Assert.Equal("Jordan Lee", account.FullName);
    }

    [Fact]
    public async Task Clients_include_tier_and_restart_kind()
    {
        var clients = await Api().GetClientsAsync();
        var claude = clients.Single(client => client.Id == ClientIds.ClaudeDesktop);
        Assert.Equal(1, claude.Tier);
        Assert.Equal(RestartKinds.Required, claude.Restart);
        Assert.Equal(2, clients.Single(client => client.Id == "gemini-cli").Tier);
        Assert.Equal(RestartKinds.Required, clients.Single(client => client.Id == "chatgpt-codex").Restart);
        Assert.Equal(RestartKinds.Refresh, clients.Single(client => client.Id == "anythingllm").Restart);
        Assert.Equal(RestartKinds.Session, clients.Single(client => client.Id == "claude-code").Restart);
    }

    [Fact]
    public async Task Connect_and_disconnect_report_what_changed()
    {
        var api = Api();
        var connected = await api.ConnectClientAsync("cursor");
        Assert.True(connected.Changed);
        Assert.True(connected.Configured);
        Assert.True(connected.UpToDate);
        Assert.False((await api.ConnectClientAsync("cursor")).Changed);
        var disconnected = await api.DisconnectClientAsync("cursor");
        Assert.True(disconnected.Changed);
        Assert.False(disconnected.Configured);
    }

    [Fact]
    public async Task Repair_returns_the_repaired_clients()
    {
        var state = SampleData.SignedIn();
        state.Clients.Single(client => client.Id == ClientIds.ClaudeDesktop).UpToDate = false;
        var repaired = await Api(state).RepairClientsAsync();
        Assert.Equal(ClientIds.ClaudeDesktop, Assert.Single(repaired).Id);
    }

    [Fact]
    public async Task Manual_config_is_pretty_printed_json_with_unescaped_paths()
    {
        var json = await Api().GetManualConfigJsonAsync();
        Assert.Contains("\n", json);
        Assert.Contains(@"C:\\Users\\Jordan\\AppData\\Local\\Programs\\GarminConnectMCP\\garmin-connect-mcp.exe", json);
        using var document = JsonDocument.Parse(json);
        Assert.Equal("serve", document.RootElement.GetProperty("mcpServers").GetProperty("garmin").GetProperty("args")[0].GetString());
    }

    [Fact]
    public async Task Connection_test_parses_latency_and_last_activity()
    {
        var result = await Api(SampleData.SignedIn()).TestConnectionAsync();
        Assert.True(result.Ok);
        Assert.Equal(182, result.LatencyMs);
        Assert.Equal("Morning Run", result.LastActivity!.Name);
        Assert.Equal(10.01, result.LastActivity.DistanceKm);
        Assert.Equal(8421, result.Today!.Steps);
    }

    [Fact]
    public async Task Update_check_and_download()
    {
        var state = SampleData.WithUpdate();
        state.InstallerPath = @"C:\Temp\setup.exe";
        var api = Api(state);
        var check = await api.CheckForUpdateAsync(force: true);
        Assert.True(check.Available);
        Assert.Equal("1.1.0", check.LatestVersion);
        Assert.Equal("windows-x64-setup", check.Asset!.Key);
        var downloaded = await api.DownloadUpdateAsync();
        Assert.True(downloaded.Verified);
        Assert.Equal(@"C:\Temp\setup.exe", downloaded.Path);
    }

    [Fact]
    public async Task Diagnostics_are_pretty_printed()
    {
        var json = await Api().GetDiagnosticsJsonAsync();
        using var document = JsonDocument.Parse(json);
        Assert.Equal("1.0.0", document.RootElement.GetProperty("version").GetString());
    }

    [Fact]
    public async Task Unexpected_result_shapes_are_invalid_responses()
    {
        var api = new EngineApi(new FixedTransport("[1,2,3]"));
        var error = await Assert.ThrowsAsync<EngineException>(() => api.GetStatusAsync());
        Assert.Equal(EngineErrorCodes.InvalidResponse, error.Code);
        var wrongTypes = new EngineApi(new FixedTransport("{\"account\":{\"connected\":\"maybe\"}}"));
        Assert.Equal(EngineErrorCodes.InvalidResponse, (await Assert.ThrowsAsync<EngineException>(() => wrongTypes.GetStatusAsync())).Code);
        var noAccount = new EngineApi(new FixedTransport("{}"));
        Assert.Equal(EngineErrorCodes.InvalidResponse, (await Assert.ThrowsAsync<EngineException>(() => noAccount.LoginWithTicketAsync("ST-1234", Regions.Global, null))).Code);
    }

    [Fact]
    public async Task Unknown_fields_and_numbers_as_strings_are_tolerated()
    {
        var api = new EngineApi(new FixedTransport("{\"ok\":true,\"latencyMs\":\"95\",\"brandNew\":{\"x\":1},\"lastActivity\":null}"));
        var result = await api.TestConnectionAsync();
        Assert.Equal(95, result.LatencyMs);
        Assert.Null(result.LastActivity);
    }

    [Fact]
    public async Task Engine_state_is_not_shared_between_sample_engines()
    {
        var harness = new TestHarness();
        await harness.Services.Engine.LoginWithTicketAsync(TestHarness.FakeTicket, Regions.Global, null);
        Assert.True((await harness.StatusAsync()).Account.Connected);
        Assert.False((await Api().GetStatusAsync()).Account.Connected);
    }
}
