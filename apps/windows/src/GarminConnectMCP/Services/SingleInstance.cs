using System.IO;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Services;

/// <summary>
/// One app window per user session. Holding <see cref="AppIdentity.UiMutexName"/> also tells the
/// installer that the window is open (so it reopens the app after a silent update). A second launch
/// signals <see cref="AppIdentity.ActivateEventName"/> and exits; the running copy comes to the front.
/// </summary>
internal sealed class SingleInstance : IDisposable
{
    private readonly Mutex _mutex;
    private readonly EventWaitHandle? _activate;
    private readonly RegisteredWaitHandle? _registration;
    private bool _disposed;

    private SingleInstance(Mutex mutex, EventWaitHandle? activate)
    {
        _mutex = mutex;
        _activate = activate;
        if (activate is not null)
        {
            // Raised on a thread-pool thread; subscribers marshal to the UI thread.
            _registration = ThreadPool.RegisterWaitForSingleObject(activate, (_, _) => ActivationRequested?.Invoke(this, EventArgs.Empty), null, Timeout.Infinite, executeOnlyOnce: false);
        }
    }

    public event EventHandler? ActivationRequested;

    /// <summary>The app instance lock, or null when another copy already has a window open.</summary>
    public static SingleInstance? TryAcquire()
    {
        var mutex = TryCreateOwned(AppIdentity.UiMutexName);
        if (mutex is null) return null;
        try
        {
            var activate = new EventWaitHandle(false, EventResetMode.AutoReset, AppIdentity.ActivateEventName);
            return new SingleInstance(mutex, activate);
        }
        catch (Exception exception) when (exception is UnauthorizedAccessException or WaitHandleCannotBeOpenedException or IOException)
        {
            // Another copy (for example one started as administrator) owns the event: no activation, still one window.
            return new SingleInstance(mutex, null);
        }
    }

    /// <summary>Any other named lock (for example the background updater's), or null when it is taken.</summary>
    public static SingleInstance? TryAcquireNamed(string name)
    {
        var mutex = TryCreateOwned(name);
        return mutex is null ? null : new SingleInstance(mutex, null);
    }

    /// <summary>Asks the running copy to show its window.</summary>
    public static void ActivateRunningCopy()
    {
        NativeMethods.AllowAnyProcessToTakeForeground();
        try
        {
            if (!EventWaitHandle.TryOpenExisting(AppIdentity.ActivateEventName, out var activate)) return;
            using (activate)
            {
                activate.Set();
            }
        }
        catch (Exception exception) when (exception is UnauthorizedAccessException or IOException)
        {
            // The open copy runs with other rights (for example as administrator); it cannot be signalled.
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _registration?.Unregister(null);
        _activate?.Dispose();
        try
        {
            _mutex.ReleaseMutex();
        }
        catch (ApplicationException)
        {
            // Released on another thread or already abandoned; closing the handle is enough.
        }

        _mutex.Dispose();
    }

    private static Mutex? TryCreateOwned(string name)
    {
        try
        {
            var mutex = new Mutex(initiallyOwned: true, name, out var createdNew);
            if (createdNew) return mutex;
            mutex.Dispose();
            return null;
        }
        catch (Exception exception) when (exception is UnauthorizedAccessException or WaitHandleCannotBeOpenedException or IOException)
        {
            // It exists but belongs to a copy with other rights (for example one started as administrator).
            return null;
        }
    }
}
