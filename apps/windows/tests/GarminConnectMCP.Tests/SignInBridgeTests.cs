using GarminConnectMCP.Core.Engine;
using GarminConnectMCP.Core.SignIn;

namespace GarminConnectMCP.Tests;

public sealed class GmnEventTests
{
    // Exactly what scripts/fake-garmin.mjs posts (via JSON.stringify and the WebView2 bridge).
    private const string Authenticated = "{\"eventType\":\"USER_AUTHENTICATED\",\"flowName\":\"AUTHENTICATION\",\"logMessage\":\"\",\"data\":{\"serviceTicket\":\"ST-0424242-fakeTicket-cas\",\"serviceUrl\":\"https://mobile.integration.garmin.com/gcm/ios\"}}";
    private const string Communication = "{\"eventType\":\"COMMUNICATION\",\"flowName\":\"AUTHENTICATION\",\"logMessage\":\"\",\"data\":{\"communication\":{\"type\":\"ERROR\",\"message\":\"Invalid sign in. (Passwords are case sensitive.)\",\"confirmationText\":\"OK\"}}}";

    [Fact]
    public void User_authenticated_carries_the_ticket_and_service_url()
    {
        Assert.True(GmnEvent.TryParse(Authenticated, out var gmnEvent));
        Assert.Equal(GmnEventType.UserAuthenticated, gmnEvent.Type);
        Assert.Equal("ST-0424242-fakeTicket-cas", gmnEvent.ServiceTicket);
        Assert.Equal("https://mobile.integration.garmin.com/gcm/ios", gmnEvent.ServiceUrl);
        Assert.Equal("AUTHENTICATION", gmnEvent.FlowName);
    }

    [Fact]
    public void Communication_events_carry_a_message_to_show()
    {
        Assert.True(GmnEvent.TryParse(Communication, out var gmnEvent));
        Assert.Equal(GmnEventType.Communication, gmnEvent.Type);
        Assert.NotNull(gmnEvent.Communication);
        Assert.True(gmnEvent.Communication.IsError);
        Assert.Equal("Invalid sign in. (Passwords are case sensitive.)", gmnEvent.Communication.Message);
        Assert.Equal("OK", gmnEvent.Communication.ConfirmationText);
    }

    [Theory]
    [InlineData("PAGE_LOAD", GmnEventType.PageLoad)]
    [InlineData("USER_EXIT", GmnEventType.UserExit)]
    [InlineData("SESSION_EXPIRED", GmnEventType.SessionExpired)]
    [InlineData("session_expired", GmnEventType.SessionExpired)]
    [InlineData("SOMETHING_NEW", GmnEventType.Unknown)]
    public void Event_types_are_recognised(string raw, GmnEventType expected)
    {
        Assert.True(GmnEvent.TryParse($"{{\"eventType\":\"{raw}\",\"data\":{{}}}}", out var gmnEvent));
        Assert.Equal(expected, gmnEvent.Type);
        Assert.Equal(raw, gmnEvent.RawType);
    }

    [Fact]
    public void Double_encoded_messages_and_string_data_are_accepted()
    {
        var doubleEncoded = System.Text.Json.JsonSerializer.Serialize(Authenticated);
        Assert.True(GmnEvent.TryParse(doubleEncoded, out var first));
        Assert.Equal("ST-0424242-fakeTicket-cas", first.ServiceTicket);

        var stringData = "{\"eventType\":\"USER_AUTHENTICATED\",\"data\":\"{\\\"serviceTicket\\\":\\\"ST-77777-abc\\\"}\"}";
        Assert.True(GmnEvent.TryParse(stringData, out var second));
        Assert.Equal("ST-77777-abc", second.ServiceTicket);
        Assert.Null(second.ServiceUrl);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("[1,2]")]
    [InlineData("42")]
    [InlineData("{\"data\":{}}")]
    [InlineData("{\"eventType\":7}")]
    public void Anything_else_is_ignored(string? message) => Assert.False(GmnEvent.TryParse(message, out _));

    [Fact]
    public void Suspicious_tickets_are_dropped()
    {
        var spaced = Authenticated.Replace("ST-0424242-fakeTicket-cas", "ST-1 2", StringComparison.Ordinal);
        Assert.True(GmnEvent.TryParse(spaced, out var withSpace));
        Assert.Null(withSpace.ServiceTicket);

        var huge = Authenticated.Replace("ST-0424242-fakeTicket-cas", "ST-" + new string('a', 700), StringComparison.Ordinal);
        Assert.True(GmnEvent.TryParse(huge, out var tooLong));
        Assert.Null(tooLong.ServiceTicket);
    }

    [Fact]
    public void Communication_without_a_message_is_ignored_and_confirmation_defaults_to_ok()
    {
        Assert.True(GmnEvent.TryParse("{\"eventType\":\"COMMUNICATION\",\"data\":{\"communication\":{\"type\":\"INFO\"}}}", out var empty));
        Assert.Null(empty.Communication);
        Assert.True(GmnEvent.TryParse("{\"eventType\":\"COMMUNICATION\",\"data\":{\"communication\":{\"message\":\"Check your email\"}}}", out var info));
        Assert.Equal("OK", info.Communication!.ConfirmationText);
        Assert.False(info.Communication.IsError);
    }
}

public sealed class SignInNavigationPolicyTests
{
    private static SsoConfig Real() => new()
    {
        SignInUrl = "https://sso.garmin.com/mobile/sso/en_US/sign-in?clientId=GCM_IOS_DARK&service=https%3A%2F%2Fmobile.integration.garmin.com%2Fgcm%2Fios",
        ServiceUrl = "https://mobile.integration.garmin.com/gcm/ios",
        AllowedHosts = ["sso.garmin.com", "static.garmin.com", "www.garmin.com", "www.google.com", "www.gstatic.com", "www.recaptcha.net", "appleid.apple.com", "accounts.google.com"],
    };

    private static SsoConfig TestMode() => Real() with
    {
        SignInUrl = "http://127.0.0.1:4567/__garmin/sso.garmin.com/mobile/sso/en_US/sign-in?clientId=GCM_IOS_DARK",
        AllowedHosts = [.. Real().AllowedHosts, "127.0.0.1:4567"],
    };

    [Theory]
    [InlineData("https://sso.garmin.com/mobile/sso/en_US/sign-in?x=1")]
    [InlineData("https://SSO.Garmin.com/portal/api")]
    [InlineData("https://www.recaptcha.net/recaptcha/api2/anchor")]
    [InlineData("https://appleid.apple.com/auth/authorize")]
    [InlineData("about:blank")]
    public void Allowed_hosts_load_in_the_window(string url) =>
        Assert.Equal(NavigationAction.Allow, new SignInNavigationPolicy(Real()).Evaluate(url).Action);

    [Theory]
    [InlineData("https://www.garmin.com.evil.example/phish")]
    [InlineData("https://support.garmin.com/help")]
    [InlineData("http://sso.garmin.com/mobile/sso")]
    [InlineData("mailto:help@garmin.com")]
    public void Other_links_open_in_the_browser(string url) =>
        Assert.Equal(NavigationAction.OpenExternally, new SignInNavigationPolicy(Real()).Evaluate(url).Action);

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("file:///C:/Windows/win.ini")]
    [InlineData("ms-settings:privacy")]
    [InlineData("not a url")]
    [InlineData("")]
    public void Unsafe_or_invalid_navigations_are_blocked(string url) =>
        Assert.Equal(NavigationAction.Block, new SignInNavigationPolicy(Real()).Evaluate(url).Action);

    [Fact]
    public void Navigating_to_the_service_url_with_a_ticket_hands_over_the_ticket()
    {
        var decision = new SignInNavigationPolicy(Real()).Evaluate("https://mobile.integration.garmin.com/gcm/ios?ticket=ST-0424242-fakeTicket-cas");
        Assert.Equal(NavigationAction.CaptureTicket, decision.Action);
        Assert.Equal("ST-0424242-fakeTicket-cas", decision.Ticket);
        Assert.Equal("https://mobile.integration.garmin.com/gcm/ios", decision.ServiceUrl);
        var encoded = new SignInNavigationPolicy(Real()).Evaluate("https://mobile.integration.garmin.com/gcm/ios/?foo=1&ticket=ST-12%2D34-x");
        Assert.Equal("ST-12-34-x", encoded.Ticket);
    }

    [Theory]
    [InlineData("https://mobile.integration.garmin.com/gcm/ios")]
    [InlineData("https://mobile.integration.garmin.com/gcm/ios?ticket=")]
    [InlineData("https://mobile.integration.garmin.com/gcm/android?ticket=ST-1234")]
    [InlineData("https://evil.example/gcm/ios?ticket=ST-1234")]
    public void Other_service_urls_do_not_hand_over_tickets(string url) =>
        Assert.NotEqual(NavigationAction.CaptureTicket, new SignInNavigationPolicy(Real()).Evaluate(url).Action);

    [Fact]
    public void Test_mode_allows_only_the_loopback_fake_garmin_over_http()
    {
        var policy = new SignInNavigationPolicy(TestMode());
        Assert.Equal(NavigationAction.Allow, policy.Evaluate(TestMode().SignInUrl).Action);
        Assert.Equal(NavigationAction.OpenExternally, policy.Evaluate("http://127.0.0.1:9999/other-port").Action);
        Assert.Equal(NavigationAction.OpenExternally, policy.Evaluate("http://example.com/").Action);
        Assert.True(policy.IsTrustedSource("http://127.0.0.1:4567/__garmin/sso.garmin.com/mobile/sso/en_US/sign-in"));
    }

    [Theory]
    [InlineData("https://sso.garmin.com/mobile/sso/en_US/sign-in", true)]
    [InlineData("https://www.google.com/recaptcha", true)]
    [InlineData("https://evil.example/", false)]
    [InlineData("http://127.0.0.1:4567/", false)]
    [InlineData(null, false)]
    public void Only_allowed_hosts_may_post_events(string? source, bool trusted) =>
        Assert.Equal(trusted, new SignInNavigationPolicy(Real()).IsTrustedSource(source));
}
