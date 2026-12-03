import AppKit
import Sparkle
import SwiftUI

@main
struct GarminConnectMCPApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var model = AppModel()
    @StateObject private var updates: UpdaterModel
    private let updaterController: SPUStandardUpdaterController?

    init() {
        // Sparkle only runs in a real, signed bundle with a feed (not in tests or screenshot mode).
        let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String
        let controller = ScreenshotMode.isActive || feed == nil ? nil : SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
        updaterController = controller
        _updates = StateObject(wrappedValue: UpdaterModel(controller: controller))
    }

    var body: some Scene {
        Window("Garmin Connect MCP", id: "main") {
            RootView()
                .environmentObject(model)
                .environmentObject(updates)
                .tint(Brand.mid)
                .frame(minWidth: 620, idealWidth: 660, minHeight: 680, idealHeight: 740)
        }
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(after: .appInfo) { CheckForUpdatesCommand(updates: updates) }
            CommandGroup(replacing: .newItem) {}
            CommandGroup(replacing: .help) {
                Link("Garmin Connect MCP Help", destination: URL(string: "https://github.com/lkeld/garmin-connect-mcp#readme")!)
            }
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        if ScreenshotMode.isActive { ScreenshotMode.run() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        ZStack(alignment: .bottom) {
            switch model.phase {
            case .loading:
                ProgressView("Loading…").frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(let message):
                VStack(spacing: 14) {
                    Image(systemName: "exclamationmark.triangle").font(.system(size: 40)).foregroundStyle(.orange)
                    Text("Something went wrong").font(.title2.weight(.semibold))
                    Text(message).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 420)
                    Button("Try Again") { Task { await model.load() } }.buttonStyle(.borderedProminent)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .onboarding(let step):
                OnboardingView(step: step)
            case .main:
                MainView()
            }
            if let toast = model.toast {
                ToastView(text: toast)
                    .padding(.bottom, 18)
                    .task(id: toast) {
                        try? await Task.sleep(nanoseconds: 2_600_000_000)
                        withAnimation { model.toast = nil }
                    }
            }
        }
        .animation(.easeInOut(duration: 0.2), value: model.toast)
        .task { if model.phase == .loading && !ScreenshotMode.isActive { await model.load() } }
    }
}
