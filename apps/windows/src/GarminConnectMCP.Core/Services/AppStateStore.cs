using System.Text.Json;

namespace GarminConnectMCP.Core.Services;

/// <summary>
/// Tiny per-user app state (not engine data): the last version that ran, so the first launch after an
/// update can remind the user to restart their AI apps, and how the window looked before a silent
/// update restarted the app.
/// </summary>
public sealed class AppStateStore
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web) { WriteIndented = true };
    private readonly string _path;
    private readonly object _gate = new();

    public AppStateStore(string path)
    {
        _path = path ?? throw new ArgumentNullException(nameof(path));
    }

    /// <summary>
    /// Records this launch. Returns the previously recorded version when it differs from
    /// <paramref name="currentVersion"/> (i.e. the app was just updated), otherwise null.
    /// </summary>
    public string? RecordLaunch(string currentVersion)
    {
        lock (_gate)
        {
            var state = Load();
            var previous = state.LastRunVersion;
            if (previous != currentVersion) Save(state with { LastRunVersion = currentVersion });
            return previous is not null && previous != currentVersion ? previous : null;
        }
    }

    /// <summary>
    /// Remembers how the window should come back after a silent update restarts the app: minimized
    /// or not, and whether to take focus (only when the person chose "Install now").
    /// </summary>
    public void SaveResumeState(bool minimized, bool activate)
    {
        lock (_gate)
        {
            Save(Load() with { ResumeMinimized = minimized, ResumeActivate = activate, ResumeSavedAt = DateTimeOffset.UtcNow });
        }
    }

    /// <summary>
    /// Returns (and forgets) the state saved by <see cref="SaveResumeState"/> if it is recent;
    /// null when there is none.
    /// </summary>
    public ResumeState? TakeResumeState(TimeSpan maxAge)
    {
        lock (_gate)
        {
            var state = Load();
            if (state.ResumeMinimized is null) return null;
            Save(state with { ResumeMinimized = null, ResumeActivate = null, ResumeSavedAt = null });
            var fresh = state.ResumeSavedAt is { } savedAt && DateTimeOffset.UtcNow - savedAt <= maxAge;
            return fresh ? new ResumeState(state.ResumeMinimized.Value, state.ResumeActivate ?? false) : null;
        }
    }

    /// <summary>The person switched the background agent off in the app (re-registering must respect that).</summary>
    public bool BackgroundAgentOff
    {
        get
        {
            lock (_gate) return Load().BackgroundAgentOff;
        }

        set
        {
            lock (_gate) Save(Load() with { BackgroundAgentOff = value });
        }
    }

    private State Load()
    {
        try
        {
            if (!File.Exists(_path)) return new State();
            return JsonSerializer.Deserialize<State>(File.ReadAllText(_path), Options) ?? new State();
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            return new State();
        }
    }

    private void Save(State state)
    {
        try
        {
            var directory = Path.GetDirectoryName(_path);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            var temporary = _path + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(state, Options));
            File.Move(temporary, _path, overwrite: true);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // Not important enough to fail the launch.
        }
    }

    private sealed record State
    {
        public string? LastRunVersion { get; init; }

        public bool? ResumeMinimized { get; init; }

        public bool? ResumeActivate { get; init; }

        public DateTimeOffset? ResumeSavedAt { get; init; }

        public bool BackgroundAgentOff { get; init; }
    }
}

/// <summary>How the window comes back after a silent update.</summary>
public sealed record ResumeState(bool Minimized, bool Activate);
