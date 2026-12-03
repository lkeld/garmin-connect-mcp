using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class OnboardingViewModelTests
{
    private static async Task<(TestHarness Harness, OnboardingViewModel Vm)> StartAsync(SampleEngineState? state = null, OnboardingStep start = OnboardingStep.Welcome)
    {
        var harness = new TestHarness(state);
        var vm = new OnboardingViewModel(harness.Services, await harness.StatusAsync(), start);
        return (harness, vm);
    }

    [Fact]
    public async Task The_whole_wizard_from_welcome_to_done()
    {
        var (harness, vm) = await StartAsync();
        harness.SignInWindow.Returns(TestHarness.Ticket());
        var completed = false;
        vm.Completed += (_, _) => completed = true;

        Assert.Equal("Welcome", vm.WindowTitle);
        Assert.Equal(OnboardingStep.Welcome, vm.Step);
        Assert.False(vm.ShowBack);
        Assert.False(vm.BackCommand.CanExecute(null));
        Assert.Equal("Get Started", vm.PrimaryText);
        Assert.Same(vm.Welcome, vm.CurrentPage);
        Assert.Equal([true, false, false, false], vm.Dots.Select(dot => dot.IsCurrent));

        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.SignIn, vm.Step);
        Assert.Equal("Sign in with Garmin", vm.PrimaryText);
        Assert.Equal("Step 2 of 4", vm.StepText);

        // Signing in moves on automatically (the delay is zero in tests).
        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.Permissions, vm.Step);
        Assert.Equal(PermissionLevels.Write, vm.Permissions.Selected);
        vm.Permissions.Options.Single(option => option.Id == PermissionLevels.Read).IsSelected = true;
        Assert.DoesNotContain("set-settings", harness.EngineCalls);

        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.ConnectApps, vm.Step);
        Assert.Equal(PermissionLevels.Read, harness.State.Permissions);
        await WaitForAsync(() => vm.Apps.HasLoaded);
        Assert.Equal("Skip for now", vm.PrimaryText);

        var cursor = vm.Apps.Clients.Single(row => row.Id == "cursor");
        await cursor.ConnectCommand.ExecuteAsync(null);
        Assert.True(cursor.IsConnected);
        Assert.Equal("Continue", vm.PrimaryText);

        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.Success, vm.Step);
        Assert.False(vm.ShowStepIndicator);
        Assert.Equal("Garmin is ready in Cursor.", vm.Success.Body);
        Assert.Equal("Done", vm.PrimaryText);

        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.True(completed);
        Assert.True(harness.State.OnboardingCompleted);
    }

    [Fact]
    public async Task Back_walks_through_the_steps_and_sign_in_forms()
    {
        var (_, vm) = await StartAsync(start: OnboardingStep.SignIn);
        vm.SignIn.ShowPasswordFormCommand.Execute(null);
        Assert.Equal("Sign In", vm.PrimaryText);
        vm.BackCommand.Execute(null);
        Assert.Equal(OnboardingStep.SignIn, vm.Step);
        Assert.Equal(SignInStage.Choose, vm.SignIn.Stage);
        vm.BackCommand.Execute(null);
        Assert.Equal(OnboardingStep.Welcome, vm.Step);
    }

    [Fact]
    public async Task Primary_is_disabled_until_the_password_form_is_filled()
    {
        var (_, vm) = await StartAsync(start: OnboardingStep.SignIn);
        vm.SignIn.ShowPasswordFormCommand.Execute(null);
        Assert.False(vm.PrimaryCommand.CanExecute(null));
        vm.SignIn.Email = "runner@example.com";
        vm.SignIn.Password = "secret";
        Assert.True(vm.PrimaryCommand.CanExecute(null));
        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.Permissions, vm.Step);
    }

    [Fact]
    public async Task Already_signed_in_shows_the_account_and_continue()
    {
        var state = SampleData.FirstRun();
        state.Connected = true;
        var (harness, vm) = await StartAsync(state, OnboardingStep.SignIn);
        Assert.Equal(SignInStage.Success, vm.SignIn.Stage);
        Assert.Equal("Continue", vm.PrimaryText);
        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.Permissions, vm.Step);
        Assert.Empty(harness.SignInWindow.Shown);
    }

    [Fact]
    public async Task An_account_that_needs_sign_in_starts_at_the_choice()
    {
        var (_, vm) = await StartAsync(SampleData.NeedsSignIn(), OnboardingStep.SignIn);
        Assert.Equal(SignInStage.Choose, vm.SignIn.Stage);
    }

    [Fact]
    public async Task A_failed_permission_save_stays_on_the_step()
    {
        var (harness, vm) = await StartAsync(start: OnboardingStep.Permissions);
        harness.State.Failures["set-settings"] = new() { Code = "error", Message = "Disk full" };
        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal(OnboardingStep.Permissions, vm.Step);
        Assert.Equal("Disk full", vm.Permissions.ErrorMessage);
    }

    [Fact]
    public async Task No_installed_apps_shows_the_empty_state()
    {
        var state = SampleData.FirstRun();
        foreach (var client in state.Clients) client.Installed = false;
        var (harness, vm) = await StartAsync(state, OnboardingStep.ConnectApps);
        await WaitForAsync(() => vm.Apps.HasLoaded);
        Assert.True(vm.Apps.ShowEmptyState);
        Assert.Equal("No AI apps found yet. Install Claude Desktop, then come back here.", vm.Apps.EmptyStateText);
        vm.Apps.GetClaudeCommand.Execute(null);
        Assert.Equal("https://claude.ai/download", Assert.Single(harness.Platform.OpenedUrls));
        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.Equal("Garmin is ready. Connect an AI app any time from Garmin Connect MCP.", vm.Success.Body);
    }

    [Fact]
    public async Task Finishing_reports_engine_errors()
    {
        var (harness, vm) = await StartAsync(start: OnboardingStep.Success);
        harness.State.Failures["complete-onboarding"] = new() { Message = "Could not save settings" };
        var completed = false;
        vm.Completed += (_, _) => completed = true;
        await vm.PrimaryCommand.ExecuteAsync(null);
        Assert.False(completed);
        Assert.Equal("Could not save settings", vm.FinishError);
    }

    [Fact]
    public void Welcome_copy_matches_the_spec()
    {
        var welcome = new WelcomeViewModel();
        Assert.Equal("Bring your Garmin data to your AI", welcome.Title);
        Assert.Equal(["Answers from your real data", "Plans that land on your watch", "Private by design"], welcome.Features.Select(feature => feature.Title));
        Assert.Equal("Unofficial app · not affiliated with Garmin", welcome.Footnote);
    }

    internal static async Task WaitForAsync(Func<bool> condition)
    {
        for (var attempt = 0; attempt < 200 && !condition(); attempt++) await Task.Delay(10);
        Assert.True(condition(), "condition not met in time");
    }
}
