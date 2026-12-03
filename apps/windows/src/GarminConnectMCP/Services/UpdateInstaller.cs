using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.Updates;

namespace GarminConnectMCP.Services;

/// <summary>
/// Starts the downloaded, verified per-user installer (<c>/S /UPDATE …</c>) as an independent process.
/// It needs no administrator rights, so no UAC prompt appears.
/// </summary>
internal sealed class UpdateInstaller(IAppLog log) : IUpdateInstaller
{
    public bool Start(string installerPath, InstallerRelaunch relaunch)
    {
        if (!InstallerCommand.IsInstallerPath(installerPath) || !File.Exists(installerPath))
        {
            log.Warn($"installer not found: {installerPath}");
            return false;
        }

        // Setup (or the uninstaller) is already running; it holds Local\GarminConnectMCP.Setup.
        if (NativeMethods.IsSetupRunning())
        {
            log.Info("setup is already running; not starting another installer");
            return false;
        }

        var startInfo = new ProcessStartInfo(installerPath, InstallerCommand.Arguments(relaunch))
        {
            // ShellExecute detaches the installer completely (no inherited handles, own console-less process).
            UseShellExecute = true,
            WorkingDirectory = Path.GetDirectoryName(installerPath) ?? "",
        };
        try
        {
            using var process = Process.Start(startInfo);
            log.Info($"started installer ({InstallerCommand.Arguments(relaunch)})");
            return process is not null;
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException or IOException)
        {
            log.Error("could not start the installer", exception);
            return false;
        }
    }

    /// <summary>
    /// The installer renames an engine that AI apps are still running (Windows cannot replace a running
    /// .exe) to <c>*.old</c>; remove those once they are no longer in use.
    /// </summary>
    public static void RemoveLeftovers(string appDirectory, IAppLog log)
    {
        try
        {
            foreach (var file in Directory.EnumerateFiles(appDirectory, "*.old"))
            {
                try
                {
                    File.Delete(file);
                    log.Info($"removed {Path.GetFileName(file)}");
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    // Still running inside an AI app; try again next time.
                }
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            log.Warn("could not look for old update files", exception);
        }
    }
}
