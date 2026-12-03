using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using GarminConnectMCP.Core.Services;
using Microsoft.Web.WebView2.Core;

namespace GarminConnectMCP.Services;

/// <summary>
/// The WebView2 environment for Garmin's sign-in page: one persistent, app-private profile in
/// %LOCALAPPDATA%\Garmin Connect MCP\WebView2 (so Garmin can remember "trust this browser"), which
/// Sign Out clears.
/// </summary>
internal sealed class SignInBrowser(string userDataFolder, IAppLog log)
{
    /// <summary>Same as the engine's <c>webView2BridgeScript</c>; used if an older engine does not send one.</summary>
    public const string DefaultBridgeScript =
        "(function(){if(window.GMNEventHandler)return;window.GMNEventHandler={handleEvent:function(m){try{window.chrome.webview.postMessage(typeof m==='string'?m:JSON.stringify(m));}catch(e){}}};})();";

    public const string RuntimeDownloadUrl = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

    private static bool s_loaderConfigured;
    private Task<CoreWebView2Environment>? _environment;
    private bool _browserRunning;

    public string UserDataFolder { get; } = userDataFolder;

    /// <summary>Written when Sign Out could not delete the profile (still in use); honoured next time.</summary>
    private string ClearMarker => UserDataFolder.TrimEnd('\\', '/') + ".clear";

    /// <summary>The shared environment, created on first use (on the UI thread).</summary>
    public Task<CoreWebView2Environment> GetEnvironmentAsync()
    {
        if (_environment is { IsFaulted: false, IsCanceled: false }) return _environment;
        _environment = CreateEnvironmentAsync();
        return _environment;
    }

    /// <summary>Forget the environment (after the browser process died) so the next window starts a new one.</summary>
    public void Reset()
    {
        _environment = null;
        _browserRunning = false;
    }

    /// <summary>A sign-in window created a web view: the profile is in use until the browser process exits.</summary>
    public void MarkInUse() => _browserRunning = true;

    /// <summary>Clears Garmin's cookies if a Sign Out happened while the profile was in use.</summary>
    public async Task ApplyPendingClearAsync(CoreWebView2 webView)
    {
        if (!File.Exists(ClearMarker)) return;
        try
        {
            await webView.Profile.ClearBrowsingDataAsync();
            File.Delete(ClearMarker);
            log.Info("sign-in browser data cleared");
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or COMException or InvalidOperationException or NotImplementedException or InvalidCastException)
        {
            log.Warn("clearing sign-in browser data failed", exception);
        }
    }

    /// <summary>Sign Out: deletes the profile; if a browser process still uses it, clears it on next use.</summary>
    public async Task ClearDataAsync()
    {
        // Wait briefly for the browser process of a recently closed sign-in window to exit; never
        // delete files under a running browser.
        for (var attempt = 0; attempt < 25 && _browserRunning; attempt++) await Task.Delay(200);
        if (!_browserRunning && TryDeleteProfile())
        {
            _environment = null;
            TryDelete(ClearMarker);
            log.Info("sign-in browser profile deleted");
            return;
        }

        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ClearMarker)!);
            await File.WriteAllTextAsync(ClearMarker, DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture));
            log.Info("sign-in browser profile in use; it will be cleared before the next sign-in");
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            log.Warn("could not mark the sign-in browser data for clearing", exception);
        }
    }

    /// <summary>
    /// The app is published as a single file with WebView2Loader.dll beside it (dev builds keep it in
    /// runtimes\win-&lt;arch&gt;\native); tell WebView2 where it is before the first use.
    /// </summary>
    public static void EnsureLoader()
    {
        if (s_loaderConfigured) return;
        s_loaderConfigured = true;
        var architecture = RuntimeInformation.ProcessArchitecture switch
        {
            Architecture.Arm64 => "arm64",
            Architecture.X86 => "x86",
            _ => "x64",
        };
        foreach (var folder in new[] { AppContext.BaseDirectory, Path.Combine(AppContext.BaseDirectory, "runtimes", $"win-{architecture}", "native") })
        {
            if (!File.Exists(Path.Combine(folder, "WebView2Loader.dll"))) continue;
            try
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(folder);
            }
            catch (InvalidOperationException)
            {
                // Already loaded.
            }

            return;
        }
    }

    private async Task<CoreWebView2Environment> CreateEnvironmentAsync()
    {
        EnsureLoader();
        if (!_browserRunning && File.Exists(ClearMarker) && TryDeleteProfile()) TryDelete(ClearMarker);
        Directory.CreateDirectory(UserDataFolder);
        var options = new CoreWebView2EnvironmentOptions
        {
            Language = CultureInfo.CurrentUICulture.Name,
            AllowSingleSignOnUsingOSPrimaryAccount = false,
        };
        var environment = await CoreWebView2Environment.CreateAsync(browserExecutableFolder: null, userDataFolder: UserDataFolder, options: options);
        environment.BrowserProcessExited += (_, _) => _browserRunning = false;
        log.Info($"WebView2 runtime {environment.BrowserVersionString}");
        return environment;
    }

    private bool TryDeleteProfile()
    {
        try
        {
            if (Directory.Exists(UserDataFolder)) Directory.Delete(UserDataFolder, recursive: true);
            return true;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static void TryDelete(string file)
    {
        try
        {
            File.Delete(file);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // Harmless: checked again next time.
        }
    }
}
