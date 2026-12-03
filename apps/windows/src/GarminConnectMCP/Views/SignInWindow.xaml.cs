using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Threading;
using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Core.SignIn;
using GarminConnectMCP.Services;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace GarminConnectMCP.Views;

/// <summary>
/// Garmin's mobile sign-in page in WebView2 (docs/DESKTOP_APPS.md section 3). Order matters: create the
/// environment (persistent app-private profile), attach the control, inject the GMNEventHandler bridge
/// with AddScriptToExecuteOnDocumentCreatedAsync, subscribe to events, and only then navigate. Events
/// from WebView2 arrive on the UI thread; the window closes after the handler returns.
/// </summary>
public partial class SignInWindow : Window
{
    private static readonly TimeSpan LoadTimeout = TimeSpan.FromSeconds(30);
    private const string AutotestClickScript = "document.getElementById('signin') && document.getElementById('signin').click()";
    private const string OfflineMessage = "Couldn't reach Garmin. Check your connection.";
    private const string RuntimeMissingMessage =
        "Garmin's sign-in page needs Microsoft Edge WebView2. Install it and try again, or sign in with your email and password instead.";

    private readonly SsoConfig _config;
    private readonly SignInBrowser? _browser;
    private readonly IAppLog _log;
    private readonly bool _autotest;
    private readonly SignInNavigationPolicy _policy;
    private readonly DispatcherTimer _loadTimer;
    private WebView2? _webView;
    private CoreWebView2? _core;
    private bool _initializing;
    private bool _finished;
    private bool _closing;
    private bool _autotestClicked;

    internal SignInWindow(SsoConfig config, SignInBrowser? browser, IAppLog log, bool autotest = false)
    {
        _config = config ?? throw new ArgumentNullException(nameof(config));
        _browser = browser;
        _log = log ?? NullLog.Instance;
        _autotest = autotest;
        _policy = new SignInNavigationPolicy(config);
        InitializeComponent();
        ShellWindow.ApplyBackgroundFallback(this);
        _loadTimer = new DispatcherTimer(DispatcherPriority.Normal, Dispatcher) { Interval = LoadTimeout };
        _loadTimer.Tick += OnLoadTimeout;
        Loaded += OnLoaded;
    }

    /// <summary>What happened; read after the window closed.</summary>
    public SignInWindowResult Result { get; private set; } = SignInWindowResult.Cancelled();

    /// <summary>The window frame in one of its states, without a web view (for <c>--screenshot</c>).</summary>
    internal static SignInWindow CreatePreview(SignInPreviewState state)
    {
        var config = new SsoConfig { SignInUrl = "https://sso.garmin.com/mobile/sso/en_US/sign-in", ServiceUrl = "https://mobile.integration.garmin.com/gcm/ios" };
        var window = new SignInWindow(config, browser: null, NullLog.Instance);
        switch (state)
        {
            case SignInPreviewState.Offline:
                window.ShowOffline();
                break;
            case SignInPreviewState.RuntimeMissing:
                window.ShowRuntimeMissing();
                break;
            default:
                window.LoadingBar.Visibility = Visibility.Visible;
                break;
        }

        return window;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        if (_browser is null) return;
        await InitializeBrowserAsync();
    }

    private async Task InitializeBrowserAsync()
    {
        if (_browser is null || _initializing || _finished) return;
        _initializing = true;
        HideOverlay();
        LoadingBar.Visibility = Visibility.Visible;
        // Covers starting WebView2 too: if that hangs, the person sees "Couldn't reach Garmin" + Try Again.
        _loadTimer.Stop();
        _loadTimer.Start();
        try
        {
            var environment = await _browser.GetEnvironmentAsync();
            if (_finished) return;

            var webView = new WebView2 { Visibility = Visibility.Visible };
            BrowserHost.Child = webView;
            _webView = webView;
            _browser.MarkInUse();
            await webView.EnsureCoreWebView2Async(environment);
            if (_finished) return;

            var core = webView.CoreWebView2;
            _core = core;
            var settings = core.Settings;
            settings.AreDevToolsEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsZoomControlEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.IsWebMessageEnabled = true;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.IsSwipeNavigationEnabled = false;
            await _browser.ApplyPendingClearAsync(core);

            // The bridge must exist before Garmin's page runs: inject it, then navigate.
            var bridge = string.IsNullOrWhiteSpace(_config.WebView2BridgeScript) ? SignInBrowser.DefaultBridgeScript : _config.WebView2BridgeScript;
            await core.AddScriptToExecuteOnDocumentCreatedAsync(bridge);
            core.WebMessageReceived += OnWebMessageReceived;
            core.NavigationStarting += OnNavigationStarting;
            core.NavigationCompleted += OnNavigationCompleted;
            core.NewWindowRequested += OnNewWindowRequested;
            core.ProcessFailed += OnProcessFailed;
            core.PermissionRequested += OnPermissionRequested;
            core.DownloadStarting += OnDownloadStarting;
            if (_finished) return;
            Navigate();
        }
        catch (WebView2RuntimeNotFoundException exception)
        {
            if (_finished) return;
            _log.Warn("WebView2 runtime is not installed", exception);
            ShowRuntimeMissing();
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            if (_finished) return;
            _log.Error("starting the sign-in page failed", exception);
            _browser.Reset();
            ShowOverlay("\uE7BA", "Couldn't open Garmin's sign-in page", "Something went wrong while starting it. Try again, or sign in with your email and password instead.", retry: true);
            Result = SignInWindowResult.Failed("Couldn't open Garmin's sign-in page. Try again, or sign in with your email and password instead.");
            DisposeWebView();
        }
        finally
        {
            _initializing = false;
        }
    }

    private void Navigate()
    {
        if (_core is not { } core || _finished) return;
        HideOverlay();
        LoadingBar.Visibility = Visibility.Visible;
        _loadTimer.Stop();
        _loadTimer.Start();
        try
        {
            core.Navigate(_config.SignInUrl);
        }
        catch (Exception exception) when (exception is InvalidOperationException or COMException or ArgumentException)
        {
            _log.Warn("navigating to the sign-in page failed", exception);
            _loadTimer.Stop();
            ShowOffline();
        }
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (_finished)
        {
            e.Cancel = true;
            return;
        }

        var decision = _policy.Evaluate(e.Uri);
        switch (decision.Action)
        {
            case NavigationAction.CaptureTicket:
                // Fallback: the page handed the ticket over by navigating to serviceUrl?ticket=….
                e.Cancel = true;
                _log.Info("sign-in: ticket received by navigation");
                Finish(SignInWindowResult.Authenticated(decision.Ticket!, decision.ServiceUrl ?? _config.ServiceUrl));
                break;
            case NavigationAction.Allow:
                LoadingBar.Visibility = Visibility.Visible;
                break;
            case NavigationAction.OpenExternally:
                // Help, privacy and account links open in the person's browser.
                e.Cancel = true;
                if (e.IsUserInitiated) OpenExternally(e.Uri);
                break;
            default:
                e.Cancel = true;
                _log.Warn($"sign-in: blocked navigation to {HostOf(e.Uri)}");
                break;
        }
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        LoadingBar.Visibility = Visibility.Collapsed;
        if (_finished) return;
        if (e.IsSuccess)
        {
            _loadTimer.Stop();
            _webView?.Focus();
            _ = ClickSignInForAutotestAsync();
            return;
        }

        // Our own cancellations (ticket capture, external links) also end up here.
        if (e.WebErrorStatus is CoreWebView2WebErrorStatus.OperationCanceled or CoreWebView2WebErrorStatus.ConnectionAborted) return;
        _log.Warn($"sign-in page failed to load: {e.WebErrorStatus} (HTTP {e.HttpStatusCode})");
        _loadTimer.Stop();
        ShowOffline();
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (_finished || !_policy.IsTrustedSource(e.Source)) return;
        string? message;
        try
        {
            message = e.TryGetWebMessageAsString();
        }
        catch (ArgumentException)
        {
            message = e.WebMessageAsJson;
        }

        if (!GmnEvent.TryParse(message, out var gmnEvent)) return;
        switch (gmnEvent.Type)
        {
            case GmnEventType.UserAuthenticated when gmnEvent.ServiceTicket is { } ticket && ticket.StartsWith("ST-", StringComparison.Ordinal):
                _log.Info("sign-in: USER_AUTHENTICATED");
                Finish(SignInWindowResult.Authenticated(ticket, string.IsNullOrWhiteSpace(gmnEvent.ServiceUrl) ? _config.ServiceUrl : gmnEvent.ServiceUrl));
                break;
            case GmnEventType.Communication when gmnEvent.Communication is { } communication:
                // In thick-client mode the page does not show these messages itself.
                ShowMessage(communication.Message, communication.ConfirmationText, communication.IsError);
                break;
            case GmnEventType.UserExit:
                Finish(SignInWindowResult.Cancelled());
                break;
            case GmnEventType.SessionExpired:
                _log.Info("sign-in: session expired; reloading");
                Navigate();
                break;
        }
    }

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        // Never open a second web view; links that want a new window go to the browser.
        e.Handled = true;
        if (e.IsUserInitiated) OpenExternally(e.Uri);
    }

    private static void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e) =>
        e.State = CoreWebView2PermissionState.Deny;

    private static void OnDownloadStarting(object? sender, CoreWebView2DownloadStartingEventArgs e) => e.Cancel = true;

    private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        _log.Warn($"sign-in web view process failed: {e.ProcessFailedKind}");
        if (_finished) return;
        if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
        {
            // The control is unusable now; never touch its CoreWebView2 again.
            _core = null;
            _browser?.Reset();
            Finish(SignInWindowResult.Failed("Garmin's sign-in page stopped unexpectedly. Please try again."));
            return;
        }

        if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
        {
            _loadTimer.Stop();
            ShowOverlay("\uE7BA", "The sign-in page stopped working", "Try again to reload Garmin's sign-in page.", retry: true);
        }
    }

    private void OnLoadTimeout(object? sender, EventArgs e)
    {
        _loadTimer.Stop();
        if (_finished) return;
        _log.Warn($"sign-in page did not load within {LoadTimeout.TotalSeconds:0} s");
        try
        {
            _core?.Stop();
        }
        catch (Exception exception) when (exception is InvalidOperationException or COMException)
        {
            // The web view is already gone.
        }

        ShowOffline();
    }

    private async Task ClickSignInForAutotestAsync()
    {
        // GARMIN_MCP_UI_AUTOTEST=signin: press the fake Garmin page's Sign In button (scripts/fake-garmin.mjs).
        if (!_autotest || _autotestClicked || _core is not { } core) return;
        _autotestClicked = true;
        try
        {
            await Task.Delay(500);
            if (_finished) return;
            await core.ExecuteScriptAsync(AutotestClickScript);
            _log.Info("autotest: pressed Sign In on the test page");
        }
        catch (Exception exception) when (exception is COMException or InvalidOperationException or ObjectDisposedException)
        {
            _log.Warn("autotest: could not press Sign In", exception);
        }
    }

    private void ShowMessage(string message, string buttonText, bool isError)
    {
        MessageText.Text = message;
        MessageButton.Content = string.IsNullOrWhiteSpace(buttonText) ? "OK" : buttonText;
        MessageBanner.SetResourceReference(StyleProperty, isError ? "ErrorNoticeStyle" : "NoticeStyle");
        MessageGlyph.Text = isError ? "\uE783" : "\uE946";
        MessageGlyph.SetResourceReference(ForegroundProperty, isError ? "SystemFillColorCriticalBrush" : "AccentTextFillColorPrimaryBrush");
        MessageBanner.Visibility = Visibility.Visible;
    }

    private void OnDismissMessage(object sender, RoutedEventArgs e)
    {
        MessageBanner.Visibility = Visibility.Collapsed;
        _webView?.Focus();
    }

    private void ShowOffline()
    {
        ShowOverlay("\uE774", "Couldn't reach Garmin", "Check your internet connection and try again.", retry: true);
        Result = SignInWindowResult.Failed(OfflineMessage);
    }

    private void ShowRuntimeMissing()
    {
        ShowOverlay("\uE7BA", "Microsoft Edge WebView2 is needed", RuntimeMissingMessage, retry: true);
        RuntimeButton.Visibility = Visibility.Visible;
        Result = SignInWindowResult.Failed(RuntimeMissingMessage);
    }

    private void ShowOverlay(string glyph, string title, string message, bool retry)
    {
        LoadingBar.Visibility = Visibility.Collapsed;
        OverlayGlyph.Text = glyph;
        OverlayTitle.Text = title;
        OverlayMessage.Text = message;
        RetryButton.Visibility = retry ? Visibility.Visible : Visibility.Collapsed;
        RuntimeButton.Visibility = Visibility.Collapsed;
        // A WebView2 is a separate window that WPF content cannot cover: hide it while the overlay shows.
        if (_webView is not null) _webView.Visibility = Visibility.Hidden;
        Overlay.Visibility = Visibility.Visible;
        if (IsLoaded) RetryButton.Focus();
    }

    private void HideOverlay()
    {
        Overlay.Visibility = Visibility.Collapsed;
        RuntimeButton.Visibility = Visibility.Collapsed;
        if (_webView is not null) _webView.Visibility = Visibility.Visible;
        Result = SignInWindowResult.Cancelled();
    }

    private async void OnRetry(object sender, RoutedEventArgs e)
    {
        try
        {
            if (_core is null) await InitializeBrowserAsync();
            else Navigate();
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            _log.Error("retrying the sign-in page failed", exception);
        }
    }

    private void OnGetRuntime(object sender, RoutedEventArgs e) => OpenExternally(SignInBrowser.RuntimeDownloadUrl);

    /// <summary>Records the result and closes once the current WebView2 callback has returned.</summary>
    private void Finish(SignInWindowResult result)
    {
        if (_finished) return;
        _finished = true;
        Result = result;
        _loadTimer.Stop();
        Dispatcher.InvokeAsync(() =>
        {
            if (!_closing) Close();
        }, DispatcherPriority.Background);
    }

    private void OpenExternally(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp)) return;
        try
        {
            using var _ = Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException)
        {
            _log.Warn("could not open a link in the browser", exception);
        }
    }

    private static string HostOf(string url) => Uri.TryCreate(url, UriKind.Absolute, out var uri) ? $"{uri.Scheme}://{uri.Host}" : "an invalid address";

    /// <summary>Cancel, Esc, the close box, or <see cref="Finish"/>: anything unfinished counts as cancelled.</summary>
    protected override void OnClosing(CancelEventArgs e)
    {
        base.OnClosing(e);
        if (e.Cancel) return;
        _closing = true;
        if (!_finished && Result.Outcome != SignInWindowOutcome.Failed) Result = SignInWindowResult.Cancelled();
        _finished = true;
    }

    protected override void OnClosed(EventArgs e)
    {
        _loadTimer.Stop();
        DisposeWebView();
        base.OnClosed(e);
    }

    private void DisposeWebView()
    {
        var webView = _webView;
        var core = _core;
        _webView = null;
        _core = null;
        if (webView is null) return;
        try
        {
            if (core is not null)
            {
                core.WebMessageReceived -= OnWebMessageReceived;
                core.NavigationStarting -= OnNavigationStarting;
                core.NavigationCompleted -= OnNavigationCompleted;
                core.NewWindowRequested -= OnNewWindowRequested;
                core.ProcessFailed -= OnProcessFailed;
                core.PermissionRequested -= OnPermissionRequested;
                core.DownloadStarting -= OnDownloadStarting;
            }
        }
        catch (Exception exception) when (exception is InvalidOperationException or COMException)
        {
            // The browser process is gone; there is nothing left to unsubscribe from.
        }
        finally
        {
            BrowserHost.Child = null;
            try
            {
                webView.Dispose();
            }
            catch (Exception exception) when (exception is InvalidOperationException or COMException)
            {
                _log.Warn("disposing the sign-in web view failed", exception);
            }
        }
    }
}
