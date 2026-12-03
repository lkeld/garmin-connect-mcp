import AppKit
import Foundation

enum OnboardingStep: Int, CaseIterable, Comparable {
    case welcome, signIn, permissions, connectApps, done
    static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
}

enum Phase: Equatable {
    case loading
    case failed(String)
    case onboarding(OnboardingStep)
    case main
}

enum SignInState: Equatable {
    case idle
    case working(String)
    case needsCode(method: String, challenge: String)
    case failed(String)
}

/// Known bundle identifiers for AI apps that must be restarted to load a new MCP server.
private let restartableApps: [String: [String]] = [
    "claude-desktop": ["com.anthropic.claudefordesktop"],
]

@MainActor
final class AppModel: ObservableObject {
    @Published var phase: Phase = .loading
    @Published var status: StatusResult?
    @Published var clients: [ClientStatus] = []
    @Published var signIn: SignInState = .idle
    @Published var region: Region = .global
    @Published var permissions: PermissionLevel = .write
    @Published var clientBusy: Set<String> = []
    @Published var restartPending: Set<String> = []
    @Published var clientError: String?
    @Published var testState: TestState = .idle
    @Published var manualConfig: String = ""
    @Published var showSignInSheet = false
    @Published var toast: String?
    /// A newer version that is ready to install (shown as a banner; Sparkle also installs it on quit).
    @Published var availableUpdate: String?
    @Published var backgroundAgentOn = false
    /// An AI app is still running the helper from before this update; it needs a restart to use the new one.
    @Published var restartToFinishUpdate = false
    /// An AI app that must be quit before Garmin can be added (Claude Desktop rewrites its config while running).
    @Published var restartBeforeConnect: ClientStatus?

    enum TestState: Equatable { case idle, running, success(TestResult), failure(String) }

    let engine: Engine

    init(engine: Engine = Engine()) {
        self.engine = engine
    }

    var account: AccountSummary? { status?.account.account }
    var isConnected: Bool { status?.account.connected == true }
    var needsSignIn: Bool { !isConnected || status?.account.needsReauth == true }
    var installedClients: [ClientStatus] { clients.filter { $0.installed || $0.configured }.sorted { ($0.tier, 0) < ($1.tier, 0) } }
    var mainClients: [ClientStatus] { installedClients.filter { $0.tier == 1 } }
    var developerClients: [ClientStatus] { installedClients.filter { $0.tier != 1 } }
    var connectedClientNames: [String] { clients.filter(\.configured).map(\.name) }

    // MARK: Loading

    func load() async {
        do {
            let status: StatusResult = try await engine.call("status")
            apply(status)
            await refreshClients(repair: true)
            if !status.settings.onboardingCompleted || !status.account.connected {
                phase = .onboarding(status.account.connected && !status.settings.onboardingCompleted ? .permissions : (status.settings.onboardingCompleted ? .signIn : .welcome))
            } else {
                phase = .main
            }
            // Unattended UI test: go straight to Garmin's sign-in window (the fake page signs in by itself).
            if ProcessInfo.processInfo.environment["GARMIN_MCP_UI_AUTOTEST"] == "signin" && needsSignIn {
                phase = .onboarding(.signIn)
                showSignInSheet = true
            }
            await loadManualConfig()
            if !ScreenshotMode.isActive {
                if phase == .main { BackgroundAgent.ensureRegistered() }
                backgroundAgentOn = BackgroundAgent.isOn
                await checkForUpdate()
                restartToFinishUpdate = await Task.detached(priority: .utility) { StaleEngines.anyRunning() }.value
            }
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    func refreshStatus() async {
        if let status: StatusResult = try? await engine.call("status") { apply(status) }
    }

    private func apply(_ status: StatusResult) {
        self.status = status
        permissions = PermissionLevel(rawValue: status.settings.permissions) ?? .write
        region = Region(rawValue: status.account.account?.region ?? status.settings.region) ?? .global
    }

    func refreshClients(repair: Bool = false) async {
        if repair { _ = try? await engine.callJSON("repair-clients") }
        if let result: ClientsResult = try? await engine.call("clients") { clients = result.clients }
    }

    private func loadManualConfig() async {
        guard let result = try? await engine.callJSON("manual-config") as? [String: Any], let config = result["config"],
              let data = try? JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) else { return }
        manualConfig = String(decoding: data, as: UTF8.self)
    }

    // MARK: Onboarding navigation

    func go(to step: OnboardingStep) { phase = .onboarding(step) }

    func finishOnboarding() async {
        _ = try? await engine.callJSON("complete-onboarding")
        await refreshStatus()
        phase = .main
        // From now on Garmin stays signed in and the app stays current without anyone opening it.
        BackgroundAgent.ensureRegistered()
        backgroundAgentOn = BackgroundAgent.isOn
    }

    // MARK: Updates and background agent

    func checkForUpdate() async {
        struct Check: Decodable { var available: Bool; var latestVersion: String? }
        if let check: Check = try? await engine.call("check-update"), check.available, let version = check.latestVersion {
            availableUpdate = version
        } else {
            availableUpdate = nil
        }
    }

    /// Restart Claude (when it's the AI app running the old helper) so it loads the updated one.
    func finishUpdateByRestartingClaude() async {
        if let claude = clients.first(where: { $0.id == "claude-desktop" && $0.configured }), canRestart(claude) {
            await restart(claude)
            toast = "Claude restarted with the updated Garmin helper"
        }
        restartToFinishUpdate = await Task.detached(priority: .utility) { StaleEngines.anyRunning() }.value
    }

    var claudeIsRunning: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: "com.anthropic.claudefordesktop").isEmpty
    }

    func setBackgroundAgent(_ on: Bool) {
        do {
            try BackgroundAgent.setOn(on)
        } catch {
            toast = "Couldn't change the background setting: \(error.localizedDescription)"
        }
        backgroundAgentOn = BackgroundAgent.isOn
    }

    // MARK: Sign-in

    func ssoConfig() async throws -> SSOConfig {
        try await engine.call("sso-config", ["region": region.rawValue])
    }

    func completeSignIn(ticket: String, serviceUrl: String?) async {
        signIn = .working("Finishing sign-in…")
        var input: [String: Any] = ["ticket": ticket, "region": region.rawValue]
        if let serviceUrl { input["serviceUrl"] = serviceUrl }
        do {
            let _: LoginResult = try await engine.call("login-ticket", input)
            await signedIn()
        } catch {
            signIn = .failed(error.localizedDescription)
        }
    }

    func signInWithPassword(email: String, password: String) async {
        signIn = .working("Signing in…")
        do {
            let result: PasswordLoginResult = try await engine.call("login-password", ["email": email, "password": password, "region": region.rawValue])
            if result.status == "mfa", let challenge = result.challenge {
                signIn = .needsCode(method: result.method ?? "email", challenge: challenge)
            } else {
                await signedIn()
            }
        } catch {
            signIn = .failed(error.localizedDescription)
        }
    }

    func submitCode(_ code: String, challenge: String, method: String) async {
        signIn = .working("Verifying…")
        do {
            let _: LoginResult = try await engine.call("login-mfa", ["challenge": challenge, "code": code])
            await signedIn()
        } catch let error as EngineError where error.code == "invalid_mfa" {
            signIn = .needsCode(method: method, challenge: challenge)
            toast = error.message
        } catch {
            signIn = .failed(error.localizedDescription)
        }
    }

    private func signedIn() async {
        await refreshStatus()
        signIn = .idle
        await refreshClients(repair: true)
        if case .onboarding = phase {
            try? await Task.sleep(nanoseconds: 900_000_000)
            go(to: .permissions)
        } else {
            toast = "Signed in to Garmin"
        }
    }

    func signOut() async {
        _ = try? await engine.callJSON("logout")
        await refreshStatus()
        signIn = .idle
        phase = .onboarding(.signIn)
    }

    // MARK: Settings

    func setPermissions(_ level: PermissionLevel) async {
        permissions = level
        _ = try? await engine.callJSON("set-settings", ["permissions": level.rawValue])
        await refreshStatus()
    }

    func setRegion(_ value: Region) async {
        region = value
        _ = try? await engine.callJSON("set-settings", ["region": value.rawValue])
    }

    // MARK: AI apps

    func isRunning(_ client: ClientStatus) -> Bool {
        (restartableApps[client.id] ?? []).contains { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).isEmpty }
    }

    func requestConnect(_ client: ClientStatus) async {
        if client.restart == "required" && isRunning(client) {
            restartBeforeConnect = client
        } else {
            await connect(client)
            if client.restart == "required" && canRestart(client) { restartPending.remove(client.id); toast = "Garmin will be ready the next time you open \(client.name)" }
        }
    }

    /// Quit the app, add Garmin while it is closed, then reopen it.
    func connectWithRestart(_ client: ClientStatus) async {
        restartBeforeConnect = nil
        clientBusy.insert(client.id)
        let appURL = await quit(client)
        clientBusy.remove(client.id)
        await connect(client)
        if let appURL {
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = false
            _ = try? await NSWorkspace.shared.openApplication(at: appURL, configuration: configuration)
            restartPending.remove(client.id)
            toast = "\(client.name) reopened with Garmin connected"
        }
    }

    private func quit(_ client: ClientStatus) async -> URL? {
        var appURL: URL?
        for identifier in restartableApps[client.id] ?? [] {
            appURL = appURL ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier)
            for running in NSRunningApplication.runningApplications(withBundleIdentifier: identifier) {
                appURL = running.bundleURL ?? appURL
                running.terminate()
                for _ in 0..<50 where !running.isTerminated { try? await Task.sleep(nanoseconds: 200_000_000) }
            }
        }
        return appURL
    }

    func connect(_ client: ClientStatus) async {
        clientBusy.insert(client.id)
        clientError = nil
        defer { clientBusy.remove(client.id) }
        do {
            _ = try await engine.callJSON("connect-client", ["id": client.id])
            if client.restart == "required" { restartPending.insert(client.id) }
            await refreshClients()
        } catch {
            clientError = "\(client.name): \(error.localizedDescription)"
        }
    }

    func disconnect(_ client: ClientStatus) async {
        clientBusy.insert(client.id)
        defer { clientBusy.remove(client.id) }
        do {
            _ = try await engine.callJSON("disconnect-client", ["id": client.id])
            restartPending.remove(client.id)
            await refreshClients()
        } catch {
            clientError = "\(client.name): \(error.localizedDescription)"
        }
    }

    func canRestart(_ client: ClientStatus) -> Bool { restartableApps[client.id] != nil }

    /// Quit and reopen an AI app so it loads the Garmin server.
    func restart(_ client: ClientStatus) async {
        guard restartableApps[client.id] != nil else { return }
        clientBusy.insert(client.id)
        defer { clientBusy.remove(client.id) }
        guard let appURL = await quit(client) else { toast = "Open \(client.name) to start using Garmin."; return }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        _ = try? await NSWorkspace.shared.openApplication(at: appURL, configuration: configuration)
        restartPending.remove(client.id)
        toast = "\(client.name) restarted with Garmin connected"
    }

    // MARK: Account tools

    func testConnection() async {
        testState = .running
        do {
            let result: TestResult = try await engine.call("test")
            testState = .success(result)
        } catch {
            testState = .failure(error.localizedDescription)
        }
    }

    func copyDiagnostics() async {
        guard let result = try? await engine.callJSON("diagnostics"),
              let data = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]) else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(String(decoding: data, as: UTF8.self), forType: .string)
        toast = "Diagnostics copied to the clipboard"
    }

    func openDataFolder() {
        guard let path = status?.dataDir else { return }
        NSWorkspace.shared.open(URL(fileURLWithPath: path, isDirectory: true))
    }

    func copy(_ text: String, message: String = "Copied") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        toast = message
    }
}
