using GarminConnectMCP.Core.Engine;

namespace GarminConnectMCP.Core.SignIn;

public enum NavigationAction
{
    /// <summary>Load it in the sign-in window.</summary>
    Allow,

    /// <summary>Cancel and open it in the default browser (help, privacy, create account…).</summary>
    OpenExternally,

    /// <summary>Cancel and ignore (unsupported or unsafe scheme).</summary>
    Block,

    /// <summary>Cancel: the page is handing over a service ticket via <c>serviceUrl?ticket=…</c>.</summary>
    CaptureTicket,
}

public sealed record NavigationDecision(NavigationAction Action, string? Ticket = null, string? ServiceUrl = null);

/// <summary>Navigation rules for the sign-in web view (docs/DESKTOP_APPS.md section 3.3–3.4).</summary>
public sealed class SignInNavigationPolicy
{
    private static readonly string[] LoopbackHosts = ["127.0.0.1", "localhost", "[::1]", "::1"];
    private readonly HashSet<string> _allowed;
    private readonly Uri? _serviceUri;
    private readonly string _ticketParameter;

    public SignInNavigationPolicy(SsoConfig config)
    {
        ArgumentNullException.ThrowIfNull(config);
        _allowed = new HashSet<string>(config.AllowedHosts.Where(host => !string.IsNullOrWhiteSpace(host)).Select(host => host.Trim()), StringComparer.OrdinalIgnoreCase);
        _serviceUri = Uri.TryCreate(config.ServiceUrl, UriKind.Absolute, out var service) ? service : null;
        _ticketParameter = string.IsNullOrWhiteSpace(config.TicketQueryParameter) ? "ticket" : config.TicketQueryParameter;
        // The configured sign-in page itself is always allowed (in test mode it is a loopback http URL).
        if (Uri.TryCreate(config.SignInUrl, UriKind.Absolute, out var signIn) && IsLoopback(signIn)) _allowed.Add(signIn.Authority);
    }

    /// <summary>Decides what to do with a top-level navigation (including redirects).</summary>
    public NavigationDecision Evaluate(string? url)
    {
        if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url, UriKind.Absolute, out var uri)) return new NavigationDecision(NavigationAction.Block);
        if (TryGetTicket(uri, out var ticket)) return new NavigationDecision(NavigationAction.CaptureTicket, ticket, _serviceUri!.GetLeftPart(UriPartial.Path));
        if (uri.Scheme == "about" && (uri.AbsoluteUri == "about:blank" || uri.AbsoluteUri == "about:srcdoc")) return new NavigationDecision(NavigationAction.Allow);
        if (IsAllowedHost(uri)) return new NavigationDecision(NavigationAction.Allow);
        if (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeMailto)
        {
            return new NavigationDecision(NavigationAction.OpenExternally);
        }

        return new NavigationDecision(NavigationAction.Block);
    }

    /// <summary>Only documents from allowed hosts may post GMN events.</summary>
    public bool IsTrustedSource(string? url) =>
        !string.IsNullOrWhiteSpace(url) && Uri.TryCreate(url, UriKind.Absolute, out var uri) && IsAllowedHost(uri);

    private bool IsAllowedHost(Uri uri)
    {
        if (uri.Scheme == Uri.UriSchemeHttps) return _allowed.Contains(uri.Host) || _allowed.Contains(uri.Authority);
        // Plain http only for the loopback fake Garmin used in tests (allowedHosts lists it with its port).
        return uri.Scheme == Uri.UriSchemeHttp && IsLoopback(uri) && _allowed.Contains(uri.Authority);
    }

    private bool TryGetTicket(Uri uri, out string ticket)
    {
        ticket = "";
        if (_serviceUri is null) return false;
        if (!string.Equals(uri.Scheme, _serviceUri.Scheme, StringComparison.OrdinalIgnoreCase)
            || !string.Equals(uri.Authority, _serviceUri.Authority, StringComparison.OrdinalIgnoreCase)
            || !string.Equals(uri.AbsolutePath.TrimEnd('/'), _serviceUri.AbsolutePath.TrimEnd('/'), StringComparison.Ordinal))
        {
            return false;
        }

        foreach (var pair in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var separator = pair.IndexOf('=');
            var name = Decode(separator < 0 ? pair : pair[..separator]);
            if (!string.Equals(name, _ticketParameter, StringComparison.Ordinal)) continue;
            var value = separator < 0 ? "" : Decode(pair[(separator + 1)..]).Trim();
            if (value.Length is > 0 and <= 600)
            {
                ticket = value;
                return true;
            }
        }

        return false;
    }

    private static string Decode(string value)
    {
        try
        {
            return Uri.UnescapeDataString(value.Replace('+', ' '));
        }
        catch (UriFormatException)
        {
            return value;
        }
    }

    private static bool IsLoopback(Uri uri) => LoopbackHosts.Contains(uri.Host, StringComparer.OrdinalIgnoreCase) || uri.IsLoopback;
}
