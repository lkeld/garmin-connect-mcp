namespace GarminConnectMCP.Core.Samples;

/// <summary>Preset sample states for <c>--screenshot</c> mode and tests.</summary>
public static class SampleData
{
    public const string SampleVersion = "1.0.0";
    public const string SampleUpdateVersion = "1.1.0";

    public static SampleEngineState FirstRun() => new() { Version = SampleVersion };

    public static SampleEngineState SignedIn()
    {
        var state = new SampleEngineState { Version = SampleVersion, Connected = true, OnboardingCompleted = true };
        state.Clients.First(client => client.Id == "claude-desktop").Configured = true;
        state.Clients.First(client => client.Id == "gemini-cli").Configured = true;
        return state;
    }

    public static SampleEngineState WithUpdate()
    {
        var state = SignedIn();
        state.LatestVersion = SampleUpdateVersion;
        state.ReleaseNotes = "• Faster sign-in on Windows\n• New: log blood pressure from your AI app\n• Fixes for workouts with repeats";
        return state;
    }

    public static SampleEngineState NeedsSignIn()
    {
        var state = SignedIn();
        state.NeedsReauth = true;
        state.ReauthReason = "Your Garmin sign-in has expired. Sign in again to keep your AI apps connected.";
        return state;
    }
}
