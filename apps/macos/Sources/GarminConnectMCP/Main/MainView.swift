import SwiftUI

struct MainView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var updates: UpdaterModel
    @State private var confirmSignOut = false
    @State private var showOther = false

    var body: some View {
        Form {
            if let version = model.availableUpdate {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: "arrow.down.circle.fill").font(.title2).foregroundStyle(.tint)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Version \(version) is ready").font(.headline)
                            Text("Install it now, or it installs by itself the next time this app quits.").font(.callout).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Install Now") { updates.checkForUpdates() }
                            .buttonStyle(.borderedProminent)
                            .disabled(!updates.canCheckForUpdates)
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .combine)
                }
            }

            if model.restartToFinishUpdate {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: "arrow.clockwise.circle.fill").font(.title2).foregroundStyle(.orange)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Restart Claude to finish updating").font(.headline)
                            Text("Garmin Connect MCP \(model.status?.version ?? "") is installed, but your AI app is still using the previous version until it restarts.")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if model.claudeIsRunning {
                            Button("Restart Claude") { Task { await model.finishUpdateByRestartingClaude() } }
                                .buttonStyle(.borderedProminent)
                        }
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .combine)
                }
            }

            Section { accountHeader }

            Section {
                if model.installedClients.isEmpty {
                    Text("No AI apps found on this Mac. Install Claude Desktop, or use “Other apps” below.").foregroundStyle(.secondary)
                }
                ForEach(model.mainClients) { client in
                    ClientRow(client: client, busy: model.clientBusy.contains(client.id), restartPending: model.restartPending.contains(client.id), canRestart: model.canRestart(client),
                              onConnect: { Task { await model.requestConnect(client) } },
                              onDisconnect: { Task { await model.disconnect(client) } },
                              onRestart: { Task { await model.restart(client) } })
                }
                if !model.developerClients.isEmpty {
                    DisclosureGroup("Developer tools (\(model.developerClients.count))") {
                        ForEach(model.developerClients) { client in
                            ClientRow(client: client, busy: model.clientBusy.contains(client.id), restartPending: model.restartPending.contains(client.id), canRestart: model.canRestart(client),
                                      onConnect: { Task { await model.requestConnect(client) } },
                                      onDisconnect: { Task { await model.disconnect(client) } },
                                      onRestart: { Task { await model.restart(client) } })
                        }
                    }
                }
                if let error = model.clientError {
                    Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).font(.callout)
                }
                OtherAppsDisclosure(isExpanded: $showOther)
            } header: {
                Text("AI apps")
            } footer: {
                Text("Connected apps can use Garmin tools in their chats. Apps that need a restart are marked.").frame(maxWidth: .infinity, alignment: .leading)
            }

            Section {
                Picker("What can your AI do?", selection: Binding(get: { model.permissions }, set: { level in Task { await model.setPermissions(level) } })) {
                    ForEach(PermissionLevel.allCases) { level in
                        VStack(alignment: .leading) {
                            Text(level.title)
                            Text(level.detail).font(.caption).foregroundStyle(.secondary)
                        }
                        .tag(level)
                    }
                }
                .pickerStyle(.radioGroup)
            } header: {
                Text("Permissions")
            } footer: {
                Text("Takes effect immediately. Your AI app still asks before it uses Garmin tools.").frame(maxWidth: .infinity, alignment: .leading)
            }

            Section("Account") {
                LabeledContent("Connection") {
                    HStack(spacing: 10) {
                        testStatus
                        Button("Test Connection") { Task { await model.testConnection() } }
                            .disabled(model.testState == .running || !model.isConnected)
                    }
                }
                if model.needsSignIn {
                    Button("Sign In Again") { model.showSignInSheet = true }
                }
                Button("Sign Out of Garmin…", role: .destructive) { confirmSignOut = true }
                    .disabled(!model.isConnected)
            }

            Section("About") {
                LabeledContent("Version", value: model.status?.version ?? "–")
                Toggle("Install updates automatically", isOn: Binding(get: { updates.automaticallyUpdates }, set: { updates.automaticallyUpdates = $0 }))
                Toggle(isOn: Binding(get: { model.backgroundAgentOn }, set: { model.setBackgroundAgent($0) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Keep Garmin connected in the background")
                        Text("Starts quietly when you log in, keeps your Garmin sign-in fresh and installs updates, so your AI apps can always reach Garmin, even when you use them remotely.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                HStack {
                    Button("Check for Updates…") { updates.checkForUpdates() }.disabled(!updates.canCheckForUpdates)
                    Spacer()
                    Button("Open Data Folder") { model.openDataFolder() }
                    Button("Copy Diagnostics") { Task { await model.copyDiagnostics() } }
                    Link("Help", destination: URL(string: "https://github.com/lkeld/garmin-connect-mcp#readme")!)
                }
                Text("Unofficial app · not affiliated with Garmin.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .restartBeforeConnect(model)
        .sheet(isPresented: $model.showSignInSheet) { SignInSheet() }
        .confirmationDialog("Sign out of Garmin?", isPresented: $confirmSignOut) {
            Button("Sign Out", role: .destructive) {
                Task {
                    await SignInStorage.clear()
                    await model.signOut()
                }
            }
        } message: {
            Text("Your AI apps will lose access to Garmin until you sign in again.")
        }
        .task { await model.refreshClients(repair: true) }
    }

    private var accountHeader: some View {
        HStack(spacing: 14) {
            AvatarView(initials: model.account?.initials ?? "G", size: 52)
            VStack(alignment: .leading, spacing: 3) {
                Text(model.account?.name ?? "Not signed in").font(.title2.weight(.semibold))
                Text("Garmin Connect · \(model.account?.regionLabel ?? "International")").foregroundStyle(.secondary)
            }
            Spacer()
            if model.needsSignIn {
                VStack(alignment: .trailing, spacing: 6) {
                    StatusBadge(text: "Sign-in needed", color: .orange)
                    Button("Sign In Again") { model.showSignInSheet = true }.buttonStyle(.borderedProminent)
                }
            } else {
                StatusBadge(text: "Connected", color: .green)
            }
        }
        .padding(.vertical, 6)
    }

    @ViewBuilder private var testStatus: some View {
        switch model.testState {
        case .idle:
            EmptyView()
        case .running:
            ProgressView().controlSize(.small)
        case .success(let result):
            Label(successText(result), systemImage: "checkmark.circle.fill").foregroundStyle(.green).font(.callout).lineLimit(1)
        case .failure(let message):
            Label(message, systemImage: "xmark.octagon.fill").foregroundStyle(.red).font(.callout).lineLimit(2)
        }
    }

    private func successText(_ result: TestResult) -> String {
        var text = "Garmin responded in \(result.latencyMs) ms"
        if let activity = result.lastActivity, let name = activity.name {
            text += " · Last activity: \(name)"
            if let distance = activity.distanceKm { text += String(format: ", %.1f km", distance) }
        }
        return text
    }
}
