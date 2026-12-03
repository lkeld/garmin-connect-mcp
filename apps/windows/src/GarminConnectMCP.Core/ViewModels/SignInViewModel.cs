using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Text;

namespace GarminConnectMCP.Core.ViewModels;

public enum SignInStage
{
    /// <summary>"Sign in with Garmin" (Garmin's own page) is the main action.</summary>
    Choose,

    /// <summary>Inline email + password form.</summary>
    Password,

    /// <summary>Verification code form after <c>login-password</c> answered <c>mfa</c>.</summary>
    Mfa,

    /// <summary>The engine is finishing the sign-in.</summary>
    Working,

    /// <summary>Signed in; shows the account card.</summary>
    Success,
}

/// <summary>Onboarding step 2: "Sign in to Garmin Connect".</summary>
public sealed partial class SignInViewModel : ObservableObject
{
    private readonly AppServices _services;
    private string? _challenge;
    private bool _lastAttemptUsedPassword;
    private SignInStage _stageBeforeWork = SignInStage.Choose;
    private bool _garminFlowActive;

    public SignInViewModel(AppServices services, string? region, AccountInfo? signedInAccount = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        SelectedRegion = RegionOption.For(region);
        Email = "";
        Password = "";
        MfaCode = "";
        if (signedInAccount is not null)
        {
            Account = signedInAccount;
            Stage = SignInStage.Success;
        }
        else
        {
            Stage = SignInStage.Choose;
        }
    }

    public string Title => "Sign in to Garmin Connect";

    public string Body => "You'll sign in on Garmin's own page. Two-step verification works as usual.";

    public string BusyText => "Finishing sign-in…";

    public IReadOnlyList<RegionOption> RegionOptions => RegionOption.All;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsChoosing), nameof(IsPasswordForm), nameof(IsMfaForm), nameof(IsWorking), nameof(IsSignedIn),
        nameof(IsInputEnabled), nameof(ShowRegionPicker), nameof(PrimaryText))]
    [NotifyCanExecuteChangedFor(nameof(SignInWithGarminCommand), nameof(SignInWithPasswordCommand), nameof(VerifyCodeCommand),
        nameof(ShowPasswordFormCommand), nameof(ShowGarminSignInCommand), nameof(TryAgainCommand))]
    public partial SignInStage Stage { get; set; }

    [ObservableProperty]
    public partial RegionOption SelectedRegion { get; set; }

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(SignInWithPasswordCommand))]
    public partial string Email { get; set; }

    /// <summary>Held only until the engine has it; cleared after every attempt.</summary>
    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(SignInWithPasswordCommand))]
    public partial string Password { get; set; }

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(VerifyCodeCommand))]
    public partial string MfaCode { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(MfaPrompt))]
    public partial string? MfaMethod { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasError))]
    public partial string? ErrorMessage { get; set; }

    [ObservableProperty]
    public partial string? ErrorCode { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(SignedInText), nameof(AccountName), nameof(Initials), nameof(AccountSubtitle))]
    public partial AccountInfo? Account { get; set; }

    public bool IsChoosing => Stage == SignInStage.Choose;

    public bool IsPasswordForm => Stage == SignInStage.Password;

    public bool IsMfaForm => Stage == SignInStage.Mfa;

    public bool IsWorking => Stage == SignInStage.Working;

    public bool IsSignedIn => Stage == SignInStage.Success;

    public bool IsInputEnabled => Stage != SignInStage.Working;

    public bool ShowRegionPicker => Stage is SignInStage.Choose or SignInStage.Password;

    public bool HasError => !string.IsNullOrEmpty(ErrorMessage);

    public string MfaPrompt => $"Enter the code Garmin sent you ({MethodLabel(MfaMethod)})";

    public string AccountName => Account?.BestName ?? "";

    public string SignedInText => $"Signed in as {AccountName}";

    public string Initials => Display.Initials(Account?.FullName ?? Account?.DisplayName);

    public string AccountSubtitle => $"Garmin Connect · {Regions.DisplayName(Account?.Region ?? SelectedRegion.Id)}";

    public string PasswordNote => "Your password is sent only to Garmin and is never saved.";

    /// <summary>Label of the wizard's primary button for the current stage.</summary>
    public string PrimaryText => (Stage == SignInStage.Working ? _stageBeforeWork : Stage) switch
    {
        SignInStage.Password => "Sign In",
        SignInStage.Mfa => "Verify",
        SignInStage.Success => "Continue",
        _ => "Sign in with Garmin",
    };

    /// <summary>Raised after a successful sign-in (the wizard moves on after a short pause).</summary>
    public event EventHandler<AccountInfo>? SignedIn;

    /// <summary>Goes back inside the step (form → choice). Returns false when there is nothing to undo.</summary>
    public bool HandleBack()
    {
        if (Stage is not (SignInStage.Password or SignInStage.Mfa)) return false;
        ClearError();
        _challenge = null;
        MfaCode = "";
        Password = "";
        Stage = SignInStage.Choose;
        return true;
    }

    private bool CanSignInWithGarmin() => Stage == SignInStage.Choose && !_garminFlowActive;

    [RelayCommand(CanExecute = nameof(CanSignInWithGarmin))]
    private async Task SignInWithGarminAsync()
    {
        if (_garminFlowActive) return;
        _lastAttemptUsedPassword = false;
        ClearError();
        var region = SelectedRegion.Id;
        SetGarminFlowActive(true);
        try
        {
            var config = await _services.Engine.GetSsoConfigAsync(region);
            var result = await _services.SignInWindow.ShowAsync(config);
            switch (result.Outcome)
            {
                case SignInWindowOutcome.Cancelled:
                    return;
                case SignInWindowOutcome.Failed:
                    ShowError(EngineErrorCodes.Network, result.Message ?? "Couldn't reach Garmin. Check your connection.");
                    return;
            }

            if (string.IsNullOrWhiteSpace(result.Ticket))
            {
                ShowError(EngineErrorCodes.InvalidTicket, "Garmin didn't finish the sign-in. Please try again.");
                return;
            }

            BeginWork();
            var account = await _services.Engine.LoginWithTicketAsync(result.Ticket, region, result.ServiceUrl ?? config.ServiceUrl);
            Succeed(account);
        }
        catch (EngineException exception)
        {
            Fail(exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            Unexpected(exception);
        }
        finally
        {
            SetGarminFlowActive(false);
        }
    }

    private void SetGarminFlowActive(bool active)
    {
        _garminFlowActive = active;
        SignInWithGarminCommand.NotifyCanExecuteChanged();
        ShowPasswordFormCommand.NotifyCanExecuteChanged();
        TryAgainCommand.NotifyCanExecuteChanged();
    }

    private bool CanShowPasswordForm() => Stage == SignInStage.Choose && !_garminFlowActive;

    /// <summary>"Sign in with email and password instead".</summary>
    [RelayCommand(CanExecute = nameof(CanShowPasswordForm))]
    private void ShowPasswordForm()
    {
        ClearError();
        Stage = SignInStage.Password;
    }

    private bool CanShowGarminSignIn() => Stage is SignInStage.Password or SignInStage.Mfa;

    /// <summary>Back to "Sign in with Garmin" from the password form.</summary>
    [RelayCommand(CanExecute = nameof(CanShowGarminSignIn))]
    private void ShowGarminSignIn() => HandleBack();

    private bool CanSignInWithPassword() =>
        Stage == SignInStage.Password && !string.IsNullOrWhiteSpace(Email) && Email.Trim().Length >= 3 && !string.IsNullOrEmpty(Password);

    [RelayCommand(CanExecute = nameof(CanSignInWithPassword))]
    private async Task SignInWithPasswordAsync()
    {
        _lastAttemptUsedPassword = true;
        ClearError();
        var email = Email.Trim();
        var password = Password;
        BeginWork();
        try
        {
            var result = await _services.Engine.LoginWithPasswordAsync(email, password, SelectedRegion.Id);
            Password = "";
            if (result.NeedsMfa)
            {
                _challenge = result.Challenge;
                MfaMethod = result.Method;
                MfaCode = "";
                Stage = SignInStage.Mfa;
                return;
            }

            Succeed(result.Account!);
        }
        catch (EngineException exception)
        {
            Password = "";
            Fail(exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            Password = "";
            Unexpected(exception);
        }
    }

    private bool CanVerifyCode() => Stage == SignInStage.Mfa && MfaCode.Trim().Length >= 4;

    [RelayCommand(CanExecute = nameof(CanVerifyCode))]
    private async Task VerifyCodeAsync()
    {
        if (_challenge is null)
        {
            Stage = SignInStage.Password;
            ShowError(EngineErrorCodes.MfaExpired, "The verification step expired. Start the sign-in again.");
            return;
        }

        ClearError();
        var code = MfaCode.Trim().Replace(" ", "", StringComparison.Ordinal);
        BeginWork();
        try
        {
            var account = await _services.Engine.SubmitMfaAsync(_challenge, code);
            _challenge = null;
            MfaCode = "";
            Succeed(account);
        }
        catch (EngineException exception)
        {
            Fail(exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            Unexpected(exception);
        }
    }

    private bool CanTryAgain() => Stage != SignInStage.Working && !_garminFlowActive;

    /// <summary>The error banner's "Try Again".</summary>
    [RelayCommand(CanExecute = nameof(CanTryAgain))]
    private async Task TryAgainAsync()
    {
        var code = ErrorCode;
        ClearError();
        if (code == EngineErrorCodes.CaptchaRequired || !_lastAttemptUsedPassword)
        {
            // Garmin's own page handles CAPTCHA and every MFA method.
            _challenge = null;
            Stage = SignInStage.Choose;
            await SignInWithGarminAsync();
        }

        // Password and code errors: the form stays open (email kept) for another attempt.
    }

    private void BeginWork()
    {
        _stageBeforeWork = Stage;
        Stage = SignInStage.Working;
        OnPropertyChanged(nameof(PrimaryText));
    }

    private void Succeed(AccountInfo account)
    {
        Account = account;
        Stage = SignInStage.Success;
        _services.Log.Info("sign-in succeeded");
        SignedIn?.Invoke(this, account);
    }

    private void Fail(EngineException exception)
    {
        _services.Log.Warn($"sign-in failed: {exception.Code}");
        if (exception.Code is EngineErrorCodes.MfaExpired or "invalid_state") _challenge = null;
        Stage = exception.Code switch
        {
            EngineErrorCodes.InvalidMfa when _challenge is not null => SignInStage.Mfa,
            _ when _lastAttemptUsedPassword => SignInStage.Password,
            _ => SignInStage.Choose,
        };
        if (exception.Code == EngineErrorCodes.InvalidMfa) MfaCode = "";
        ShowError(exception.Code, Display.ErrorMessage(exception));
    }

    private void Unexpected(Exception exception)
    {
        _services.Log.Error("sign-in failed unexpectedly", exception);
        Stage = _lastAttemptUsedPassword ? SignInStage.Password : SignInStage.Choose;
        ShowError("error", "Something went wrong while signing in. Please try again.");
    }

    private void ShowError(string code, string message)
    {
        ErrorCode = code;
        ErrorMessage = message;
    }

    private void ClearError()
    {
        ErrorCode = null;
        ErrorMessage = null;
    }

    private static string MethodLabel(string? method) => method?.Trim().ToLowerInvariant() switch
    {
        null or "" => "email, text message or app",
        "email" => "email",
        "sms" or "phone" or "text" => "text message",
        "totp" or "app" or "authenticator" => "authenticator app",
        var other => other,
    };
}
