using System.Globalization;
using GarminConnectMCP.Core.Engine;

namespace GarminConnectMCP.Core.Text;

/// <summary>Formatting helpers shared by the view-models.</summary>
public static class Display
{
    /// <summary>"Jordan Lee" → "JL", "Madonna" → "M", "" → "?" (surrogate-pair safe).</summary>
    public static string Initials(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return "?";
        var words = name.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)
            .Where(word => char.IsLetterOrDigit(word, 0) || char.IsSurrogate(word, 0))
            .ToArray();
        if (words.Length == 0) return "?";
        var first = FirstTextElement(words[0]);
        if (words.Length == 1) return first.ToUpper(CultureInfo.CurrentCulture);
        return (first + FirstTextElement(words[^1])).ToUpper(CultureInfo.CurrentCulture);
    }

    /// <summary>"A", "A and B", "A, B and C".</summary>
    public static string JoinNames(IReadOnlyList<string> names) => names.Count switch
    {
        0 => "",
        1 => names[0],
        _ => string.Join(", ", names.Take(names.Count - 1)) + " and " + names[^1],
    };

    /// <summary>Short app name for buttons: "Claude Desktop" → "Claude".</summary>
    public static string ShortAppName(string id, string name) =>
        id == ClientIds.ClaudeDesktop ? "Claude" : name;

    /// <summary>
    /// The message to show for an engine error. The engine's messages are already written for people;
    /// a few cases get wording that fits this app better.
    /// </summary>
    public static string ErrorMessage(EngineException error) => error.Code switch
    {
        EngineErrorCodes.CaptchaRequired => "Garmin wants to confirm you're human. Use “Sign in with Garmin” instead — it opens Garmin's own sign-in page.",
        EngineErrorCodes.InvalidTicket => "The Garmin sign-in expired before it finished. Please try again.",
        _ => error.Message,
    };

    public static string LatencyAndActivity(ConnectionTestResult result)
    {
        var text = string.Create(CultureInfo.CurrentCulture, $"Garmin responded in {Math.Round(result.LatencyMs):0} ms");
        var activity = result.LastActivity;
        if (activity is null || string.IsNullOrWhiteSpace(activity.Name)) return text;
        text += $" · Last activity: {activity.Name.Trim()}";
        if (activity.DistanceKm is { } km && km > 0) text += string.Create(CultureInfo.CurrentCulture, $", {km:0.##} km");
        return text;
    }

    private static string FirstTextElement(string word)
    {
        var enumerator = StringInfo.GetTextElementEnumerator(word);
        return enumerator.MoveNext() ? (string)enumerator.Current : word[..1];
    }
}
