using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

namespace GarminConnectMCP.Core.SignIn;

public enum GmnEventType
{
    Unknown,
    PageLoad,
    Communication,
    UserAuthenticated,
    UserExit,
    SessionExpired,
}

/// <summary>A message Garmin's page asks the app to show (the page does not show it itself).</summary>
public sealed record GmnCommunication(string? Type, string Message, string ConfirmationText)
{
    public bool IsError => string.Equals(Type, "ERROR", StringComparison.OrdinalIgnoreCase);
}

/// <summary>
/// An event posted by Garmin's "thick client" sign-in page to <c>GMNEventHandler</c>:
/// <c>{eventType, flowName, logMessage, data}</c>.
/// </summary>
public sealed record GmnEvent
{
    private const int MaxMessageLength = 256 * 1024;
    private const int MaxTicketLength = 600;

    public GmnEventType Type { get; init; }

    public string RawType { get; init; } = "";

    public string? FlowName { get; init; }

    public string? LogMessage { get; init; }

    /// <summary><c>data.serviceTicket</c> (<c>ST-…</c>) for <see cref="GmnEventType.UserAuthenticated"/>.</summary>
    public string? ServiceTicket { get; init; }

    public string? ServiceUrl { get; init; }

    public GmnCommunication? Communication { get; init; }

    /// <summary>
    /// Parses a web message. The WebView2 bridge always posts a JSON string; one extra level of
    /// JSON-in-a-string is tolerated. Returns false for anything that is not a GMN event.
    /// </summary>
    public static bool TryParse(string? message, [NotNullWhen(true)] out GmnEvent? gmnEvent) => TryParse(message, 0, out gmnEvent);

    private static bool TryParse(string? message, int depth, [NotNullWhen(true)] out GmnEvent? gmnEvent)
    {
        gmnEvent = null;
        if (string.IsNullOrWhiteSpace(message) || message.Length > MaxMessageLength || depth > 1) return false;
        try
        {
            using var document = JsonDocument.Parse(message);
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.String) return TryParse(root.GetString(), depth + 1, out gmnEvent);
            if (root.ValueKind != JsonValueKind.Object) return false;
            var rawType = ReadString(root, "eventType");
            if (string.IsNullOrWhiteSpace(rawType)) return false;

            using var dataDocument = ReadData(root, out var data);
            var ticket = ReadString(data, "serviceTicket")?.Trim();
            if (ticket is { Length: > MaxTicketLength } || (ticket is not null && ticket.Any(char.IsWhiteSpace))) ticket = null;
            gmnEvent = new GmnEvent
            {
                Type = MapType(rawType),
                RawType = rawType,
                FlowName = ReadString(root, "flowName"),
                LogMessage = ReadString(root, "logMessage"),
                ServiceTicket = string.IsNullOrEmpty(ticket) ? null : ticket,
                ServiceUrl = ReadString(data, "serviceUrl"),
                Communication = ReadCommunication(data),
            };
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static GmnEventType MapType(string rawType) => rawType.Trim().ToUpperInvariant() switch
    {
        "PAGE_LOAD" => GmnEventType.PageLoad,
        "COMMUNICATION" => GmnEventType.Communication,
        "USER_AUTHENTICATED" => GmnEventType.UserAuthenticated,
        "USER_EXIT" => GmnEventType.UserExit,
        "SESSION_EXPIRED" => GmnEventType.SessionExpired,
        _ => GmnEventType.Unknown,
    };

    /// <summary><c>data</c> is normally an object; accept a JSON string containing an object too.</summary>
    private static JsonDocument? ReadData(JsonElement root, out JsonElement data)
    {
        data = default;
        if (!root.TryGetProperty("data", out var value)) return null;
        if (value.ValueKind == JsonValueKind.Object)
        {
            data = value;
            return null;
        }

        if (value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 1 } text && text.TrimStart().StartsWith('{'))
        {
            try
            {
                var document = JsonDocument.Parse(text);
                if (document.RootElement.ValueKind == JsonValueKind.Object)
                {
                    data = document.RootElement;
                    return document;
                }

                document.Dispose();
            }
            catch (JsonException)
            {
                // Not JSON; there is no usable data.
            }
        }

        return null;
    }

    private static GmnCommunication? ReadCommunication(JsonElement data)
    {
        if (data.ValueKind != JsonValueKind.Object || !data.TryGetProperty("communication", out var communication) || communication.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        var message = ReadString(communication, "message");
        if (string.IsNullOrWhiteSpace(message)) return null;
        var confirmation = ReadString(communication, "confirmationText");
        return new GmnCommunication(ReadString(communication, "type"), message.Trim(), string.IsNullOrWhiteSpace(confirmation) ? "OK" : confirmation.Trim());
    }

    private static string? ReadString(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;
}
