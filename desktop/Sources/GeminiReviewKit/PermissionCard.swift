// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import Foundation
import CoreFoundation

enum PermissionCategory: String, CaseIterable, Codable {
    case mcp
    case terminalNetwork
    case terminalLocal
    case externalChange

    var label: String {
        switch self {
        case .mcp: return tr("MCP Tool", "MCP 工具")
        case .terminalNetwork: return tr("Terminal (Network)", "终端联网")
        case .terminalLocal: return tr("Terminal (Local)", "本地终端")
        case .externalChange: return tr("External Send & Change", "对外发送与变更")
        }
    }
}

struct PermissionCard: Equatable {
    /// Raw values are preserved for backwards-compatible `CardSample` JSON serialization on disk.
    enum Parameters: String, Codable {
        case empty = "空对象"
        case object = "非空对象"
        case detailText = "详情文本可读"
        case commandText = "命令文本可读"
        case unavailable = "未读到参数对象"

        init(_ object: [String: Any]?) {
            guard let object else { self = .unavailable; return }
            self = object.isEmpty ? .empty : .object
        }

        var label: String {
            switch self {
            case .empty: return tr("empty object", "空对象")
            case .object: return tr("non-empty object", "非空对象")
            case .detailText: return tr("detail text readable", "详情文本可读")
            case .commandText: return tr("command text readable", "命令文本可读")
            case .unavailable: return tr("parameters unavailable", "未读到参数对象")
            }
        }
    }

    /// Raw values are preserved for backwards-compatible `CardSample` JSON serialization on disk.
    enum Evidence: String, Codable {
        case cardText = "卡片文案"
        case details = "卡片参数"
        case unresolved = "类型未核实"

        var label: String {
            switch self {
            case .cardText: return tr("card text", "卡片文案")
            case .details: return tr("card parameters", "卡片参数")
            case .unresolved: return tr("type unverified", "类型未核实")
            }
        }
    }

    let category: PermissionCategory?
    let provider: String?
    let operation: String?
    let parameters: Parameters
    let evidence: Evidence

    // Log labels come from this catalog. Card text and parameter values stay out of logs.
    private static let mcpTools: [String: [String]] = [
        "Gitea": ["get_me", "repo_read", "issue_read", "issue_write", "pull_request_read"],
        "Tabby": ["get_session_list", "exec_command", "send_input", "open_profile", "sftp_upload", "sftp_write_file", "sftp_delete"],
        "Hostinger": ["search", "execute", "multi-execute"],
        "Obsidian": ["obsidian_read_note", "obsidian_search_notes", "obsidian_create_note", "obsidian_patch_note",
                     "obsidian_delete_note", "obsidian_move_note"],
    ]
    private static let externalTools: [String: String] = [
        "gmail:send_message": "Gmail", "gmail:reply": "Gmail", "gmail:forward": "Gmail",
        "gmail:apply_sensitive_message_label": "Gmail", "gmail:batch_apply_sensitive_thread_labels": "Gmail",
        "gmail:batch_initiate_unsubscribe": "Gmail", "drive:share_file": "Drive", "calendar:delete_event": "Calendar",
    ]

    static func classify(heading: String?, text: [String], networkNotice: Bool = false) -> Self {
        if heading == "运行命令" || heading == "Run Command" || heading == "Running command" {
            let commandLabels = text.indices.filter { text[$0] == "命令" || text[$0] == "Command" }
            if commandLabels.count == 1, commandLabels[0] > 0, commandLabels[0] + 2 < text.count,
               !text[commandLabels[0] + 1].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return Self(category: networkNotice ? .terminalNetwork : nil, provider: nil, operation: nil,
                            parameters: .commandText, evidence: networkNotice ? .cardText : .unresolved)
            }
        }
        let markers = text.indices.filter { text[$0] == "Details" || text[$0] == "详细信息" }
        let details = markers.count == 1 && markers[0] + 1 < text.count
            ? object(from: text[markers[0] + 1]) : nil
        let displayTool = heading.flatMap { title in text.first.flatMap { displayedTool(heading: title, prompt: $0) } }
        let knownDisplayTool = displayTool.flatMap { tool -> String? in
            guard tool != "execute", tool != "search",
                  mcpTools.values.filter({ $0.contains(tool) }).count == 1 else { return nil }
            return tool
        }
        if let details, let classification = structured(details) {
            if let knownDisplayTool, classification.category != .mcp ||
                (classification.operation != nil && classification.operation != knownDisplayTool) {
                return unresolved(details)
            }
            return classification
        }

        if knownDisplayTool != nil || (displayTool != nil && details != nil) {
            let hasDetailText = details == nil && markers == [1] && text.count == 3
                && !text[2].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            return Self(category: .mcp, provider: nil, operation: knownDisplayTool,
                        parameters: hasDetailText ? .detailText : Parameters(details), evidence: .cardText)
        }
        return Self(category: nil, provider: nil, operation: nil,
                    parameters: Parameters(details), evidence: .unresolved)
    }

    // Keep these names in sync with the local server. Labels from other releases are display only.
    static let registeredHubTools: Set<String> = [
        "read_file", "read_files_batch", "write_file", "edit_file",
        "apply_patch", "code_outline", "stat_path", "hash_files",
        "read_binary_base64", "write_binary_base64", "view_image", "list_dir",
        "list_files", "search_text", "mkdir", "move_path",
        "copy_path", "delete_path", "exec_command", "read_output",
        "write_stdin", "kill_command", "git_status", "git_diff",
        "git_log", "git_show", "git_blame", "fetch_url",
        "clipboard_read", "clipboard_write", "gpt_unlimited_ask", "gpt_unlimited_status",
        "codex_dispatch", "workspace_overview", "batch_search", "checkpoints_manage",
        "mcp_hub",
    ]
    private static let hubToolLabels = registeredHubTools.union(["agy_apply_edits", "agy_run_checks"])

    private static func structured(_ details: [String: Any]) -> Self? {
        let server = details["ServerName"] as? String
        let tool = details["ToolName"] as? String
        let arguments = details["Arguments"] as? [String: Any]
        let command = details["CommandLine"] as? String
        let network = details["RequiresNetworkAccess"] as? NSNumber
        let hasTerminalEvidence = details["CommandLine"] != nil || details["RequiresNetworkAccess"] != nil
        if hasTerminalEvidence {
            guard details["ServerName"] == nil, details["ToolName"] == nil, let command, !command.isEmpty,
                  let network, CFGetTypeID(network) == CFBooleanGetTypeID() else { return unresolved(details) }
            let category: PermissionCategory = network.boolValue ? .terminalNetwork : .terminalLocal
            return Self(category: category, provider: nil, operation: nil, parameters: .object, evidence: .details)
        }
        if let tool, let provider = externalTools[tool] {
            guard details["ServerName"] == nil else { return unresolved(details) }
            return Self(category: .externalChange, provider: provider, operation: tool,
                        parameters: Parameters(arguments), evidence: .details)
        }
        if let server, !server.isEmpty, let tool, !tool.isEmpty, let arguments {
            if server == "antigravity-hub" {
                return Self(category: .mcp, provider: server,
                            operation: hubToolLabels.contains(tool) ? tool : nil,
                            parameters: Parameters(arguments), evidence: .details)
            }
            let provider = mcpProvider(for: server)
            let operation = provider.flatMap { mcpTools[$0]?.first(where: { $0 == tool }) }
            return Self(category: .mcp, provider: provider, operation: operation,
                        parameters: Parameters(arguments), evidence: .details)
        }
        return nil
    }

    private static func unresolved(_ object: [String: Any]) -> Self {
        Self(category: nil, provider: nil, operation: nil, parameters: Parameters(object), evidence: .unresolved)
    }

    private static func mcpProvider(for server: String) -> String? {
        switch server.lowercased() {
        case "gitea", "gitea-928851": return "Gitea"
        case "tabby", "tabby-04827c": return "Tabby"
        case "hostinger": return "Hostinger"
        case "obsidian": return "Obsidian"
        default: return nil
        }
    }

    static func displayedTool(heading: String, prompt: String) -> String? {
        var extractedDisplay: String?
        let zhPrefix = "要运行“"
        let zhSuffix = "”吗？"
        let enPrefix = "Run “"
        let enSuffix = "”?"
        let enPlainPrefix = "Run \""
        let enPlainSuffix = "\"?"
        if heading.hasPrefix(zhPrefix), heading.hasSuffix(zhSuffix) {
            extractedDisplay = String(heading.dropFirst(zhPrefix.count).dropLast(zhSuffix.count))
        } else if heading.hasPrefix(enPrefix), heading.hasSuffix(enSuffix) {
            extractedDisplay = String(heading.dropFirst(enPrefix.count).dropLast(enSuffix.count))
        } else if heading.hasPrefix(enPlainPrefix), heading.hasSuffix(enPlainSuffix) {
            extractedDisplay = String(heading.dropFirst(enPlainPrefix.count).dropLast(enPlainSuffix.count))
        }
        guard let display = extractedDisplay,
              !display.isEmpty,
              display.utf8.count <= 160,
              prompt == "Allow Gemini to run \(display) on your machine?" else {
            return nil
        }
        return display.lowercased().replacingOccurrences(of: " ", with: "_")
    }

    private static func object(from text: String) -> [String: Any]? {
        guard text.utf8.count <= 16_384, let data = text.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}
