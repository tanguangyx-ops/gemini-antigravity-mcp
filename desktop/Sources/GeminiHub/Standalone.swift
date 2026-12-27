import Foundation
import GeminiReviewKit

/// The Finder build owns one private loopback Hub. Passing --port attaches to an installed Hub instead.
final class Standalone {
    let id = UUID().uuidString
    let port: UInt16
    let data: URL
    private let worker = Process()
    private let lifetime = Pipe()
    var bridge: URL { data.appendingPathComponent("agy-bridge.sh") }
    var isRunning: Bool { worker.isRunning }
    private(set) var usesNativeBridge = false

    // Gemini.app launches its own stdio connector. Preserve its registered path.
    private var nativeLauncher: Data? {
        guard let url = Bundle.main.url(forResource: "gemini-launch", withExtension: "sh") else { return nil }
        return try? Data(contentsOf: url)
    }
    private var nativeMain: URL { data.appendingPathComponent("gemini-stdio-v130/start.mjs") }
    enum Problem: Error { case nodeMissing, noEngine, startFailed }

    init(port: UInt16 = 28796, data: URL? = nil) {
        self.port = port
        self.data = data ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".local/share/gemini-hub-1.3", isDirectory: true)
    }

    func start() throws {
        let fm = FileManager.default
        guard let node = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].first(where: fm.isExecutableFile) else {
            throw Problem.nodeMissing
        }
        guard let engine = Bundle.main.resourceURL?.appendingPathComponent("engine"),
              fm.fileExists(atPath: engine.appendingPathComponent("src/server.mjs").path) else {
            throw Problem.noEngine
        }
        try fm.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var env = ProcessInfo.processInfo.environment
        env["GEMINI_AGY_HOME"] = data.path
        env["GEMINI_AGY_HOST"] = "127.0.0.1"
        env["GEMINI_AGY_PORT"] = String(port)
        env["GEMINI_AGY_PROFILE"] = "standard"
        env["GEMINI_AGY_MENU_INSTANCE"] = id
        worker.executableURL = URL(fileURLWithPath: node)
        worker.arguments = [engine.appendingPathComponent("src/server.mjs").path]
        worker.currentDirectoryURL = data
        worker.environment = env
        worker.standardInput = lifetime
        worker.standardOutput = FileHandle.nullDevice
        worker.standardError = FileHandle.nullDevice
        try worker.run()
    }

    var turboFlag: URL { data.appendingPathComponent("gemini-turbo.enabled") }
    var freezeFlag: URL { data.appendingPathComponent("gemini-write.freeze") }
    var localHelper: URL { nativeMain.deletingLastPathComponent().appendingPathComponent("GeminiCardSession") }
    func setFlag(_ flag: URL, enabled: Bool) throws {
        if enabled { try Data().write(to:flag,options:.atomic) }
        else if FileManager.default.fileExists(atPath:flag.path) { try FileManager.default.removeItem(at:flag) }
    }
    func startHelper() {
        guard FileManager.default.fileExists(atPath:turboFlag.path),
              !FileManager.default.fileExists(atPath:freezeFlag.path) else {return}
        let child = Process()
        child.executableURL = localHelper
        child.arguments = ["--gemini"]
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        try? child.run()
    }
    func installLocal() throws {
        let fm = FileManager.default
        let dest = nativeMain.deletingLastPathComponent()
        guard let bundle = Bundle.main.resourceURL, let launcher = nativeLauncher,
              let helper = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("GeminiCardSession"),
              data.resolvingSymlinksInPath().standardizedFileURL.path == data.standardizedFileURL.path else { throw Problem.startFailed }
        try fm.createDirectory(at:data,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        if fm.fileExists(atPath:bridge.path) {
            let old = try Data(contentsOf: bridge)
            let legacy = String(data:old,encoding:.utf8) ?? ""
            guard old == launcher || (legacy.contains("GEMINI_AGY_MENU_BRIDGE=1") && legacy.contains("engine/src/bridge-stdio.mjs")) else {throw Problem.startFailed}
        }
        let src = bundle.appendingPathComponent("engine")
        var copies = [(helper,"GeminiCardSession"),(src.appendingPathComponent("promo.config.json"),"promo.config.json")]
        let scripts = src.appendingPathComponent("src")
        for file in try fm.contentsOfDirectory(at:scripts,includingPropertiesForKeys:nil) where file.pathExtension == "mjs" {
            copies.append((file,"src/"+file.lastPathComponent))
        }
        copies.append((src.appendingPathComponent("start.mjs"),"start.mjs"))
        for sub in [dest,dest.appendingPathComponent("src"),bridge] {
            guard sub.resolvingSymlinksInPath().standardizedFileURL.path == sub.standardizedFileURL.path else {throw Problem.startFailed}
        }
        try fm.createDirectory(at:dest.appendingPathComponent("src"),withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        for (from,name) in copies {
            let to = dest.appendingPathComponent(name)
            guard to.resolvingSymlinksInPath().path == to.path else { throw Problem.startFailed }
            let contents = try Data(contentsOf:from)
            if (try? Data(contentsOf:to)) != contents { try contents.write(to:to,options:.atomic) }
            try fm.setAttributes([.posixPermissions:name=="GeminiCardSession" ? 0o700 : 0o600],ofItemAtPath:to.path)
        }
        if (try? Data(contentsOf:bridge)) != launcher {try launcher.write(to:bridge,options:.atomic)}
        try fm.setAttributes([.posixPermissions:0o700],ofItemAtPath:bridge.path)
        usesNativeBridge = true
    }
    func prepareBridge() throws {
        guard isRunning else {throw Problem.startFailed}
        try installLocal()
        startHelper()
    }

    func finish() {
        try? lifetime.fileHandleForWriting.close()
    }

    static func smoke(port: UInt16) async throws {
        let base = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("Gemini Hub check " + UUID().uuidString, isDirectory: true)
        let instance = Standalone(port: port, data: base)
        try instance.start()
        defer {
            instance.finish()
            if !instance.isRunning { try? FileManager.default.removeItem(at: base) }
        }
        let client = HubClient(port: port, instance: instance.id)
        for _ in 0..<50 {
            guard instance.isRunning else { throw Problem.startFailed }
            if let status = try? await client.status(), status.profile == "standard", !status.turbo.enabled {
                try instance.prepareBridge()
                let enabled = try await client.status(action: "start")
                guard enabled.turbo.enabled, enabled.activeTools == 37 else { throw Problem.startFailed }
                let bridge = Process()
                let input = Pipe(), output = Pipe()
                bridge.executableURL = instance.bridge
                bridge.standardInput = input
                bridge.standardOutput = output
                bridge.standardError = FileHandle.nullDevice
                try bridge.run()
                try input.fileHandleForWriting.write(contentsOf: Data("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n".utf8))
                try input.fileHandleForWriting.close()
                let bytes = try output.fileHandleForReading.readToEnd() ?? Data()
                guard let response = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                      let result = response["result"] as? [String: Any],
                      let tools = result["tools"] as? [[String: Any]], tools.count == 37 else { throw Problem.startFailed }
                let stopped = try await client.status(action: "stop")
                guard !stopped.turbo.enabled, stopped.profile == status.profile else { throw Problem.startFailed }
                guard let launcher = instance.nativeLauncher else { throw Problem.startFailed }
                try FileManager.default.createDirectory(at: instance.nativeMain.deletingLastPathComponent(), withIntermediateDirectories: true)
                let first = try Data(contentsOf: instance.nativeMain)
                try launcher.write(to: instance.bridge, options: .atomic)
                try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: instance.bridge.path)
                try instance.prepareBridge()
                guard instance.usesNativeBridge, try Data(contentsOf: instance.nativeMain) == first, try Data(contentsOf: instance.bridge) == launcher else { throw Problem.startFailed }
                print("Native bridge preserved")
                instance.finish()
                for _ in 0..<50 where instance.isRunning { try await Task.sleep(nanoseconds: 50_000_000) }
                guard !instance.isRunning else { throw Problem.startFailed }
                print("Finder engine \(status.activeTools) → \(tools.count) via MCP → \(stopped.activeTools) · stopped")
                return
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw Problem.startFailed
    }
}
