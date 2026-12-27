import Foundation
import AppKit
import ApplicationServices

// The same native card, structured request and selected conversation must survive two reads.
struct HubApproval: Equatable {
    let id: CardIdentity
    let chat: Conversation
    let body: CardContent
    let tool: String

    init?(id: CardIdentity, chat: Conversation, body: CardContent) {
        guard let selected = chat.sessionID, selected.hasPrefix(SidebarMatcher.conversationPrefix),
              selected.count > SidebarMatcher.conversationPrefix.count else { return nil }
        let labels = CardLabels()
        let valid = [labels.allowID, labels.allowEnID, labels.allowOnceID, labels.allowOnceEnID,
                     labels.confirmZhID, labels.confirmEnID, labels.continueID, labels.continueEnID,
                     labels.yesID, labels.yesEnID]
        guard valid.contains(body.confirmID), body.confirmID == "tab_stop_" + body.confirmLabel else { return nil }
        let permission = PermissionCard.classify(heading: body.heading, text: body.text,
                                                  networkNotice: body.networkNotice)
        guard permission.category == .mcp, permission.evidence == .details,
              permission.provider == "antigravity-hub", let tool = permission.operation,
              PermissionCard.registeredHubTools.contains(tool) else { return nil }
        if let heading = body.heading, let prompt = body.text.first,
           let displayed = PermissionCard.displayedTool(heading: heading, prompt: prompt),
           displayed != tool { return nil }
        self.id = id
        self.chat = chat
        self.body = body
        self.tool = tool
    }
}

struct ApprovalGate {
    var history = AttemptGate()
    mutating func process(first: HubApproval, second: HubApproval?, bound: Conversation?,
                          allowed: () -> Bool, press: () -> AXError) -> AXError? {
        guard let bound, bound == first.chat, first == second,
              history.canConsider(first.id, in: bound), allowed() else { return nil }
        // Treat uncertain AX delivery as an attempt. Never send a second press on a timeout.
        history.record(first.id, in: bound)
        return press()
    }
}

public struct DesktopReport {
    public var target = "未绑定"
    public var detail = "等待绑定"
    public var waiting = 0
    public var unread = 0
    public var count = 0
    public init() {}
}

private struct WindowSnapshot {
    let chat: Conversation
    let waiting: Int
    let unread: Int
}

public final class DesktopMonitor: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.tanguangyx.geminihub.observe", qos: .userInitiated)
    private let lock = NSLock()
    private var generation = 0
    private var bound: Conversation?
    private var gate = ApprovalGate()
    private var count = 0
    private let matcher = CardMatcher()
    private let sidebar = SidebarMatcher(maxPinned: 16, maxUnpinned: 16, maxScannedRows: 40)
    public init() {}

    /// Cancel any in-flight verification immediately, even while the AX read queue is busy.
    public func cancel() {
        lock.lock()
        generation &+= 1
        lock.unlock()
        queue.async { self.bound = nil; self.count = 0 }
    }

    private func currentGeneration() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return generation
    }

    private func snapshot() -> WindowSnapshot? {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: geminiBundleID)
            .filter { !$0.isTerminated }
        guard apps.count == 1, let app = apps.first else { return nil }
        let element = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(element, 0.35)
        guard let window = AX.element(element, kAXMainWindowAttribute),
              let snapshot = sidebar.snapshot(in: window) else { return nil }
        let selected = snapshot.conversations.filter { $0.isSelected }
        guard selected.count == 1, let row = selected.first else { return nil }
        return WindowSnapshot(chat: Conversation(window: window, title: nil, sessionID: row.sessionID),
                              waiting: snapshot.backgroundNeedingAttention.count + (row.needsAttention ? 1 : 0),
                              unread: snapshot.backgroundBlueDots.count)
    }

    private func check(bind: Bool, permit: Bool, serial: Int, until: ContinuousClock.Instant) -> DesktopReport {
        var report = DesktopReport()
        if bind { bound = nil }
        guard currentGeneration() == serial else { return report }
        report.count = count
        if let id = bound?.sessionID { report.target = "…" + String(id.suffix(8)) }
        guard AXIsProcessTrusted() else { report.detail = "需要辅助功能权限"; return report }
        guard let seen = snapshot() else { report.detail = "请显示 Gemini 对话和侧栏"; return report }
        report.waiting = seen.waiting
        report.unread = seen.unread
        if bind && currentGeneration() == serial { bound = seen.chat }
        guard let bound, let id = bound.sessionID else {
            report.detail = "选中对话后点「绑定」"
            return report
        }
        report.target = "…" + String(id.suffix(8))
        guard seen.chat == bound else { report.detail = "会话已切换，代点暂停"; return report }
        guard let transcript = matcher.transcript(in: bound.window) else {
            report.detail = "无法核实对话区域"
            return report
        }
        switch matcher.scan(transcript) {
        case .clear:
            gate.history.clear(in: bound)
            report.detail = "已绑定，等待工具请求"
        case .unavailable: report.detail = "等待对话就绪"
        case .manual: report.detail = "待人工查看"
        case .pending(let identity, let content, _, _):
            guard let first = HubApproval(id: identity, chat: bound, body: content) else {
                report.detail = "非 Hub 或信息不足，待手动确认"
                return report
            }
            report.detail = "待确认 · " + first.tool
            if !gate.history.canConsider(identity, in: bound) {
                report.detail = "已处理，等待卡片更新"
                return report
            }
            guard permit, currentGeneration() == serial, ContinuousClock.now < until,
                  let newTranscript = matcher.transcript(in: bound.window),
                  case .pending(let secondID, let secondBody, _, _) = matcher.scan(newTranscript),
                  AX.canPress(secondID.button),
                  AX.text(secondID.button, kAXIdentifierAttribute) == secondBody.confirmID,
                  let now = snapshot() else { return report }
            let second = HubApproval(id: secondID, chat: now.chat, body: secondBody)
            let outcome = gate.process(first: first, second: second, bound: bound,
                                       allowed: { [self] in currentGeneration() == serial &&
                                           ContinuousClock.now < until && AXIsProcessTrusted() },
                                       press: { AXUIElementPerformAction(secondID.button, kAXPressAction as CFString) })
            if outcome == .success {
                count += 1
                report.count = count
                report.detail = "已允许 · " + first.tool
            } else if outcome != nil { report.detail = "按钮未响应，请检查" }
        }
        return report
    }

    public func inspect(bind: Bool, permit: Bool, until: ContinuousClock.Instant) async -> DesktopReport {
        let serial = currentGeneration()
        return await withCheckedContinuation { continuation in
            queue.async {
                continuation.resume(returning: self.check(bind: bind, permit: permit, serial: serial, until: until))
            }
        }
    }
}
