using System.Globalization;
using System.Security;
using System.Text;

namespace GarminConnectMCP.Core.Services;

/// <summary>
/// The Windows Task Scheduler definition of the background agent: <c>"Garmin Connect MCP.exe" --keepalive</c>
/// (a windowless app that runs <c>garmin-connect-mcp keepalive</c> hidden) at logon and every hour, as the
/// current user, without administrator rights. Missed runs (sleep, shutdown) start as soon as possible.
/// </summary>
public static class KeepaliveTask
{
    /// <summary>Task names are machine-wide, so each Windows user gets their own.</summary>
    public static string Name(string userName)
    {
        var safe = new StringBuilder();
        foreach (var character in userName ?? "")
        {
            safe.Append(character is '\\' or '/' or ':' or '*' or '?' or '"' or '<' or '>' or '|' || char.IsControl(character) ? '_' : character);
        }

        return $"Garmin Connect MCP keep-alive ({(safe.Length > 0 ? safe.ToString().Trim() : "user")})";
    }

    /// <summary>
    /// Task XML (Task Scheduler 1.2 schema). <paramref name="userId"/> is DOMAIN\user; with
    /// <paramref name="atLogon"/> false the logon trigger is left out (some policies refuse it for
    /// standard users; the hourly trigger with StartWhenAvailable still runs soon after logon).
    /// </summary>
    public static string Xml(string appPath, string userId, DateTime startBoundary, bool atLogon = true)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(appPath);
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        var user = SecurityElement.Escape(userId);
        var command = SecurityElement.Escape(appPath);
        var start = startBoundary.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture);
        var logon = atLogon
            ? $"""
                  <LogonTrigger>
                    <Enabled>true</Enabled>
                    <UserId>{user}</UserId>
                    <Delay>PT2M</Delay>
                  </LogonTrigger>
              """
            : "";
        return $"""
            <?xml version="1.0" encoding="UTF-16"?>
            <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
              <RegistrationInfo>
                <Author>Garmin Connect MCP</Author>
                <Description>Keeps Garmin Connect MCP signed in to Garmin and up to date, so your AI apps can always reach Garmin. Turn it off in Garmin Connect MCP.</Description>
              </RegistrationInfo>
              <Triggers>
            {logon}      <TimeTrigger>
                  <Enabled>true</Enabled>
                  <StartBoundary>{start}</StartBoundary>
                  <Repetition>
                    <Interval>PT1H</Interval>
                    <StopAtDurationEnd>false</StopAtDurationEnd>
                  </Repetition>
                </TimeTrigger>
              </Triggers>
              <Principals>
                <Principal id="Author">
                  <UserId>{user}</UserId>
                  <LogonType>InteractiveToken</LogonType>
                  <RunLevel>LeastPrivilege</RunLevel>
                </Principal>
              </Principals>
              <Settings>
                <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
                <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
                <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
                <StartWhenAvailable>true</StartWhenAvailable>
                <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
                <IdleSettings>
                  <StopOnIdleEnd>false</StopOnIdleEnd>
                  <RestartOnIdle>false</RestartOnIdle>
                </IdleSettings>
                <AllowStartOnDemand>true</AllowStartOnDemand>
                <Enabled>true</Enabled>
                <Hidden>false</Hidden>
                <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>
                <Priority>7</Priority>
              </Settings>
              <Actions Context="Author">
                <Exec>
                  <Command>{command}</Command>
                  <Arguments>{LaunchOptions.KeepaliveFlag}</Arguments>
                </Exec>
              </Actions>
            </Task>
            """;
    }
}
