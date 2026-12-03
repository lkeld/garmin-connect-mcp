using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class ShellViewModelTests
{
    private static ShellViewModel Shell(TestHarness harness, bool autotest = false, string? previousVersion = null) =>
        new(harness.Services, harness.Updates, autotest, previousVersion);

    [Fact]
    public async Task First_run_starts_the_wizard_at_welcome()
    {
        var harness = new TestHarness(SampleData.FirstRun());
        var shell = Shell(harness);
        Assert.IsType<LoadingViewModel>(shell.Current);
        await shell.StartAsync();
        var onboarding = Assert.IsType<OnboardingViewModel>(shell.Current);
        Assert.Equal(OnboardingStep.Welcome, onboarding.Step);
        Assert.Equal("Welcome", shell.WindowTitle);
        Assert.True(shell.IsBusy);
        Assert.Equal(["status", "repair-clients"], harness.EngineCalls);
    }

    [Fact]
    public async Task Completed_onboarding_opens_the_main_window()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        var shell = Shell(harness, previousVersion: "0.9.0");
        await shell.StartAsync();
        var main = Assert.IsType<MainViewModel>(shell.Current);
        Assert.Equal(ShellViewModel.AppTitle, shell.WindowTitle);
        Assert.True(shell.IsMainVisible);
        Assert.False(shell.IsBusy);
        Assert.True(main.HasUpdatedNotice);
    }

    [Theory]
    [InlineData(false, false, false, OnboardingStep.Welcome)]
    [InlineData(true, false, false, OnboardingStep.Permissions)]
    [InlineData(true, true, false, OnboardingStep.SignIn)]
    [InlineData(false, false, true, OnboardingStep.SignIn)]
    public void The_wizard_starts_where_it_is_needed(bool connected, bool needsReauth, bool completed, OnboardingStep expected)
    {
        var status = new EngineStatus
        {
            Account = new AccountStatus { Connected = connected, NeedsReauth = needsReauth },
            Settings = new EngineSettings { OnboardingCompleted = completed },
        };
        Assert.Equal(expected, ShellViewModel.StartStep(status));
    }

    [Fact]
    public async Task Finishing_the_wizard_and_signing_out_switch_screens()
    {
        var state = SampleData.FirstRun();
        state.Connected = true;
        var harness = new TestHarness(state);
        var shell = Shell(harness);
        await shell.StartAsync();
        var onboarding = Assert.IsType<OnboardingViewModel>(shell.Current);
        Assert.Equal(OnboardingStep.Permissions, onboarding.Step);

        onboarding.GoTo(OnboardingStep.Success);
        await onboarding.PrimaryCommand.ExecuteAsync(null);
        await OnboardingViewModelTests.WaitForAsync(() => shell.Current is MainViewModel { Status: not null });

        var main = (MainViewModel)shell.Current;
        await main.SignOutCommand.ExecuteAsync(null);
        await OnboardingViewModelTests.WaitForAsync(() => shell.Current is OnboardingViewModel);
        Assert.Equal(OnboardingStep.SignIn, ((OnboardingViewModel)shell.Current).Step);
    }

    [Fact]
    public async Task Engine_failures_at_startup_offer_try_again()
    {
        var harness = new TestHarness(SampleData.SignedIn());
        harness.State.Failures["status"] = new() { Code = EngineErrorCodes.EngineMissing, Message = "Garmin Connect MCP is missing one of its parts." };
        var shell = Shell(harness);
        await shell.StartAsync();
        var error = Assert.IsType<StartupErrorViewModel>(shell.Current);
        Assert.Equal("Garmin Connect MCP is missing one of its parts.", error.Message);

        await error.RetryCommand.ExecuteAsync(null);
        Assert.IsType<MainViewModel>(shell.Current);
    }

    [Fact]
    public async Task The_sign_in_autotest_opens_garmins_page_and_reports_success()
    {
        var harness = new TestHarness(SampleData.FirstRun());
        harness.SignInWindow.Returns(TestHarness.Ticket());
        var shell = Shell(harness, autotest: true);
        AutotestResult? result = null;
        shell.AutotestFinished += (_, value) => result = value;

        await shell.StartAsync();

        Assert.NotNull(result);
        Assert.Equal(0, result.ExitCode);
        Assert.Equal("signed in as Jordan Lee", result.Message);
        Assert.Single(harness.SignInWindow.Shown);
        Assert.True(harness.State.Connected);
    }

    [Fact]
    public async Task The_sign_in_autotest_fails_when_the_window_gives_up()
    {
        var harness = new TestHarness(SampleData.FirstRun());
        harness.SignInWindow.Returns(SignInWindowResult.Failed("Couldn't reach Garmin. Check your connection."));
        var shell = Shell(harness, autotest: true);
        AutotestResult? result = null;
        shell.AutotestFinished += (_, value) => result = value;

        await shell.StartAsync();

        Assert.Equal(1, result!.ExitCode);
        Assert.Equal("Couldn't reach Garmin. Check your connection.", result.Message);
    }

    [Fact]
    public async Task Autotest_is_silent_unless_requested()
    {
        var harness = new TestHarness(SampleData.FirstRun());
        var shell = Shell(harness);
        var raised = false;
        shell.AutotestFinished += (_, _) => raised = true;
        await shell.StartAsync();
        Assert.False(raised);
        Assert.Empty(harness.SignInWindow.Shown);
    }
}

public sealed class PreviewScenesTests
{
    [Fact]
    public async Task Every_screen_is_available_in_the_expected_state()
    {
        var scenes = await PreviewScenes.CreateAsync();
        Assert.Equal(scenes.Count, scenes.Select(scene => scene.Name).Distinct().Count());
        Assert.All(scenes.Where(scene => scene.Kind == PreviewKind.Window), scene => Assert.NotNull(scene.Shell));

        OnboardingViewModel Onboarding(string name) => Assert.IsType<OnboardingViewModel>(scenes.Single(scene => scene.Name == name).Shell!.Current);
        MainViewModel Main(string name) => Assert.IsType<MainViewModel>(scenes.Single(scene => scene.Name == name).Shell!.Current);

        Assert.Equal(OnboardingStep.Welcome, Onboarding("01-welcome").Step);
        Assert.Equal(SignInStage.Choose, Onboarding("02-sign-in").SignIn.Stage);
        Assert.Equal(SignInStage.Password, Onboarding("03-sign-in-password").SignIn.Stage);
        Assert.Equal(SignInStage.Mfa, Onboarding("04-sign-in-code").SignIn.Stage);
        Assert.True(Onboarding("05-sign-in-error").SignIn.HasError);
        Assert.Equal(SignInStage.Success, Onboarding("06-signed-in").SignIn.Stage);
        Assert.Equal(OnboardingStep.SignIn, Onboarding("06-signed-in").Step);
        Assert.Equal(OnboardingStep.Permissions, Onboarding("07-permissions").Step);
        var apps = Onboarding("08-connect-apps").Apps;
        Assert.True(apps.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop).HasRestartHint);
        Assert.True(apps.Clients.Single(row => row.Id == "chatgpt-codex").HasRestartHint);
        Assert.True(apps.HasDeveloperTools);
        Assert.True(Onboarding("09-connect-apps-empty").Apps.ShowEmptyState);
        Assert.Equal("Garmin is ready in Claude Desktop and Cursor.", Onboarding("10-done").Success.Body);
        Assert.True(Main("11-main").HasTestResult);
        Assert.True(Main("12-main-update-ready").Updates.IsReady);
        Assert.True(Main("13-main-needs-sign-in").NeedsSignIn);
        Assert.True(Main("14-main-finish-update").ShowRestartClaudeForUpdate);
        Assert.True(Main("15-main-updated").HasUpdatedNotice);
        Assert.True(Main("11-main").KeepConnectedInBackground);
        Assert.Equal(SignInPreviewState.Offline, scenes.Single(scene => scene.Name == "16-sign-in-window-offline").SignInState);
        Assert.Equal(SignInPreviewState.RuntimeMissing, scenes.Single(scene => scene.Name == "17-sign-in-window-no-webview2").SignInState);
        Assert.Equal("Restart Claude?", scenes.Single(scene => scene.Name == "18-restart-claude").Dialog!.Title);
        Assert.True(scenes.Single(scene => scene.Name == "19-sign-out").Dialog!.IsDestructive);
    }
}

public sealed class RegistryConsistencyTests
{
    private sealed record RegistryClient(string Id, string Name, int Tier, string Restart, string RestartHint, bool OnWindows);

    /// <summary>Reads src/clients/registry.ts so the sample data (screenshots, tests) never drifts from the engine.</summary>
    private static List<RegistryClient> ReadRegistry()
    {
        var source = File.ReadAllText(RepoFiles.Path("src", "clients", "registry.ts")).Replace("\r\n", "\n", StringComparison.Ordinal);
        var start = source.IndexOf("export const CLIENTS", StringComparison.Ordinal);
        Assert.True(start >= 0, "CLIENTS not found in registry.ts");
        var body = source[start..];
        var blocks = System.Text.RegularExpressions.Regex.Split(body, @"\n  \{\n").Skip(1);
        var clients = new List<RegistryClient>();
        foreach (var block in blocks)
        {
            string Match(string pattern) => System.Text.RegularExpressions.Regex.Match(block, pattern).Groups[1].Value;
            var id = Match(@"id: '([^']+)'");
            if (id.Length == 0) continue;
            var platforms = Match(@"platforms: ([^,\n]+(?:\][^,\n]*)?)");
            clients.Add(new RegistryClient(
                id,
                Match(@"name: '([^']+)'"),
                int.Parse(Match(@"tier: (\d)"), System.Globalization.CultureInfo.InvariantCulture),
                Match(@"restart: '([a-z]+)'"),
                Match(@"restartHint: '((?:[^'\\]|\\.)*)'"),
                platforms.Trim() == "ALL" || platforms.Contains("'win32'", StringComparison.Ordinal)));
        }

        return clients;
    }

    [Fact]
    public void Sample_apps_match_the_engine_registry_on_windows()
    {
        var registry = ReadRegistry().Where(client => client.OnWindows).ToList();
        Assert.NotEmpty(registry);
        var samples = SampleEngineState.DefaultClients();
        Assert.Equal(registry.Select(client => client.Id), samples.Select(client => client.Id));
        foreach (var (expected, sample) in registry.Zip(samples))
        {
            Assert.Equal(expected.Name, sample.Name);
            Assert.Equal(expected.Tier, sample.Tier);
            Assert.Equal(expected.Restart, sample.Restart);
            Assert.Equal(expected.RestartHint, sample.RestartHint);
        }
    }

    [Fact]
    public void Restart_kinds_are_the_ones_the_app_understands()
    {
        var known = new[] { RestartKinds.Required, RestartKinds.Automatic, RestartKinds.Session, RestartKinds.Refresh };
        Assert.All(ReadRegistry(), client => Assert.Contains(client.Restart, known));
        Assert.All(ReadRegistry(), client => Assert.False(string.IsNullOrWhiteSpace(client.RestartHint), client.Id));
    }

    [Fact]
    public void Claude_desktop_is_the_app_that_can_be_restarted()
    {
        var claude = ReadRegistry().Single(client => client.Id == ClientIds.ClaudeDesktop);
        Assert.Equal(RestartKinds.Required, claude.Restart);
        Assert.Equal(1, claude.Tier);
    }
}
