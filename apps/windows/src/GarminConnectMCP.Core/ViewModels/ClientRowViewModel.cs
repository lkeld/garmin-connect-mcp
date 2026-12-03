using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Text;

namespace GarminConnectMCP.Core.ViewModels;

public enum ClientStatusKind
{
    NotConnected,
    Connected,
    NeedsRepair,
    Error,
}

/// <summary>One AI app in "Connect your AI apps" and in the main window's AI apps section.</summary>
public sealed partial class ClientRowViewModel : ObservableObject
{
    private readonly AppServices _services;
    private readonly Action<ClientRowViewModel>? _changed;

    public ClientRowViewModel(AppServices services, ClientInfo info, Action<ClientRowViewModel>? changed = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        _changed = changed;
        Info = info ?? throw new ArgumentNullException(nameof(info));
    }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Id), nameof(Name), nameof(ShortName), nameof(Initial), nameof(IsDeveloperTool), nameof(IsConnected),
        nameof(NeedsRepair), nameof(HasError), nameof(StatusKind), nameof(StatusText), nameof(ShowConnect), nameof(ShowDisconnect),
        nameof(ShowRepair), nameof(RestartHintText), nameof(CanRestart), nameof(ShowRestartButton), nameof(AccessibleName))]
    [NotifyCanExecuteChangedFor(nameof(ConnectCommand), nameof(DisconnectCommand), nameof(RepairCommand), nameof(RestartAppCommand))]
    public partial ClientInfo Info { get; set; }

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(ConnectCommand), nameof(DisconnectCommand), nameof(RepairCommand), nameof(RestartAppCommand))]
    public partial bool IsBusy { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasActionError))]
    public partial string? ActionError { get; set; }

    /// <summary>Set after this app's configuration changed in this session.</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ShowRestartButton), nameof(HasRestartHint))]
    public partial bool ShowRestartHint { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasRestartStatus))]
    public partial string? RestartStatus { get; set; }

    public string Id => Info.Id;

    public string Name => Info.Name;

    public string ShortName => Display.ShortAppName(Info.Id, Info.Name);

    /// <summary>Letter shown in the row's icon tile.</summary>
    public string Initial
    {
        get
        {
            var name = Info.Name.Trim();
            if (name.Length == 0) return "?";
            var enumerator = StringInfo.GetTextElementEnumerator(name);
            return enumerator.MoveNext() ? ((string)enumerator.Current).ToUpper(CultureInfo.CurrentCulture) : "?";
        }
    }

    public bool IsDeveloperTool => Info.Tier >= 2;

    public bool IsConnected => Info.Configured && !HasError;

    public bool NeedsRepair => Info.Configured && !Info.UpToDate && !HasError;

    public bool HasError => !string.IsNullOrWhiteSpace(Info.Error);

    public ClientStatusKind StatusKind =>
        HasError ? ClientStatusKind.Error
        : NeedsRepair ? ClientStatusKind.NeedsRepair
        : IsConnected ? ClientStatusKind.Connected
        : ClientStatusKind.NotConnected;

    public string StatusText => StatusKind switch
    {
        ClientStatusKind.Error => Info.Error!.Trim(),
        ClientStatusKind.NeedsRepair => "Needs repair — points to an older copy of Garmin Connect MCP",
        ClientStatusKind.Connected => "Connected",
        _ => "Not connected",
    };

    public string AccessibleName => $"{Name}, {StatusText}";

    public bool ShowConnect => !Info.Configured && !HasError;

    public bool ShowDisconnect => Info.Configured;

    public bool ShowRepair => NeedsRepair;

    public bool CanRestart => Info.Restart == RestartKinds.Required && _services.Platform.CanRestartApp(Info.Id);

    /// <summary>
    /// The engine's <c>restartHint</c>, shown after Garmin was added or repaired for every restart kind
    /// (required, automatic, session, refresh) — e.g. ChatGPT's "Settings → MCP servers → Restart".
    /// </summary>
    public string RestartHintText
    {
        get
        {
            if (!string.IsNullOrWhiteSpace(Info.RestartHint)) return Info.RestartHint.Trim();
            return Info.Restart switch
            {
                RestartKinds.Required => $"Restart {Name} to finish.",
                RestartKinds.Session => $"Start a new {Name} session to load Garmin.",
                RestartKinds.Refresh => $"Refresh the MCP servers in {Name} to load Garmin.",
                _ => "",
            };
        }
    }

    public bool HasRestartHint => ShowRestartHint && RestartHintText.Length > 0;

    public bool ShowRestartButton => ShowRestartHint && CanRestart;

    public string RestartButtonText => $"Restart {ShortName}";

    public bool HasActionError => !string.IsNullOrEmpty(ActionError);

    public bool HasRestartStatus => !string.IsNullOrEmpty(RestartStatus);

    private bool CanConnect() => !IsBusy && !Info.Configured && !HasError;

    [RelayCommand(CanExecute = nameof(CanConnect))]
    private Task ConnectAsync() => ApplyChangeAsync(token => _services.Engine.ConnectClientAsync(Id, token), restartAround: true);

    private bool CanDisconnect() => !IsBusy && Info.Configured;

    [RelayCommand(CanExecute = nameof(CanDisconnect))]
    private Task DisconnectAsync() => ApplyChangeAsync(token => _services.Engine.DisconnectClientAsync(Id, token), restartAround: false);

    private bool CanRepair() => !IsBusy && NeedsRepair;

    [RelayCommand(CanExecute = nameof(CanRepair))]
    private Task RepairAsync() => ApplyChangeAsync(token => _services.Engine.ConnectClientAsync(Id, token), restartAround: true);

    private bool CanRestartApp() => !IsBusy && CanRestart;

    [RelayCommand(CanExecute = nameof(CanRestartApp))]
    private async Task RestartAppAsync()
    {
        IsBusy = true;
        ActionError = null;
        RestartStatus = null;
        try
        {
            switch (await AppRestart.RestartAsync(_services, Id, ShortName, AppRestart.LoadGarminQuestion(ShortName)))
            {
                case RestartOutcome.Restarted:
                    ShowRestartHint = false;
                    RestartStatus = $"{ShortName} restarted.";
                    break;
                case RestartOutcome.Failed:
                    ActionError = AppRestart.FailureMessage(ShortName);
                    break;
            }
        }
        finally
        {
            IsBusy = false;
        }
    }

    /// <summary>
    /// Runs connect/disconnect/repair. For an app that must restart (Claude Desktop) and is running,
    /// asks first, closes it, changes its configuration while it is closed, then opens it again.
    /// </summary>
    private async Task ApplyChangeAsync(Func<CancellationToken, Task<ClientChange>> change, bool restartAround)
    {
        IsBusy = true;
        ActionError = null;
        RestartStatus = null;
        var reopen = false;
        try
        {
            if (restartAround && CanRestart)
            {
                switch (await AppRestart.QuitWithConsentAsync(_services, Id, ShortName, AppRestart.LoadGarminQuestion(ShortName)))
                {
                    case QuitOutcome.Cancelled:
                        return;
                    case QuitOutcome.Failed:
                        ActionError = AppRestart.FailureMessage(ShortName);
                        return;
                    case QuitOutcome.Quit:
                        reopen = true;
                        break;
                }
            }

            var result = await change(CancellationToken.None);
            Info = result.ToClientInfo();
            ShowRestartHint = result.Changed && !reopen;
            _changed?.Invoke(this);
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"{Id}: change failed: {exception.Code}");
            ActionError = exception.Message;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Error($"{Id}: change failed unexpectedly", exception);
            ActionError = "Something went wrong. Please try again.";
        }
        finally
        {
            if (reopen)
            {
                // Never leave the user without their AI app, even if the change failed.
                if (_services.Platform.LaunchApp(Id))
                {
                    if (!HasActionError) RestartStatus = $"{ShortName} restarted with Garmin.";
                }
                else
                {
                    ActionError ??= $"Open {ShortName} again to start using Garmin.";
                }
            }

            IsBusy = false;
        }
    }
}
