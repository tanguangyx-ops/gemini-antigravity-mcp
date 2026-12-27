import Foundation

public struct HubStatus: Decodable {
    public struct Session: Decodable {
        public let enabled: Bool
        public let remaining: Int?
    }
    struct Event: Decodable {
        struct Outcome: Decodable {
            let state: String
            let code: Int?
            let signal: String?
        }
        let ok: Bool
        let execution: Outcome?
    }
    let instance: String?
    public let server: String
    public let version: String
    public let profile: String
    public let baseProfile: String
    public let writesFrozen: Bool
    public let activeTools: Int
    public let totalTools: Int
    public let running: Int
    public let turbo: Session
    let last: Event?

    public var commandResult: String {
        guard let last else { return "暂无命令" }
        guard last.ok else { return "调用失败" }
        switch last.execution?.state {
        case "running": return "运行中"
        case "timeout": return "超时"
        case "signal": return "中断 " + (last.execution?.signal ?? "")
        case "exit":
            if let code = last.execution?.code { return "EXIT \(code)" }
            fallthrough
        default: return "结果待核实"
        }
    }

    public var remainingText: String {
        guard turbo.enabled else { return "已关闭" }
        guard let seconds = turbo.remaining else { return "不限时" }
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }
}

private final class LocalOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public final class HubClient {
    public enum Failure: Error { case unavailable, ended, incompatible }
    public let console: URL
    private let session: URLSession
    private let owner = UUID().uuidString
    private let instance: String?
    public init(port: UInt16, instance: String? = nil) {
        self.instance = instance
        console = URL(string: "http://127.0.0.1:\(port)/ui")!
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1.8
        config.timeoutIntervalForResource = 2.4
        config.connectionProxyDictionary = [:]
        config.httpShouldSetCookies = false
        config.urlCache = nil
        session = URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
    }

    private func request(_ path: String, body: [String: Any]?) async throws -> Data {
        var req = URLRequest(url: console.appendingPathComponent("api").appendingPathComponent(path))
        if let body {
            req.httpMethod = "POST"
            if let instance { req.setValue(instance, forHTTPHeaderField: "X-Gemini-Hub-Instance") }
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("1", forHTTPHeaderField: "X-Gemini-Hub-Desktop")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: req)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return data
        case 409: throw Failure.ended
        case 404: throw Failure.incompatible
        default: throw Failure.unavailable
        }
    }
    public func status(action: String? = nil, minutes: Int = 0) async throws -> HubStatus {
        let body: [String: Any]? = action.map { ["action": $0, "owner": owner, "minutes": minutes] }
        let data = try await request("desktop", body: body)
        guard let state = try? JSONDecoder().decode(HubStatus.self, from: data),
              state.server == "gemini-antigravity-mcp", state.version.hasPrefix("1.3."),
              instance == nil || state.instance == instance else {
            throw Failure.incompatible
        }
        return state
    }
    public func freeze(_ frozen: Bool) async throws -> HubStatus {
        _ = try await request("freeze", body: ["frozen": frozen])
        return try await status()
    }
}
