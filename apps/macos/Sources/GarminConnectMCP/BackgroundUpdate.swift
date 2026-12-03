import AppKit
import Sparkle

/// `--background-update`: the engine (the helper AI apps run every day) starts the app this way when a new
/// version is out, so it stays current even if nobody reopens it. No window, no Dock icon, no prompts:
/// Sparkle checks the appcast, downloads and verifies the signed update, installs it in place, and the app
/// exits without relaunching. Respects "Install updates automatically" being switched off in the app.
enum BackgroundUpdate {
    static let flag = "--background-update"
    static var isRequested: Bool { CommandLine.arguments.contains(flag) }

    static func run() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = BackgroundUpdateDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}

final class BackgroundUpdateDelegate: NSObject, NSApplicationDelegate, SPUUpdaterDelegate {
    private var updater: SPUUpdater?
    private var installing = false
    private var finished = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let me = ProcessInfo.processInfo.processIdentifier
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
            .filter { $0.processIdentifier != me && !$0.isTerminated }
        // An open copy of the app updates itself; of two background runs, the older one wins.
        if others.contains(where: { $0.activationPolicy == .regular || $0.processIdentifier < me }) {
            return finish("another copy is running")
        }
        guard Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil else { return finish("no update feed") }
        // Never linger: give up after 15 minutes (slow network, stuck download). Sparkle resumes next time.
        DispatchQueue.main.asyncAfter(deadline: .now() + 15 * 60) { [weak self] in self?.finish("timed out") }

        let updater = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: SPUStandardUserDriver(hostBundle: .main, delegate: nil), delegate: self)
        self.updater = updater
        do {
            try updater.start()
        } catch {
            return finish("could not start the updater: \(error.localizedDescription)")
        }
        guard updater.automaticallyDownloadsUpdates else { return finish("automatic updates are switched off") }
        updater.checkForUpdatesInBackground()
    }

    /// Sparkle downloaded and verified the update and would install it on quit: install it now instead.
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
        installing = true
        log("installing \(item.displayVersionString)")
        immediateInstallHandler()
        // With relaunching off, Sparkle's installer waits for the app to quit and then swaps the new version in.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.finish("quitting so the update installs") }
        return true
    }

    /// Nobody asked for the app, so don't open it after installing.
    func updaterShouldRelaunchApplication(_ updater: SPUUpdater) -> Bool { false }

    /// Tests point the updater at a local feed (the engine passes this through only when it is set).
    func feedURLString(for updater: SPUUpdater) -> String? {
        let override = ProcessInfo.processInfo.environment["GARMIN_MCP_APPCAST_URL"]
        return override?.isEmpty == false ? override : nil
    }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        guard !installing else { return }
        finish(error.map { "finished: \($0.localizedDescription)" } ?? "finished")
    }

    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        guard !installing else { return }
        finish("stopped: \(error.localizedDescription)")
    }

    private func finish(_ reason: String) {
        guard !finished else { return }
        finished = true
        log(reason)
        NSApp.terminate(nil)
    }

    private func log(_ message: String) {
        NSLog("Garmin Connect MCP background update: %@", message)
    }
}
