using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media.Animation;
using System.Windows.Threading;

namespace GarminConnectMCP.Views;

/// <summary>The paged first-run wizard: step dots, the current page, Back and the primary button.</summary>
public partial class OnboardingView : UserControl
{
    private static readonly Duration TransitionDuration = new(TimeSpan.FromMilliseconds(220));

    public OnboardingView()
    {
        InitializeComponent();
    }

    /// <summary>False while rendering screenshots (pages must be still) or when Windows animations are off.</summary>
    internal static bool AnimationsEnabled => !ScreenshotRenderer.IsActive && SystemParameters.ClientAreaAnimation;

    private void OnPageChanged(object? sender, DataTransferEventArgs e)
    {
        PageScroller.ScrollToTop();
        if (AnimationsEnabled)
        {
            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            PageHost.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TransitionDuration) { EasingFunction = ease });
            PageOffset.BeginAnimation(System.Windows.Media.TranslateTransform.XProperty, new DoubleAnimation(24, 0, TransitionDuration) { EasingFunction = ease });
        }

        // Keyboard users land on the primary action of the new page (Enter continues).
        Dispatcher.InvokeAsync(() =>
        {
            if (IsKeyboardFocusWithin || Window.GetWindow(this)?.IsActive == true) PrimaryButton.Focus();
        }, DispatcherPriority.Input);
    }
}
