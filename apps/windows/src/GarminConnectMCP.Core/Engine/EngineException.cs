namespace GarminConnectMCP.Core.Engine;

/// <summary>
/// An error reported by the engine (<c>{"ok":false,"error":{"code","message"}}</c>) or raised while
/// running it. <see cref="Exception.Message"/> is always safe to show to the user.
/// </summary>
public sealed class EngineException : Exception
{
    public EngineException(string code, string message, string? details = null, Exception? innerException = null)
        : base(message, innerException)
    {
        Code = code;
        Details = details;
    }

    /// <summary>Machine-readable code, e.g. <c>invalid_credentials</c> or <see cref="EngineErrorCodes.EngineCrashed"/>.</summary>
    public string Code { get; }

    /// <summary>Extra diagnostics for the log (for example the tail of stderr). Never contains stdin.</summary>
    public string? Details { get; }
}

/// <summary>Error codes the app handles specially. Engine codes come from <c>src/app/protocol.ts</c>.</summary>
public static class EngineErrorCodes
{
    // Raised by this app while running the engine.
    public const string EngineMissing = "engine_missing";
    public const string EngineCrashed = "engine_crashed";
    public const string EngineTimeout = "engine_timeout";
    public const string InvalidResponse = "engine_invalid_response";

    // Reported by the engine.
    public const string InvalidCredentials = "invalid_credentials";
    public const string InvalidMfa = "invalid_mfa";
    public const string MfaExpired = "mfa_expired";
    public const string CaptchaRequired = "captcha_required";
    public const string RateLimited = "rate_limited";
    public const string Network = "network";
    public const string InvalidTicket = "invalid_ticket";
    public const string AccountActionRequired = "account_action_required";
    public const string NotConnected = "not_connected";
    public const string ReauthRequired = "reauth_required";
    public const string InvalidInput = "invalid_input";
}
