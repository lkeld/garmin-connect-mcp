using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Views;

namespace GarminConnectMCP.Services;

/// <summary>Opens <see cref="SignInWindow"/> modally over the app's window and returns what happened.</summary>
internal sealed class SignInWindowService(SignInBrowser browser, IAppLog log, bool autotest) : ISignInWindow
{
    public Task<SignInWindowResult> ShowAsync(SsoConfig config, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(config);
        cancellationToken.ThrowIfCancellationRequested();
        var window = new SignInWindow(config, browser, log, autotest);
        var owner = DialogService.Owner();
        if (owner is not null) window.Owner = owner;
        else window.WindowStartupLocation = System.Windows.WindowStartupLocation.CenterScreen;
        using (cancellationToken.Register(() => window.Dispatcher.InvokeAsync(window.Close)))
        {
            window.ShowDialog();
        }

        log.Info($"sign-in window closed: {window.Result.Outcome}");
        return Task.FromResult(window.Result);
    }
}
