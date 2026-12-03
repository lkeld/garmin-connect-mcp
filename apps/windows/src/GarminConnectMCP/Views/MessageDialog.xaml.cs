using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using GarminConnectMCP.Core.Services;

namespace GarminConnectMCP.Views;

/// <summary>
/// Confirmation or message dialog in the Fluent theme. For destructive actions Cancel is the default
/// button (Enter does the safe thing); otherwise the confirm button is the accent default.
/// </summary>
public partial class MessageDialog : Window
{
    public MessageDialog(ConfirmRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        InitializeComponent();
        ShellWindow.ApplyBackgroundFallback(this);
        TitleText.Text = request.Title;
        MessageText.Text = request.Message;
        ConfirmButton.Content = request.ConfirmText;
        AutomationProperties.SetName(this, request.Title);
        if (string.IsNullOrEmpty(request.CancelText))
        {
            // A plain message: one button that closes it.
            CancelButton.Visibility = Visibility.Collapsed;
            Grid.SetColumnSpan(ConfirmButton, 3);
            ConfirmButton.IsCancel = true;
            ConfirmButton.IsDefault = true;
        }
        else
        {
            CancelButton.Content = request.CancelText;
        }

        if (ConfirmButton.IsCancel)
        {
            ConfirmButton.SetResourceReference(StyleProperty, "AccentButtonStyle");
            Loaded += (_, _) => ConfirmButton.Focus();
        }
        else if (request.IsDestructive)
        {
            CancelButton.IsDefault = true;
            Loaded += (_, _) => CancelButton.Focus();
        }
        else
        {
            ConfirmButton.IsDefault = true;
            ConfirmButton.SetResourceReference(StyleProperty, "AccentButtonStyle");
            Loaded += (_, _) => ConfirmButton.Focus();
        }
    }

    /// <summary>A message with a single button.</summary>
    public static MessageDialog Message(string title, string message, string buttonText) =>
        new(new ConfirmRequest(title, message, buttonText, CancelText: ""));

    private void OnConfirm(object sender, RoutedEventArgs e)
    {
        // A single-button message closes through IsCancel; previews are never shown as dialogs.
        if (ConfirmButton.IsCancel || !IsLoaded) return;
        try
        {
            DialogResult = true;
        }
        catch (InvalidOperationException)
        {
            Close();
        }
    }
}
