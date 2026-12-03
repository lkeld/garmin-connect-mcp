import SwiftUI

/// Asks before quitting an AI app (Claude Desktop rewrites its settings while running).
struct RestartBeforeConnect: ViewModifier {
    @ObservedObject var model: AppModel
    func body(content: Content) -> some View {
        content.confirmationDialog(
            "Restart \(model.restartBeforeConnect?.name ?? "the app") to connect Garmin?",
            isPresented: Binding(get: { model.restartBeforeConnect != nil }, set: { if !$0 { model.restartBeforeConnect = nil } }),
            titleVisibility: .visible
        ) {
            if let client = model.restartBeforeConnect {
                Button("Restart \(client.name) and Connect") { Task { await model.connectWithRestart(client) } }
                Button("Cancel", role: .cancel) { model.restartBeforeConnect = nil }
            }
        } message: {
            Text("\(model.restartBeforeConnect?.name ?? "The app") needs to quit and reopen to load Garmin. Unsent messages in it may be lost.")
        }
    }
}

extension View {
    func restartBeforeConnect(_ model: AppModel) -> some View { modifier(RestartBeforeConnect(model: model)) }
}

/// Rows for a list of AI apps, with developer tools grouped after the main apps.
struct ClientList: View {
    @EnvironmentObject private var model: AppModel
    let clients: [ClientStatus]
    var body: some View {
        ForEach(Array(clients.enumerated()), id: \.element.id) { index, client in
            if index > 0 { Divider() }
            ClientRow(client: client, busy: model.clientBusy.contains(client.id), restartPending: model.restartPending.contains(client.id), canRestart: model.canRestart(client),
                      onConnect: { Task { await model.requestConnect(client) } },
                      onDisconnect: { Task { await model.disconnect(client) } },
                      onRestart: { Task { await model.restart(client) } })
                .padding(.horizontal, 6).padding(.vertical, 4)
        }
    }
}
