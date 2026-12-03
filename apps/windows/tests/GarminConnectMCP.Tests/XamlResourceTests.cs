using System.Reflection;
using System.Text.RegularExpressions;
using GarminConnectMCP.Tests.Helpers;

namespace GarminConnectMCP.Tests;

/// <summary>
/// WPF cannot run on the build machine, and both missing resource keys and mistyped binding paths fail
/// silently at run time. These checks read the app's XAML and code to catch them early.
/// </summary>
public sealed partial class XamlResourceTests
{
    private static string AppDirectory => RepoFiles.Path("apps", "windows", "src", "GarminConnectMCP");

    private static IEnumerable<string> XamlFiles() => Directory.EnumerateFiles(AppDirectory, "*.xaml", SearchOption.AllDirectories)
        .Where(file => !file.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal)
            && !file.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.Ordinal));

    private static IEnumerable<string> CodeFiles() => Directory.EnumerateFiles(AppDirectory, "*.cs", SearchOption.AllDirectories)
        .Where(file => !file.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal));

    private static HashSet<string> KnownKeys()
    {
        var keys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var line in File.ReadLines(RepoFiles.Path("apps", "windows", "tests", "GarminConnectMCP.Tests", "Fixtures", "fluent-resource-keys.txt")))
        {
            if (line.Length > 0 && !line.StartsWith('#')) keys.Add(line.Trim());
        }

        foreach (var file in XamlFiles())
        {
            foreach (Match match in KeyDefinition().Matches(File.ReadAllText(file))) keys.Add(match.Groups[1].Value);
        }

        return keys;
    }

    [Fact]
    public void Every_resource_key_used_in_xaml_exists_in_the_app_or_the_fluent_theme()
    {
        var known = KnownKeys();
        var missing = new List<string>();
        foreach (var file in XamlFiles())
        {
            foreach (Match match in ResourceReference().Matches(File.ReadAllText(file)))
            {
                var key = match.Groups[2].Value;
                if (!known.Contains(key)) missing.Add($"{Path.GetFileName(file)}: {match.Groups[1].Value} {key}");
            }
        }

        Assert.Empty(missing);
    }

    [Fact]
    public void Resource_keys_used_from_code_exist()
    {
        var known = KnownKeys();
        var missing = new List<string>();
        foreach (var file in CodeFiles())
        {
            foreach (Match match in CodeResourceReference().Matches(File.ReadAllText(file)))
            {
                var key = match.Groups[1].Value;
                if (!known.Contains(key)) missing.Add($"{Path.GetFileName(file)}: {key}");
            }
        }

        Assert.Empty(missing);
    }

    [Fact]
    public void Binding_paths_name_real_view_model_properties()
    {
        var core = typeof(Core.ViewModels.MainViewModel).Assembly;
        var names = new HashSet<string>(StringComparer.Ordinal)
        {
            // Bound on framework objects.
            "Text", "Title", "Name",
        };
        foreach (var type in core.GetExportedTypes())
        {
            foreach (var property in type.GetProperties(BindingFlags.Public | BindingFlags.Instance)) names.Add(property.Name);
        }

        var unknown = new List<string>();
        foreach (var file in XamlFiles())
        {
            foreach (Match match in BindingPath().Matches(File.ReadAllText(file)))
            {
                foreach (var segment in match.Groups[1].Value.Split('.'))
                {
                    if (!names.Contains(segment)) unknown.Add($"{Path.GetFileName(file)}: {match.Groups[1].Value}");
                }
            }
        }

        Assert.Empty(unknown);
    }

    [Fact]
    public void Commands_bound_in_xaml_exist_on_the_view_models()
    {
        var core = typeof(Core.ViewModels.MainViewModel).Assembly;
        var commands = core.GetExportedTypes()
            .SelectMany(type => type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            .Where(property => property.Name.EndsWith("Command", StringComparison.Ordinal))
            .Select(property => property.Name)
            .ToHashSet(StringComparer.Ordinal);
        var unknown = XamlFiles()
            .SelectMany(file => CommandBinding().Matches(File.ReadAllText(file)).Select(match => (File: Path.GetFileName(file), Command: match.Groups[1].Value)))
            .Where(item => !commands.Contains(item.Command))
            .Select(item => $"{item.File}: {item.Command}")
            .ToList();
        Assert.Empty(unknown);
    }

    [Fact]
    public void Windows_do_not_replace_the_fluent_window_style()
    {
        // ThemeManager only applies the Fluent window style (Mica, dark title bar) when Style is not set.
        foreach (var file in XamlFiles())
        {
            var text = File.ReadAllText(file);
            if (!text.TrimStart().StartsWith("<Window", StringComparison.Ordinal)) continue;
            var header = text[..text.IndexOf('>', StringComparison.Ordinal)];
            Assert.DoesNotContain("Style=", header, StringComparison.Ordinal);
            Assert.DoesNotContain("Background=", header, StringComparison.Ordinal);
        }
    }

    [GeneratedRegex("x:Key=\"([^\"{}]+)\"")]
    private static partial Regex KeyDefinition();

    [GeneratedRegex(@"\{(DynamicResource|StaticResource) ([A-Za-z0-9_.]+)\}")]
    private static partial Regex ResourceReference();

    [GeneratedRegex(@"(?:SetResourceReference\([^,]+,\s*|TryFindResource\(|FindResource\()""([A-Za-z0-9_.]+)""")]
    private static partial Regex CodeResourceReference();

    // {Binding Path} or {Binding Path, …} – skips ElementName/RelativeSource bindings and plain {Binding}.
    [GeneratedRegex(@"\{Binding (?!ElementName|RelativeSource|Path=)([A-Za-z][A-Za-z0-9_.]*)[,}]")]
    private static partial Regex BindingPath();

    [GeneratedRegex(@"Command=""\{Binding ([A-Za-z0-9_]+Command)\}""")]
    private static partial Regex CommandBinding();
}
