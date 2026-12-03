using System.ComponentModel;
using System.Globalization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
using System.Windows.Data;

namespace GarminConnectMCP.Views;

/// <summary>
/// A decorative icon or initials (Segoe Fluent Icons). Screen readers skip it: the text next to it,
/// or the parent's AutomationProperties.Name, already says what it means.
/// </summary>
public sealed class Glyph : TextBlock
{
    protected override AutomationPeer? OnCreateAutomationPeer() => null;
}

/// <summary>true → Collapsed, false → Visible.</summary>
public sealed class InverseBoolToVisibilityConverter : IValueConverter
{
    public object Convert(object? value, Type targetType, object? parameter, CultureInfo culture) =>
        value is true ? Visibility.Collapsed : Visibility.Visible;

    public object ConvertBack(object? value, Type targetType, object? parameter, CultureInfo culture) =>
        value is Visibility visibility && visibility != Visibility.Visible;
}

/// <summary>Non-empty text (or any non-null object) → Visible, otherwise Collapsed.</summary>
public sealed class TextToVisibilityConverter : IValueConverter
{
    public object Convert(object? value, Type targetType, object? parameter, CultureInfo culture) => value switch
    {
        null => Visibility.Collapsed,
        string text => string.IsNullOrWhiteSpace(text) ? Visibility.Collapsed : Visibility.Visible,
        _ => Visibility.Visible,
    };

    public object ConvertBack(object? value, Type targetType, object? parameter, CultureInfo culture) => Binding.DoNothing;
}

/// <summary>
/// <c>views:LiveRegion.Announce="Polite|Assertive"</c> on a TextBlock: Narrator reads the text whenever it
/// changes or the element appears (errors, "Copied", sign-in progress, step changes).
/// </summary>
public static class LiveRegion
{
    public static readonly DependencyProperty AnnounceProperty = DependencyProperty.RegisterAttached(
        "Announce", typeof(AutomationLiveSetting), typeof(LiveRegion), new PropertyMetadata(AutomationLiveSetting.Off, OnAnnounceChanged));

    private static readonly DependencyPropertyDescriptor TextDescriptor =
        DependencyPropertyDescriptor.FromProperty(TextBlock.TextProperty, typeof(TextBlock));

    public static AutomationLiveSetting GetAnnounce(DependencyObject element) => (AutomationLiveSetting)element.GetValue(AnnounceProperty);

    public static void SetAnnounce(DependencyObject element, AutomationLiveSetting value) => element.SetValue(AnnounceProperty, value);

    private static void OnAnnounceChanged(DependencyObject element, DependencyPropertyChangedEventArgs e)
    {
        if (element is not TextBlock text) return;
        AutomationProperties.SetLiveSetting(text, (AutomationLiveSetting)e.NewValue);
        Detach(text);
        if ((AutomationLiveSetting)e.NewValue == AutomationLiveSetting.Off) return;
        text.Loaded += OnLoaded;
        text.Unloaded += OnUnloaded;
        if (text.IsLoaded) Attach(text);
    }

    private static void OnLoaded(object sender, RoutedEventArgs e) => Attach((TextBlock)sender);

    private static void OnUnloaded(object sender, RoutedEventArgs e)
    {
        var text = (TextBlock)sender;
        TextDescriptor.RemoveValueChanged(text, OnTextChanged);
        text.IsVisibleChanged -= OnVisibleChanged;
    }

    private static void Attach(TextBlock text)
    {
        TextDescriptor.RemoveValueChanged(text, OnTextChanged);
        TextDescriptor.AddValueChanged(text, OnTextChanged);
        text.IsVisibleChanged -= OnVisibleChanged;
        text.IsVisibleChanged += OnVisibleChanged;
    }

    private static void Detach(TextBlock text)
    {
        text.Loaded -= OnLoaded;
        text.Unloaded -= OnUnloaded;
        TextDescriptor.RemoveValueChanged(text, OnTextChanged);
        text.IsVisibleChanged -= OnVisibleChanged;
    }

    private static void OnTextChanged(object? sender, EventArgs e)
    {
        if (sender is TextBlock text) Raise(text);
    }

    private static void OnVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        if (sender is TextBlock text && e.NewValue is true) Raise(text);
    }

    private static void Raise(TextBlock text)
    {
        if (!text.IsVisible || string.IsNullOrWhiteSpace(text.Text) || !AutomationPeer.ListenerExists(AutomationEvents.LiveRegionChanged)) return;
        var peer = UIElementAutomationPeer.FromElement(text) ?? UIElementAutomationPeer.CreatePeerForElement(text);
        peer?.RaiseAutomationEvent(AutomationEvents.LiveRegionChanged);
    }
}
