import AppKit
import SwiftUI

/// `--screenshot <dir>` renders every screen with sample data to PNG files, then quits.
/// Used to review the UI and by CI; it never touches the engine or the network.
enum ScreenshotMode {
    static var outputDirectory: URL? {
        let arguments = CommandLine.arguments
        if let index = arguments.firstIndex(of: "--screenshot"), arguments.indices.contains(index + 1) {
            return URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
        }
        if let path = ProcessInfo.processInfo.environment["GARMIN_MCP_UI_SCREENSHOT_DIR"], !path.isEmpty {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return nil
    }

    static var isActive: Bool { outputDirectory != nil }

    @MainActor
    static func sampleModel(phase: Phase, connected: Bool = true, needsReauth: Bool = false, configure: (AppModel) -> Void = { _ in }) -> AppModel {
        let model = AppModel(engine: Engine(executableURL: nil))
        model.status = StatusResult(
            version: "1.0.0",
            dataDir: "~/Library/Application Support/Garmin Connect MCP",
            account: AccountStatus(connected: connected, needsReauth: needsReauth, reauthReason: needsReauth ? "Your Garmin sign-in has expired." : nil,
                                   account: connected ? AccountSummary(displayName: "runner42", fullName: "Alex Morgan", profileImageUrl: nil, region: "global") : nil, secretStore: "keychain"),
            settings: EngineSettings(permissions: "write", region: "global", onboardingCompleted: phase == .main)
        )
        model.clients = [
            ClientStatus(id: "claude-desktop", name: "Claude Desktop", installed: true, configured: true, upToDate: true, configPath: "", restart: "required", restartHint: "", error: nil),
            ClientStatus(id: "claude-code", name: "Claude Code", installed: true, configured: false, upToDate: false, configPath: "", restart: "reload", restartHint: "", error: nil),
            ClientStatus(id: "cursor", name: "Cursor", installed: true, configured: true, upToDate: true, configPath: "", restart: "automatic", restartHint: "", error: nil),
            ClientStatus(id: "vscode", name: "VS Code (GitHub Copilot)", installed: true, configured: false, upToDate: false, configPath: "", restart: "automatic", restartHint: "", error: nil),
        ]
        model.manualConfig = "{\n  \"mcpServers\" : {\n    \"garmin\" : {\n      \"args\" : [\"serve\"],\n      \"command\" : \"/Applications/Garmin Connect MCP.app/Contents/MacOS/garmin-connect-mcp\"\n    }\n  }\n}"
        model.phase = phase
        configure(model)
        return model
    }

    @MainActor
    static func scenes() -> [(String, AppModel, NSAppearance.Name)] {
        [
            ("01-welcome", sampleModel(phase: .onboarding(.welcome), connected: false), .aqua),
            ("02-sign-in", sampleModel(phase: .onboarding(.signIn), connected: false), .aqua),
            ("03-sign-in-code", sampleModel(phase: .onboarding(.signIn), connected: false) { $0.signIn = .needsCode(method: "email", challenge: "x") }, .aqua),
            ("04-sign-in-error", sampleModel(phase: .onboarding(.signIn), connected: false) { $0.signIn = .failed("Garmin did not accept that email and password. Passwords are case-sensitive.") }, .aqua),
            ("05-signed-in", sampleModel(phase: .onboarding(.signIn)), .aqua),
            ("06-permissions", sampleModel(phase: .onboarding(.permissions)), .aqua),
            ("07-connect-apps", sampleModel(phase: .onboarding(.connectApps)) { $0.restartPending = ["claude-desktop"] }, .aqua),
            ("08-connect-apps-empty", sampleModel(phase: .onboarding(.connectApps)) { $0.clients = [] }, .aqua),
            ("09-done", sampleModel(phase: .onboarding(.done)), .aqua),
            ("10-main", sampleModel(phase: .main) { $0.testState = .success(TestResult(ok: true, latencyMs: 412, name: "Alex Morgan", lastActivity: ActivitySummary(name: "Morning Run", type: "running", distanceKm: 10.0, start: nil))) }, .aqua),
            ("11-main-dark", sampleModel(phase: .main), .darkAqua),
            ("12-main-needs-sign-in", sampleModel(phase: .main, needsReauth: true), .aqua),
            ("13-welcome-dark", sampleModel(phase: .onboarding(.welcome), connected: false), .darkAqua),
            ("14-connect-apps-dark", sampleModel(phase: .onboarding(.connectApps)) { $0.restartPending = ["claude-desktop"] }, .darkAqua),
            ("15-main-update-ready", sampleModel(phase: .main) { $0.availableUpdate = "1.0.3"; $0.backgroundAgentOn = true }, .aqua),
            ("16-main-restart-claude", sampleModel(phase: .main) { $0.restartToFinishUpdate = true; $0.backgroundAgentOn = true }, .darkAqua),
        ]
    }

    @MainActor
    static func run() {
        guard let directory = outputDirectory else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for window in NSApp.windows { window.orderOut(nil) }
        for (name, model, appearance) in scenes() {
            let size = NSSize(width: 660, height: 740)
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: appearance)
            window.isReleasedWhenClosed = false
            let host = NSHostingView(rootView: RootView()
                .environmentObject(model)
                .environmentObject(UpdaterModel(controller: nil))
                .tint(Brand.mid)
                .frame(width: size.width, height: size.height))
            window.contentView = host
            window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
            // Render as the active window so accent-coloured controls look as users see them.
            NSApp.setActivationPolicy(.regular)
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            if let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
                host.cacheDisplay(in: host.bounds, to: rep)
                if let png = rep.representation(using: .png, properties: [:]) {
                    try? png.write(to: directory.appendingPathComponent("\(name).png"))
                }
            }
            window.close()
        }
        NSApp.terminate(nil)
    }
}
