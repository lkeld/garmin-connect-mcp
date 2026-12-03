import Foundation
import ServiceManagement

/// The keep-alive agent (Contents/Library/LaunchAgents): runs `garmin-connect-mcp keepalive` at login and hourly,
/// so the Garmin sign-in never lapses and updates install even when no AI app or window is open. It appears in
/// System Settings → General → Login Items as "Garmin Connect MCP"; turning it off there (or in the app) sticks.
enum BackgroundAgent {
    static let flag = "--register-background-agent"
    static let plistName = "io.github.lkeld.GarminConnectMCP.keepalive.plist"
    private static let offKey = "BackgroundAgentTurnedOff"

    static var service: SMAppService { SMAppService.agent(plistName: plistName) }
    static var isOn: Bool { service.status == .enabled }
    /// The person switched it off in System Settings → Login Items.
    static var needsApproval: Bool { service.status == .requiresApproval }

    /// Registers the agent unless the person turned it off in the app. Safe to call on every launch.
    static func ensureRegistered() {
        guard !UserDefaults.standard.bool(forKey: offKey), service.status == .notRegistered || service.status == .notFound else { return }
        do {
            try service.register()
        } catch {
            NSLog("Garmin Connect MCP background agent: %@", error.localizedDescription)
        }
    }

    static func setOn(_ on: Bool) throws {
        UserDefaults.standard.set(!on, forKey: offKey)
        if on {
            if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems(); return }
            try service.register()
        } else {
            try service.unregister()
        }
    }

    /// `--register-background-agent`: started invisibly by the engine after a background update.
    static func runRegistration() -> Never {
        ensureRegistered()
        exit(0)
    }

    static let unregisterFlag = "--unregister-background-agent"

    /// `--unregister-background-agent`: removes the agent (for uninstalling and tests).
    static func runUnregistration() -> Never {
        try? service.unregister()
        exit(0)
    }
}
