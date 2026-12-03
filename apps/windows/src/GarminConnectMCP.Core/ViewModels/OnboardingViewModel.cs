using System.ComponentModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Core.ViewModels;

public enum OnboardingStep
{
    Welcome,
    SignIn,
    Permissions,
    ConnectApps,
    Success,
}

/// <summary>The first-run wizard (docs/DESKTOP_APPS.md section 1). Window title: "Welcome".</summary>
public sealed partial class OnboardingViewModel : ObservableObject
{
    private const int IndicatorSteps = 4;
    private readonly AppServices _services;

    public OnboardingViewModel(AppServices services, EngineStatus status, OnboardingStep start = OnboardingStep.Welcome)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        ArgumentNullException.ThrowIfNull(status);
        var account = status.Account is { Connected: true, NeedsReauth: false } ? status.Account.Account : null;
        SignIn = new SignInViewModel(services, account?.Region ?? status.Settings.Region, account);
        Permissions = new PermissionsViewModel(services, status.Settings.Permissions, saveOnChange: false);
        Apps = new ClientsViewModel(services);
        Success = new SuccessViewModel(services, Apps);

        SignIn.PropertyChanged += OnChildChanged;
        SignIn.SignedIn += OnSignedIn;
        SignIn.SignInWithGarminCommand.CanExecuteChanged += (_, _) => RefreshFooter();
        SignIn.SignInWithPasswordCommand.CanExecuteChanged += (_, _) => RefreshFooter();
        SignIn.VerifyCodeCommand.CanExecuteChanged += (_, _) => RefreshFooter();
        Permissions.PropertyChanged += OnChildChanged;
        Apps.PropertyChanged += OnChildChanged;
        Apps.ConnectionsChanged += (_, _) => RefreshFooter();

        Step = start;
        if (start == OnboardingStep.ConnectApps) _ = LoadAppsAsync();
    }

    public string WindowTitle => "Welcome";

    public WelcomeViewModel Welcome { get; } = new();

    public SignInViewModel SignIn { get; }

    public PermissionsViewModel Permissions { get; }

    public ClientsViewModel Apps { get; }

    public SuccessViewModel Success { get; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(CurrentPage), nameof(ShowStepIndicator), nameof(StepNumber), nameof(StepText), nameof(Dots),
        nameof(ShowBack), nameof(PrimaryText), nameof(PageTitle), nameof(StepAnnouncement))]
    [NotifyCanExecuteChangedFor(nameof(BackCommand), nameof(PrimaryCommand))]
    public partial OnboardingStep Step { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasFinishError))]
    public partial string? FinishError { get; set; }

    /// <summary>The view-model whose view is shown (selected by DataTemplate type).</summary>
    public object CurrentPage => Step switch
    {
        OnboardingStep.Welcome => Welcome,
        OnboardingStep.SignIn => SignIn,
        OnboardingStep.Permissions => Permissions,
        OnboardingStep.ConnectApps => Apps,
        _ => Success,
    };

    public bool ShowStepIndicator => Step != OnboardingStep.Success;

    /// <summary>Title of the current page (for the window's screen-reader announcement).</summary>
    public string PageTitle => Step switch
    {
        OnboardingStep.Welcome => Welcome.Title,
        OnboardingStep.SignIn => SignIn.Title,
        OnboardingStep.Permissions => Permissions.Title,
        OnboardingStep.ConnectApps => Apps.Title,
        _ => Success.Title,
    };

    /// <summary>Announced by screen readers when the page changes, e.g. "Step 2 of 4: Sign in to Garmin Connect".</summary>
    public string StepAnnouncement => ShowStepIndicator ? $"{StepText}: {PageTitle}" : PageTitle;

    public int StepNumber => Math.Min((int)Step + 1, IndicatorSteps);

    public string StepText => $"Step {StepNumber} of {IndicatorSteps}";

    public IReadOnlyList<StepDot> Dots =>
        Enumerable.Range(1, IndicatorSteps).Select(number => new StepDot(number, number == StepNumber, number < StepNumber)).ToList();

    public bool ShowBack => Step != OnboardingStep.Welcome;

    public bool HasFinishError => !string.IsNullOrEmpty(FinishError);

    public string PrimaryText => Step switch
    {
        OnboardingStep.Welcome => "Get Started",
        OnboardingStep.SignIn => SignIn.PrimaryText,
        OnboardingStep.Permissions => "Continue",
        OnboardingStep.ConnectApps => Apps.AnyConnected ? "Continue" : "Skip for now",
        _ => "Done",
    };

    /// <summary>Raised after <c>complete-onboarding</c>; the app then opens the main window.</summary>
    public event EventHandler? Completed;

    private bool CanGoBack() => Step != OnboardingStep.Welcome && !IsBusy();

    [RelayCommand(CanExecute = nameof(CanGoBack))]
    private void Back()
    {
        if (Step == OnboardingStep.SignIn && SignIn.HandleBack()) return;
        if (Step > OnboardingStep.Welcome) GoTo(Step - 1);
    }

    private bool CanRunPrimary() => Step switch
    {
        OnboardingStep.SignIn => SignIn.Stage switch
        {
            SignInStage.Choose => SignIn.SignInWithGarminCommand.CanExecute(null),
            SignInStage.Password => SignIn.SignInWithPasswordCommand.CanExecute(null),
            SignInStage.Mfa => SignIn.VerifyCodeCommand.CanExecute(null),
            SignInStage.Working => false,
            _ => true,
        },
        OnboardingStep.Permissions => !Permissions.IsSaving,
        _ => true,
    };

    /// <summary>The bottom-right button: its meaning depends on the step (see <see cref="PrimaryText"/>).</summary>
    [RelayCommand(CanExecute = nameof(CanRunPrimary))]
    private async Task PrimaryAsync()
    {
        try
        {
            switch (Step)
            {
                case OnboardingStep.Welcome:
                    GoTo(OnboardingStep.SignIn);
                    break;
                case OnboardingStep.SignIn:
                    await RunSignInPrimaryAsync();
                    break;
                case OnboardingStep.Permissions:
                    if (await Permissions.SaveAsync()) GoTo(OnboardingStep.ConnectApps);
                    break;
                case OnboardingStep.ConnectApps:
                    GoTo(OnboardingStep.Success);
                    break;
                case OnboardingStep.Success:
                    await FinishAsync();
                    break;
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Error($"onboarding step {Step} failed", exception);
            FinishError = "Something went wrong. Please try again.";
        }
    }

    /// <summary>Moves to <paramref name="step"/>, loading what it needs.</summary>
    public void GoTo(OnboardingStep step)
    {
        FinishError = null;
        Step = step;
        if (step == OnboardingStep.ConnectApps) _ = LoadAppsAsync();
        if (step == OnboardingStep.Success) Success.Refresh();
    }

    private async Task RunSignInPrimaryAsync()
    {
        switch (SignIn.Stage)
        {
            case SignInStage.Choose:
                await SignIn.SignInWithGarminCommand.ExecuteAsync(null);
                break;
            case SignInStage.Password:
                await SignIn.SignInWithPasswordCommand.ExecuteAsync(null);
                break;
            case SignInStage.Mfa:
                await SignIn.VerifyCodeCommand.ExecuteAsync(null);
                break;
            case SignInStage.Success:
                GoTo(OnboardingStep.Permissions);
                break;
        }
    }

    private async Task FinishAsync()
    {
        FinishError = null;
        try
        {
            await _services.Engine.CompleteOnboardingAsync();
        }
        catch (EngineException exception)
        {
            FinishError = exception.Message;
            return;
        }

        Completed?.Invoke(this, EventArgs.Empty);
    }

    private async Task LoadAppsAsync()
    {
        try
        {
            await Apps.LoadAsync();
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _services.Log.Error("loading AI apps failed unexpectedly", exception);
        }

        RefreshFooter();
    }

    private async void OnSignedIn(object? sender, AccountInfo account)
    {
        try
        {
            // Let the "Signed in as …" card register before moving on.
            await Task.Delay(_services.AutoAdvanceDelay, _services.Time);
            if (Step == OnboardingStep.SignIn && SignIn.Stage == SignInStage.Success) GoTo(OnboardingStep.Permissions);
        }
        catch (Exception exception)
        {
            _services.Log.Error("auto-advance failed", exception);
        }
    }

    private void OnChildChanged(object? sender, PropertyChangedEventArgs e) => RefreshFooter();

    private bool IsBusy() => SignIn.Stage == SignInStage.Working || Permissions.IsSaving;

    private void RefreshFooter()
    {
        OnPropertyChanged(nameof(PrimaryText));
        PrimaryCommand.NotifyCanExecuteChanged();
        BackCommand.NotifyCanExecuteChanged();
    }
}
