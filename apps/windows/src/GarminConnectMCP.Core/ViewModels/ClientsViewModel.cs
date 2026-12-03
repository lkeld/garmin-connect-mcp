using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.ViewModels;

/// <summary>
/// The AI apps list (onboarding step 4 and the main window): installed apps (tier 1), then installed
/// developer tools (tier 2), plus "Other apps" with the manual configuration.
/// </summary>
public sealed partial class ClientsViewModel : ObservableObject
{
    public const string GetClaudeUrl = "https://claude.ai/download";

    private readonly AppServices _services;

    public ClientsViewModel(AppServices services)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        Clients.CollectionChanged += (_, _) => NotifyListChanged();
        DeveloperTools.CollectionChanged += (_, _) => NotifyListChanged();
    }

    public string Title => "Connect your AI apps";

    public string Body => "Choose where you want to use Garmin. You can add more later.";

    public string EmptyStateText => "No AI apps found yet. Install Claude Desktop, then come back here.";

    public string OtherAppsTitle => "Other apps";

    public string OtherAppsText => "Paste this into your app's MCP settings.";

    /// <summary>Installed (or already configured) tier-1 apps, in the engine's order.</summary>
    public ObservableCollection<ClientRowViewModel> Clients { get; } = new();

    /// <summary>Installed tier-2 apps ("Developer tools"), shown below <see cref="Clients"/>.</summary>
    public ObservableCollection<ClientRowViewModel> DeveloperTools { get; } = new();

    public IEnumerable<ClientRowViewModel> AllRows => Clients.Concat(DeveloperTools);

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ShowEmptyState))]
    public partial bool IsLoading { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ShowEmptyState))]
    public partial bool HasLoaded { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ShowEmptyState), nameof(HasLoadError))]
    public partial string? LoadError { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasManualConfig))]
    [NotifyCanExecuteChangedFor(nameof(CopyManualConfigCommand))]
    public partial string? ManualConfigJson { get; set; }

    [ObservableProperty]
    public partial bool IsOtherAppsExpanded { get; set; }

    /// <summary>The main window's "Developer tools" expander.</summary>
    [ObservableProperty]
    public partial bool IsDeveloperToolsExpanded { get; set; }

    public string DeveloperToolsTitle => $"Developer tools ({DeveloperTools.Count})";

    [ObservableProperty]
    public partial bool ManualConfigCopied { get; set; }

    public bool HasManualConfig => !string.IsNullOrEmpty(ManualConfigJson);

    public bool HasLoadError => !string.IsNullOrEmpty(LoadError);

    public bool HasDeveloperTools => DeveloperTools.Count > 0;

    public bool HasClients => Clients.Count > 0 || DeveloperTools.Count > 0;

    public bool ShowEmptyState => HasLoaded && !IsLoading && !HasLoadError && !HasClients;

    public bool AnyConnected => AllRows.Any(row => row.IsConnected);

    public IReadOnlyList<string> ConnectedNames => AllRows.Where(row => row.IsConnected).Select(row => row.Name).ToList();

    /// <summary>Raised when an app was connected, disconnected or repaired.</summary>
    public event EventHandler? ConnectionsChanged;

    public async Task LoadAsync(CancellationToken cancellationToken = default)
    {
        IsLoading = true;
        LoadError = null;
        var manualConfig = _services.Engine.GetManualConfigJsonAsync(cancellationToken);
        try
        {
            Apply(await _services.Engine.GetClientsAsync(cancellationToken));
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"loading AI apps failed: {exception.Code}");
            LoadError = exception.Message;
        }
        finally
        {
            IsLoading = false;
            HasLoaded = true;
        }

        try
        {
            ManualConfigJson = await manualConfig;
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"loading manual config failed: {exception.Code}");
        }
    }

    /// <summary>Shows <paramref name="clients"/>, keeping existing rows (and their hints) by id.</summary>
    public void Apply(IEnumerable<ClientInfo> clients)
    {
        var existing = AllRows.ToDictionary(row => row.Id, StringComparer.Ordinal);
        var visible = clients.Where(client => client.Installed || client.Configured).ToList();
        Sync(Clients, visible.Where(client => client.Tier < 2), existing);
        Sync(DeveloperTools, visible.Where(client => client.Tier >= 2), existing);
        NotifyListChanged();
    }

    private bool CanCopyManualConfig() => HasManualConfig;

    [RelayCommand(CanExecute = nameof(CanCopyManualConfig))]
    private async Task CopyManualConfigAsync()
    {
        if (ManualConfigJson is null) return;
        try
        {
            _services.Platform.CopyText(ManualConfigJson);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("copying the manual configuration failed", exception);
            return;
        }

        ManualConfigCopied = true;
        await Task.Delay(_services.FeedbackDuration, _services.Time);
        ManualConfigCopied = false;
    }

    [RelayCommand]
    private void ToggleOtherApps() => IsOtherAppsExpanded = !IsOtherAppsExpanded;

    [RelayCommand]
    private void GetClaude() => _services.Platform.OpenUrl(GetClaudeUrl);

    private void Sync(ObservableCollection<ClientRowViewModel> target, IEnumerable<ClientInfo> infos, Dictionary<string, ClientRowViewModel> existing)
    {
        var rows = infos.Select(info =>
        {
            if (existing.TryGetValue(info.Id, out var row))
            {
                row.Info = info;
                return row;
            }

            return new ClientRowViewModel(_services, info, OnRowChanged);
        }).ToList();

        for (var index = 0; index < rows.Count; index++)
        {
            var row = rows[index];
            var current = target.IndexOf(row);
            if (current == index) continue;
            if (current >= 0) target.Move(current, index);
            else target.Insert(index, row);
        }

        while (target.Count > rows.Count) target.RemoveAt(target.Count - 1);
    }

    private void OnRowChanged(ClientRowViewModel row)
    {
        NotifyListChanged();
        ConnectionsChanged?.Invoke(this, EventArgs.Empty);
    }

    private void NotifyListChanged()
    {
        OnPropertyChanged(nameof(HasClients));
        OnPropertyChanged(nameof(HasDeveloperTools));
        OnPropertyChanged(nameof(DeveloperToolsTitle));
        OnPropertyChanged(nameof(ShowEmptyState));
        OnPropertyChanged(nameof(AnyConnected));
        OnPropertyChanged(nameof(ConnectedNames));
    }
}
