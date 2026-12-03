import Foundation

/// AI apps keep running the helper (`garmin-connect-mcp serve`) they started. After this app updates, those
/// helpers are still the old version until the AI app restarts, so the app asks the person to restart it.
enum StaleEngines {
    /// True when a helper from this app is running that started before this copy was installed.
    static func anyRunning() -> Bool {
        guard let engine = Bundle.main.url(forAuxiliaryExecutable: "garmin-connect-mcp")?.path else { return false }
        // Installing (Sparkle, or dragging into Applications) moves the bundle into place, which sets its ctime.
        var info = stat()
        guard stat(Bundle.main.bundlePath, &info) == 0 else { return false }
        let installedAt = Date(timeIntervalSince1970: TimeInterval(info.st_ctimespec.tv_sec))
        return helperStartTimes(engine: engine).contains { $0 < installedAt.addingTimeInterval(-5) }
    }

    /// Start times of `<engine> serve` processes, from `ps` (no special permissions needed).
    private static func helperStartTimes(engine: String) -> [Date] {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/ps")
        process.arguments = ["-axww", "-o", "lstart=,args="]
        var environment = ProcessInfo.processInfo.environment
        environment["LC_ALL"] = "C"
        process.environment = environment
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return [] }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "EEE MMM d HH:mm:ss yyyy"
        // Each line: "Thu Dec  3 16:42:07 2026 /Applications/…/garmin-connect-mcp serve"
        return String(decoding: data, as: UTF8.self).split(separator: "\n").compactMap { line in
            let text = String(line)
            guard text.count > 25, text.contains("\(engine) serve") else { return nil }
            let stamp = text.prefix(24).split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
            return formatter.date(from: stamp)
        }
    }
}
