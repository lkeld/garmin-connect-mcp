using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Text;

namespace GarminConnectMCP.Core.ViewModels;

/// <summary>A "Try asking:" chip; clicking copies the prompt.</summary>
public sealed partial class PromptChipViewModel : ObservableObject
{
    private readonly AppServices _services;

    public PromptChipViewModel(AppServices services, string text)
    {
        _services = services;
        Text = text;
    }

    public string Text { get; }

    public string AccessibleName => $"Copy “{Text}”";

    [ObservableProperty]
    public partial bool IsCopied { get; set; }

    [RelayCommand]
    private async Task CopyAsync()
    {
        try
        {
            _services.Platform.CopyText(Text);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Warn("copying a prompt failed", exception);
            return;
        }

        IsCopied = true;
        await Task.Delay(_services.FeedbackDuration, _services.Time);
        IsCopied = false;
    }
}

/// <summary>Onboarding step 5: "You're all set".</summary>
public sealed partial class SuccessViewModel : ObservableObject
{
    private readonly ClientsViewModel _clients;

    public SuccessViewModel(AppServices services, ClientsViewModel clients)
    {
        ArgumentNullException.ThrowIfNull(services);
        _clients = clients ?? throw new ArgumentNullException(nameof(clients));
        Prompts =
        [
            new PromptChipViewModel(services, "How did I sleep last night?"),
            new PromptChipViewModel(services, "How's my training load this week?"),
            new PromptChipViewModel(services, "Create a 5 × 1 km interval run for Thursday"),
            new PromptChipViewModel(services, "Log 500 ml of water"),
        ];
    }

    public string Title => "You're all set";

    public string Body
    {
        get
        {
            var names = _clients.ConnectedNames;
            return names.Count == 0
                ? "Garmin is ready. Connect an AI app any time from Garmin Connect MCP."
                : $"Garmin is ready in {Display.JoinNames(names)}.";
        }
    }

    public string TryAskingText => "Try asking:";

    public IReadOnlyList<PromptChipViewModel> Prompts { get; }

    public void Refresh() => OnPropertyChanged(nameof(Body));
}
