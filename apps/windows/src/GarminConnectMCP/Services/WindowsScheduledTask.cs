using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Text;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Services;

/// <summary>
/// The keep-alive task in the user's Task Scheduler, managed with schtasks.exe (no administrator rights:
/// the task runs as the current user, only while they are signed in). Blocking: call off the UI thread.
/// </summary>
internal sealed class WindowsScheduledTask(string appPath, IAppLog log) : IScheduledTaskService
{
    private static readonly TimeSpan CommandTimeout = TimeSpan.FromSeconds(30);

    public string TaskName { get; } = KeepaliveTask.Name(Environment.UserName);

    public bool IsSupported => OperatingSystem.IsWindows() && File.Exists(SchTasks);

    private static string SchTasks => Path.Combine(Environment.SystemDirectory, "schtasks.exe");

    public bool Exists() => Run("/Query", "/TN", TaskName) == 0;

    public bool Create()
    {
        var user = WindowsIdentity.GetCurrent().Name;
        // Hourly from the next full hour; StartWhenAvailable catches up after sleep or shutdown.
        var now = DateTime.Now;
        var start = new DateTime(now.Year, now.Month, now.Day, now.Hour, 0, 0, DateTimeKind.Local).AddHours(1);
        foreach (var atLogon in new[] { true, false })
        {
            var file = Path.Combine(Path.GetTempPath(), $"garmin-connect-mcp-task-{Guid.NewGuid():N}.xml");
            try
            {
                // schtasks reads task XML as UTF-16.
                File.WriteAllText(file, KeepaliveTask.Xml(appPath, user, start, atLogon), Encoding.Unicode);
                if (Run("/Create", "/TN", TaskName, "/XML", file, "/F") == 0) return true;
                log.Warn($"creating the keep-alive task {(atLogon ? "with" : "without")} a logon trigger failed");
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                log.Warn("could not write the keep-alive task definition", exception);
            }
            finally
            {
                try
                {
                    File.Delete(file);
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    // A temporary file; Windows cleans it up eventually.
                }
            }
        }

        return false;
    }

    public bool Delete()
    {
        if (!Exists()) return true;
        Run("/Delete", "/TN", TaskName, "/F");
        return !Exists();
    }

    private int Run(params string[] arguments)
    {
        var startInfo = new ProcessStartInfo(SchTasks)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var argument in arguments) startInfo.ArgumentList.Add(argument);
        try
        {
            using var process = Process.Start(startInfo);
            if (process is null) return -1;
            // Drain both pipes so schtasks can never block on a full buffer.
            var output = process.StandardOutput.ReadToEndAsync();
            var error = process.StandardError.ReadToEndAsync();
            if (!process.WaitForExit(CommandTimeout))
            {
                process.Kill();
                log.Warn($"schtasks {arguments[0]} timed out");
                return -1;
            }

            process.WaitForExit();
            if (process.ExitCode != 0 && arguments[0] != "/Query") log.Warn($"schtasks {arguments[0]} exited with {process.ExitCode}: {error.Result.Trim()}");
            _ = output.Result;
            return process.ExitCode;
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or IOException)
        {
            log.Warn($"schtasks {arguments[0]} could not run", exception);
            return -1;
        }
    }
}
