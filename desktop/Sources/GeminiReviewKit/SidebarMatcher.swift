// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import ApplicationServices
import Foundation

enum SidebarAttentionKind: String, Equatable {
    case redFlag
    case blueDot

    var displayLabel: String {
        switch self {
        case .redFlag: return tr("Red-Flag (Needs Attention)", "小红旗待审批")
        case .blueDot: return tr("Blue-Dot (Unread / Ready)", "小蓝点新回复")
        }
    }
}

struct SidebarRowDescriptor: Equatable {
    let identifier: String?
    let description: String?
    let value: String?
    let extraBadgeTexts: [String]
    let rowSelected: Bool
    let buttonSelected: Bool
    let canPress: Bool

    init(
        identifier: String?,
        description: String?,
        value: String? = nil,
        extraBadgeTexts: [String] = [],
        rowSelected: Bool,
        buttonSelected: Bool,
        canPress: Bool
    ) {
        self.identifier = identifier
        self.description = description
        self.value = value
        self.extraBadgeTexts = extraBadgeTexts
        self.rowSelected = rowSelected
        self.buttonSelected = buttonSelected
        self.canPress = canPress
    }
}

struct SidebarItem: Equatable {
    let sessionID: String
    let isPinned: Bool
    let isSelected: Bool
    let needsAttention: Bool
    let hasBlueDot: Bool
    let badgeSignature: String
    let canPress: Bool

    var attentionKind: SidebarAttentionKind? {
        if needsAttention { return .redFlag }
        if hasBlueDot { return .blueDot }
        return nil
    }
}

struct BoundedSidebarResult: Equatable {
    let selected: SidebarItem?
    let backgroundNeedingAttention: [SidebarItem]
    let backgroundBlueDots: [SidebarItem]
    let scannedCount: Int
}

struct SidebarConversation {
    let sessionID: String
    let isPinned: Bool
    let isSelected: Bool
    let needsAttention: Bool
    let hasBlueDot: Bool
    let badgeSignature: String
    let canPress: Bool
    let button: AXUIElement

    var attentionKind: SidebarAttentionKind? {
        if needsAttention { return .redFlag }
        if hasBlueDot { return .blueDot }
        return nil
    }
}

struct SidebarSnapshot {
    let outline: AXUIElement
    let selected: SidebarConversation?
    let backgroundNeedingAttention: [SidebarConversation]
    let backgroundBlueDots: [SidebarConversation]
    let conversations: [SidebarConversation]
    let scannedCount: Int

    func button(for sessionID: String) -> AXUIElement? {
        conversations.first(where: { $0.sessionID == sessionID })?.button
    }
}

struct SidebarMatcher {
    static let conversationPrefix = "sidebar.conversation."
    static let defaultMaxPinned = 12
    static let defaultMaxUnpinned = 5
    static let defaultMaxScannedRows = 20
    static let monitorMaxPinned = 16
    static let monitorMaxUnpinned = 16
    static let monitorMaxScannedRows = 40
    static let defaultMaxOutlineSearchNodes = 256
    static let defaultMaxOutlineSearchDepth = 16

    // Target Gemini Desktop sidebar unread/ready badge tokens (Chinese & English Gemini locales).
    private static let blueDotStandaloneTokens: Set<String> = [
        "未读",
        "unread",
        "准备就绪",
        "ready",
        "已完成",
        "completed",
    ]

    // Target Gemini Desktop sidebar red-flag attention tokens (Chinese & English Gemini locales).
    private static let redFlagStandaloneTokens: Set<String> = [
        "需要注意",
        "needs attention",
    ]

    private static let segmentTrimSet: CharacterSet = {
        var set = CharacterSet.whitespacesAndNewlines
        set.insert(charactersIn: "\"'“”‘’•·")
        return set
    }()

    let maxPinned: Int
    let maxUnpinned: Int
    let maxScannedRows: Int
    let maxOutlineSearchNodes: Int
    let maxOutlineSearchDepth: Int

    init(
        maxPinned: Int = defaultMaxPinned,
        maxUnpinned: Int = defaultMaxUnpinned,
        maxScannedRows: Int = defaultMaxScannedRows,
        maxOutlineSearchNodes: Int = defaultMaxOutlineSearchNodes,
        maxOutlineSearchDepth: Int = defaultMaxOutlineSearchDepth
    ) {
        self.maxPinned = maxPinned
        self.maxUnpinned = maxUnpinned
        self.maxScannedRows = maxScannedRows
        self.maxOutlineSearchNodes = maxOutlineSearchNodes
        self.maxOutlineSearchDepth = maxOutlineSearchDepth
    }

    private static func normalizeSegment(_ raw: String) -> String {
        raw.trimmingCharacters(in: segmentTrimSet).lowercased()
    }

    private static func detectBlueDotInDescription(_ description: String) -> Bool {
        guard !description.isEmpty else { return false }
        let segments = description
            .split(whereSeparator: { $0 == "," || $0 == "，" })
            .map { normalizeSegment(String($0)) }
            .filter { !$0.isEmpty }
        guard segments.count >= 2 else { return false }

        // Trailing badge tokens after chat title: e.g. "<Title>, Pinned, Unread" or localized equivalents.
        if segments.dropFirst().contains(where: { blueDotStandaloneTokens.contains($0) }) {
            return true
        }
        // Leading standalone unread prefix: e.g. "Unread, <Title>" or localized equivalent.
        if segments[0] == "未读" || segments[0] == "unread" {
            return true
        }
        return false
    }

    static func parseRow(_ descriptor: SidebarRowDescriptor) -> SidebarItem? {
        guard let identifier = descriptor.identifier,
              identifier.hasPrefix(conversationPrefix),
              identifier.count > conversationPrefix.count else {
            return nil
        }
        let description = descriptor.description ?? ""
        let lowered = description.lowercased()
        let normalizedBadges = ([descriptor.value].compactMap { $0 } + descriptor.extraBadgeTexts)
            .flatMap { raw in
                raw.split(whereSeparator: { $0 == "," || $0 == "，" })
                    .map { normalizeSegment(String($0)) }
            }
            .filter { !$0.isEmpty }

        let isPinned = description.contains("已固定") || lowered.contains("pinned")
            || normalizedBadges.contains("已固定") || normalizedBadges.contains("pinned")
        let needsAttention = description.contains("需要注意") || lowered.contains("needs attention")
            || normalizedBadges.contains(where: { redFlagStandaloneTokens.contains($0) })
        let hasBlueDot = detectBlueDotInDescription(description)
            || normalizedBadges.contains(where: { blueDotStandaloneTokens.contains($0) })
        let isSelected = descriptor.rowSelected || descriptor.buttonSelected
        let signature = "\(description)|\(descriptor.value ?? "")|\(normalizedBadges.joined(separator: ","))"

        return SidebarItem(
            sessionID: identifier,
            isPinned: isPinned,
            isSelected: isSelected,
            needsAttention: needsAttention,
            hasBlueDot: hasBlueDot,
            badgeSignature: signature,
            canPress: descriptor.canPress
        )
    }

    static func selectBounded<S: Sequence>(
        _ rows: S,
        maxPinned: Int = defaultMaxPinned,
        maxUnpinned: Int = defaultMaxUnpinned,
        maxScannedRows: Int = defaultMaxScannedRows
    ) -> BoundedSidebarResult where S.Element == SidebarRowDescriptor {
        guard maxScannedRows > 0 else {
            return BoundedSidebarResult(
                selected: nil,
                backgroundNeedingAttention: [],
                backgroundBlueDots: [],
                scannedCount: 0
            )
        }
        var scannedCount = 0
        var pinnedCount = 0
        var unpinnedCount = 0
        var selected: SidebarItem?
        var backgroundNeedingAttention: [SidebarItem] = []
        var backgroundBlueDots: [SidebarItem] = []

        for row in rows {
            scannedCount += 1

            if let item = parseRow(row) {
                var accepted = false
                if item.isPinned {
                    if pinnedCount < maxPinned {
                        pinnedCount += 1
                        accepted = true
                    }
                } else if unpinnedCount < maxUnpinned {
                    unpinnedCount += 1
                    accepted = true
                }

                if accepted {
                    if selected == nil, item.isSelected {
                        selected = item
                    }
                    if !item.isSelected, item.canPress {
                        if item.needsAttention {
                            backgroundNeedingAttention.append(item)
                        } else if item.hasBlueDot {
                            backgroundBlueDots.append(item)
                        }
                    }
                }
            }

            if unpinnedCount >= maxUnpinned || scannedCount >= maxScannedRows {
                break
            }
        }

        return BoundedSidebarResult(
            selected: selected,
            backgroundNeedingAttention: backgroundNeedingAttention,
            backgroundBlueDots: backgroundBlueDots,
            scannedCount: scannedCount
        )
    }

    func snapshot(in window: AXUIElement) -> SidebarSnapshot? {
        guard let outline = findSidebarOutline(in: window),
              let children = AX.children(outline) else {
            return nil
        }
        guard maxScannedRows > 0 else {
            return SidebarSnapshot(
                outline: outline,
                selected: nil,
                backgroundNeedingAttention: [],
                backgroundBlueDots: [],
                conversations: [],
                scannedCount: 0
            )
        }

        var scannedCount = 0
        var pinnedCount = 0
        var unpinnedCount = 0
        var selected: SidebarConversation?
        var backgroundNeedingAttention: [SidebarConversation] = []
        var backgroundBlueDots: [SidebarConversation] = []
        var conversations: [SidebarConversation] = []

        for child in children {
            guard AX.role(child) == kAXRowRole else { continue }
            scannedCount += 1

            if let (descriptor, button) = readRow(child),
               let item = Self.parseRow(descriptor) {
                var accepted = false
                if item.isPinned {
                    if pinnedCount < maxPinned {
                        pinnedCount += 1
                        accepted = true
                    }
                } else if unpinnedCount < maxUnpinned {
                    unpinnedCount += 1
                    accepted = true
                }

                if accepted {
                    let conversation = SidebarConversation(
                        sessionID: item.sessionID,
                        isPinned: item.isPinned,
                        isSelected: item.isSelected,
                        needsAttention: item.needsAttention,
                        hasBlueDot: item.hasBlueDot,
                        badgeSignature: item.badgeSignature,
                        canPress: item.canPress,
                        button: button
                    )
                    conversations.append(conversation)
                    if selected == nil, conversation.isSelected {
                        selected = conversation
                    }
                    if !conversation.isSelected, conversation.canPress {
                        if conversation.needsAttention {
                            backgroundNeedingAttention.append(conversation)
                        } else if conversation.hasBlueDot {
                            backgroundBlueDots.append(conversation)
                        }
                    }
                }
            }

            if unpinnedCount >= maxUnpinned || scannedCount >= maxScannedRows {
                break
            }
        }

        return SidebarSnapshot(
            outline: outline,
            selected: selected,
            backgroundNeedingAttention: backgroundNeedingAttention,
            backgroundBlueDots: backgroundBlueDots,
            conversations: conversations,
            scannedCount: scannedCount
        )
    }

    static func findSidebarOutline<Node: Hashable>(
        from root: Node,
        maxNodes: Int = defaultMaxOutlineSearchNodes,
        maxDepth: Int = defaultMaxOutlineSearchDepth,
        role: (Node) -> String?,
        description: (Node) -> String?,
        children: (Node) -> [Node]?
    ) -> Node? {
        guard maxNodes > 0, maxDepth >= 0 else { return nil }
        var queue: [(node: Node, depth: Int)] = [(root, 0)]
        var head = 0
        var visited = Set<Node>()
        var visitedCount = 0
        var fallback: Node?

        while head < queue.count, visitedCount < maxNodes {
            let (current, depth) = queue[head]
            head += 1
            guard visited.insert(current).inserted else { continue }
            visitedCount += 1

            let nodeRole = role(current)
            if nodeRole == kAXOutlineRole {
                let nodeDescription = description(current)
                if nodeDescription == "边栏" || nodeDescription == "Sidebar" {
                    return current
                }
                if fallback == nil {
                    fallback = current
                }
                continue
            }

            if nodeRole == kAXRowRole || nodeRole == "AXWebArea" || nodeRole == "AXTextArea" {
                continue
            }

            guard depth < maxDepth, visitedCount < maxNodes else { continue }
            if let nextChildren = children(current) {
                for child in nextChildren {
                    queue.append((child, depth + 1))
                }
            }
        }
        return fallback
    }

    private func findSidebarOutline(in window: AXUIElement) -> AXUIElement? {
        Self.findSidebarOutline(
            from: window,
            maxNodes: maxOutlineSearchNodes,
            maxDepth: maxOutlineSearchDepth,
            role: { AX.role($0) },
            description: { AX.text($0, kAXDescriptionAttribute) },
            children: { AX.children($0) }
        )
    }

    private func collectAuxiliaryBadges(in cell: AXUIElement, conversationButton: AXUIElement) -> [String] {
        var badges: [String] = []
        if let cellVal = AX.text(cell, kAXValueAttribute), !cellVal.isEmpty {
            badges.append(cellVal)
        }
        var queue: [(AXUIElement, Int)] = [(cell, 0)]
        var head = 0
        while head < queue.count, head < 14 {
            let (node, depth) = queue[head]
            head += 1
            if node != cell, node != conversationButton {
                let role = AX.role(node) ?? ""
                if let val = AX.text(node, kAXValueAttribute), !val.isEmpty {
                    let norm = Self.normalizeSegment(val)
                    if Self.blueDotStandaloneTokens.contains(norm) || Self.redFlagStandaloneTokens.contains(norm) {
                        badges.append(val)
                    }
                }
                if role == "AXImage" || role == kAXGroupRole,
                   let desc = AX.text(node, kAXDescriptionAttribute), !desc.isEmpty {
                    let norm = Self.normalizeSegment(desc)
                    if Self.blueDotStandaloneTokens.contains(norm) || Self.redFlagStandaloneTokens.contains(norm) {
                        badges.append(desc)
                    }
                }
            }
            if depth < 2, let kids = AX.children(node) {
                for k in kids { queue.append((k, depth + 1)) }
            }
        }
        return badges
    }

    private func readRow(_ row: AXUIElement) -> (SidebarRowDescriptor, AXUIElement)? {
        guard let cells = AX.children(row, role: kAXCellRole) else { return nil }
        let rowValue = AX.text(row, kAXValueAttribute)
        for cell in cells {
            guard let buttons = AX.children(cell, role: kAXButtonRole) else { continue }
            for button in buttons {
                guard let identifier = AX.text(button, kAXIdentifierAttribute),
                      identifier.hasPrefix(Self.conversationPrefix) else {
                    continue
                }
                var extraBadges = collectAuxiliaryBadges(in: cell, conversationButton: button)
                if let rowValue, !rowValue.isEmpty {
                    extraBadges.append(rowValue)
                }
                let descriptor = SidebarRowDescriptor(
                    identifier: identifier,
                    description: AX.text(button, kAXDescriptionAttribute),
                    value: AX.text(button, kAXValueAttribute),
                    extraBadgeTexts: extraBadges,
                    rowSelected: axBool(row, kAXSelectedAttribute),
                    buttonSelected: axBool(button, kAXSelectedAttribute),
                    canPress: AX.canPress(button)
                )
                return (descriptor, button)
            }
        }
        return nil
    }

    private func axBool(_ node: AXUIElement, _ key: String) -> Bool {
        let (status, value) = readAttribute(node, key)
        guard status == .success, let value, CFGetTypeID(value) == CFBooleanGetTypeID() else {
            return false
        }
        return CFEqual(value, kCFBooleanTrue)
    }
}
