using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Text;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class DisplayTests
{
    [Theory]
    [InlineData("Jordan Lee", "JL")]
    [InlineData("  jordan   van der lee ", "JL")]
    [InlineData("Madonna", "M")]
    [InlineData("\u00c9milie Dupont", "\u00c9D")]
    [InlineData("\u5f20\u4f1f", "\u5f20")]
    [InlineData("(Test) Runner", "R")]
    [InlineData("", "?")]
    [InlineData(null, "?")]
    public void Initials(string? name, string expected) => Assert.Equal(expected, Display.Initials(name));

    [Fact]
    public void Joins_names_naturally()
    {
        Assert.Equal("", Display.JoinNames([]));
        Assert.Equal("Claude Desktop", Display.JoinNames(["Claude Desktop"]));
        Assert.Equal("Claude Desktop and Cursor", Display.JoinNames(["Claude Desktop", "Cursor"]));
        Assert.Equal("Claude Desktop, Cursor and VS Code", Display.JoinNames(["Claude Desktop", "Cursor", "VS Code"]));
    }

    [Fact]
    public void Short_names_and_error_wording()
    {
        Assert.Equal("Claude", Display.ShortAppName(ClientIds.ClaudeDesktop, "Claude Desktop"));
        Assert.Equal("Cursor", Display.ShortAppName("cursor", "Cursor"));
        Assert.Equal("Plain engine text", Display.ErrorMessage(new EngineException("network", "Plain engine text")));
        Assert.Contains("Sign in with Garmin", Display.ErrorMessage(new EngineException(EngineErrorCodes.CaptchaRequired, "x")));
    }

    [Fact]
    public void Latency_text_handles_missing_activity()
    {
        Assert.Equal("Garmin responded in 95 ms", Display.LatencyAndActivity(new ConnectionTestResult { LatencyMs = 95.4 }));
        Assert.Equal("Garmin responded in 95 ms \u00b7 Last activity: Yoga", Display.LatencyAndActivity(new ConnectionTestResult { LatencyMs = 95, LastActivity = new ActivitySummary { Name = "Yoga", DistanceKm = 0 } }));
    }
}

public sealed class PermissionsViewModelTests
{
    [Fact]
    public void Copy_and_default_selection_match_the_spec()
    {
        var vm = new PermissionsViewModel(new TestHarness().Services, null, saveOnChange: false);
        Assert.Equal(["View only", "View and make changes", "Full access"], vm.Options.Select(option => option.Title));
        Assert.Equal("Recommended", vm.Options[1].Badge);
        Assert.Equal(PermissionLevels.Write, vm.Selected);
        Assert.Equal("You can change this any time. Your AI app will still ask before it uses Garmin.", vm.Note);
        Assert.Equal("View and make changes, recommended", vm.Options[1].AccessibleName);
    }

    [Fact]
    public void Selection_is_exclusive()
    {
        var vm = new PermissionsViewModel(new TestHarness().Services, PermissionLevels.Read, saveOnChange: false);
        vm.Options[2].IsSelected = true;
        Assert.Equal(PermissionLevels.Full, vm.Selected);
        Assert.Single(vm.Options, option => option.IsSelected);
    }
}

public sealed class AppStateStoreTests
{
    [Fact]
    public void Detects_the_first_launch_after_an_update()
    {
        using var temp = new TempDirectory();
        var store = new AppStateStore(temp.File("state/app-state.json"));
        Assert.Null(store.RecordLaunch("1.0.0"));
        Assert.Null(store.RecordLaunch("1.0.0"));
        Assert.Equal("1.0.0", store.RecordLaunch("1.1.0"));
        Assert.Null(store.RecordLaunch("1.1.0"));
    }

    [Fact]
    public void Remembers_the_window_state_across_a_silent_update_once()
    {
        using var temp = new TempDirectory();
        var store = new AppStateStore(temp.File("app-state.json"));
        Assert.Null(store.TakeResumeState(TimeSpan.FromMinutes(10)));
        store.SaveResumeState(minimized: true, activate: false);
        Assert.Equal(new ResumeState(Minimized: true, Activate: false), store.TakeResumeState(TimeSpan.FromMinutes(10)));
        Assert.Null(store.TakeResumeState(TimeSpan.FromMinutes(10)));
        store.SaveResumeState(minimized: false, activate: true);
        Assert.Equal(new ResumeState(Minimized: false, Activate: true), store.TakeResumeState(TimeSpan.FromMinutes(10)));
        store.SaveResumeState(minimized: false, activate: false);
        Assert.Null(store.TakeResumeState(TimeSpan.FromMinutes(-1)));
    }

    [Fact]
    public void A_corrupt_state_file_is_ignored()
    {
        using var temp = new TempDirectory();
        File.WriteAllText(temp.File("app-state.json"), "{not json");
        Assert.Null(new AppStateStore(temp.File("app-state.json")).RecordLaunch("1.0.0"));
    }
}

public sealed class LaunchOptionsTests
{
    private static Func<string, string?> Env(Dictionary<string, string> values) => name => values.GetValueOrDefault(name);

    [Fact]
    public void Screenshot_directory_from_arguments_or_environment()
    {
        Assert.Equal(Path.GetFullPath("shots"), LaunchOptions.Parse(["--screenshot", "shots"], Env(new())).ScreenshotDirectory);
        Assert.Equal(Path.GetFullPath("other"), LaunchOptions.Parse(["--screenshot=other"], Env(new())).ScreenshotDirectory);
        Assert.Equal(Path.GetFullPath("env-shots"), LaunchOptions.Parse([], Env(new() { [LaunchOptions.ScreenshotVariable] = "env-shots" })).ScreenshotDirectory);
        Assert.False(LaunchOptions.Parse([], Env(new())).IsScreenshotMode);
    }

    [Fact]
    public void Background_update_and_after_update_switches()
    {
        var options = LaunchOptions.Parse(["--background-update"], Env(new()));
        Assert.True(options.BackgroundUpdate);
        Assert.False(options.AfterUpdate);
        Assert.False(options.IsScreenshotMode);
        Assert.True(LaunchOptions.Parse(["--after-update"], Env(new())).AfterUpdate);
        Assert.False(LaunchOptions.Parse([], Env(new())).BackgroundUpdate);
    }

    [Fact]
    public void Sign_in_autotest()
    {
        Assert.True(LaunchOptions.Parse([], Env(new() { [LaunchOptions.AutotestVariable] = "signin" })).IsSignInAutotest);
        Assert.False(LaunchOptions.Parse([], Env(new() { [LaunchOptions.AutotestVariable] = "other" })).IsSignInAutotest);
        Assert.False(LaunchOptions.Parse([], Env(new())).IsSignInAutotest);
    }
}

public sealed class EngineLocationTests
{
    [Fact]
    public void Uses_the_override_or_the_engine_next_to_the_app()
    {
        var app = Path.Combine(Path.GetTempPath(), "app");
        Assert.Equal(Path.Combine(app, EngineLocation.ExecutableName), EngineLocation.Resolve(app, _ => null).FileName);
        var custom = Path.Combine(Path.GetTempPath(), "custom", "engine");
        var location = EngineLocation.Resolve(app, name => name == EngineLocation.OverrideVariable ? $"\"{custom}\"" : null);
        Assert.Equal(custom, location.FileName);
        Assert.Empty(location.PrefixArguments);
    }
}

public sealed class ClaudeDesktopTests
{
    private static bool NoFiles(string path) => false;

    [Theory]
    [InlineData(@"C:\Users\Jo\AppData\Local\AnthropicClaude\app-0.14.10\claude.exe", true)]
    [InlineData(@"C:\Users\Jo\AppData\Local\Programs\Claude\Claude.exe", true)]
    [InlineData(@"C:\Program Files\WindowsApps\Claude_0.14.10.0_x64__pzs8sxrjxfjjc\app\Claude.exe", true)]
    [InlineData(@"C:\Users\Jo\.local\bin\claude.exe", false)]
    [InlineData(@"C:\Users\Jo\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\claude.exe", false)]
    [InlineData(@"C:\Tools\claude.exe", false)]
    [InlineData(@"C:\Users\Jo\AppData\Local\AnthropicClaude\app-0.14.10\Update.exe", false)]
    [InlineData(null, false)]
    public void Tells_claude_desktop_apart_from_claude_code(string? path, bool expected) =>
        Assert.Equal(expected, ClaudeDesktop.IsDesktopExecutable(path, NoFiles));

    [Fact]
    public void Recognises_other_electron_installs_by_their_app_asar()
    {
        Assert.True(ClaudeDesktop.IsDesktopExecutable(@"D:\Apps\Claude\claude.exe", path => path == @"D:\Apps\Claude\resources\app.asar"));
    }

    [Fact]
    public void Prefers_the_squirrel_launcher_then_running_path_then_the_store_app()
    {
        const string local = @"C:\Users\Jo\AppData\Local";
        var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { local + @"\AnthropicClaude\claude.exe", @"D:\Apps\Claude\claude.exe" };
        var candidates = ClaudeDesktop.LaunchCandidates(local, [@"D:\Apps\Claude\claude.exe"], existing.Contains);
        Assert.Equal(local + @"\AnthropicClaude\claude.exe", candidates[0].FileName);
        Assert.Equal(@"D:\Apps\Claude\claude.exe", candidates[1].FileName);
        Assert.Equal("explorer.exe", candidates[^1].FileName);
        Assert.Equal(@"shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude", candidates[^1].Arguments);
    }

    [Fact]
    public void Store_installs_relaunch_through_their_app_id()
    {
        const string running = @"C:\Program Files\WindowsApps\Claude_0.14.10.0_x64__pzs8sxrjxfjjc\app\Claude.exe";
        var candidates = ClaudeDesktop.LaunchCandidates(@"C:\Users\Jo\AppData\Local", [running], _ => true,
            path => path.EndsWith(@"Claude_0.14.10.0_x64__pzs8sxrjxfjjc\AppxManifest.xml", StringComparison.Ordinal)
                ? "<Package><Applications><Application Id=\"ClaudeApp\" Executable=\"app\\Claude.exe\"/></Applications></Package>"
                : null);
        Assert.DoesNotContain(candidates, candidate => candidate.FileName == running);
        Assert.Equal(@"shell:AppsFolder\Claude_pzs8sxrjxfjjc!ClaudeApp", candidates[^1].Arguments);
    }
}
