using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class MainViewModelTests
{
    private static async Task<(TestHarness Harness, MainViewModel Vm)> StartAsync(SampleEngineState? state = null, string? previousVersion = null)
    {
        var harness = new TestHarness(state ?? SampleData.SignedIn());
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync(previousVersion);
        return (harness, vm);
    }

    [Fact]
    public async Task Shows_the_connected_account()
    {
        var (harness, vm) = await StartAsync();
        Assert.Equal("Jordan Lee", vm.AccountName);
        Assert.Equal("JL", vm.Initials);
        Assert.Equal("Garmin Connect \u00b7 International", vm.AccountSubtitle);
        Assert.True(vm.IsConnected);
        Assert.False(vm.NeedsSignIn);
        Assert.Equal("Connected", vm.AccountStatusText);
        Assert.Equal("Version 1.0.0", vm.VersionText);
        Assert.Equal(["repair-clients", "status"], harness.EngineCalls.Take(2));
        Assert.Contains("clients", harness.EngineCalls);
        Assert.Contains(vm.Clients.Clients, row => row.Id == ClientIds.ClaudeDesktop && row.IsConnected);
    }

    [Fact]
    public async Task Needing_sign_in_offers_sign_in_again_in_the_same_region()
    {
        var state = SampleData.NeedsSignIn();
        state.Region = Regions.China;
        var (harness, vm) = await StartAsync(state);
        Assert.True(vm.NeedsSignIn);
        Assert.Equal("Sign-in needed", vm.AccountStatusText);
        Assert.Equal("Garmin Connect \u00b7 China", vm.AccountSubtitle);
        Assert.True(vm.HasReauthReason);

        harness.SignInWindow.Returns(TestHarness.Ticket());
        await vm.SignInAgainCommand.ExecuteAsync(null);

        Assert.Equal(Regions.China, harness.SignInWindow.Shown.Single().Region);
        Assert.False(vm.NeedsSignIn);
        Assert.Equal("Connected", vm.AccountStatusText);
    }

    [Fact]
    public async Task Test_connection_reports_latency_and_the_last_activity()
    {
        var (_, vm) = await StartAsync();
        await vm.TestConnectionCommand.ExecuteAsync(null);
        Assert.False(vm.TestFailed);
        Assert.Equal("Garmin responded in 182 ms \u00b7 Last activity: Morning Run, 10.01 km", vm.TestResult);
    }

    [Fact]
    public async Task Test_connection_shows_errors()
    {
        var (harness, vm) = await StartAsync();
        harness.State.Failures["test"] = new() { Code = EngineErrorCodes.Network, Message = "Could not reach Garmin." };
        await vm.TestConnectionCommand.ExecuteAsync(null);
        Assert.True(vm.TestFailed);
        Assert.Equal("Could not reach Garmin.", vm.TestResult);
    }

    [Fact]
    public async Task Sign_out_asks_first()
    {
        var (harness, vm) = await StartAsync();
        var signedOut = false;
        vm.SignedOut += (_, _) => signedOut = true;
        harness.Dialogs.Answer(false);
        await vm.SignOutCommand.ExecuteAsync(null);
        Assert.False(signedOut);
        Assert.True(harness.State.Connected);

        await vm.SignOutCommand.ExecuteAsync(null);
        var request = harness.Dialogs.Confirmations.Last();
        Assert.Equal("Sign out of Garmin?", request.Title);
        Assert.Equal("Your AI apps will lose access until you sign in again.", request.Message);
        Assert.True(request.IsDestructive);
        Assert.True(signedOut);
        Assert.False(harness.State.Connected);
        Assert.Equal(1, harness.Platform.ClearSignInDataCalls);
    }

    [Fact]
    public async Task Permissions_are_saved_as_soon_as_they_change_and_reverted_on_failure()
    {
        var (harness, vm) = await StartAsync();
        vm.Permissions.Options.Single(option => option.Id == PermissionLevels.Full).IsSelected = true;
        await OnboardingViewModelTests.WaitForAsync(() => harness.State.Permissions == PermissionLevels.Full);
        Assert.Equal(PermissionLevels.Full, vm.Permissions.Selected);

        harness.State.Failures["set-settings"] = new() { Message = "Could not save settings" };
        vm.Permissions.Options.Single(option => option.Id == PermissionLevels.Read).IsSelected = true;
        await OnboardingViewModelTests.WaitForAsync(() => vm.Permissions.HasError);
        await OnboardingViewModelTests.WaitForAsync(() => vm.Permissions.Selected == PermissionLevels.Full);
        Assert.Equal("Could not save settings", vm.Permissions.ErrorMessage);
        Assert.Single(vm.Permissions.Options, option => option.IsSelected);
    }

    [Fact]
    public async Task About_actions()
    {
        var (harness, vm) = await StartAsync();
        vm.OpenDataFolderCommand.Execute(null);
        Assert.Equal(harness.State.DataDir, Assert.Single(harness.Platform.OpenedFolders));
        await vm.CopyDiagnosticsCommand.ExecuteAsync(null);
        Assert.Contains("\"version\"", Assert.Single(harness.Platform.Copied));
        vm.OpenHelpCommand.Execute(null);
        Assert.Equal(MainViewModel.HelpUrl, harness.Platform.OpenedUrls.Last());
    }

    [Fact]
    public async Task Check_for_updates_downloads_quietly_and_reports_the_result()
    {
        var (harness, vm) = await StartAsync();
        await vm.CheckForUpdatesCommand.ExecuteAsync(null);
        Assert.Equal("You're up to date (1.0.0).", vm.UpdateStatus);
        Assert.False(vm.Updates.IsNoticeVisible);

        harness.State.LatestVersion = "1.1.0";
        harness.State.InstallerPath = Core.Samples.PreviewScenes.SampleInstallerPath;
        await vm.CheckForUpdatesCommand.ExecuteAsync(null);
        Assert.Equal("Version 1.1.0 is ready. It installs automatically when Garmin Connect MCP is idle or closed.", vm.UpdateStatus);
        Assert.True(vm.Updates.IsReady);
        Assert.True(vm.Updates.IsNoticeVisible);
        Assert.Empty(harness.Dialogs.Confirmations);
        Assert.Empty(harness.Installer.Started);
    }

    [Fact]
    public async Task Copies_not_installed_by_the_setup_program_explain_how_to_update()
    {
        var state = SampleData.WithUpdate();
        state.InstallKind = "standalone";
        var (harness, vm) = await StartAsync(state);
        await vm.CheckForUpdatesCommand.ExecuteAsync(null);
        Assert.StartsWith("Version 1.1.0 is available. Run `garmin-connect-mcp update`", vm.UpdateStatus);
        Assert.DoesNotContain("download-update", harness.EngineCalls);
        Assert.False(vm.Updates.IsNoticeVisible);
    }

    [Fact]
    public async Task Busy_work_is_reported_for_idle_detection()
    {
        var (_, vm) = await StartAsync();
        Assert.False(vm.IsBusy);
        vm.Clients.Clients[0].IsBusy = true;
        Assert.True(vm.IsBusy);
    }

    [Fact]
    public async Task Engine_problems_at_startup_are_shown()
    {
        var state = SampleData.SignedIn();
        var harness = new TestHarness(state);
        state.Failures["status"] = new() { Code = EngineErrorCodes.EngineCrashed, Message = "Garmin Connect MCP stopped unexpectedly." };
        state.Failures["repair-clients"] = new() { Message = "ignored" };
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync();
        Assert.Equal("Garmin Connect MCP stopped unexpectedly.", vm.LoadError);
    }
}

public sealed class UpdateManagerTests
{
    private static TestHarness WithReadyUpdate()
    {
        var state = SampleData.WithUpdate();
        state.InstallerPath = Core.Samples.PreviewScenes.SampleInstallerPath;
        return new TestHarness(state);
    }

    [Fact]
    public async Task An_available_update_is_downloaded_and_waits_without_asking()
    {
        var harness = WithReadyUpdate();
        var updates = harness.Updates;
        Assert.False(updates.IsNoticeVisible);

        var check = await updates.CheckAsync(force: false);

        Assert.True(check!.Available);
        Assert.Equal(UpdateStage.Ready, updates.Stage);
        Assert.True(updates.IsReady);
        Assert.Equal("1.1.0", updates.PendingVersion);
        Assert.Equal("Version 1.1.0 is ready. It installs automatically when Garmin Connect MCP is idle or closed.", updates.NoticeText);
        Assert.True(updates.HasNotes);
        Assert.Equal(["check-update", "download-update"], harness.EngineCalls);
        Assert.Empty(harness.Dialogs.Confirmations);
        Assert.Empty(harness.Installer.Started);
    }

    [Fact]
    public async Task A_second_check_does_not_download_the_same_version_again()
    {
        var harness = WithReadyUpdate();
        await harness.Updates.CheckAsync(force: false);
        await harness.Updates.CheckAsync(force: true);
        Assert.Equal(["check-update", "download-update", "check-update"], harness.EngineCalls);
        Assert.True(harness.Updates.IsReady);
    }

    [Theory]
    [InlineData(UpdateInstallTrigger.Idle, InstallerRelaunch.Always)]
    [InlineData(UpdateInstallTrigger.Manual, InstallerRelaunch.Always)]
    [InlineData(UpdateInstallTrigger.Closing, InstallerRelaunch.Never)]
    public async Task Installing_runs_the_setup_in_update_mode(UpdateInstallTrigger trigger, InstallerRelaunch relaunch)
    {
        var harness = WithReadyUpdate();
        var updates = harness.Updates;
        await updates.CheckAsync(force: false);
        UpdateInstallTrigger? raised = null;
        updates.InstallerStarted += (_, value) => raised = value;

        Assert.True(updates.TryInstall(trigger));

        Assert.Equal((Core.Samples.PreviewScenes.SampleInstallerPath, relaunch), Assert.Single(harness.Installer.Started));
        Assert.Equal(trigger, raised);
        Assert.Equal(UpdateStage.Installing, updates.Stage);
        Assert.False(updates.TryInstall(trigger));
    }

    [Fact]
    public async Task Install_now_is_only_possible_when_an_update_is_ready()
    {
        var harness = WithReadyUpdate();
        Assert.False(harness.Updates.InstallNowCommand.CanExecute(null));
        Assert.False(harness.Updates.TryInstall(UpdateInstallTrigger.Closing));
        await harness.Updates.CheckAsync(force: false);
        Assert.True(harness.Updates.InstallNowCommand.CanExecute(null));
        harness.Updates.InstallNowCommand.Execute(null);
        Assert.Equal(InstallerRelaunch.Always, Assert.Single(harness.Installer.Started).Relaunch);
    }

    [Fact]
    public async Task Idle_installs_happen_only_when_nobody_is_using_the_app()
    {
        var harness = WithReadyUpdate();
        var idle = new IdleSnapshot(TimeSpan.FromMinutes(10), TimeSpan.FromMinutes(10), IsMinimized: false, IsBusy: false, HasOpenDialog: false, IsOnboarding: false);
        Assert.False(harness.Updates.ShouldInstallWhenIdle(idle));
        await harness.Updates.CheckAsync(force: false);
        Assert.True(harness.Updates.ShouldInstallWhenIdle(idle));
        Assert.False(harness.Updates.ShouldInstallWhenIdle(idle with { IsBusy = true }));
    }

    [Fact]
    public async Task Download_failures_are_silent_and_retried_on_the_next_check()
    {
        var harness = WithReadyUpdate();
        harness.State.Failures["download-update"] = new() { Message = "The download is corrupted (checksum mismatch); try again" };
        await harness.Updates.CheckAsync(force: true);
        Assert.Equal(UpdateStage.Failed, harness.Updates.Stage);
        Assert.False(harness.Updates.IsNoticeVisible);
        Assert.Equal("The download is corrupted (checksum mismatch); try again", harness.Updates.LastError);
        Assert.Empty(harness.Dialogs.Messages);

        await harness.Updates.CheckAsync(force: true);
        Assert.True(harness.Updates.IsReady);
    }

    [Fact]
    public async Task Unverified_or_missing_installers_are_never_run()
    {
        var harness = WithReadyUpdate();
        harness.ExistingFiles.Clear();
        await harness.Updates.CheckAsync(force: true);
        Assert.Equal(UpdateStage.Failed, harness.Updates.Stage);
        Assert.False(harness.Updates.TryInstall(UpdateInstallTrigger.Manual));
        Assert.Empty(harness.Installer.Started);
    }

    [Fact]
    public async Task A_failed_installer_start_keeps_the_app_running()
    {
        var harness = WithReadyUpdate();
        harness.Installer.Works = false;
        await harness.Updates.CheckAsync(force: false);
        var raised = false;
        harness.Updates.InstallerStarted += (_, _) => raised = true;
        Assert.False(harness.Updates.TryInstall(UpdateInstallTrigger.Idle));
        Assert.False(raised);
        Assert.Equal(UpdateStage.Failed, harness.Updates.Stage);
    }

    [Fact]
    public async Task Copies_that_cannot_update_themselves_do_not_download()
    {
        var state = SampleData.WithUpdate();
        state.InstallKind = "standalone";
        var harness = new TestHarness(state);
        var check = await harness.Updates.CheckAsync(force: true);
        Assert.True(check!.Available);
        Assert.False(UpdateManager.CanSelfUpdate(check));
        Assert.Equal(UpdateStage.None, harness.Updates.Stage);
        Assert.Equal(["check-update"], harness.EngineCalls);
    }

    [Fact]
    public async Task Check_errors_are_remembered_but_not_shown()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        harness.State.Failures["check-update"] = new() { Code = EngineErrorCodes.Network, Message = "offline" };
        Assert.Null(await harness.Updates.CheckAsync(force: true));
        Assert.Equal("offline", harness.Updates.LastError);
        Assert.False(harness.Updates.IsNoticeVisible);
        Assert.Equal(UpdateStage.None, harness.Updates.Stage);
    }

    [Fact]
    public async Task Periodic_checks_run_once_immediately_and_stop_when_cancelled()
    {
        var harness = WithReadyUpdate();
        using var cancellation = new CancellationTokenSource();
        var loop = harness.Updates.RunPeriodicChecksAsync(cancellation.Token);
        await OnboardingViewModelTests.WaitForAsync(() => harness.Updates.IsReady);
        await cancellation.CancelAsync();
        await loop.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(["check-update", "download-update"], harness.EngineCalls);
    }
}
