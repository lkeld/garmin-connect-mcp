using System.Runtime.InteropServices;
using System.Text;
using GarminConnectMCP.Core.Services;
using Microsoft.Win32.SafeHandles;

namespace GarminConnectMCP.Services;

/// <summary>The few Win32 calls the app needs.</summary>
internal static class NativeMethods
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const int AsfwAny = -1;

    /// <summary>Time since the last keyboard/mouse input anywhere in this session.</summary>
    public static TimeSpan TimeSinceLastInput()
    {
        var info = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
        if (!GetLastInputInfo(ref info)) return TimeSpan.Zero;
        // Both are 32-bit tick counts that wrap every 49.7 days; unsigned subtraction handles the wrap.
        var elapsed = unchecked((uint)Environment.TickCount - info.Time);
        return TimeSpan.FromMilliseconds(elapsed);
    }

    /// <summary>True while the installer runs (it holds <see cref="AppIdentity.SetupMutexName"/>).</summary>
    public static bool IsSetupRunning() => MutexExists(AppIdentity.SetupMutexName);

    /// <summary>True while the app's window is open in this session (another process holds the UI mutex).</summary>
    public static bool IsAppWindowOpen() => MutexExists(AppIdentity.UiMutexName);

    public static bool MutexExists(string name)
    {
        try
        {
            if (!Mutex.TryOpenExisting(name, out var mutex)) return false;
            mutex.Dispose();
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return true;
        }
    }

    /// <summary>Full path of a running process's executable, or null when it cannot be read.</summary>
    public static string? ProcessImagePath(int processId)
    {
        using var handle = OpenProcess(ProcessQueryLimitedInformation, false, processId);
        if (handle.IsInvalid) return null;
        var buffer = new StringBuilder(1024);
        var size = (uint)buffer.Capacity;
        return QueryFullProcessImageNameW(handle, 0, buffer, ref size) ? buffer.ToString(0, (int)size) : null;
    }

    /// <summary>Lets the running copy of the app come to the front when a second launch asks it to.</summary>
    public static void AllowAnyProcessToTakeForeground() => AllowSetForegroundWindow(AsfwAny);

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo
    {
        public uint Size;
        public uint Time;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(int processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint desiredAccess, [MarshalAs(UnmanagedType.Bool)] bool inheritHandle, int processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageNameW(SafeProcessHandle process, uint flags, StringBuilder exeName, ref uint size);
}
