using System.Text.Json;
using System.Text.Json.Nodes;

namespace GarminConnectMCP.Core.Engine;

/// <summary>Runs one engine action (<c>garmin-connect-mcp app &lt;action&gt;</c>).</summary>
public interface IEngineTransport
{
    /// <summary>
    /// Sends <paramref name="input"/> as the stdin JSON object (nothing when null) and returns the
    /// <c>result</c> element. Throws <see cref="EngineException"/> for <c>ok:false</c> answers, crashes,
    /// timeouts and malformed output; <see cref="OperationCanceledException"/> when cancelled.
    /// </summary>
    Task<JsonElement> InvokeAsync(string action, JsonObject? input, TimeSpan timeout, CancellationToken cancellationToken);
}
