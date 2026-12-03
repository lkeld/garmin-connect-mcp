// A stand-in for the engine binary: `GarminConnectMCP.FakeEngine app <action>` with one JSON object on
// stdin and one JSON line on stdout, exactly like `garmin-connect-mcp app <action>`.
//
// Environment:
//   FAKE_ENGINE_STATE  path of a JSON file holding SampleEngineState between runs (optional)
//   FAKE_ENGINE_MODE   crash | garbage | silent | slow | noisy | echo | huge | exit-before-read
//   FAKE_ENGINE_PID    file to write this process id to (used to check that timeouts kill us)
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;

var utf8 = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
using var stdout = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true };
var mode = Environment.GetEnvironmentVariable("FAKE_ENGINE_MODE") ?? "";
var pidFile = Environment.GetEnvironmentVariable("FAKE_ENGINE_PID");
if (!string.IsNullOrEmpty(pidFile)) File.WriteAllText(pidFile, Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));

if (args.Length < 2 || args[0] != "app")
{
    Console.Error.WriteLine("usage: app <action>");
    return 64;
}

var action = args[1];
switch (mode)
{
    case "crash":
        Console.Error.WriteLine("Error: simulated engine crash");
        return 3;
    case "exit-before-read":
        stdout.WriteLine("{\"ok\":true,\"result\":{\"early\":true}}");
        return 0;
}

string raw;
using (var reader = new StreamReader(Console.OpenStandardInput(), utf8))
{
    raw = reader.ReadToEnd();
}

switch (mode)
{
    case "garbage":
        stdout.WriteLine("this is not json");
        return 0;
    case "silent":
        return 0;
    case "slow":
        Thread.Sleep(TimeSpan.FromSeconds(60));
        break;
    case "noisy":
        for (var line = 0; line < 200; line++) Console.Error.WriteLine($"[debug] noisy engine line {line}");
        stdout.WriteLine("[info] engine starting");
        stdout.WriteLine("");
        break;
    case "echo":
        var echo = new JsonObject
        {
            ["action"] = action,
            ["raw"] = raw,
            ["input"] = string.IsNullOrWhiteSpace(raw) ? null : JsonNode.Parse(raw),
            ["stdinClosed"] = true,
        };
        stdout.WriteLine(new JsonObject { ["ok"] = true, ["result"] = echo }.ToJsonString());
        return 0;
    case "huge":
        stdout.WriteLine(new JsonObject { ["ok"] = true, ["result"] = new JsonObject { ["blob"] = new string('x', 3_000_000) } }.ToJsonString());
        return 0;
}

var statePath = Environment.GetEnvironmentVariable("FAKE_ENGINE_STATE");
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
var state = !string.IsNullOrEmpty(statePath) && File.Exists(statePath)
    ? JsonSerializer.Deserialize<SampleEngineState>(File.ReadAllText(statePath), json) ?? new SampleEngineState()
    : new SampleEngineState();

JsonObject? input = null;
if (!string.IsNullOrWhiteSpace(raw))
{
    try
    {
        input = JsonNode.Parse(raw) as JsonObject ?? throw new JsonException("not an object");
    }
    catch (JsonException)
    {
        stdout.WriteLine("{\"ok\":false,\"error\":{\"code\":\"invalid_input\",\"message\":\"stdin must be a JSON object\"}}");
        return 0;
    }
}

JsonObject response;
try
{
    response = new JsonObject { ["ok"] = true, ["result"] = new SampleEngine(state).Handle(action, input) };
}
catch (EngineException exception)
{
    response = new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = exception.Code, ["message"] = exception.Message } };
}

if (!string.IsNullOrEmpty(statePath)) File.WriteAllText(statePath, JsonSerializer.Serialize(state, json));
stdout.WriteLine(response.ToJsonString());
Debug.Assert(stdout.AutoFlush);
return 0;
