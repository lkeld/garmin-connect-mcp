using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

/// <summary>The real process transport against the fake engine executable.</summary>
public sealed class EngineProcessTests : IDisposable
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(60);
    private readonly TempDirectory _temp = new();

    public void Dispose() => _temp.Dispose();

    private ProcessEngineTransport Transport(string mode = "", Dictionary<string, string?>? extra = null)
    {
        var environment = new Dictionary<string, string?>
        {
            ["FAKE_ENGINE_STATE"] = _temp.File("state.json"),
            ["FAKE_ENGINE_MODE"] = mode,
            ["FAKE_ENGINE_PID"] = _temp.File("pid.txt"),
        };
        foreach (var (key, value) in extra ?? new()) environment[key] = value;
        return FakeEngineProcess.Transport(environment);
    }

    [Fact]
    public async Task Status_round_trips_through_a_child_process()
    {
        var api = new EngineApi(Transport());
        var status = await api.GetStatusAsync(TestContext.Current.CancellationToken);
        Assert.Equal("1.0.0", status.Version);
        Assert.False(status.Account.Connected);
        Assert.Null(status.Account.Account);
        Assert.Equal(PermissionLevels.Write, status.Settings.Permissions);
        Assert.False(status.Settings.OnboardingCompleted);
    }

    [Fact]
    public async Task Engine_errors_become_EngineException_with_code_and_message()
    {
        var api = new EngineApi(Transport());
        var error = await Assert.ThrowsAsync<EngineException>(() => api.LoginWithPasswordAsync("bad@example.com", "nope", Regions.Global));
        Assert.Equal(EngineErrorCodes.InvalidCredentials, error.Code);
        Assert.Contains("did not accept", error.Message);
    }

    [Fact]
    public async Task State_persists_between_engine_runs()
    {
        var api = new EngineApi(Transport());
        var account = await api.LoginWithTicketAsync("ST-0424242-fakeTicket-cas", Regions.China, "https://mobile.integration.garmin.cn/gcm/ios");
        Assert.Equal("Jordan Lee", account.FullName);
        var status = await api.GetStatusAsync();
        Assert.True(status.Account.Connected);
        Assert.Equal(Regions.China, status.Account.Account!.Region);
    }

    [Fact]
    public async Task Input_is_sent_as_one_json_object_and_survives_non_ascii_passwords()
    {
        const string password = "päss wörd \"quoted\" \\ \U0001F512 密码";
        var result = await Transport("echo").InvokeAsync("login-password",
            new JsonObject { ["email"] = "runner@example.com", ["password"] = password }, Timeout, TestContext.Current.CancellationToken);
        Assert.Equal("login-password", result.GetProperty("action").GetString());
        Assert.Equal(password, result.GetProperty("input").GetProperty("password").GetString());
        // ASCII-only on the wire, so no console code page can mangle it.
        Assert.All(result.GetProperty("raw").GetString()!, character => Assert.True(character < 128));
    }

    [Fact]
    public async Task Stdin_is_closed_when_there_is_no_input()
    {
        // The fake engine reads stdin to the end, like the real one; an open pipe would hang until the timeout.
        var stopwatch = Stopwatch.StartNew();
        var result = await Transport("echo").InvokeAsync("status", null, TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);
        Assert.Equal("", result.GetProperty("raw").GetString());
        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(15));
    }

    [Fact]
    public async Task A_crash_is_reported_as_engine_crashed_with_stderr_in_details()
    {
        var error = await Assert.ThrowsAsync<EngineException>(() => Transport("crash").InvokeAsync("status", null, Timeout, TestContext.Current.CancellationToken));
        Assert.Equal(EngineErrorCodes.EngineCrashed, error.Code);
        Assert.Contains("simulated engine crash", error.Details);
        Assert.DoesNotContain("simulated", error.Message);
    }

    [Theory]
    [InlineData("garbage")]
    [InlineData("silent")]
    public async Task Output_without_a_json_answer_is_an_invalid_response(string mode)
    {
        var error = await Assert.ThrowsAsync<EngineException>(() => Transport(mode).InvokeAsync("status", null, Timeout, TestContext.Current.CancellationToken));
        Assert.Equal(EngineErrorCodes.InvalidResponse, error.Code);
    }

    [Fact]
    public async Task Log_lines_before_the_answer_are_ignored()
    {
        var result = await Transport("noisy").InvokeAsync("status", null, Timeout, TestContext.Current.CancellationToken);
        Assert.Equal("1.0.0", result.GetProperty("version").GetString());
    }

    [Fact]
    public async Task Large_answers_do_not_deadlock()
    {
        var result = await Transport("huge").InvokeAsync("diagnostics", null, Timeout, TestContext.Current.CancellationToken);
        Assert.Equal(3_000_000, result.GetProperty("blob").GetString()!.Length);
    }

    [Fact]
    public async Task An_engine_that_exits_without_reading_a_large_input_is_handled()
    {
        var input = new JsonObject { ["password"] = new string('x', 4_000_000) };
        var result = await Transport("exit-before-read").InvokeAsync("login-password", input, Timeout, TestContext.Current.CancellationToken);
        Assert.True(result.GetProperty("early").GetBoolean());
    }

    [Fact]
    public async Task A_hung_engine_times_out_and_is_killed()
    {
        var stopwatch = Stopwatch.StartNew();
        var error = await Assert.ThrowsAsync<EngineException>(() => Transport("slow").InvokeAsync("test", null, TimeSpan.FromSeconds(2), TestContext.Current.CancellationToken));
        Assert.Equal(EngineErrorCodes.EngineTimeout, error.Code);
        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(30), $"took {stopwatch.Elapsed}");
        await AssertProcessGoneAsync();
    }

    [Fact]
    public async Task Cancelling_kills_the_engine_and_throws_OperationCanceledException()
    {
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Transport("slow").InvokeAsync("test", null, Timeout, cancellation.Token));
        await AssertProcessGoneAsync();
    }

    [Fact]
    public async Task A_missing_engine_is_reported_without_starting_anything()
    {
        var transport = new ProcessEngineTransport(new EngineLocation(_temp.File("garmin-connect-mcp.exe")));
        var error = await Assert.ThrowsAsync<EngineException>(() => transport.InvokeAsync("status", null, Timeout, TestContext.Current.CancellationToken));
        Assert.Equal(EngineErrorCodes.EngineMissing, error.Code);
        Assert.Contains("Reinstall", error.Message);
    }

    [Theory]
    [InlineData("{\"ok\":true}", JsonValueKind.Null)]
    [InlineData("noise\n{\"ok\":true,\"result\":{\"a\":1}}\n", JsonValueKind.Object)]
    [InlineData("{\"ok\":true,\"result\":[1,2]}", JsonValueKind.Array)]
    public void ParseResponse_accepts_valid_answers(string stdout, JsonValueKind expected) =>
        Assert.Equal(expected, ProcessEngineTransport.ParseResponse(stdout).ValueKind);

    [Fact]
    public void ParseResponse_uses_defaults_for_incomplete_errors()
    {
        var error = Assert.Throws<EngineException>(() => ProcessEngineTransport.ParseResponse("{\"ok\":false,\"error\":{}}"));
        Assert.Equal("error", error.Code);
        Assert.False(string.IsNullOrWhiteSpace(error.Message));
    }

    [Theory]
    [InlineData("{\"result\":1}")]
    [InlineData("{\"ok\":\"yes\"}")]
    [InlineData("{not json")]
    public void ParseResponse_rejects_malformed_answers(string stdout)
    {
        var error = Assert.Throws<EngineException>(() => ProcessEngineTransport.ParseResponse(stdout));
        Assert.Equal(EngineErrorCodes.InvalidResponse, error.Code);
    }

    private async Task AssertProcessGoneAsync()
    {
        var pidFile = _temp.File("pid.txt");
        for (var attempt = 0; attempt < 50 && !File.Exists(pidFile); attempt++) await Task.Delay(100);
        Assert.True(File.Exists(pidFile), "the fake engine did not start");
        var pid = int.Parse(File.ReadAllText(pidFile), System.Globalization.CultureInfo.InvariantCulture);
        for (var attempt = 0; attempt < 50; attempt++)
        {
            try
            {
                using var process = Process.GetProcessById(pid);
                if (process.HasExited) return;
            }
            catch (ArgumentException)
            {
                return; // no such process
            }

            await Task.Delay(100);
        }

        Assert.Fail($"engine process {pid} is still running");
    }
}
