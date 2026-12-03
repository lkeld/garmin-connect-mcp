using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

/// <summary>
/// Runs the real engine binary against scripts/fake-garmin.mjs, so the models are checked against
/// the engine's actual JSON. Skipped unless both variables are set, e.g.:
///   node scripts/fake-garmin.mjs --port 4567 &amp;
///   GARMIN_MCP_TEST_ENGINE=$PWD/build/bin/darwin-arm64/garmin-connect-mcp \
///   GARMIN_MCP_TEST_ORIGIN=http://127.0.0.1:4567 dotnet test apps/windows/GarminConnectMCP.sln
/// Every engine run is isolated in a temporary home and data folder.
/// </summary>
public sealed class RealEngineTests : IDisposable
{
    private readonly TempDirectory _temp = new();

    public void Dispose() => _temp.Dispose();

    [Fact]
    public async Task The_desktop_protocol_works_end_to_end_against_fake_garmin()
    {
        var enginePath = Environment.GetEnvironmentVariable("GARMIN_MCP_TEST_ENGINE");
        var origin = Environment.GetEnvironmentVariable("GARMIN_MCP_TEST_ORIGIN");
        Assert.SkipWhen(string.IsNullOrWhiteSpace(enginePath) || string.IsNullOrWhiteSpace(origin),
            "Set GARMIN_MCP_TEST_ENGINE and GARMIN_MCP_TEST_ORIGIN (with scripts/fake-garmin.mjs running) to run this test.");
        Assert.True(File.Exists(enginePath), $"engine not found: {enginePath}");

        var home = Path.Combine(_temp.Path, "home");
        var appData = Path.Combine(home, "AppData", "Roaming");
        // Make Claude Desktop look installed inside the temporary home (Windows and macOS layouts).
        Directory.CreateDirectory(Path.Combine(appData, "Claude"));
        Directory.CreateDirectory(Path.Combine(home, "Library", "Application Support", "Claude"));
        Directory.CreateDirectory(Path.Combine(home, ".config", "Claude"));
        var environment = new Dictionary<string, string?>
        {
            ["GARMIN_MCP_HOME"] = Path.Combine(_temp.Path, "data"),
            ["GARMIN_MCP_SECRET_STORE"] = "file",
            ["GARMIN_MCP_TEST_MODE"] = "1",
            ["GARMIN_MCP_TEST_ORIGIN"] = origin,
            ["GARMIN_MCP_UPDATE_URL"] = $"{origin!.TrimEnd('/')}/__garmin/none/latest.json",
            ["GARMIN_MCP_NO_CLIENT_CLI"] = "1",
            ["HOME"] = home,
            ["USERPROFILE"] = home,
            ["APPDATA"] = appData,
            ["LOCALAPPDATA"] = Path.Combine(home, "AppData", "Local"),
            ["XDG_CONFIG_HOME"] = Path.Combine(home, ".config"),
            ["GARMIN_MCP_PERMISSIONS"] = null,
            ["GARMIN_MCP_REGION"] = null,
        };
        var api = new EngineApi(new ProcessEngineTransport(new EngineLocation(Path.GetFullPath(enginePath!)), environment: environment));

        var status = await api.GetStatusAsync();
        Assert.False(status.Account.Connected);
        Assert.False(status.Settings.OnboardingCompleted);
        Assert.False(string.IsNullOrWhiteSpace(status.Version));

        var config = await api.GetSsoConfigAsync(Regions.Global);
        Assert.StartsWith(origin.TrimEnd('/'), config.SignInUrl);
        Assert.Contains(new Uri(origin).Authority, config.AllowedHosts);
        Assert.Contains("postMessage", config.WebView2BridgeScript);
        var policy = new Core.SignIn.SignInNavigationPolicy(config);
        Assert.Equal(Core.SignIn.NavigationAction.Allow, policy.Evaluate(config.SignInUrl).Action);

        var invalid = await Assert.ThrowsAsync<EngineException>(() => api.LoginWithTicketAsync("ST-bad", Regions.Global, null));
        Assert.Equal(EngineErrorCodes.InvalidTicket, invalid.Code);

        var account = await api.LoginWithTicketAsync("ST-0424242-fakeTicket-cas", Regions.Global, config.ServiceUrl);
        Assert.Equal("Test Runner", account.FullName);

        status = await api.GetStatusAsync();
        Assert.True(status.Account.Connected);
        Assert.Equal("Test Runner", status.Account.Account!.BestName);
        Assert.Equal("file", status.Account.SecretStore);

        var test = await api.TestConnectionAsync();
        Assert.True(test.Ok);
        Assert.Equal("Morning Run", test.LastActivity?.Name);
        Assert.True(test.LastActivity?.DistanceKm > 10);

        Assert.Equal(PermissionLevels.Full, (await api.SetPermissionsAsync(PermissionLevels.Full)).Permissions);
        Assert.Equal(PermissionLevels.Full, (await api.GetSettingsAsync()).Permissions);

        var clients = await api.GetClientsAsync();
        var claude = clients.Single(client => client.Id == ClientIds.ClaudeDesktop);
        Assert.True(claude.Installed);
        Assert.False(claude.Configured);
        Assert.All(clients, client => Assert.InRange(client.Tier, 1, 2));
        Assert.All(clients, client => Assert.False(string.IsNullOrWhiteSpace(client.Restart)));

        var connected = await api.ConnectClientAsync(ClientIds.ClaudeDesktop);
        Assert.True(connected.Changed);
        Assert.True(connected.Configured);
        Assert.True(connected.UpToDate);
        Assert.StartsWith(home, connected.ConfigPath);
        Assert.Empty(await api.RepairClientsAsync());

        Assert.Contains("serve", await api.GetManualConfigJsonAsync());
        Assert.Contains("version", await api.GetDiagnosticsJsonAsync());

        var update = await api.CheckForUpdateAsync(force: true);
        Assert.False(update.Available);
        Assert.False(string.IsNullOrWhiteSpace(update.CurrentVersion));

        Assert.True((await api.CompleteOnboardingAsync()).OnboardingCompleted);

        var mfa = await api.LoginWithPasswordAsync("mfa@example.com", "secret", Regions.Global);
        Assert.True(mfa.NeedsMfa);
        var wrongCode = await Assert.ThrowsAsync<EngineException>(() => api.SubmitMfaAsync(mfa.Challenge!, "000000"));
        Assert.Equal(EngineErrorCodes.InvalidMfa, wrongCode.Code);
        Assert.Equal("Test Runner", (await api.SubmitMfaAsync(mfa.Challenge!, "123456")).FullName);

        var badPassword = await Assert.ThrowsAsync<EngineException>(() => api.LoginWithPasswordAsync("bad@example.com", "x", Regions.Global));
        Assert.Equal(EngineErrorCodes.InvalidCredentials, badPassword.Code);

        Assert.True((await api.DisconnectClientAsync(ClientIds.ClaudeDesktop)).Changed);
        await api.LogoutAsync();
        Assert.False((await api.GetStatusAsync()).Account.Connected);
    }
    [Fact]
    public async Task Background_updates_install_nothing_unless_the_release_key_signed_it()
    {
        var enginePath = Environment.GetEnvironmentVariable("GARMIN_MCP_TEST_ENGINE");
        Assert.SkipWhen(string.IsNullOrWhiteSpace(enginePath), "Set GARMIN_MCP_TEST_ENGINE to run this test.");

        // A local update feed: the current version, then a "newer" release whose installer is not signed
        // with the release key (any signature but the real one).
        var port = FreePort();
        var installer = Enumerable.Repeat((byte)'M', 64).ToArray();
        var feeds = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        using var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();
        var serving = Task.Run(async () =>
        {
            while (listener.IsListening)
            {
                HttpListenerContext context;
                try
                {
                    context = await listener.GetContextAsync();
                }
                catch (Exception exception) when (exception is HttpListenerException or ObjectDisposedException)
                {
                    return;
                }

                var body = feeds.GetValueOrDefault(context.Request.Url!.AbsolutePath);
                context.Response.StatusCode = body is null ? 404 : 200;
                if (body is not null) await context.Response.OutputStream.WriteAsync(body);
                context.Response.Close();
            }
        });

        var engine = new EngineApi(new ProcessEngineTransport(new EngineLocation(Path.GetFullPath(enginePath!)), environment: new Dictionary<string, string?>
        {
            ["GARMIN_MCP_HOME"] = Path.Combine(_temp.Path, "data"),
            ["GARMIN_MCP_SECRET_STORE"] = "file",
            ["GARMIN_MCP_INSTALL_KIND"] = "windows-setup",
            ["GARMIN_MCP_UPDATE_URL"] = $"http://127.0.0.1:{port}/latest.json",
        }));
        var current = (await engine.GetStatusAsync()).Version;
        var started = new List<string>();
        var recorder = new RecordingInstaller(started);

        feeds["/latest.json"] = Manifest(current, port, installer);
        var upToDate = await BackgroundUpdate.RunAsync(engine, recorder, () => false);
        Assert.Equal(BackgroundUpdateOutcome.UpToDate, upToDate.Outcome);

        feeds["/latest.json"] = Manifest("99.0.0", port, installer);
        feeds["/Garmin-Connect-MCP-99.0.0-setup.exe"] = installer;
        var check = await engine.CheckForUpdateAsync(force: true);
        Assert.True(check.Available);
        Assert.Equal("windows-setup", check.InstallKind);
        Assert.True(UpdateManager.CanSelfUpdate(check));

        var refused = await BackgroundUpdate.RunAsync(engine, recorder, () => false);
        Assert.Equal(BackgroundUpdateOutcome.Failed, refused.Outcome);
        Assert.Contains("not signed", refused.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Empty(started);

        listener.Stop();
        await serving;
    }

    private static byte[] Manifest(string version, int port, byte[] installer)
    {
        var asset = new JsonObject
        {
            ["name"] = $"Garmin-Connect-MCP-{version}-setup.exe",
            ["url"] = $"http://127.0.0.1:{port}/Garmin-Connect-MCP-{version}-setup.exe",
            ["size"] = installer.Length,
            ["sha256"] = Convert.ToHexStringLower(SHA256.HashData(installer)),
            ["signature"] = new string('A', 86) + "==",
        };
        var assets = new JsonObject();
        foreach (var key in new[] { "windows-x64-setup", "windows-arm64-setup" }) assets[key] = asset.DeepClone();
        var manifest = new JsonObject { ["version"] = version, ["releasedAt"] = "2026-12-03T00:00:00.000Z", ["notes"] = "test", ["assets"] = assets };
        return System.Text.Encoding.UTF8.GetBytes(manifest.ToJsonString());
    }

    private static int FreePort()
    {
        using var socket = new TcpListener(IPAddress.Loopback, 0);
        socket.Start();
        return ((IPEndPoint)socket.LocalEndpoint).Port;
    }

    private sealed class RecordingInstaller(List<string> started) : IUpdateInstaller
    {
        public bool Start(string installerPath, InstallerRelaunch relaunch)
        {
            started.Add(installerPath);
            return true;
        }
    }
}
