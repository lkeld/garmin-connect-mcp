using CommunityToolkit.Mvvm.ComponentModel;
using GarminConnectMCP.Core.Engine;

namespace GarminConnectMCP.Core.ViewModels;

/// <summary>An entry in the "Account region" picker.</summary>
public sealed record RegionOption(string Id, string Name)
{
    public static readonly RegionOption International = new(Regions.Global, "International");
    public static readonly RegionOption China = new(Regions.China, "China");

    public static IReadOnlyList<RegionOption> All { get; } = [International, China];

    public static RegionOption For(string? region) => Regions.Normalize(region) == Regions.China ? China : International;

    public override string ToString() => Name;
}

/// <summary>One of the three permission cards / rows.</summary>
public sealed partial class PermissionOptionViewModel : ObservableObject
{
    public PermissionOptionViewModel(string id, string title, string description, string? badge = null)
    {
        Id = id;
        Title = title;
        Description = description;
        Badge = badge;
    }

    public string Id { get; }

    public string Title { get; }

    public string Description { get; }

    /// <summary>"Recommended" for the middle option.</summary>
    public string? Badge { get; }

    public bool HasBadge => !string.IsNullOrEmpty(Badge);

    /// <summary>Screen-reader name, e.g. "View and make changes, recommended".</summary>
    public string AccessibleName => HasBadge ? $"{Title}, {Badge!.ToLowerInvariant()}" : Title;

    [ObservableProperty]
    public partial bool IsSelected { get; set; }
}

/// <summary>Feature row on the Welcome screen.</summary>
public sealed record FeatureRow(string Glyph, string Title, string Description);

/// <summary>Step 1 of onboarding. Static copy from docs/DESKTOP_APPS.md.</summary>
public sealed class WelcomeViewModel
{
    public string Title => "Bring your Garmin data to your AI";

    public string Body => "Ask Claude and other AI apps about your sleep, training and health — and let them build workouts and log data for you.";

    public IReadOnlyList<FeatureRow> Features { get; } =
    [
        // Segoe Fluent Icons / MDL2 Assets: Health, Calendar, Shield.
        new("\uE95E", "Answers from your real data", "Sleep, HRV, training load, activities and more."),
        new("\uE787", "Plans that land on your watch", "Create and schedule workouts in Garmin Connect."),
        new("\uEA18", "Private by design", "Runs on this computer. Your password goes only to Garmin."),
    ];

    public string Footnote => "Unofficial app · not affiliated with Garmin";
}

/// <summary>A dot in the onboarding step indicator.</summary>
public sealed record StepDot(int Number, bool IsCurrent, bool IsDone);
