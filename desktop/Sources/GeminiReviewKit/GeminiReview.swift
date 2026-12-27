import ApplicationServices
import Foundation

/// A read-only summary. A badge is a hint, never proof that a command succeeded.
public enum GeminiReview {
    public enum Hint: String, Equatable {
        case unknown, selected, waitingForUser, unread, noBadge
    }

    /// For an existing single-target watcher. This never returns the title or message text.
    public static func hint(id: String, description: String, badges: [String] = [],
                            selected: Bool = false) -> Hint {
        let row = SidebarRowDescriptor(identifier: id, description: description,
                                       extraBadgeTexts: badges, rowSelected: selected,
                                       buttonSelected: false, canPress: false)
        guard let item = SidebarMatcher.parseRow(row) else { return .unknown }
        if item.needsAttention { return .waitingForUser }
        if item.hasBlueDot { return .unread }
        return item.isSelected ? .selected : .noBadge
    }

    /// The caller supplies the window. No application lookup, activation, or screenshot.
    public static func selectedID(in window: AXUIElement) -> String? {
        let scan = SidebarMatcher(maxPinned: 16, maxUnpinned: 16, maxScannedRows: 40)
        guard let snapshot = scan.snapshot(in: window) else { return nil }
        let selected = snapshot.conversations.filter { $0.isSelected }
        return selected.count == 1 ? selected.first?.sessionID : nil
    }

    /// Display only. Never grants a permission, even for known tool names.
    public static func hubLabel(details: String) -> String? {
        let card = PermissionCard.classify(heading: nil, text: ["Details", details])
        guard card.provider == "antigravity-hub", card.evidence == .details else { return nil }
        return card.operation
    }

    public enum Hold: String {
        case paused, expired, inUse, draft, busy, sessionUnverified, needsReview
    }

    /// Return a reason to defer. nil means ready for the caller's next read-only check.
    public static func hold(enabled: Bool, expired: Bool, idleSeconds: Double,
                            draft: Bool, busy: Bool, expectedID: String,
                            selectedID: String?, hint: Hint) -> Hold? {
        guard enabled else { return .paused }
        guard !expired else { return .expired }
        // A host that can raise windows must consider input in every app.
        guard idleSeconds.isFinite, idleSeconds >= UserIdleGate.defaultIdleThreshold else { return .inUse }
        guard !draft else { return .draft }
        guard !busy else { return .busy }
        guard expectedID.hasPrefix(SidebarMatcher.conversationPrefix),
              expectedID.count > SidebarMatcher.conversationPrefix.count,
              selectedID == expectedID, hint != .unknown else { return .sessionUnverified }
        if hint == .waitingForUser || hint == .unread { return .needsReview }
        return nil
    }
}
