using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class SignInViewModelTests
{
    [Fact]
    public async Task Garmin_sign_in_exchanges_the_ticket_in_the_chosen_region()
    {
        var harness = new TestHarness();
        harness.SignInWindow.Returns(SignInWindowResult.Authenticated(TestHarness.FakeTicket, "https://mobile.integration.garmin.cn/gcm/ios"));
        var vm = new SignInViewModel(harness.Services, Regions.Global) { SelectedRegion = RegionOption.China };
        AccountInfo? signedIn = null;
        vm.SignedIn += (_, account) => signedIn = account;

        await vm.SignInWithGarminCommand.ExecuteAsync(null);

        Assert.Equal(SignInStage.Success, vm.Stage);
        Assert.Equal("Signed in as Jordan Lee", vm.SignedInText);
        Assert.Equal("JL", vm.Initials);
        Assert.NotNull(signedIn);
        Assert.Equal(Regions.China, harness.SignInWindow.Shown.Single().Region);
        Assert.Equal(["sso-config", "login-ticket"], harness.EngineCalls);
        Assert.Equal(Regions.China, (await harness.StatusAsync()).Account.Account!.Region);
    }

    [Fact]
    public async Task Cancelling_the_window_changes_nothing()
    {
        var harness = new TestHarness();
        harness.SignInWindow.Returns(SignInWindowResult.Cancelled());
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        await vm.SignInWithGarminCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Choose, vm.Stage);
        Assert.False(vm.HasError);
        Assert.DoesNotContain("login-ticket", harness.EngineCalls);
    }

    [Fact]
    public async Task A_window_failure_shows_the_banner_and_try_again_reopens_it()
    {
        var harness = new TestHarness();
        harness.SignInWindow.Returns(SignInWindowResult.Failed("Couldn't reach Garmin. Check your connection."), TestHarness.Ticket());
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        await vm.SignInWithGarminCommand.ExecuteAsync(null);
        Assert.True(vm.HasError);
        Assert.Equal("Couldn't reach Garmin. Check your connection.", vm.ErrorMessage);

        await vm.TryAgainCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Success, vm.Stage);
        Assert.False(vm.HasError);
        Assert.Equal(2, harness.SignInWindow.Shown.Count);
    }

    [Fact]
    public async Task An_expired_ticket_is_explained()
    {
        var harness = new TestHarness();
        harness.SignInWindow.Returns(TestHarness.Ticket("ST-x"));
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        await vm.SignInWithGarminCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Choose, vm.Stage);
        Assert.Equal(EngineErrorCodes.InvalidTicket, vm.ErrorCode);
        Assert.Contains("try again", vm.ErrorMessage, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Password_sign_in_succeeds_and_clears_the_password()
    {
        var harness = new TestHarness();
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        Assert.False(vm.SignInWithPasswordCommand.CanExecute(null));
        vm.ShowPasswordFormCommand.Execute(null);
        Assert.Equal(SignInStage.Password, vm.Stage);
        vm.Email = " runner@example.com ";
        Assert.False(vm.SignInWithPasswordCommand.CanExecute(null));
        vm.Password = "secret";
        Assert.True(vm.SignInWithPasswordCommand.CanExecute(null));

        await vm.SignInWithPasswordCommand.ExecuteAsync(null);

        Assert.Equal(SignInStage.Success, vm.Stage);
        Assert.Equal("", vm.Password);
        Assert.Equal("Continue", vm.PrimaryText);
    }

    [Fact]
    public async Task Wrong_password_keeps_the_form_open_with_the_engine_message()
    {
        var harness = new TestHarness();
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        vm.ShowPasswordFormCommand.Execute(null);
        vm.Email = "bad@example.com";
        vm.Password = "wrong";
        await vm.SignInWithPasswordCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Password, vm.Stage);
        Assert.Equal(EngineErrorCodes.InvalidCredentials, vm.ErrorCode);
        Assert.Contains("did not accept", vm.ErrorMessage);
        Assert.Equal("bad@example.com", vm.Email);
        Assert.Equal("", vm.Password);

        await vm.TryAgainCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Password, vm.Stage);
        Assert.False(vm.HasError);
        Assert.Empty(harness.SignInWindow.Shown);
    }

    [Fact]
    public async Task Two_step_verification_allows_retrying_the_code()
    {
        var harness = new TestHarness();
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        vm.ShowPasswordFormCommand.Execute(null);
        vm.Email = "mfa@example.com";
        vm.Password = "secret";
        await vm.SignInWithPasswordCommand.ExecuteAsync(null);

        Assert.Equal(SignInStage.Mfa, vm.Stage);
        Assert.Equal("Enter the code Garmin sent you (email)", vm.MfaPrompt);
        Assert.Equal("Verify", vm.PrimaryText);
        vm.MfaCode = "12";
        Assert.False(vm.VerifyCodeCommand.CanExecute(null));
        vm.MfaCode = "000000";
        await vm.VerifyCodeCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Mfa, vm.Stage);
        Assert.Equal(EngineErrorCodes.InvalidMfa, vm.ErrorCode);
        Assert.Equal("", vm.MfaCode);

        vm.MfaCode = "123 456";
        await vm.VerifyCodeCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Success, vm.Stage);
    }

    [Fact]
    public async Task An_expired_verification_goes_back_to_the_password_form()
    {
        var harness = new TestHarness();
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        vm.ShowPasswordFormCommand.Execute(null);
        vm.Email = "mfa@example.com";
        vm.Password = "secret";
        await vm.SignInWithPasswordCommand.ExecuteAsync(null);
        harness.State.PendingChallenge = "something-else-entirely";
        vm.MfaCode = "123456";
        await vm.VerifyCodeCommand.ExecuteAsync(null);
        Assert.Equal(SignInStage.Password, vm.Stage);
        Assert.Equal(EngineErrorCodes.MfaExpired, vm.ErrorCode);
    }

    [Fact]
    public async Task Captcha_suggests_and_retries_with_garmins_own_page()
    {
        var harness = new TestHarness();
        harness.SignInWindow.Returns(TestHarness.Ticket());
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        vm.ShowPasswordFormCommand.Execute(null);
        vm.Email = "captcha@example.com";
        vm.Password = "secret";
        await vm.SignInWithPasswordCommand.ExecuteAsync(null);
        Assert.Equal(EngineErrorCodes.CaptchaRequired, vm.ErrorCode);
        Assert.Contains("Sign in with Garmin", vm.ErrorMessage);

        await vm.TryAgainCommand.ExecuteAsync(null);
        Assert.Single(harness.SignInWindow.Shown);
        Assert.Equal(SignInStage.Success, vm.Stage);
    }

    [Fact]
    public async Task Back_inside_the_step_returns_to_the_choice()
    {
        var harness = new TestHarness();
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        Assert.False(vm.HandleBack());
        vm.ShowPasswordFormCommand.Execute(null);
        vm.Password = "typed";
        Assert.True(vm.HandleBack());
        Assert.Equal(SignInStage.Choose, vm.Stage);
        Assert.Equal("", vm.Password);
        await Task.CompletedTask;
    }

    [Fact]
    public void An_existing_account_starts_on_the_signed_in_card()
    {
        var vm = new SignInViewModel(new TestHarness().Services, Regions.Global, new AccountInfo { FullName = "Ana María Pérez" });
        Assert.Equal(SignInStage.Success, vm.Stage);
        Assert.Equal("Signed in as Ana María Pérez", vm.SignedInText);
        Assert.Equal("AP", vm.Initials);
    }

    [Fact]
    public async Task Engine_failures_while_loading_the_page_are_shown()
    {
        var harness = new TestHarness();
        harness.State.Failures["sso-config"] = new() { Code = EngineErrorCodes.EngineCrashed, Message = "Garmin Connect MCP stopped unexpectedly." };
        var vm = new SignInViewModel(harness.Services, Regions.Global);
        await vm.SignInWithGarminCommand.ExecuteAsync(null);
        Assert.Equal("Garmin Connect MCP stopped unexpectedly.", vm.ErrorMessage);
        Assert.Empty(harness.SignInWindow.Shown);
        Assert.True(vm.SignInWithGarminCommand.CanExecute(null));
    }
}
