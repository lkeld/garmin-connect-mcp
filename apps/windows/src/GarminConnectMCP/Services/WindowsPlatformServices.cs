using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Services;

/// <summary>Clipboard, links, folders, Claude Desktop and the sign-in profile on Windows.</summary>
internal sealed class WindowsPlatformServices(SignInBrowser browser, IAppLog log) : IPlatformServices
{
    private readonly ClaudeDesktopController _claude = new(log);

    public void CopyText(string text) => Clipboard.SetText(text);

    public void OpenUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("https" or "http" or "mailto"))
        {
            throw new ArgumentException("Only web and mail links can be opened.", nameof(url));
        }

        using var _ = Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    public void OpenFolder(string path)
    {
        Directory.CreateDirectory(path);
        var startInfo = new ProcessStartInfo("explorer.exe") { UseShellExecute = false };
        startInfo.ArgumentList.Add(path);
        using var _ = Process.Start(startInfo);
    }

    public bool CanRestartApp(string clientId) => clientId == ClientIds.ClaudeDesktop;

    public bool IsAppRunning(string clientId) => clientId == ClientIds.ClaudeDesktop && _claude.IsRunning();

    public Task<bool> QuitAppAsync(string clientId, bool force, CancellationToken cancellationToken = default) =>
        clientId == ClientIds.ClaudeDesktop ? _claude.QuitAsync(force, cancellationToken) : Task.FromResult(false);

    public bool LaunchApp(string clientId) => clientId == ClientIds.ClaudeDesktop && _claude.Launch();

    public Task ClearSignInDataAsync() => browser.ClearDataAsync();

    /// <summary>
    /// An engine from this install folder that started before this copy was installed (install.json is
    /// written by the installer): an AI app is still running the previous version.
    /// </summary>
    public bool IsPreviousEngineRunning()
    {
        var directory = AppContext.BaseDirectory.TrimEnd('\\', '/');
        var marker = Path.Combine(directory, "install.json");
        if (!File.Exists(marker)) return false;
        var installedAt = File.GetLastWriteTimeUtc(marker).AddSeconds(-5);
        foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(EngineLocation.ExecutableName)))
        {
            using (process)
            {
                try
                {
                    var path = NativeMethods.ProcessImagePath(process.Id);
                    if (path is null || !string.Equals(Path.GetDirectoryName(path)?.TrimEnd('\\', '/'), directory, StringComparison.OrdinalIgnoreCase)) continue;
                    if (process.StartTime.ToUniversalTime() < installedAt) return true;
                }
                catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or NotSupportedException)
                {
                    // Exited meanwhile, or not ours to inspect.
                }
            }
        }

        return false;
    }
}

/// <summary>
/// Finds, closes and reopens Claude Desktop (<c>Claude.exe</c>) — never Claude Code's <c>claude.exe</c>.
/// Closing is graceful (CloseMainWindow, then wait); force is only used after the person agreed.
/// </summary>
internal sealed class ClaudeDesktopController(IAppLog log)
{
    private static readonly TimeSpan GracefulTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan ForceTimeout = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(250);
    private readonly List<string> _lastRunningPaths = new();

    public bool IsRunning()
    {
        var running = Find();
        try
        {
            return running.Count > 0;
        }
        finally
        {
            Release(running);
        }
    }

    public async Task<bool> QuitAsync(bool force, CancellationToken cancellationToken)
    {
        var running = Find();
        try
        {
            if (running.Count == 0) return true;
            _lastRunningPaths.Clear();
            _lastRunningPaths.AddRange(running.Select(app => app.Path).Distinct(StringComparer.OrdinalIgnoreCase));

            if (force)
            {
                log.Warn($"force-quitting Claude ({running.Count} process(es)) after the user agreed");
                foreach (var app in running) Kill(app.Process);
                return await WaitForExitAsync(running, ForceTimeout, cancellationToken);
            }

            var asked = 0;
            foreach (var app in running)
            {
                try
                {
                    if (app.Process.CloseMainWindow()) asked++;
                }
                catch (InvalidOperationException)
                {
                    // Exited meanwhile.
                }
            }

            log.Info($"asked Claude to close ({asked} window(s))");
            return await WaitForExitAsync(running, GracefulTimeout, cancellationToken);
        }
        finally
        {
            Release(running);
        }
    }

    public bool Launch()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        foreach (var candidate in ClaudeDesktop.LaunchCandidates(localAppData, _lastRunningPaths, File.Exists, ReadText))
        {
            try
            {
                var startInfo = new ProcessStartInfo(candidate.FileName) { UseShellExecute = true };
                if (!string.IsNullOrEmpty(candidate.Arguments)) startInfo.Arguments = candidate.Arguments;
                if (Path.IsPathRooted(candidate.FileName)) startInfo.WorkingDirectory = Path.GetDirectoryName(candidate.FileName) ?? "";
                using var process = Process.Start(startInfo);
                log.Info($"opened Claude ({Path.GetFileName(candidate.FileName)})");
                return true;
            }
            catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or IOException)
            {
                log.Warn($"could not open Claude with {Path.GetFileName(candidate.FileName)}", exception);
            }
        }

        return false;
    }

    private static List<RunningApp> Find()
    {
        var found = new List<RunningApp>();
        foreach (var process in Process.GetProcessesByName(ClaudeDesktop.ProcessName))
        {
            string? path = null;
            try
            {
                path = NativeMethods.ProcessImagePath(process.Id);
            }
            catch (Exception exception) when (exception is Win32Exception or InvalidOperationException)
            {
                // Exited or not ours to inspect.
            }

            if (path is not null && ClaudeDesktop.IsDesktopExecutable(path, File.Exists)) found.Add(new RunningApp(process, path));
            else process.Dispose();
        }

        return found;
    }

    private static async Task<bool> WaitForExitAsync(List<RunningApp> running, TimeSpan timeout, CancellationToken cancellationToken)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (true)
        {
            if (running.All(app => HasExited(app.Process)))
            {
                // Electron can leave helper processes for a moment; make sure nothing of Claude Desktop is left.
                var remaining = Find();
                var clear = remaining.Count == 0;
                Release(remaining);
                if (clear) return true;
            }

            if (DateTime.UtcNow >= deadline) return false;
            await Task.Delay(PollInterval, cancellationToken);
        }
    }

    private static bool HasExited(Process process)
    {
        try
        {
            return process.HasExited;
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException)
        {
            return false;
        }
    }

    private void Kill(Process process)
    {
        try
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or NotSupportedException or AggregateException)
        {
            log.Warn("could not end a Claude process", exception);
        }
    }

    private static string? ReadText(string path)
    {
        try
        {
            return File.Exists(path) ? File.ReadAllText(path) : null;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static void Release(List<RunningApp> running)
    {
        foreach (var app in running) app.Process.Dispose();
    }

    private sealed record RunningApp(Process Process, string Path);
}
