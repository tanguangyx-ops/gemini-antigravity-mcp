// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import Foundation

/// Thread-safe mutex preventing concurrent NSPasteboard / Cmd+V / Composer collisions across multiple windows or watchers.
final class SharedInteractionLock: @unchecked Sendable {
    static let shared = SharedInteractionLock()
    private let lock = NSLock()
    private var currentOwner: String?

    var owner: String? {
        lock.lock()
        defer { lock.unlock() }
        return currentOwner
    }

    var isLocked: Bool { owner != nil }

    func tryAcquire(_ tag: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard currentOwner == nil else { return false }
        currentOwner = tag
        return true
    }

    func release(_ tag: String) {
        lock.lock()
        defer { lock.unlock() }
        if currentOwner == tag {
            currentOwner = nil
        }
    }
}

struct SidebarPollCandidate: Equatable {
    let sessionID: String
    let kind: SidebarAttentionKind
    let badgeSignature: String

    init(sessionID: String, kind: SidebarAttentionKind = .redFlag, badgeSignature: String = "") {
        self.sessionID = sessionID
        self.kind = kind
        self.badgeSignature = badgeSignature
    }
}

enum SchedulerState: Equatable {
    case idle
    case switchingTo(targetID: String, kind: SidebarAttentionKind, returnTo: String, chainCount: Int, startedAt: ContinuousClock.Instant)
    case awaitingCard(targetID: String, kind: SidebarAttentionKind, returnTo: String, chainCount: Int, enteredAt: ContinuousClock.Instant)
    case awaitingRetirement(targetID: String, returnTo: String, chainCount: Int, enteredAt: ContinuousClock.Instant)
    case holdingForExternalTask(targetID: String, returnTo: String, chainCount: Int)
    case returningTo(originID: String, startedAt: ContinuousClock.Instant)
    case cooldown(until: ContinuousClock.Instant)

    /// True when the conversation transcript is stable and ready for MarkedScriptWatcher / EchoReplyAutoSender / FollowUpAutoClicker.
    var allowsTargetInspection: Bool {
        switch self {
        case .idle, .awaitingCard, .holdingForExternalTask, .cooldown:
            return true
        case .switchingTo, .awaitingRetirement, .returningTo:
            return false
        }
    }
}

enum TargetAttemptOutcome: Equatable {
    case succeeded
    case failed
    case needsManualAttention
}

enum SchedulerAction: Equatable {
    case none
    case pressConversation(sessionID: String, logMessage: String)
    case scheduleCheck(after: TimeInterval)
    case logOnly(String)
    case logAndScheduleCheck(String, after: TimeInterval)
}

struct ConversationScheduler {
    static let defaultSwitchTimeout: Duration = .milliseconds(1_500)
    static let defaultAwaitCardTimeout: Duration = .milliseconds(3_200)
    static let defaultAwaitBlueDotTimeout: Duration = .milliseconds(2_200)
    static let defaultAwaitRetirementTimeout: Duration = .milliseconds(1_500)
    static let defaultReturnTimeout: Duration = .milliseconds(1_500)
    static let defaultTargetCooldown: Duration = .seconds(10)
    static let defaultFreshBurstReentryDebounce: Duration = .milliseconds(1_800)
    static let defaultManualBlockedCooldown: Duration = .seconds(60)
    static let defaultEmptyCardBackoffSchedule: [Duration] = [.seconds(15), .seconds(120), .seconds(600)]
    static let defaultGlobalCooldown: Duration = .milliseconds(500)
    static let defaultMaxBurstChainHops = 6

    private(set) var state: SchedulerState = .idle
    private var targetCooldowns: [String: ContinuousClock.Instant] = [:]
    private var emptyCardStreak: [String: Int] = [:]
    private var lastObservedBadgeSignature: [String: String] = [:]
    private var previouslyPresentCandidates: Set<String> = []
    private var lastCompletedAt: [String: ContinuousClock.Instant] = [:]
    private var lastVisitedSequence: [String: UInt64] = [:]
    private var visitCounter: UInt64 = 0
    private var latestCandidatesSnapshot: [SidebarPollCandidate] = []

    let switchTimeout: Duration
    let awaitCardTimeout: Duration
    let awaitBlueDotTimeout: Duration
    let awaitRetirementTimeout: Duration
    let returnTimeout: Duration
    let targetCooldown: Duration
    let freshBurstReentryDebounce: Duration
    let manualBlockedCooldown: Duration
    let emptyCardBackoffSchedule: [Duration]
    let globalCooldown: Duration
    let maxBurstChainHops: Int
    private let now: () -> ContinuousClock.Instant

    init(
        switchTimeout: Duration = defaultSwitchTimeout,
        awaitCardTimeout: Duration = defaultAwaitCardTimeout,
        awaitBlueDotTimeout: Duration = defaultAwaitBlueDotTimeout,
        awaitRetirementTimeout: Duration = defaultAwaitRetirementTimeout,
        returnTimeout: Duration = defaultReturnTimeout,
        targetCooldown: Duration = defaultTargetCooldown,
        freshBurstReentryDebounce: Duration = defaultFreshBurstReentryDebounce,
        manualBlockedCooldown: Duration = defaultManualBlockedCooldown,
        emptyCardBackoffSchedule: [Duration] = defaultEmptyCardBackoffSchedule,
        globalCooldown: Duration = defaultGlobalCooldown,
        maxBurstChainHops: Int = defaultMaxBurstChainHops,
        now: @escaping () -> ContinuousClock.Instant = { ContinuousClock.now }
    ) {
        self.switchTimeout = switchTimeout
        self.awaitCardTimeout = awaitCardTimeout
        self.awaitBlueDotTimeout = awaitBlueDotTimeout
        self.awaitRetirementTimeout = awaitRetirementTimeout
        self.returnTimeout = returnTimeout
        self.targetCooldown = targetCooldown
        self.freshBurstReentryDebounce = freshBurstReentryDebounce
        self.manualBlockedCooldown = manualBlockedCooldown
        self.emptyCardBackoffSchedule = emptyCardBackoffSchedule
        self.globalCooldown = globalCooldown
        self.maxBurstChainHops = max(1, maxBurstChainHops)
        self.now = now
    }

    mutating func reset() {
        state = .idle
        targetCooldowns.removeAll()
        emptyCardStreak.removeAll()
        lastObservedBadgeSignature.removeAll()
        previouslyPresentCandidates.removeAll()
        lastCompletedAt.removeAll()
        lastVisitedSequence.removeAll()
        latestCandidatesSnapshot.removeAll()
        visitCounter = 0
    }

    func emptyCardStreakCount(for targetID: String) -> Int {
        emptyCardStreak[targetID] ?? 0
    }

    func isAwaitingCard(for sessionID: String?) -> Bool {
        guard case .awaitingCard(let targetID, _, _, _, _) = state else { return false }
        return sessionID == targetID
    }

    func isAwaitingRetirement(for sessionID: String?) -> Bool {
        guard case .awaitingRetirement(let targetID, _, _, _) = state else { return false }
        return sessionID == targetID
    }

    func isHoldingForExternalTask(for sessionID: String?) -> Bool {
        guard case .holdingForExternalTask(let targetID, _, _) = state else { return false }
        return sessionID == targetID
    }

    func isTargetCoolingDown(_ targetID: String) -> Bool {
        guard let until = targetCooldowns[targetID] else { return false }
        return now() < until
    }

    /// Refreshes `startedAt` on `.switchingTo` / `.returningTo` right when a delayed sidebar `AXPress` actually fires,
    /// ensuring `switchTimeout` and `returnTimeout` measure real UI switch latency rather than pre-action demo delay.
    mutating func refreshPendingTransitionStart() {
        let current = now()
        switch state {
        case .switchingTo(let targetID, let kind, let returnTo, let chainCount, _):
            state = .switchingTo(
                targetID: targetID,
                kind: kind,
                returnTo: returnTo,
                chainCount: chainCount,
                startedAt: current
            )
        case .returningTo(let originID, _):
            state = .returningTo(originID: originID, startedAt: current)
        default:
            break
        }
    }

    /// Backwards-compatible wrapper accepting plain sessionIDs as redFlag candidates.
    mutating func tick(
        selectedID: String?,
        backgroundCandidateIDs: [String],
        hasActiveCardInCurrentSession: Bool,
        dryRun: Bool,
        idleGate: UserIdleGate
    ) -> SchedulerAction {
        let wrapped = backgroundCandidateIDs.map { SidebarPollCandidate(sessionID: $0, kind: .redFlag) }
        return tick(
            selectedID: selectedID,
            backgroundCandidates: wrapped,
            hasActiveCardInCurrentSession: hasActiveCardInCurrentSession,
            isExternalTaskBusy: false,
            isTargetActionPending: false,
            dryRun: dryRun,
            idleGate: idleGate
        )
    }

    mutating func tick(
        selectedID: String?,
        backgroundCandidates: [SidebarPollCandidate],
        hasActiveCardInCurrentSession: Bool,
        isExternalTaskBusy: Bool,
        isTargetActionPending: Bool = false,
        dryRun: Bool,
        idleGate: UserIdleGate
    ) -> SchedulerAction {
        if dryRun {
            if state != .idle { state = .idle }
            return .none
        }

        let current = now()
        pruneCooldowns(at: current)
        reconcileBurstTransitions(with: backgroundCandidates, selectedID: selectedID, at: current)
        latestCandidatesSnapshot = backgroundCandidates

        if case .cooldown(let until) = state {
            if current < until {
                return .scheduleCheck(after: remainingSeconds(from: current, to: until))
            }
            state = .idle
        }

        switch state {
        case .idle:
            let activeIDs = Set(backgroundCandidates.map(\.sessionID))
            emptyCardStreak = emptyCardStreak.filter { key, _ in
                activeIDs.contains(key) || key == selectedID
            }
            guard !hasActiveCardInCurrentSession, !isExternalTaskBusy, !isTargetActionPending else { return .none }

            guard let target = selectNextRoundRobinCandidate(from: backgroundCandidates, excluding: selectedID, at: current) else {
                if let nextReady = earliestCooldownExpiry(for: backgroundCandidates.map(\.sessionID), at: current) {
                    return .scheduleCheck(after: remainingSeconds(from: current, to: nextReady))
                }
                return .none
            }
            guard let originID = selectedID, originID != target.sessionID else { return .none }

            switch idleGate.decision() {
            case .deferUntilIdle(let retryAfter):
                return .scheduleCheck(after: retryAfter)
            case .allow:
                visitCounter &+= 1
                lastVisitedSequence[target.sessionID] = visitCounter
                state = .switchingTo(
                    targetID: target.sessionID,
                    kind: target.kind,
                    returnTo: originID,
                    chainCount: 1,
                    startedAt: current
                )
                return .pressConversation(
                    sessionID: target.sessionID,
                    logMessage: tr(
                        "Polling sidebar \(target.kind.displayLabel) session",
                        "正在轮询切换至左侧栏\(target.kind.displayLabel)会话"
                    )
                )
            }

        case .switchingTo(let targetID, let kind, let returnTo, let chainCount, let startedAt):
            if idleGate.isUserActivelyUsingGemini {
                state = .idle
                return .logOnly(tr(
                    "User interaction detected; aborted sidebar poll switch",
                    "检测到用户正在操作，已中止侧栏轮询切换"
                ))
            }
            if let selectedID, selectedID != targetID, selectedID != returnTo {
                // During chained hops (C1 -> C2), selectedID may transiently still read as the previous hop for 1 frame before settling.
                let deadline = startedAt + switchTimeout
                if chainCount > 1, current < deadline {
                    return .scheduleCheck(after: 0.25)
                }
                state = .idle
                return .logOnly(tr(
                    "Manual switch to another session detected; aborted current sidebar poll round",
                    "检测到手动切换至其他会话，已中止本轮侧栏轮询"
                ))
            }
            if selectedID == targetID {
                state = .awaitingCard(
                    targetID: targetID,
                    kind: kind,
                    returnTo: returnTo,
                    chainCount: chainCount,
                    enteredAt: current
                )
                let waitDuration = kind == .blueDot ? awaitBlueDotTimeout : awaitCardTimeout
                return .scheduleCheck(after: seconds(of: waitDuration))
            }
            let deadline = startedAt + switchTimeout
            if current >= deadline {
                targetCooldowns[targetID] = current + targetCooldown
                return chainNextOrReturn(
                    finishedTargetID: targetID,
                    returnTo: returnTo,
                    chainCount: chainCount,
                    at: current,
                    idleGate: idleGate,
                    returnLogMessage: tr(
                        "Sidebar session switch timed out; returning to origin session and entering cooldown",
                        "侧栏会话切换超时，正在切回原会话并进入冷却"
                    )
                )
            }
            return .scheduleCheck(after: remainingSeconds(from: current, to: deadline))

        case .awaitingCard(let targetID, let kind, let returnTo, let chainCount, let enteredAt):
            if isExternalTaskBusy {
                state = .holdingForExternalTask(targetID: targetID, returnTo: returnTo, chainCount: chainCount)
                return .logOnly(tr(
                    "Local closed-loop task (script or URL echo) triggered in polled session; holding session until reply completes",
                    "已在轮询会话中触发本机闭环任务（脚本或URL回发），锁定当前会话直至发送完成"
                ))
            }
            if idleGate.isUserActivelyUsingGemini {
                state = .idle
                return .logOnly(tr(
                    "User interaction detected; aborted background inspection wait",
                    "检测到用户正在操作，已中止后台巡检等待"
                ))
            }
            if selectedID != targetID {
                state = .idle
                return .logOnly(tr(
                    "Manual switch to another session detected; aborted current sidebar poll round",
                    "检测到手动切换至其他会话，已中止本轮侧栏轮询"
                ))
            }
            if isTargetActionPending {
                return .scheduleCheck(after: 0.4)
            }
            let waitDuration = kind == .blueDot ? awaitBlueDotTimeout : awaitCardTimeout
            let deadline = enteredAt + waitDuration
            if current >= deadline {
                let cooldownSeconds = recordEmptyCardBackoff(for: targetID, at: current)
                lastCompletedAt[targetID] = current
                let msg = kind == .blueDot
                    ? tr(
                        "Blue-dot session inspected (no pending script or confirmation button); returning to origin session",
                        "小蓝点新回复会话已巡检（无待执行脚本或确认按钮），正在切回原会话"
                    )
                    : tr(
                        "Red-flag session wait timed out (no auto-approvable card); returning to origin session with \(cooldownSeconds)s backoff",
                        "小红旗会话等待超时（无自动审批卡片），正在切回原会话并进入 \(cooldownSeconds) 秒退避"
                    )
                return chainNextOrReturn(
                    finishedTargetID: targetID,
                    returnTo: returnTo,
                    chainCount: chainCount,
                    at: current,
                    idleGate: idleGate,
                    returnLogMessage: msg
                )
            }
            return .scheduleCheck(after: remainingSeconds(from: current, to: deadline))

        case .holdingForExternalTask(let targetID, let returnTo, let chainCount):
            if idleGate.isUserActivelyUsingGemini {
                state = .idle
                return .logOnly(tr(
                    "User took over foreground interaction; staying in current session without auto-return",
                    "检测到用户接管前台操作，保留在当前会话不自动切回"
                ))
            }
            if let selectedID, selectedID != targetID {
                state = .idle
                return .logOnly(tr(
                    "Session changed during local closed-loop task; ending auto-return flow",
                    "本机闭环任务期间会话已变更，结束自动切回流程"
                ))
            }
            if isExternalTaskBusy {
                return .scheduleCheck(after: 0.6)
            }
            emptyCardStreak.removeValue(forKey: targetID)
            targetCooldowns[targetID] = current + targetCooldown
            lastCompletedAt[targetID] = current
            return chainNextOrReturn(
                finishedTargetID: targetID,
                returnTo: returnTo,
                chainCount: chainCount,
                at: current,
                idleGate: idleGate,
                returnLogMessage: tr(
                    "Local closed-loop task in polled session completed feedback; returning to origin session",
                    "轮询会话中的本机闭环任务已完成回送，正在切回原会话"
                )
            )

        case .awaitingRetirement(let targetID, let returnTo, let chainCount, let enteredAt):
            if idleGate.isUserActivelyUsingGemini {
                state = .idle
                return .logOnly(tr(
                    "User interaction detected; aborted background card retirement wait",
                    "检测到用户正在操作，已中止后台退场等待"
                ))
            }
            if selectedID != targetID {
                state = .idle
                return .logOnly(tr(
                    "Manual switch to another session detected; aborted current sidebar poll round",
                    "检测到手动切换至其他会话，已中止本轮侧栏轮询"
                ))
            }
            let deadline = enteredAt + awaitRetirementTimeout
            if current >= deadline {
                targetCooldowns[targetID] = current + targetCooldown
                lastCompletedAt[targetID] = current
                return chainNextOrReturn(
                    finishedTargetID: targetID,
                    returnTo: returnTo,
                    chainCount: chainCount,
                    at: current,
                    idleGate: idleGate,
                    returnLogMessage: tr(
                        "Background card retirement wait timed out; returning to origin session and entering cooldown",
                        "后台卡片退场等待超时，正在切回原会话并进入冷却"
                    )
                )
            }
            return .scheduleCheck(after: remainingSeconds(from: current, to: deadline))

        case .returningTo(let originID, let startedAt):
            if idleGate.isUserActivelyUsingGemini {
                state = .idle
                return .logOnly(tr(
                    "User interaction detected; ended return-to-origin flow",
                    "检测到用户正在操作，已结束切回流程"
                ))
            }
            if selectedID == originID {
                return enterCooldown(
                    at: current,
                    logMessage: tr("Returned to origin session", "已切回原会话")
                )
            }
            let deadline = startedAt + returnTimeout
            if current >= deadline {
                return enterCooldown(
                    at: current,
                    logMessage: tr(
                        "Return to origin session timed out; entered cooldown",
                        "切回原会话超时，已进入冷却"
                    )
                )
            }
            return .scheduleCheck(after: remainingSeconds(from: current, to: deadline))

        case .cooldown:
            return .none
        }
    }

    /// Distinguishes lingering unretired badges from fresh burst events after a session previously cleared.
    private mutating func reconcileBurstTransitions(
        with candidates: [SidebarPollCandidate],
        selectedID: String?,
        at current: ContinuousClock.Instant
    ) {
        let currentIDs = Set(candidates.map(\.sessionID))

        for candidate in candidates {
            let id = candidate.sessionID
            let wasPresent = previouslyPresentCandidates.contains(id)
            let sigChanged: Bool
            if !candidate.badgeSignature.isEmpty,
               let prevSig = lastObservedBadgeSignature[id],
               prevSig != candidate.badgeSignature {
                sigChanged = true
            } else {
                sigChanged = false
            }

            // If this session had cleared earlier (was not present on previous scan, and wasn't just hidden because it's selected)
            // OR its badge signature genuinely changed (e.g. from Blue Dot to Red Flag), shorten any long cooldown to a 1.8s anti-flicker debounce.
            if (!wasPresent && id != selectedID) || sigChanged {
                emptyCardStreak.removeValue(forKey: id)
                if let existingCooldown = targetCooldowns[id] {
                    let debounceFloor = (lastCompletedAt[id] ?? current) + freshBurstReentryDebounce
                    if existingCooldown > debounceFloor {
                        if current >= debounceFloor {
                            targetCooldowns.removeValue(forKey: id)
                        } else {
                            targetCooldowns[id] = debounceFloor
                        }
                    }
                }
            }

            if !candidate.badgeSignature.isEmpty {
                lastObservedBadgeSignature[id] = candidate.badgeSignature
            }
        }

        // Remove signature cache for sessions that cleared (excluding the currently selected session whose background list excludes it).
        for staleID in previouslyPresentCandidates.subtracting(currentIDs) where staleID != selectedID {
            lastObservedBadgeSignature.removeValue(forKey: staleID)
        }
        var updatedPresent = currentIDs
        if let selectedID, previouslyPresentCandidates.contains(selectedID) {
            updatedPresent.insert(selectedID)
        }
        previouslyPresentCandidates = updatedPresent
    }

    /// Chains directly to the next ready burst candidate (Origin -> C1 -> C2 -> C3 -> Origin) up to maxBurstChainHops,
    /// eliminating redundant back-and-forth flickering to Origin during multi-conversation bursts.
    private mutating func chainNextOrReturn(
        finishedTargetID: String,
        returnTo: String,
        chainCount: Int,
        at current: ContinuousClock.Instant,
        idleGate: UserIdleGate? = nil,
        returnLogMessage: String
    ) -> SchedulerAction {
        let userIdle = idleGate.map { !$0.isUserActivelyUsingGemini } ?? true
        if userIdle,
           chainCount < maxBurstChainHops,
           let nextBurst = selectNextRoundRobinCandidate(
               from: latestCandidatesSnapshot,
               excluding: finishedTargetID,
               alsoExcluding: returnTo,
               at: current
           ) {
            visitCounter &+= 1
            lastVisitedSequence[nextBurst.sessionID] = visitCounter
            state = .switchingTo(
                targetID: nextBurst.sessionID,
                kind: nextBurst.kind,
                returnTo: returnTo,
                chainCount: chainCount + 1,
                startedAt: current
            )
            return .pressConversation(
                sessionID: nextBurst.sessionID,
                logMessage: tr(
                    "Burst chained poll (hop \(chainCount + 1)/\(maxBurstChainHops)): switching directly to next \(nextBurst.kind.displayLabel) session",
                    "突发连续轮询（第 \(chainCount + 1)/\(maxBurstChainHops) 跳）：直接切往下一个\(nextBurst.kind.displayLabel)会话"
                )
            )
        }
        return beginReturn(originID: returnTo, at: current, logMessage: returnLogMessage)
    }

    /// Selects the least-recently-polled ready candidate (true round-robin), tie-breaking Red Flag ahead of Blue Dot.
    private func selectNextRoundRobinCandidate(
        from candidates: [SidebarPollCandidate],
        excluding excludedA: String? = nil,
        alsoExcluding excludedB: String? = nil,
        at current: ContinuousClock.Instant
    ) -> SidebarPollCandidate? {
        let ready = candidates.enumerated().filter { _, item in
            item.sessionID != excludedA
                && item.sessionID != excludedB
                && !isCoolingDown(item.sessionID, at: current)
        }
        guard !ready.isEmpty else { return nil }
        let chosen = ready.min { lhs, rhs in
            let lSeq = lastVisitedSequence[lhs.element.sessionID] ?? 0
            let rSeq = lastVisitedSequence[rhs.element.sessionID] ?? 0
            if lSeq != rSeq {
                return lSeq < rSeq
            }
            if lhs.element.kind != rhs.element.kind {
                return lhs.element.kind == .redFlag
            }
            return lhs.offset < rhs.offset
        }
        return chosen?.element
    }

    mutating func markTargetApprovalTriggered() -> SchedulerAction {
        guard case .awaitingCard(let targetID, _, let returnTo, let chainCount, _) = state else {
            return .none
        }
        let current = now()
        state = .awaitingRetirement(targetID: targetID, returnTo: returnTo, chainCount: chainCount, enteredAt: current)
        return .scheduleCheck(after: seconds(of: awaitRetirementTimeout))
    }

    mutating func finishTargetAttempt(_ outcome: TargetAttemptOutcome, customSuccessLog: String? = nil) -> SchedulerAction {
        let targetID: String
        let returnTo: String
        let chainCount: Int
        switch state {
        case .awaitingCard(let id, _, let origin, let hops, _),
             .awaitingRetirement(let id, let origin, let hops, _),
             .holdingForExternalTask(let id, let origin, let hops):
            targetID = id
            returnTo = origin
            chainCount = hops
        default:
            return .none
        }
        let current = now()
        lastCompletedAt[targetID] = current
        let logMessage: String
        switch outcome {
        case .succeeded:
            emptyCardStreak.removeValue(forKey: targetID)
            targetCooldowns[targetID] = current + targetCooldown
            logMessage = customSuccessLog ?? tr(
                "Background session processed; returning to origin session",
                "后台会话处理完成，正在切回原会话"
            )
        case .failed:
            targetCooldowns[targetID] = current + targetCooldown
            logMessage = tr(
                "Background approval failed or skipped; returning to origin session and entering cooldown",
                "后台审批未通过或失败，正在切回原会话并进入冷却"
            )
        case .needsManualAttention:
            let cooldownSeconds = recordEmptyCardBackoff(for: targetID, at: current)
            logMessage = tr(
                "Background session requires manual confirmation; returning to origin session with \(cooldownSeconds)s cooldown",
                "后台会话需人工确认，正在切回原会话并进入 \(cooldownSeconds) 秒冷却"
            )
        }
        return chainNextOrReturn(
            finishedTargetID: targetID,
            returnTo: returnTo,
            chainCount: chainCount,
            at: current,
            returnLogMessage: logMessage
        )
    }

    @discardableResult
    mutating func handlePressFailure() -> TimeInterval? {
        let current = now()
        let cooldownUntil = current + globalCooldown
        switch state {
        case .switchingTo(let targetID, _, _, _, _),
             .awaitingCard(let targetID, _, _, _, _),
             .awaitingRetirement(let targetID, _, _, _),
             .holdingForExternalTask(let targetID, _, _):
            targetCooldowns[targetID] = current + targetCooldown
            state = .cooldown(until: cooldownUntil)
        case .returningTo:
            state = .cooldown(until: cooldownUntil)
        case .idle, .cooldown:
            return nil
        }
        return remainingSeconds(from: current, to: cooldownUntil)
    }

    private mutating func beginReturn(
        originID: String,
        at current: ContinuousClock.Instant,
        logMessage: String
    ) -> SchedulerAction {
        state = .returningTo(originID: originID, startedAt: current)
        return .pressConversation(sessionID: originID, logMessage: logMessage)
    }

    private mutating func enterCooldown(
        at current: ContinuousClock.Instant,
        logMessage: String
    ) -> SchedulerAction {
        let cooldownUntil = current + globalCooldown
        state = .cooldown(until: cooldownUntil)
        return .logAndScheduleCheck(logMessage, after: remainingSeconds(from: current, to: cooldownUntil))
    }

    private mutating func recordEmptyCardBackoff(for targetID: String, at current: ContinuousClock.Instant) -> Int {
        let nextStreak = (emptyCardStreak[targetID] ?? 0) + 1
        emptyCardStreak[targetID] = nextStreak
        let schedule = emptyCardBackoffSchedule.isEmpty ? [manualBlockedCooldown] : emptyCardBackoffSchedule
        let index = min(nextStreak - 1, schedule.count - 1)
        let duration = schedule[index]
        targetCooldowns[targetID] = current + duration
        return Int(seconds(of: duration).rounded())
    }

    private mutating func pruneCooldowns(at current: ContinuousClock.Instant) {
        targetCooldowns = targetCooldowns.filter { $0.value > current }
    }

    private func isCoolingDown(_ targetID: String, at current: ContinuousClock.Instant) -> Bool {
        guard let until = targetCooldowns[targetID] else { return false }
        return current < until
    }

    private func earliestCooldownExpiry(
        for candidateIDs: [String],
        at current: ContinuousClock.Instant
    ) -> ContinuousClock.Instant? {
        candidateIDs.compactMap { id -> ContinuousClock.Instant? in
            guard let until = targetCooldowns[id], until > current else { return nil }
            return until
        }.min()
    }

    private func remainingSeconds(from start: ContinuousClock.Instant, to end: ContinuousClock.Instant) -> TimeInterval {
        max(0.05, seconds(of: end - start))
    }

    private func seconds(of duration: Duration) -> TimeInterval {
        let components = duration.components
        return Double(components.seconds) + Double(components.attoseconds) / 1e18
    }
}
