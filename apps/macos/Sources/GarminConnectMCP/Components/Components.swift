import SwiftUI

/// Brand colours used only for illustration accents; controls use the system accent colour.
enum Brand {
    static let light = Color(red: 0.204, green: 0.827, blue: 0.600)
    static let mid = Color(red: 0.059, green: 0.647, blue: 0.471)
    static let deep = Color(red: 0.043, green: 0.431, blue: 0.388)
    static let gradient = LinearGradient(colors: [light, mid, deep], startPoint: .topLeading, endPoint: .bottomTrailing)
}

struct AppIconView: View {
    var size: CGFloat = 96
    var body: some View {
        Image(nsImage: NSApp.applicationIconImage ?? NSImage())
            .resizable()
            .interpolation(.high)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct AvatarView: View {
    let initials: String
    var size: CGFloat = 44
    var body: some View {
        ZStack {
            Circle().fill(Brand.gradient)
            Text(initials).font(.system(size: size * 0.38, weight: .semibold, design: .rounded)).foregroundStyle(.white)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct StatusBadge: View {
    let text: String
    let color: Color
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(text).font(.callout.weight(.medium))
        }
        .padding(.horizontal, 9).padding(.vertical, 4)
        .background(color.opacity(0.12), in: Capsule())
        .foregroundStyle(color)
        .accessibilityElement(children: .combine)
    }
}

struct StepIndicator: View {
    let current: Int
    let total: Int
    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<total, id: \.self) { index in
                Capsule()
                    .fill(index <= current ? Color.accentColor : Color.secondary.opacity(0.25))
                    .frame(width: index == current ? 22 : 8, height: 8)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: current)
        .accessibilityElement()
        .accessibilityLabel("Step \(current + 1) of \(total)")
    }
}

struct FeatureRow: View {
    let symbol: String
    let title: String
    let detail: String
    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Brand.mid)
                .frame(width: 36, height: 36)
                .background(Brand.mid.opacity(0.12), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(detail).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}

struct PermissionCard: View {
    let level: PermissionLevel
    let selected: Bool
    var recommended = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 17))
                    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(level.title).font(.headline)
                        if recommended {
                            Text("Recommended").font(.caption.weight(.semibold))
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(Color.accentColor.opacity(0.14), in: Capsule())
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                    Text(level.detail).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: level.symbol).foregroundStyle(.secondary).font(.system(size: 15))
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(selected ? Color.accentColor.opacity(0.08) : Color(nsColor: .controlBackgroundColor))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(selected ? Color.accentColor : Color.secondary.opacity(0.22), lineWidth: selected ? 2 : 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

struct ClientRow: View {
    let client: ClientStatus
    let busy: Bool
    let restartPending: Bool
    let canRestart: Bool
    let onConnect: () -> Void
    let onDisconnect: () -> Void
    let onRestart: () -> Void

    private var statusText: String {
        if let error = client.error { return error }
        if client.needsRepair { return "Needs repair — the app moved or was updated" }
        if client.configured { return restartPending ? "Connected · restart \(client.name) to finish" : "Connected" }
        return client.installed ? "Not connected" : "Not installed"
    }

    var body: some View {
        HStack(spacing: 12) {
            ClientIcon(id: client.id, name: client.name)
            VStack(alignment: .leading, spacing: 2) {
                Text(client.name).font(.body.weight(.medium))
                Text(statusText).font(.caption)
                    .foregroundStyle(client.error != nil ? Color.red : client.configured && !restartPending ? Color.green : Color.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 8)
            if busy {
                ProgressView().controlSize(.small)
            } else if client.needsRepair {
                Button("Repair", action: onConnect)
            } else if client.configured {
                if restartPending && canRestart { Button("Restart \(client.name)", action: onRestart).buttonStyle(.borderedProminent) }
                Menu {
                    Button("Disconnect", role: .destructive, action: onDisconnect)
                } label: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .accessibilityLabel("Connected. More options")
            } else {
                Button("Connect", action: onConnect).buttonStyle(.borderedProminent)
            }
        }
        .padding(.vertical, 4)
    }
}

/// The real app icon when the AI app is installed (Claude, Cursor, VS Code…), else a neutral tile.
enum ClientIcons {
    private static let bundleIdentifiers: [String: [String]] = [
        "claude-desktop": ["com.anthropic.claudefordesktop"],
        "chatgpt-codex": ["com.openai.codex", "com.openai.chat"],
        "cursor": ["com.todesktop.230313mzl4w4u92"],
        "vscode": ["com.microsoft.VSCode", "com.microsoft.VSCodeInsiders"],
        "cline": ["com.microsoft.VSCode", "com.todesktop.230313mzl4w4u92"],
        "devin-desktop": ["com.exafunction.windsurf", "ai.cognition.devin"],
        "zed": ["dev.zed.Zed"],
        "lm-studio": ["ai.elementlabs.lmstudio"],
        "jan": ["jan.ai.app"],
        "goose": ["com.electron.goose", "com.block.goose"],
        "anythingllm": ["com.anythingllm", "com.mintplexlabs.anythingllm"],
        "kiro": ["dev.kiro.desktop"],
        "warp": ["dev.warp.Warp-Stable"],
        "boltai": ["co.podzim.BoltGPT"],
    ]
    private static var cache: [String: NSImage] = [:]

    static func icon(for id: String) -> NSImage? {
        if let cached = cache[id] { return cached }
        for identifier in bundleIdentifiers[id] ?? [] {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier) {
                let image = NSWorkspace.shared.icon(forFile: url.path)
                cache[id] = image
                return image
            }
        }
        return nil
    }
}

struct ClientIcon: View {
    let id: String
    let name: String
    var body: some View {
        Group {
            if let image = ClientIcons.icon(for: id) {
                Image(nsImage: image).resizable().interpolation(.high)
            } else {
                ZStack {
                    RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.secondary.opacity(0.14))
                    if id == "claude-code" || id == "gemini-cli" || id == "opencode" {
                        Image(systemName: "terminal").font(.system(size: 15, weight: .semibold)).foregroundStyle(.primary.opacity(0.75))
                    } else {
                        Text(String(name.prefix(1))).font(.system(size: 15, weight: .bold, design: .rounded)).foregroundStyle(.primary.opacity(0.75))
                    }
                }
            }
        }
        .frame(width: 32, height: 32)
        .accessibilityHidden(true)
    }
}

struct PromptChip: View {
    let text: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "text.bubble").font(.caption)
                Text(text).font(.callout)
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(Color(nsColor: .controlBackgroundColor), in: Capsule())
            .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.25)))
        }
        .buttonStyle(.plain)
        .help("Copy this prompt")
    }
}

struct ToastView: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.callout.weight(.medium))
            .padding(.horizontal, 14).padding(.vertical, 9)
            .background(.regularMaterial, in: Capsule())
            .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
            .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

/// A simple flowing layout for chips.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(proposal: proposal, subviews: subviews).size
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (index, origin) in arrange(proposal: proposal, subviews: subviews).origins.enumerated() {
            subviews[index].place(at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: .unspecified)
        }
    }
    private func arrange(proposal: ProposedViewSize, subviews: Subviews) -> (size: CGSize, origins: [CGPoint]) {
        let width = proposal.width ?? .infinity
        var origins: [CGPoint] = []
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, maxX: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            origins.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            maxX = max(maxX, x - spacing)
        }
        return (CGSize(width: maxX, height: y + rowHeight), origins)
    }
}
