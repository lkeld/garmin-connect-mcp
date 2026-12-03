using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using GarminConnectMCP.Core.Samples;
using GarminConnectMCP.Core.Services;
using GarminConnectMCP.Views;

namespace GarminConnectMCP;

/// <summary>
/// <c>--screenshot &lt;dir&gt;</c>: renders every screen with sample data, in the light and dark theme, to
/// PNG files with RenderTargetBitmap, then exits. Never touches the engine, the network or user data.
/// </summary>
internal static class ScreenshotRenderer
{
    private const double Scale = 1.5;

    /// <summary>True while screenshots are rendered (page animations are skipped).</summary>
    public static bool IsActive { get; private set; }

    public static async Task<int> RenderAllAsync(Application app, string directory, IAppLog log)
    {
        IsActive = true;
        Directory.CreateDirectory(directory);
        var scenes = await PreviewScenes.CreateAsync(App.Version);
        var rendered = 0;
        foreach (var (theme, suffix) in new[] { (ThemeMode.Light, "light"), (ThemeMode.Dark, "dark") })
        {
            app.ThemeMode = theme;
            await SettleAsync(app.Dispatcher);
            foreach (var scene in scenes)
            {
                var window = CreateWindow(scene);
                window.ShowActivated = false;
                window.ShowInTaskbar = false;
                window.WindowStartupLocation = WindowStartupLocation.Manual;
                window.Left = -20000;
                window.Top = -20000;
                try
                {
                    window.Show();
                    await SettleAsync(app.Dispatcher);
                    var file = Path.Combine(directory, $"{scene.Name}-{suffix}.png");
                    Save(window, file);
                    rendered++;
                    log.Info($"screenshot {Path.GetFileName(file)}");
                }
                finally
                {
                    window.Close();
                }
            }
        }

        log.Info($"rendered {rendered} screenshots to {directory}");
        return rendered == scenes.Count * 2 ? 0 : 1;
    }

    private static Window CreateWindow(PreviewScene scene) => scene.Kind switch
    {
        // SkipInstallOnClose: closing a preview must not touch its (sample) pending update.
        PreviewKind.Window => new ShellWindow(scene.Shell!, watchForIdle: false) { Width = 720, Height = 800, SkipInstallOnClose = true },
        PreviewKind.SignInWindow => SignInWindow.CreatePreview(scene.SignInState),
        PreviewKind.Dialog => new MessageDialog(scene.Dialog!),
        _ => throw new ArgumentOutOfRangeException(nameof(scene)),
    };

    /// <summary>Lets bindings, layout, templates and short control animations finish.</summary>
    private static async Task SettleAsync(Dispatcher dispatcher)
    {
        for (var pass = 0; pass < 3; pass++)
        {
            await dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
            await Task.Delay(150);
        }
    }

    private static void Save(Window window, string file)
    {
        if (window.Content is not FrameworkElement root) throw new InvalidOperationException("The window has no content to render.");
        root.UpdateLayout();
        var width = Math.Max(1, root.ActualWidth);
        var height = Math.Max(1, root.ActualHeight);
        var bitmap = new RenderTargetBitmap((int)Math.Ceiling(width * Scale), (int)Math.Ceiling(height * Scale), 96 * Scale, 96 * Scale, PixelFormats.Pbgra32);
        var visual = new DrawingVisual();
        using (var context = visual.RenderOpen())
        {
            // Mica is composed by Windows, not WPF: paint the theme's window colour behind the content.
            var background = window.TryFindResource("WindowBackground") as Brush ?? Brushes.White;
            var bounds = new Rect(0, 0, width, height);
            context.DrawRectangle(background, null, bounds);
            context.DrawRectangle(new VisualBrush(root) { Stretch = Stretch.Fill, ViewboxUnits = BrushMappingMode.Absolute, Viewbox = bounds }, null, bounds);
        }

        bitmap.Render(visual);
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream = File.Create(file);
        encoder.Save(stream);
    }
}
