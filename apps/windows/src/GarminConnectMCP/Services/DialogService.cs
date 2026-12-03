using System.Windows;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Views;

namespace GarminConnectMCP.Services;

/// <summary>Shows <see cref="MessageDialog"/> modally over the active window (UI thread only).</summary>
internal sealed class DialogService : IDialogService
{
    public Task<bool> ConfirmAsync(ConfirmRequest request)
    {
        var dialog = new MessageDialog(request);
        return Task.FromResult(Show(dialog));
    }

    public Task ShowMessageAsync(string title, string message, string buttonText = "OK")
    {
        Show(MessageDialog.Message(title, message, buttonText));
        return Task.CompletedTask;
    }

    private static bool Show(Window dialog)
    {
        var owner = Owner();
        if (owner is not null) dialog.Owner = owner;
        else dialog.WindowStartupLocation = WindowStartupLocation.CenterScreen;
        return dialog.ShowDialog() == true;
    }

    /// <summary>The window the dialog belongs to: the active one, else the main window if it is on screen.</summary>
    internal static Window? Owner()
    {
        var windows = Application.Current.Windows.OfType<Window>().Where(window => window.IsLoaded && window.IsVisible).ToList();
        return windows.FirstOrDefault(window => window.IsActive)
            ?? (Application.Current.MainWindow is { IsLoaded: true, IsVisible: true } main ? main : windows.LastOrDefault());
    }
}
