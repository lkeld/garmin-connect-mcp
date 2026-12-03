import Combine
import Sparkle
import SwiftUI

/// Bridges Sparkle's updater into SwiftUI (menu command and the About section).
@MainActor
final class UpdaterModel: ObservableObject {
    @Published private(set) var canCheckForUpdates = false
    private let updater: SPUUpdater?
    private var cancellable: AnyCancellable?

    init(controller: SPUStandardUpdaterController?) {
        updater = controller?.updater
        cancellable = updater?.publisher(for: \.canCheckForUpdates).receive(on: RunLoop.main).sink { [weak self] value in
            self?.canCheckForUpdates = value
        }
    }

    var automaticallyUpdates: Bool {
        get { updater?.automaticallyDownloadsUpdates ?? false }
        set {
            objectWillChange.send()
            updater?.automaticallyChecksForUpdates = true
            updater?.automaticallyDownloadsUpdates = newValue
        }
    }

    func checkForUpdates() { updater?.checkForUpdates() }
}

struct CheckForUpdatesCommand: View {
    @ObservedObject var updates: UpdaterModel
    var body: some View {
        Button("Check for Updates…") { updates.checkForUpdates() }.disabled(!updates.canCheckForUpdates)
    }
}
