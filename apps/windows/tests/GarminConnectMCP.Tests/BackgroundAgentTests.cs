using System.Xml.Linq;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class BackgroundAgentTests : IDisposable
{
    private readonly TempDirectory _temp = new();

    public void Dispose() => _temp.Dispose();

    private (BackgroundAgent Agent, FakeScheduledTasks Tasks) Create()
    {
        var tasks = new FakeScheduledTasks();
        return (new BackgroundAgent(tasks, new AppStateStore(_temp.File("app-state.json"))), tasks);
    }

    [Fact]
    public void Registers_on_launch_unless_switched_off_and_the_choice_sticks()
    {
        var (agent, tasks) = Create();
        Assert.True(agent.EnsureRegistered());
        Assert.True(tasks.Present);

        Assert.False(agent.SetOn(false));
        Assert.False(tasks.Present);
        Assert.True(agent.TurnedOff);
        Assert.False(agent.EnsureRegistered());
        Assert.False(tasks.Present);

        Assert.True(agent.SetOn(true));
        Assert.False(agent.TurnedOff);
        Assert.True(agent.EnsureRegistered());
    }

    [Fact]
    public void Unregistering_for_uninstall_records_no_choice()
    {
        var (agent, tasks) = Create();
        agent.EnsureRegistered();
        agent.Unregister();
        Assert.False(tasks.Present);
        Assert.False(agent.TurnedOff);
        Assert.True(agent.EnsureRegistered());
    }

    [Fact]
    public void Unsupported_platforms_report_off()
    {
        var (agent, tasks) = Create();
        tasks.IsSupported = false;
        Assert.False(agent.IsAvailable);
        Assert.False(agent.EnsureRegistered());
        Assert.False(agent.IsOn);
        Assert.Equal(0, tasks.Creates);
    }

    [Fact]
    public void The_task_runs_the_windowless_app_at_logon_and_hourly_as_the_user()
    {
        const string app = @"C:\Users\Jo & Co\AppData\Local\Programs\GarminConnectMCP\Garmin Connect MCP.exe";
        XNamespace ns = "http://schemas.microsoft.com/windows/2004/02/mit/task";
        foreach (var atLogon in new[] { true, false })
        {
            var xml = XDocument.Parse(KeepaliveTask.Xml(app, @"PC\Jo", new DateTime(2026, 12, 3, 10, 0, 0), atLogon));
            var root = xml.Root!;
            var exec = root.Element(ns + "Actions")!.Element(ns + "Exec")!;
            Assert.Equal(app, exec.Element(ns + "Command")!.Value);
            Assert.Equal(LaunchOptions.KeepaliveFlag, exec.Element(ns + "Arguments")!.Value);
            var triggers = root.Element(ns + "Triggers")!;
            Assert.Equal("PT1H", triggers.Element(ns + "TimeTrigger")!.Element(ns + "Repetition")!.Element(ns + "Interval")!.Value);
            Assert.Equal("2026-12-03T10:00:00", triggers.Element(ns + "TimeTrigger")!.Element(ns + "StartBoundary")!.Value);
            Assert.Equal(atLogon, triggers.Element(ns + "LogonTrigger") is not null);
            var principal = root.Element(ns + "Principals")!.Element(ns + "Principal")!;
            Assert.Equal(@"PC\Jo", principal.Element(ns + "UserId")!.Value);
            Assert.Equal("InteractiveToken", principal.Element(ns + "LogonType")!.Value);
            Assert.Equal("LeastPrivilege", principal.Element(ns + "RunLevel")!.Value);
            Assert.Equal("true", root.Element(ns + "Settings")!.Element(ns + "StartWhenAvailable")!.Value);
        }
    }

    [Theory]
    [InlineData("Jo", "Garmin Connect MCP keep-alive (Jo)")]
    [InlineData(@"bad:name\x", "Garmin Connect MCP keep-alive (bad_name_x)")]
    [InlineData("", "Garmin Connect MCP keep-alive (user)")]
    public void Task_names_are_per_user_and_valid(string user, string expected) => Assert.Equal(expected, KeepaliveTask.Name(user));

    [Fact]
    public void The_installer_and_app_agree_on_the_agent_switches()
    {
        var script = File.ReadAllText(RepoFiles.Path("packaging", "windows", "installer.nsi"));
        Assert.Contains(LaunchOptions.RegisterAgentFlag, script, StringComparison.Ordinal);
        Assert.Contains(LaunchOptions.UnregisterAgentFlag, script, StringComparison.Ordinal);
    }
}

public sealed class MainWindowBackgroundTests
{
    [Fact]
    public async Task Opening_the_main_window_turns_the_background_agent_on()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync();
        Assert.True(vm.IsBackgroundAgentAvailable);
        Assert.True(vm.KeepConnectedInBackground);
        Assert.True(harness.Tasks.Present);
        Assert.Equal("Keep Garmin connected in the background", vm.BackgroundAgentTitle);
    }

    [Fact]
    public async Task The_switch_turns_the_agent_off_and_on()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync();

        vm.KeepConnectedInBackground = false;
        await OnboardingViewModelTests.WaitForAsync(() => !harness.Tasks.Present && harness.Services.Agent!.TurnedOff);

        vm.KeepConnectedInBackground = true;
        await OnboardingViewModelTests.WaitForAsync(() => harness.Tasks.Present);
        Assert.False(vm.HasBackgroundAgentError);
        Assert.False(harness.Services.Agent!.TurnedOff);
    }

    [Fact]
    public async Task A_failing_switch_shows_an_error_and_the_real_state()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        harness.Tasks.CreateWorks = false;
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync();
        Assert.False(vm.KeepConnectedInBackground);

        vm.KeepConnectedInBackground = true;
        await OnboardingViewModelTests.WaitForAsync(() => vm.HasBackgroundAgentError);
        Assert.False(vm.KeepConnectedInBackground);
    }

    [Fact]
    public async Task An_ai_app_running_the_old_engine_asks_to_restart_claude_to_finish_updating()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        harness.Platform.PreviousEngineRunning = true;
        harness.Platform.Running = true;
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync(previousVersion: "0.9.0");

        Assert.True(vm.RestartToFinishUpdate);
        Assert.Equal("Restart Claude to finish updating", vm.FinishUpdateTitle);
        Assert.Contains("still using the previous version", vm.FinishUpdateText);
        Assert.True(vm.ShowRestartClaudeForUpdate);
        Assert.False(vm.HasUpdatedNotice);

        await vm.RestartClaudeCommand.ExecuteAsync(null);
        Assert.Contains("Claude needs to restart to use the new version", harness.Dialogs.Confirmations.Single().Message);
        Assert.Contains("launch:claude-desktop", harness.Log.Entries);
        Assert.False(vm.RestartToFinishUpdate);
    }

    [Fact]
    public async Task Without_old_engines_an_update_is_just_announced()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        var vm = new MainViewModel(harness.Services, harness.Updates);
        await vm.InitializeAsync(previousVersion: "0.9.0");
        Assert.False(vm.RestartToFinishUpdate);
        Assert.True(vm.HasUpdatedNotice);
        Assert.Equal("Garmin Connect MCP was updated to version 1.0.0.", vm.UpdatedNotice);
        Assert.False(vm.ShowRestartClaudeForUpdate);
    }
}

public sealed class AutoUpdateSwitchTests
{
    [Fact]
    public async Task With_automatic_updates_off_the_update_waits_for_install_now()
    {
        var state = SampleData.WithUpdate();
        state.InstallerPath = PreviewScenes.SampleInstallerPath;
        var harness = new TestHarness(state);
        var updates = new UpdateManager(harness.Services, harness.Installer, _ => true) { AutoInstall = false };
        await updates.CheckAsync(force: false);
        Assert.True(updates.IsReady);
        Assert.Equal("Version 1.1.0 is ready to install.", updates.NoticeText);
        var idle = new IdleSnapshot(TimeSpan.FromHours(1), TimeSpan.FromHours(1), IsMinimized: true, IsBusy: false, HasOpenDialog: false, IsOnboarding: false);
        Assert.False(updates.ShouldInstallWhenIdle(idle));
        Assert.False(updates.TryInstall(UpdateInstallTrigger.Closing));
        Assert.True(updates.TryInstall(UpdateInstallTrigger.Manual));
    }

    [Fact]
    public async Task Background_updates_respect_the_switch()
    {
        var harness = new TestHarness(SampleData.WithUpdate());
        var result = await BackgroundUpdate.RunAsync(harness.Services.Engine, harness.Installer, () => false, autoUpdate: false);
        Assert.Equal(BackgroundUpdateOutcome.Disabled, result.Outcome);
        Assert.Equal(0, result.ExitCode);
        Assert.Empty(harness.EngineCalls);
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("1", true)]
    [InlineData("0", false)]
    [InlineData(" Off ", false)]
    [InlineData("no", false)]
    [InlineData("false", false)]
    public void The_variable_matches_the_engine(string? value, bool enabled)
    {
        Assert.Equal(enabled, LaunchOptions.IsEnabled(value));
        Assert.Equal(enabled, LaunchOptions.Parse([], name => name == LaunchOptions.AutoUpdateVariable ? value : null).AutoUpdate);
    }

    [Fact]
    public void Keepalive_and_agent_switches_are_headless()
    {
        Assert.True(LaunchOptions.Parse([LaunchOptions.KeepaliveFlag], _ => null) is { Keepalive: true, IsHeadless: true });
        Assert.True(LaunchOptions.Parse([LaunchOptions.RegisterAgentFlag], _ => null) is { RegisterBackgroundAgent: true, IsHeadless: true });
        Assert.True(LaunchOptions.Parse([LaunchOptions.UnregisterAgentFlag], _ => null) is { UnregisterBackgroundAgent: true, IsHeadless: true });
        Assert.False(LaunchOptions.Parse([LaunchOptions.AfterUpdateFlag], _ => null).IsHeadless);
    }
}
