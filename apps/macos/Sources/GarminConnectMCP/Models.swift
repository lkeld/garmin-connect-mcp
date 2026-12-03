import Foundation

struct AccountSummary: Decodable, Equatable {
    var displayName: String?
    var fullName: String?
    var profileImageUrl: String?
    var region: String

    var name: String { fullName ?? displayName ?? "Garmin user" }
    var initials: String {
        let parts = name.split(separator: " ").prefix(2)
        let letters = parts.compactMap { $0.first.map(String.init) }.joined()
        return letters.isEmpty ? "G" : letters.uppercased()
    }
    var regionLabel: String { region == "china" ? "China" : "International" }
}

struct AccountStatus: Decodable, Equatable {
    var connected: Bool
    var needsReauth: Bool
    var reauthReason: String?
    var account: AccountSummary?
    var secretStore: String?
}

struct EngineSettings: Decodable, Equatable {
    var permissions: String
    var region: String
    var onboardingCompleted: Bool
}

struct StatusResult: Decodable, Equatable {
    var version: String
    var dataDir: String
    var account: AccountStatus
    var settings: EngineSettings
}

struct ClientStatus: Decodable, Identifiable, Equatable {
    var id: String
    var name: String
    var tier: Int = 1
    var installed: Bool
    var configured: Bool
    var upToDate: Bool
    var configPath: String
    var restart: String
    var restartHint: String
    var error: String?

    var needsRepair: Bool { configured && !upToDate && error == nil }

    init(id: String, name: String, tier: Int = 1, installed: Bool, configured: Bool, upToDate: Bool, configPath: String, restart: String, restartHint: String, error: String?) {
        self.id = id; self.name = name; self.tier = tier; self.installed = installed; self.configured = configured
        self.upToDate = upToDate; self.configPath = configPath; self.restart = restart; self.restartHint = restartHint; self.error = error
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        tier = try container.decodeIfPresent(Int.self, forKey: .tier) ?? 1
        installed = try container.decode(Bool.self, forKey: .installed)
        configured = try container.decode(Bool.self, forKey: .configured)
        upToDate = try container.decode(Bool.self, forKey: .upToDate)
        configPath = try container.decode(String.self, forKey: .configPath)
        restart = try container.decode(String.self, forKey: .restart)
        restartHint = try container.decode(String.self, forKey: .restartHint)
        error = try container.decodeIfPresent(String.self, forKey: .error)
    }

    private enum CodingKeys: String, CodingKey { case id, name, tier, installed, configured, upToDate, configPath, restart, restartHint, error }
}

struct ClientsResult: Decodable { var clients: [ClientStatus] }

struct SSOConfig: Decodable {
    var region: String
    var signInUrl: String
    var serviceUrl: String
    var messageHandlerName: String
    var allowedHosts: [String]
    var ticketQueryParameter: String
}

struct LoginResult: Decodable { var account: AccountSummary }

struct PasswordLoginResult: Decodable {
    var status: String
    var account: AccountSummary?
    var method: String?
    var challenge: String?
}

struct ActivitySummary: Decodable, Equatable {
    var name: String?
    var type: String?
    var distanceKm: Double?
    var start: String?
}

struct TestResult: Decodable, Equatable {
    var ok: Bool
    var latencyMs: Int
    var name: String?
    var lastActivity: ActivitySummary?
}

enum PermissionLevel: String, CaseIterable, Identifiable {
    case read, write, full
    var id: String { rawValue }

    var title: String {
        switch self {
        case .read: "View only"
        case .write: "View and make changes"
        case .full: "Full access"
        }
    }

    var detail: String {
        switch self {
        case .read: "Read your activities, sleep, health and training data."
        case .write: "Also create and schedule workouts, log weight, water and food, and edit activities."
        case .full: "Also delete things like activities, workouts and weigh-ins."
        }
    }

    var symbol: String {
        switch self {
        case .read: "eye"
        case .write: "square.and.pencil"
        case .full: "exclamationmark.shield"
        }
    }
}

enum Region: String, CaseIterable, Identifiable {
    case global, china
    var id: String { rawValue }
    var label: String { self == .global ? "International (garmin.com)" : "China (garmin.cn)" }
}
