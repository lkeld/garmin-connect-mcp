import SwiftUI

struct OnboardingView: View {
    @EnvironmentObject private var model: AppModel
    let step: OnboardingStep

    var body: some View {
        VStack(spacing: 0) {
            if step != .welcome && step != .done {
                StepIndicator(current: step.rawValue - 1, total: 3).padding(.top, 22)
            }
            Group {
                switch step {
                case .welcome: WelcomeStep()
                case .signIn: SignInStep()
                case .permissions: PermissionsStep()
                case .connectApps: ConnectAppsStep()
                case .done: DoneStep()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .transition(.asymmetric(insertion: .move(edge: .trailing).combined(with: .opacity), removal: .opacity))
        }
        .animation(.easeInOut(duration: 0.25), value: step)
    }
}

/// Bottom bar with Back (optional) and the single primary action, macOS-style trailing.
struct StepFooter<Primary: View>: View {
    var back: (() -> Void)?
    @ViewBuilder var primary: Primary
    var body: some View {
        HStack {
            if let back { Button("Back", action: back).keyboardShortcut(.cancelAction) }
            Spacer()
            primary
        }
        .controlSize(.large)
        .padding(.horizontal, 32)
        .padding(.vertical, 20)
    }
}

struct StepHeader: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(spacing: 8) {
            Text(title).font(.system(size: 26, weight: .bold)).multilineTextAlignment(.center)
            Text(subtitle).font(.title3).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: 460)
    }
}

// MARK: - Welcome

struct WelcomeStep: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            AppIconView(size: 104)
            StepHeader(title: "Bring your Garmin data to your AI", subtitle: "Ask Claude and other AI apps about your sleep, training and health — and let them build workouts and log data for you.")
                .padding(.top, 14)
            VStack(alignment: .leading, spacing: 18) {
                FeatureRow(symbol: "waveform.path.ecg", title: "Answers from your real data", detail: "Sleep, HRV, training load, activities and more.")
                FeatureRow(symbol: "applewatch.radiowaves.left.and.right", title: "Plans that land on your watch", detail: "Create and schedule workouts in Garmin Connect.")
                FeatureRow(symbol: "lock.shield", title: "Private by design", detail: "Runs on this computer. Your password goes only to Garmin.")
            }
            .frame(maxWidth: 420)
            .padding(.top, 30)
            Spacer(minLength: 24)
            Button {
                model.go(to: .signIn)
            } label: {
                Text("Get Started").frame(minWidth: 220)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .keyboardShortcut(.defaultAction)
            Text("Unofficial app · not affiliated with Garmin").font(.footnote).foregroundStyle(.tertiary).padding(.top, 12).padding(.bottom, 24)
        }
        .padding(.horizontal, 32)
    }
}

// MARK: - Sign in

struct SignInStep: View {
    @EnvironmentObject private var model: AppModel
    @State private var usePassword = false
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 20)
            if model.isConnected && !model.needsSignIn, let account = model.account {
                signedInCard(account)
            } else {
                VStack(spacing: 22) {
                    Image(systemName: "person.crop.circle.badge.checkmark")
                        .font(.system(size: 46, weight: .light))
                        .foregroundStyle(Brand.mid)
                    StepHeader(title: "Sign in to Garmin Connect", subtitle: "You'll sign in on Garmin's own page. Two-step verification works as usual.")
                    content
                }
            }
            Spacer(minLength: 20)
            StepFooter(back: { model.go(to: .welcome) }) {
                if model.isConnected && !model.needsSignIn {
                    Button("Continue") { model.go(to: .permissions) }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                }
            }
        }
        .padding(.horizontal, 32)
        .sheet(isPresented: $model.showSignInSheet) { SignInSheet() }
    }

    @ViewBuilder private var content: some View {
        switch model.signIn {
        case .working(let message):
            VStack(spacing: 12) {
                ProgressView().controlSize(.large)
                Text(message).foregroundStyle(.secondary)
            }
            .frame(height: 140)
        case .needsCode(let method, let challenge):
            VStack(spacing: 14) {
                Text("Enter the code Garmin sent you (\(method)).").font(.headline)
                TextField("", text: $code, prompt: Text("123456"))
                    .textFieldStyle(.plain)
                    .font(.system(size: 30, weight: .semibold, design: .monospaced))
                    .multilineTextAlignment(.center)
                    .textContentType(.oneTimeCode)
                    .padding(.vertical, 10)
                    .frame(width: 240)
                    .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.secondary.opacity(0.3)))
                    .onSubmit { submitCode(challenge: challenge, method: method) }
                HStack(spacing: 12) {
                    Button("Start Over") { model.signIn = .idle; code = "" }
                    Button("Verify") { submitCode(challenge: challenge, method: method) }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.defaultAction)
                        .disabled(code.trimmingCharacters(in: .whitespaces).count < 4)
                }
                .controlSize(.large)
            }
        default:
            VStack(spacing: 16) {
                if case .failed(let message) = model.signIn {
                    Label(message, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                        .font(.callout)
                        .frame(maxWidth: 420, alignment: .leading)
                        .padding(10)
                        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                }
                if usePassword {
                    passwordForm
                } else {
                    Button {
                        model.signIn = .idle
                        model.showSignInSheet = true
                    } label: {
                        Label("Sign in with Garmin", systemImage: "arrow.up.forward.app").frame(minWidth: 240)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                }
                regionPicker
                Button(usePassword ? "Use Garmin's sign-in page instead" : "Sign in with email and password instead") { usePassword.toggle() }
                    .buttonStyle(.link)
                    .font(.callout)
            }
        }
    }

    private var passwordForm: some View {
        VStack(spacing: 10) {
            TextField("Garmin email", text: $email).textContentType(.username).textFieldStyle(.roundedBorder)
            SecureField("Password", text: $password).textContentType(.password).textFieldStyle(.roundedBorder).onSubmit(signInWithPassword)
            Button("Sign In", action: signInWithPassword)
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .disabled(email.isEmpty || password.isEmpty)
            Text("Your password is sent only to Garmin and is never saved.").font(.footnote).foregroundStyle(.secondary)
        }
        .frame(maxWidth: 340)
    }

    private var regionPicker: some View {
        Picker("Account region", selection: Binding(get: { model.region }, set: { value in Task { await model.setRegion(value) } })) {
            ForEach(Region.allCases) { Text($0.label).tag($0) }
        }
        .pickerStyle(.menu)
        .fixedSize()
        .font(.callout)
    }

    private func signedInCard(_ account: AccountSummary) -> some View {
        VStack(spacing: 16) {
            ZStack(alignment: .bottomTrailing) {
                AvatarView(initials: account.initials, size: 72)
                Image(systemName: "checkmark.circle.fill").font(.system(size: 24)).foregroundStyle(.white, .green).offset(x: 4, y: 4)
            }
            Text("Signed in as \(account.name)").font(.title2.weight(.semibold))
            Text("Garmin Connect · \(account.regionLabel)").foregroundStyle(.secondary)
        }
    }

    private func signInWithPassword() {
        guard !email.isEmpty, !password.isEmpty else { return }
        let (address, secret) = (email, password)
        password = ""
        Task { await model.signInWithPassword(email: address, password: secret) }
    }

    private func submitCode(challenge: String, method: String) {
        let value = code.trimmingCharacters(in: .whitespaces)
        code = ""
        Task { await model.submitCode(value, challenge: challenge, method: method) }
    }
}

/// Sheet hosting Garmin's sign-in page.
struct SignInSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var config: SSOConfig?
    @State private var progress = 0.0
    @State private var loadFailed = false
    @State private var reloadToken = 0
    @State private var message: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("Sign in to Garmin", systemImage: "lock.fill").font(.headline)
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            ProgressView(value: progress).progressViewStyle(.linear).opacity(progress > 0 && progress < 1 ? 1 : 0).frame(height: 2)
            Divider()
            ZStack {
                if let config {
                    SignInWebView(config: config, progress: $progress, loadFailed: $loadFailed, reloadToken: reloadToken) { event in
                        switch event {
                        case .authenticated(let ticket, let serviceUrl):
                            dismiss()
                            Task { await model.completeSignIn(ticket: ticket, serviceUrl: serviceUrl) }
                        case .message(let text):
                            message = text
                        case .cancelled:
                            dismiss()
                        }
                    }
                } else {
                    ProgressView()
                }
                if loadFailed {
                    VStack(spacing: 12) {
                        Image(systemName: "wifi.exclamationmark").font(.system(size: 36)).foregroundStyle(.secondary)
                        Text("Couldn't reach Garmin").font(.headline)
                        Text("Check your internet connection and try again.").foregroundStyle(.secondary)
                        Button("Try Again") { loadFailed = false; reloadToken += 1 }.buttonStyle(.borderedProminent)
                    }
                    .padding(30)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.background)
                }
            }
        }
        .frame(width: 460, height: 700)
        .task {
            do { config = try await model.ssoConfig() } catch { loadFailed = true }
        }
        .alert("Garmin", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(message ?? "")
        }
    }
}

// MARK: - Permissions

struct PermissionsStep: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 16)
            StepHeader(title: "What can your AI do?", subtitle: "Choose how much access your AI apps get to your Garmin account.")
            VStack(spacing: 10) {
                ForEach(PermissionLevel.allCases) { level in
                    PermissionCard(level: level, selected: model.permissions == level, recommended: level == .write) {
                        Task { await model.setPermissions(level) }
                    }
                }
            }
            .frame(maxWidth: 480)
            .padding(.top, 24)
            Label("You can change this any time. Your AI app will still ask before it uses Garmin.", systemImage: "info.circle")
                .font(.callout).foregroundStyle(.secondary)
                .frame(maxWidth: 480, alignment: .leading)
                .padding(.top, 14)
            Spacer(minLength: 16)
            StepFooter(back: { model.go(to: .signIn) }) {
                Button("Continue") { model.go(to: .connectApps) }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }
        }
        .padding(.horizontal, 32)
    }
}

// MARK: - Connect AI apps

struct ConnectAppsStep: View {
    @EnvironmentObject private var model: AppModel
    @State private var showOther = false

    var body: some View {
        VStack(spacing: 0) {
            StepHeader(title: "Connect your AI apps", subtitle: "Choose where you want to use Garmin. You can add more later.")
                .padding(.top, 20)
            ScrollView {
                VStack(spacing: 12) {
                    if model.installedClients.isEmpty {
                        VStack(spacing: 10) {
                            Image(systemName: "sparkles").font(.system(size: 30)).foregroundStyle(.secondary)
                            Text("No AI apps found yet").font(.headline)
                            Text("Install Claude Desktop, then come back here.").foregroundStyle(.secondary)
                            Link("Get Claude", destination: URL(string: "https://claude.ai/download")!).buttonStyle(.borderedProminent)
                        }
                        .padding(24)
                    } else {
                        GroupBox { VStack(spacing: 0) { ClientList(clients: model.mainClients) } }
                        if !model.developerClients.isEmpty {
                            Text("Developer tools").font(.headline).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
                            GroupBox { VStack(spacing: 0) { ClientList(clients: model.developerClients) } }
                        }
                    }
                    if let error = model.clientError {
                        Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).font(.callout).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    OtherAppsDisclosure(isExpanded: $showOther)
                }
                .frame(maxWidth: 500)
                .padding(.top, 22)
                .padding(.horizontal, 2)
            }
            StepFooter(back: { model.go(to: .permissions) }) {
                Button(model.connectedClientNames.isEmpty ? "Skip for Now" : "Continue") { model.go(to: .done) }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(.horizontal, 32)
        .restartBeforeConnect(model)
    }
}

struct OtherAppsDisclosure: View {
    @EnvironmentObject private var model: AppModel
    @Binding var isExpanded: Bool
    var body: some View {
        DisclosureGroup(isExpanded: $isExpanded) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Paste this into your app's MCP settings:").font(.callout).foregroundStyle(.secondary)
                Text(model.manualConfig)
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
                Button("Copy Configuration") { model.copy(model.manualConfig, message: "Configuration copied") }
            }
            .padding(.top, 6)
        } label: {
            Text("Other apps").font(.body.weight(.medium))
        }
    }
}

// MARK: - Done

struct DoneStep: View {
    @EnvironmentObject private var model: AppModel
    private let prompts = ["How did I sleep last night?", "How's my training load this week?", "Create a 5 × 1 km interval run for Thursday", "Log 500 ml of water"]

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 64))
                .foregroundStyle(.white, Brand.mid)
                .symbolRenderingMode(.palette)
            StepHeader(title: "You're all set", subtitle: model.connectedClientNames.isEmpty
                       ? "Garmin is ready. Connect an AI app any time from the main window."
                       : "Garmin is ready in \(ListFormatter.localizedString(byJoining: model.connectedClientNames)).")
                .padding(.top, 16)
            VStack(alignment: .leading, spacing: 10) {
                Text("Try asking:").font(.headline)
                FlowLayout(spacing: 8) {
                    ForEach(prompts, id: \.self) { prompt in
                        PromptChip(text: prompt) { model.copy(prompt, message: "Prompt copied") }
                    }
                }
            }
            .frame(maxWidth: 460, alignment: .leading)
            .padding(.top, 30)
            Spacer(minLength: 24)
            StepFooter(back: nil) {
                Button("Done") { Task { await model.finishOnboarding() } }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }
        }
        .padding(.horizontal, 32)
    }
}
