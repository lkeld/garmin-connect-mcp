using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

public sealed class ClientsViewModelTests
{
    private static async Task<(TestHarness Harness, ClientsViewModel Vm)> LoadAsync(SampleEngineState? state = null)
    {
        var harness = new TestHarness(state);
        var vm = new ClientsViewModel(harness.Services);
        await vm.LoadAsync();
        return (harness, vm);
    }

    [Fact]
    public async Task Lists_installed_apps_then_installed_developer_tools()
    {
        var (_, vm) = await LoadAsync();
        Assert.Equal(["claude-desktop", "chatgpt-codex", "vscode", "cursor"], vm.Clients.Select(row => row.Id));
        Assert.Equal("Developer tools (1)", vm.DeveloperToolsTitle);
        Assert.Equal(["gemini-cli"], vm.DeveloperTools.Select(row => row.Id));
        Assert.True(vm.HasDeveloperTools);
        Assert.True(vm.DeveloperTools.Single().IsDeveloperTool);
        Assert.False(vm.ShowEmptyState);
        Assert.True(vm.HasManualConfig);
        Assert.Contains("mcpServers", vm.ManualConfigJson);
    }

    [Fact]
    public async Task Configured_apps_stay_visible_even_if_no_longer_detected()
    {
        var state = SampleData.FirstRun();
        var zed = state.Clients.Single(client => client.Id == "zed");
        zed.Configured = true;
        var (_, vm) = await LoadAsync(state);
        var row = vm.Clients.Single(client => client.Id == "zed");
        Assert.True(row.ShowDisconnect);
        Assert.Equal("Connected", row.StatusText);
    }

    [Fact]
    public async Task Connecting_claude_when_it_is_not_running_just_connects_and_offers_a_restart()
    {
        var (harness, vm) = await LoadAsync();
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);
        Assert.Equal("Not connected", claude.StatusText);
        Assert.True(claude.ShowConnect);

        await claude.ConnectCommand.ExecuteAsync(null);

        Assert.True(claude.IsConnected);
        Assert.Equal("Connected", claude.StatusText);
        Assert.True(claude.HasRestartHint);
        Assert.Equal("Quit Claude completely (closing the window is not enough) and open it again.", claude.RestartHintText);
        Assert.True(claude.ShowRestartButton);
        Assert.Equal("Restart Claude", claude.RestartButtonText);
        Assert.Empty(harness.Dialogs.Confirmations);
        Assert.Equal(["Claude Desktop"], vm.ConnectedNames);
    }

    [Fact]
    public async Task Connecting_claude_while_it_runs_asks_closes_it_connects_and_reopens_it()
    {
        var (harness, vm) = await LoadAsync();
        harness.Platform.Running = true;
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);

        await claude.ConnectCommand.ExecuteAsync(null);

        var confirm = Assert.Single(harness.Dialogs.Confirmations);
        Assert.Equal("Restart Claude?", confirm.Title);
        Assert.Equal("Claude needs to restart to load Garmin. Restart Claude now?", confirm.Message);
        var sequence = harness.Log.Entries.SkipWhile(entry => !entry.StartsWith("confirm:", StringComparison.Ordinal)).ToList();
        Assert.Equal(["confirm:Restart Claude?:yes", "quit:claude-desktop", "engine:connect-client", "launch:claude-desktop"], sequence);
        Assert.True(claude.IsConnected);
        Assert.False(claude.ShowRestartHint);
        Assert.Equal("Claude restarted with Garmin.", claude.RestartStatus);
    }

    [Fact]
    public async Task Saying_not_now_changes_nothing()
    {
        var (harness, vm) = await LoadAsync();
        harness.Platform.Running = true;
        harness.Dialogs.Answer(false);
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);

        await claude.ConnectCommand.ExecuteAsync(null);

        Assert.False(claude.IsConnected);
        Assert.DoesNotContain("engine:connect-client", harness.Log.Entries);
        Assert.DoesNotContain(harness.Log.Entries, entry => entry.StartsWith("quit:", StringComparison.Ordinal));
        Assert.True(harness.Platform.Running);
    }

    [Fact]
    public async Task Claude_is_only_force_quit_after_asking_again()
    {
        var (harness, vm) = await LoadAsync();
        harness.Platform.Running = true;
        harness.Platform.GracefulQuitWorks = false;
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);

        await claude.ConnectCommand.ExecuteAsync(null);

        Assert.Equal(2, harness.Dialogs.Confirmations.Count);
        Assert.True(harness.Dialogs.Confirmations[1].IsDestructive);
        Assert.Equal("Force Quit", harness.Dialogs.Confirmations[1].ConfirmText);
        var sequence = harness.Log.Entries.SkipWhile(entry => !entry.StartsWith("confirm:", StringComparison.Ordinal)).ToList();
        Assert.Equal(["confirm:Restart Claude?:yes", "quit:claude-desktop", "confirm:Claude is still running:yes", "force-quit:claude-desktop", "engine:connect-client", "launch:claude-desktop"], sequence);
        Assert.True(claude.IsConnected);
    }

    [Fact]
    public async Task Declining_the_force_quit_leaves_claude_running_and_unchanged()
    {
        var (harness, vm) = await LoadAsync();
        harness.Platform.Running = true;
        harness.Platform.GracefulQuitWorks = false;
        harness.Dialogs.Answer(true, false);
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);

        await claude.ConnectCommand.ExecuteAsync(null);

        Assert.False(claude.IsConnected);
        Assert.DoesNotContain(harness.Log.Entries, entry => entry.StartsWith("force-quit:", StringComparison.Ordinal));
        Assert.DoesNotContain("engine:connect-client", harness.Log.Entries);
    }

    [Fact]
    public async Task Claude_is_reopened_even_when_connecting_fails()
    {
        var (harness, vm) = await LoadAsync();
        harness.Platform.Running = true;
        harness.State.Failures["connect-client"] = new() { Message = "Claude Desktop: The config file has a syntax error" };
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);

        await claude.ConnectCommand.ExecuteAsync(null);

        Assert.Equal("Claude Desktop: The config file has a syntax error", claude.ActionError);
        Assert.Contains("launch:claude-desktop", harness.Log.Entries);
        Assert.Null(claude.RestartStatus);
    }

    [Fact]
    public async Task The_restart_button_asks_first_when_claude_is_running()
    {
        var (harness, vm) = await LoadAsync();
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);
        await claude.ConnectCommand.ExecuteAsync(null);
        harness.Platform.Running = true;

        await claude.RestartAppCommand.ExecuteAsync(null);

        Assert.Single(harness.Dialogs.Confirmations);
        Assert.Contains("quit:claude-desktop", harness.Log.Entries);
        Assert.Contains("launch:claude-desktop", harness.Log.Entries);
        Assert.False(claude.ShowRestartHint);
        Assert.Equal("Claude restarted.", claude.RestartStatus);
    }

    [Fact]
    public async Task A_failed_relaunch_explains_what_to_do()
    {
        var (harness, vm) = await LoadAsync();
        harness.Platform.LaunchWorks = false;
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);
        await claude.ConnectCommand.ExecuteAsync(null);
        await claude.RestartAppCommand.ExecuteAsync(null);
        Assert.Contains("Couldn't restart Claude", claude.ActionError);
    }

    [Fact]
    public async Task Other_apps_show_the_engines_hint_and_no_restart_button()
    {
        var (_, vm) = await LoadAsync();
        var chatgpt = vm.Clients.Single(row => row.Id == "chatgpt-codex");
        await chatgpt.ConnectCommand.ExecuteAsync(null);
        Assert.True(chatgpt.HasRestartHint);
        Assert.StartsWith("In ChatGPT open Settings → MCP servers and press Restart", chatgpt.RestartHintText);
        Assert.False(chatgpt.ShowRestartButton);
    }

    [Fact]
    public async Task Disconnect_and_repair()
    {
        var state = SampleData.SignedIn();
        state.Clients.Single(client => client.Id == ClientIds.ClaudeDesktop).UpToDate = false;
        var (harness, vm) = await LoadAsync(state);
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);
        Assert.True(claude.NeedsRepair);
        Assert.Equal(ClientStatusKind.NeedsRepair, claude.StatusKind);
        Assert.True(claude.RepairCommand.CanExecute(null));

        await claude.RepairCommand.ExecuteAsync(null);
        Assert.False(claude.NeedsRepair);
        Assert.Equal("Connected", claude.StatusText);

        await claude.DisconnectCommand.ExecuteAsync(null);
        Assert.False(claude.IsConnected);
        Assert.True(claude.ShowConnect);
        Assert.Equal(["connect-client", "disconnect-client"], harness.EngineCalls.Where(call => call.EndsWith("-client", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task Invalid_config_files_are_shown_as_errors()
    {
        var state = SampleData.FirstRun();
        state.Clients.Single(client => client.Id == "cursor").Error = "The config file has a syntax error; fix or remove it first";
        var (_, vm) = await LoadAsync(state);
        var cursor = vm.Clients.Single(row => row.Id == "cursor");
        Assert.Equal(ClientStatusKind.Error, cursor.StatusKind);
        Assert.Equal("The config file has a syntax error; fix or remove it first", cursor.StatusText);
        Assert.False(cursor.ConnectCommand.CanExecute(null));
    }

    [Fact]
    public async Task Reloading_keeps_rows_and_their_hints()
    {
        var (_, vm) = await LoadAsync();
        var claude = vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop);
        await claude.ConnectCommand.ExecuteAsync(null);
        await vm.LoadAsync();
        Assert.Same(claude, vm.Clients.Single(row => row.Id == ClientIds.ClaudeDesktop));
        Assert.True(claude.ShowRestartHint);
    }

    [Fact]
    public async Task Copying_the_manual_configuration()
    {
        var (harness, vm) = await LoadAsync();
        await vm.CopyManualConfigCommand.ExecuteAsync(null);
        Assert.Equal(vm.ManualConfigJson, Assert.Single(harness.Platform.Copied));
        Assert.False(vm.ManualConfigCopied);
        vm.ToggleOtherAppsCommand.Execute(null);
        Assert.True(vm.IsOtherAppsExpanded);
    }

    [Fact]
    public async Task Load_errors_are_shown_instead_of_the_empty_state()
    {
        var harness = new TestHarness();
        harness.State.Failures["clients"] = new() { Message = "Could not read the AI app list" };
        var vm = new ClientsViewModel(harness.Services);
        await vm.LoadAsync();
        Assert.Equal("Could not read the AI app list", vm.LoadError);
        Assert.False(vm.ShowEmptyState);
    }
}
