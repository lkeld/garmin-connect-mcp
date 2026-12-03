using System.ComponentModel;
using System.Windows;
using System.Windows.Input;
using System.Windows.Threading;
using GarminConnectMCP.Core.Updates;
using GarminConnectMCP.Core.ViewModels;
using GarminConnectMCP.Services;

namespace GarminConnectMCP.Views;

/// <summary>
/// The app's only main window: onboarding or the settings-card main view. Also decides when a
/// downloaded update may install (idle or closing) — silently, without dialogs.
/// </summary>
public partial class ShellWindow : Window
{
    private static readonly TimeSpan IdleCheckInterval = TimeSpan.FromSeconds(15);
    private readonly ShellViewModel _shell;
    private readonly DispatcherTimer? _idleTimer;
    private long _lastInputTicks = Environment.TickCount64;
    private bool _closingForUpdate;

    public ShellWindow(ShellViewModel shell, bool watchForIdle = true)
    {
        InitializeComponent();
        _shell = shell ?? throw new ArgumentNullException(nameof(shell));
        DataContext = shell;
        ApplyBackgroundFallback(this);
        if (watchForIdle)
        {
            InputManager.Current.PreProcessInput += OnPreProcessInput;
            _idleTimer = new DispatcherTimer(IdleCheckInterval, DispatcherPriority.Background, OnIdleTick, Dispatcher);
            _idleTimer.Start();
        }
    }

    /// <summary>Set when Windows is signing out or shutting down, or in automated tests: never start the installer on close.</summary>
    public bool SkipInstallOnClose { get; set; }

    /// <summary>
    /// The Fluent window style is transparent on Windows 11 so Mica shows through, but WPF only applies
    /// Mica from 22H2 (build 22621). On Windows 11 21H2 paint the theme's window background instead.
    /// </summary>
    internal static void ApplyBackgroundFallback(Window window)
    {
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) && !OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621))
        {
            window.SetResourceReference(BackgroundProperty, "WindowBackground");
        }
    }

    /// <summary>Brings the window to the front (a second launch of the app asked for it).</summary>
    public void BringToFront()
    {
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Show();
        Activate();
        Topmost = true;
        Topmost = false;
        Focus();
    }

    /// <summary>Closes without starting another installer (one is already running).</summary>
    public void CloseForUpdate()
    {
        _closingForUpdate = true;
        Close();
    }

    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        // The person may have restarted Claude meanwhile: update the "finish updating" banner.
        if (_shell.Main is { } main) _ = main.RefreshFinishUpdateAsync();
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        base.OnClosing(e);
        if (e.Cancel || _closingForUpdate || SkipInstallOnClose) return;
        // The installer itself closes the app during an update; never start a second one then.
        if (NativeMethods.IsSetupRunning()) return;
        _shell.Updates.TryInstall(UpdateInstallTrigger.Closing);
    }

    protected override void OnClosed(EventArgs e)
    {
        _idleTimer?.Stop();
        InputManager.Current.PreProcessInput -= OnPreProcessInput;
        base.OnClosed(e);
    }

    private void OnPreProcessInput(object sender, PreProcessInputEventArgs e)
    {
        var input = e.StagingItem.Input;
        if (input is KeyboardEventArgs or MouseButtonEventArgs or MouseWheelEventArgs or TouchEventArgs or StylusEventArgs
            || (input is MouseEventArgs && IsMouseOver))
        {
            _lastInputTicks = Environment.TickCount64;
        }
    }

    private void OnIdleTick(object? sender, EventArgs e)
    {
        var updates = _shell.Updates;
        if (!updates.IsReady) return;
        var snapshot = new IdleSnapshot(
            SinceLastInputInApp: TimeSpan.FromMilliseconds(Math.Max(0, Environment.TickCount64 - _lastInputTicks)),
            SinceLastInputSystemWide: NativeMethods.TimeSinceLastInput(),
            IsMinimized: WindowState == WindowState.Minimized,
            IsBusy: _shell.IsBusy,
            HasOpenDialog: Application.Current.Windows.OfType<Window>().Any(window => !ReferenceEquals(window, this) && window.IsVisible),
            IsOnboarding: !_shell.IsMainVisible);
        if (updates.ShouldInstallWhenIdle(snapshot)) updates.TryInstall(UpdateInstallTrigger.Idle);
    }
}
