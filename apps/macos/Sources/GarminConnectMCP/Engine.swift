import Foundation

/// An error reported by the engine (`{"ok":false,"error":{code,message}}`). Messages are user-presentable.
struct EngineError: LocalizedError, Equatable {
    let code: String
    let message: String
    var errorDescription: String? { message }

    static let crashed = EngineError(code: "engine_failed", message: "Garmin Connect MCP's background helper stopped unexpectedly. Try again, or reinstall the app.")
    static let missing = EngineError(code: "engine_missing", message: "The Garmin Connect MCP helper is missing from the app. Please reinstall the app.")
}

private struct Envelope<Result: Decodable>: Decodable {
    let ok: Bool
    let result: Result?
    let error: ErrorBody?
    struct ErrorBody: Decodable { let code: String; let message: String }
}

/// Runs `garmin-connect-mcp app <action>` with JSON on stdin and decodes the single JSON line it prints.
final class Engine: @unchecked Sendable {
    let executableURL: URL?

    init(executableURL: URL?) {
        self.executableURL = executableURL
    }

    init(environment: [String: String] = ProcessInfo.processInfo.environment, bundle: Bundle = .main) {
        if let override = environment["GARMIN_MCP_ENGINE"], !override.isEmpty {
            executableURL = URL(fileURLWithPath: override)
        } else if let bundled = bundle.url(forAuxiliaryExecutable: "garmin-connect-mcp") {
            executableURL = bundled
        } else {
            executableURL = nil
        }
    }

    func call<Result: Decodable>(_ action: String, _ input: [String: Any] = [:], as type: Result.Type = Result.self) async throws -> Result {
        let data = try await run(action, input)
        let envelope: Envelope<Result>
        do {
            envelope = try JSONDecoder().decode(Envelope<Result>.self, from: data)
        } catch {
            throw EngineError.crashed
        }
        if envelope.ok, let result = envelope.result { return result }
        if let failure = envelope.error { throw EngineError(code: failure.code, message: failure.message) }
        throw EngineError.crashed
    }

    /// Calls an action whose result is shown verbatim (for example the manual config JSON).
    func callJSON(_ action: String, _ input: [String: Any] = [:]) async throws -> Any {
        let data = try await run(action, input)
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw EngineError.crashed }
        if (object["ok"] as? Bool) == true, let result = object["result"] { return result }
        if let failure = object["error"] as? [String: Any] {
            throw EngineError(code: failure["code"] as? String ?? "error", message: failure["message"] as? String ?? "Something went wrong")
        }
        throw EngineError.crashed
    }

    private func run(_ action: String, _ input: [String: Any]) async throws -> Data {
        guard let executableURL else { throw EngineError.missing }
        let payload = try JSONSerialization.data(withJSONObject: input)
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let process = Process()
                process.executableURL = executableURL
                process.arguments = ["app", action]
                let stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
                process.standardInput = stdin
                process.standardOutput = stdout
                process.standardError = stderr
                do {
                    try process.run()
                } catch {
                    continuation.resume(throwing: EngineError.missing)
                    return
                }
                stdin.fileHandleForWriting.write(payload)
                try? stdin.fileHandleForWriting.close()
                // Drain stderr concurrently so a chatty helper can never block on a full pipe.
                DispatchQueue.global(qos: .utility).async { _ = stderr.fileHandleForReading.readDataToEndOfFile() }
                let output = stdout.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                guard process.terminationStatus == 0, let line = output.split(separator: UInt8(ascii: "\n")).last else {
                    continuation.resume(throwing: EngineError.crashed)
                    return
                }
                continuation.resume(returning: Data(line))
            }
        }
    }
}
