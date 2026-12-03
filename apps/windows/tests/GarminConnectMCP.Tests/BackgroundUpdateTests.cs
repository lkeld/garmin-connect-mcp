using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class BackgroundUpdateTests
{
    private static TestHarness Harness(Action<SampleEngineState>? arrange = null)
    {
        var state = SampleData.WithUpdate();
        state.InstallerPath = PreviewScenes.SampleInstallerPath;
        arrange?.Invoke(state);
        return new TestHarness(state);
    }

    private static Task<BackgroundUpdateResult> RunAsync(TestHarness harness, Func<bool>? isAppOpen = null) =>
        BackgroundUpdate.RunAsync(harness.Services.Engine, harness.Installer, isAppOpen ?? (() => false), fileExists: harness.ExistingFiles.Contains);

    [Fact]
    public async Task Downloads_verifies_and_starts_the_installer_letting_it_decide_about_reopening()
    {
        var harness = Harness();
        var result = await RunAsync(harness);
        Assert.Equal(BackgroundUpdateOutcome.InstallerStarted, result.Outcome);
        Assert.Equal(0, result.ExitCode);
        Assert.Equal((PreviewScenes.SampleInstallerPath, InstallerRelaunch.Auto), Assert.Single(harness.Installer.Started));
        Assert.Equal(["check-update", "download-update"], harness.EngineCalls);
    }

    [Fact]
    public async Task Leaves_updates_to_the_app_when_its_window_is_open()
    {
        var harness = Harness();
        var result = await RunAsync(harness, () => true);
        Assert.Equal(BackgroundUpdateOutcome.DeferredToApp, result.Outcome);
        Assert.Empty(harness.EngineCalls);
        Assert.Empty(harness.Installer.Started);
    }

    [Fact]
    public async Task An_app_opened_during_the_download_installs_it_itself()
    {
        var harness = Harness();
        var calls = 0;
        var result = await RunAsync(harness, () => ++calls > 1);
        Assert.Equal(BackgroundUpdateOutcome.DeferredToApp, result.Outcome);
        Assert.Contains("download-update", harness.EngineCalls);
        Assert.Empty(harness.Installer.Started);
    }

    [Fact]
    public async Task Nothing_happens_when_up_to_date()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        var result = await RunAsync(harness);
        Assert.Equal(BackgroundUpdateOutcome.UpToDate, result.Outcome);
        Assert.Equal(0, result.ExitCode);
        Assert.Equal(["check-update"], harness.EngineCalls);
    }

    [Fact]
    public async Task Copies_not_installed_by_the_setup_program_are_left_alone()
    {
        var harness = Harness(state => state.InstallKind = "standalone");
        var result = await RunAsync(harness);
        Assert.Equal(BackgroundUpdateOutcome.NotSupported, result.Outcome);
        Assert.Equal(0, result.ExitCode);
        Assert.DoesNotContain("download-update", harness.EngineCalls);
    }

    [Fact]
    public async Task Failures_exit_with_an_error_and_never_run_unverified_files()
    {
        var harness = Harness(state => state.Failures["download-update"] = new() { Message = "The update is not signed by the Garmin Connect MCP release key; refusing to install it" });
        var result = await RunAsync(harness);
        Assert.Equal(BackgroundUpdateOutcome.Failed, result.Outcome);
        Assert.Equal(1, result.ExitCode);
        Assert.Contains("not signed", result.Message);
        Assert.Empty(harness.Installer.Started);

        var missing = Harness();
        missing.ExistingFiles.Clear();
        Assert.Equal(BackgroundUpdateOutcome.Failed, (await RunAsync(missing)).Outcome);
        Assert.Empty(missing.Installer.Started);

        var offline = Harness(state => state.Failures["check-update"] = new() { Code = EngineErrorCodes.Network, Message = "offline" });
        Assert.Equal(1, (await RunAsync(offline)).ExitCode);
    }

    [Fact]
    public async Task An_installer_that_cannot_start_is_an_error()
    {
        var harness = Harness();
        harness.Installer.Works = false;
        var result = await RunAsync(harness);
        Assert.Equal(BackgroundUpdateOutcome.Failed, result.Outcome);
    }
}

public sealed class InstallerCommandTests
{
    [Theory]
    [InlineData(InstallerRelaunch.Auto, "/S /UPDATE")]
    [InlineData(InstallerRelaunch.Always, "/S /UPDATE /RELAUNCH")]
    [InlineData(InstallerRelaunch.Never, "/S /UPDATE /NORELAUNCH")]
    public void Arguments_match_the_installer(InstallerRelaunch relaunch, string expected) =>
        Assert.Equal(expected, InstallerCommand.Arguments(relaunch));

    [Fact]
    public void Only_executables_are_treated_as_installers()
    {
        Assert.True(InstallerCommand.IsInstallerPath(PreviewScenes.SampleInstallerPath));
        Assert.False(InstallerCommand.IsInstallerPath(@"C:\updates\garmin-connect-mcp-linux-x64"));
        Assert.False(InstallerCommand.IsInstallerPath(""));
        Assert.False(InstallerCommand.IsInstallerPath(null));
    }

    [Fact]
    public void The_installer_script_understands_the_same_switches_and_names()
    {
        var script = File.ReadAllText(RepoFiles.Path("packaging", "windows", "installer.nsi"));
        foreach (var flag in new[] { InstallerCommand.UpdateFlag, InstallerCommand.RelaunchFlag, InstallerCommand.NoRelaunchFlag, Core.Services.LaunchOptions.AfterUpdateFlag })
        {
            Assert.Contains(flag, script, StringComparison.Ordinal);
        }

        Assert.Contains(Core.Services.AppIdentity.UiMutexName, script, StringComparison.Ordinal);
        Assert.Contains(Core.Services.AppIdentity.SetupMutexName, script, StringComparison.Ordinal);
        Assert.Contains(Core.Services.AppIdentity.InstallFolderName, script, StringComparison.Ordinal);
        Assert.Contains(Core.Services.AppIdentity.AppExecutableName, script, StringComparison.Ordinal);
        Assert.Contains("{\"kind\":\"windows-setup\"}", script, StringComparison.Ordinal);
    }
}

public sealed class IdlePolicyTests
{
    private static readonly IdleSnapshot Away = new(TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5), IsMinimized: false, IsBusy: false, HasOpenDialog: false, IsOnboarding: false);

    [Fact]
    public void Installs_when_nobody_has_touched_the_computer_for_a_while() => Assert.True(IdlePolicy.IsIdle(Away));

    [Fact]
    public void Waits_while_someone_is_using_the_computer_and_the_window_is_visible() =>
        Assert.False(IdlePolicy.IsIdle(Away with { SinceLastInputSystemWide = TimeSpan.FromSeconds(5) }));

    [Fact]
    public void Installs_when_the_app_is_parked_minimized()
    {
        var minimized = Away with { SinceLastInputSystemWide = TimeSpan.FromSeconds(5), IsMinimized = true };
        Assert.True(IdlePolicy.IsIdle(minimized));
        Assert.False(IdlePolicy.IsIdle(minimized with { SinceLastInputInApp = TimeSpan.FromSeconds(20) }));
    }

    [Theory]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(false, false, true)]
    public void Never_interrupts_work_dialogs_or_the_first_run_wizard(bool busy, bool dialog, bool onboarding) =>
        Assert.False(IdlePolicy.IsIdle(Away with { IsBusy = busy, HasOpenDialog = dialog, IsOnboarding = onboarding }));
}
