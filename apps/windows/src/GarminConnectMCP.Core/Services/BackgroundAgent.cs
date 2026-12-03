namespace GarminConnectMCP.Core.Services;

/// <summary>The per-user scheduled task that runs the keep-alive (implemented with schtasks on Windows).</summary>
public interface IScheduledTaskService
{
    /// <summary>False where scheduled tasks cannot be used (other operating systems, previews).</summary>
    bool IsSupported { get; }

    bool Exists();

    /// <summary>Creates or replaces the task. Returns false when it could not be created.</summary>
    bool Create();

    /// <summary>Removes the task if present. Returns false when it is still there.</summary>
    bool Delete();
}

/// <summary>
/// The background agent (docs/DESKTOP_APPS.md section 5): <c>garmin-connect-mcp keepalive</c> at logon and
/// hourly, so the Garmin sign-in never lapses and updates install even when no AI app or window is open.
/// The app turns it on when onboarding finishes and on every launch, unless the person switched it off in
/// the main window — that choice sticks. Blocking (runs schtasks): call it off the UI thread.
/// </summary>
public sealed class BackgroundAgent
{
    private readonly IScheduledTaskService _tasks;
    private readonly AppStateStore _state;
    private readonly IAppLog _log;

    public BackgroundAgent(IScheduledTaskService tasks, AppStateStore state, IAppLog? log = null)
    {
        _tasks = tasks ?? throw new ArgumentNullException(nameof(tasks));
        _state = state ?? throw new ArgumentNullException(nameof(state));
        _log = log ?? NullLog.Instance;
    }

    public bool IsAvailable => _tasks.IsSupported;

    public bool IsOn => _tasks.IsSupported && _tasks.Exists();

    public bool TurnedOff => _state.BackgroundAgentOff;

    /// <summary>Turns the agent on unless the person switched it off. Returns whether it is on. Safe to call often.</summary>
    public bool EnsureRegistered()
    {
        if (!_tasks.IsSupported) return false;
        if (_tasks.Exists()) return true;
        if (TurnedOff) return false;
        var created = _tasks.Create();
        _log.Info(created ? "background agent registered" : "background agent could not be registered");
        return created;
    }

    /// <summary>The main window switch: records the choice. Returns whether the agent is on afterwards.</summary>
    public bool SetOn(bool on)
    {
        _state.BackgroundAgentOff = !on;
        if (!_tasks.IsSupported) return false;
        if (on) _tasks.Create();
        else _tasks.Delete();
        var isOn = _tasks.Exists();
        _log.Info($"background agent switched {(on ? "on" : "off")} (now {(isOn ? "on" : "off")})");
        return isOn;
    }

    /// <summary>Removes the agent without recording a choice (<c>--unregister-background-agent</c>, uninstalling).</summary>
    public void Unregister()
    {
        if (_tasks.IsSupported) _tasks.Delete();
    }
}
