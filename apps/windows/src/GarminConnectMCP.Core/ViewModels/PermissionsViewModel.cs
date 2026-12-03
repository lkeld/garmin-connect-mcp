using System.ComponentModel;
using CommunityToolkit.Mvvm.ComponentModel;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.ViewModels;

/// <summary>
/// "What can your AI do?" — onboarding step 3 (saved on Continue) and the main window's
/// Permissions section (saved as soon as the selection changes).
/// </summary>
public sealed partial class PermissionsViewModel : ObservableObject
{
    private readonly AppServices _services;
    private readonly bool _saveOnChange;
    private readonly SemaphoreSlim _saveGate = new(1, 1);
    private string _saved;
    private bool _updating;

    public PermissionsViewModel(AppServices services, string? current, bool saveOnChange)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        _saveOnChange = saveOnChange;
        Options =
        [
            new PermissionOptionViewModel(PermissionLevels.Read, "View only", "Read your activities, sleep, health and training data."),
            new PermissionOptionViewModel(PermissionLevels.Write, "View and make changes", "Also create and schedule workouts, log weight, water and food, and edit activities.", "Recommended"),
            new PermissionOptionViewModel(PermissionLevels.Full, "Full access", "Also delete things like activities, workouts and weigh-ins."),
        ];
        foreach (var option in Options) option.PropertyChanged += OnOptionChanged;
        _saved = PermissionLevels.Normalize(current);
        Select(_saved);
    }

    public string Title => "What can your AI do?";

    public string Subtitle => "Choose how much access your AI apps get to your Garmin account.";

    public string Note => "You can change this any time. Your AI app will still ask before it uses Garmin.";

    public IReadOnlyList<PermissionOptionViewModel> Options { get; }

    public string Selected => Options.FirstOrDefault(option => option.IsSelected)?.Id ?? PermissionLevels.Write;

    [ObservableProperty]
    public partial bool IsSaving { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasError))]
    public partial string? ErrorMessage { get; set; }

    public bool HasError => !string.IsNullOrEmpty(ErrorMessage);

    /// <summary>Shows <paramref name="permissions"/> as selected without saving it.</summary>
    public void Select(string? permissions)
    {
        var target = PermissionLevels.Normalize(permissions);
        _updating = true;
        try
        {
            foreach (var option in Options) option.IsSelected = option.Id == target;
        }
        finally
        {
            _updating = false;
        }

        OnPropertyChanged(nameof(Selected));
    }

    /// <summary>Replaces the selection with the engine's current value (after a refresh).</summary>
    public void Load(string? permissions)
    {
        _saved = PermissionLevels.Normalize(permissions);
        Select(_saved);
    }

    /// <summary>Saves the current selection. Returns false (and sets <see cref="ErrorMessage"/>) on failure.</summary>
    public async Task<bool> SaveAsync()
    {
        await _saveGate.WaitAsync();
        try
        {
            return await SaveCoreAsync(Selected);
        }
        finally
        {
            _saveGate.Release();
        }
    }

    private async Task<bool> SaveCoreAsync(string target)
    {
        IsSaving = true;
        ErrorMessage = null;
        try
        {
            var settings = await _services.Engine.SetPermissionsAsync(target);
            _saved = PermissionLevels.Normalize(settings.Permissions);
            if (_saved != target)
            {
                // GARMIN_MCP_PERMISSIONS overrides the saved setting.
                ErrorMessage = "This setting is controlled by the GARMIN_MCP_PERMISSIONS environment variable on this computer.";
                Select(_saved);
            }

            return true;
        }
        catch (EngineException exception)
        {
            _services.Log.Warn($"saving permissions failed: {exception.Code}");
            ErrorMessage = exception.Message;
            return false;
        }
        finally
        {
            IsSaving = false;
        }
    }

    private void OnOptionChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (_updating || e.PropertyName != nameof(PermissionOptionViewModel.IsSelected) || sender is not PermissionOptionViewModel { IsSelected: true } chosen)
        {
            return;
        }

        // Keep the choice exclusive even when the view does not group the radio buttons.
        _updating = true;
        try
        {
            foreach (var option in Options)
            {
                if (!ReferenceEquals(option, chosen)) option.IsSelected = false;
            }
        }
        finally
        {
            _updating = false;
        }

        OnPropertyChanged(nameof(Selected));
        if (_saveOnChange) _ = SaveSelectionAsync();
    }

    private async Task SaveSelectionAsync()
    {
        await _saveGate.WaitAsync();
        try
        {
            var target = Selected;
            if (target == _saved) return;
            if (!await SaveCoreAsync(target)) Select(_saved);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Error("saving permissions failed unexpectedly", exception);
            ErrorMessage = "Couldn't save this setting. Please try again.";
            Select(_saved);
        }
        finally
        {
            _saveGate.Release();
        }
    }
}
