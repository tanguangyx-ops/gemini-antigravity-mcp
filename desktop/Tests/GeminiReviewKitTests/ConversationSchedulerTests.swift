// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import Foundation
import XCTest
@testable import GeminiReviewKit

final class ConversationSchedulerTests: XCTestCase {
    private let originID = "sidebar.conversation.c_origin00000001"
    private let targetID = "sidebar.conversation.c_target00000002"
    private let thirdID = "sidebar.conversation.c_third000000003"

    func testFullFiveStateLifecycle() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0 })
            var scheduler = ConversationScheduler(now: { now })

            XCTAssertEqual(scheduler.state, .idle)

            // 1. idle -> switchingTo
            let step1 = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                step1,
                .pressConversation(
                    sessionID: targetID,
                    logMessage: "Polling sidebar Red-Flag (Needs Attention) session"
                )
            )
            XCTAssertEqual(
                scheduler.state,
                .switchingTo(targetID: targetID, kind: .redFlag, returnTo: originID, chainCount: 1, startedAt: now)
            )

            // 2. switchingTo -> awaitingCard
            now += .milliseconds(200)
            let step2 = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                scheduler.state,
                .awaitingCard(targetID: targetID, kind: .redFlag, returnTo: originID, chainCount: 1, enteredAt: now)
            )
            if case .scheduleCheck(let delay) = step2 {
                XCTAssertEqual(delay, 3.2, accuracy: 0.01)
            } else {
                XCTFail("Expected scheduleCheck after entering awaitingCard, got \(step2)")
            }

            // 3. awaitingCard -> awaitingRetirement -> returningTo (after approval triggers and retires)
            now += .milliseconds(300)
            let awaitAction = scheduler.markTargetApprovalTriggered()
            XCTAssertEqual(
                scheduler.state,
                .awaitingRetirement(targetID: targetID, returnTo: originID, chainCount: 1, enteredAt: now)
            )
            XCTAssertTrue(scheduler.isAwaitingRetirement(for: targetID))
            XCTAssertFalse(scheduler.isAwaitingRetirement(for: nil))
            if case .scheduleCheck(let delay) = awaitAction {
                XCTAssertEqual(delay, 1.5, accuracy: 0.01)
            } else {
                XCTFail("Expected scheduleCheck after entering awaitingRetirement, got \(awaitAction)")
            }

            now += .milliseconds(100)
            let step3 = scheduler.finishTargetAttempt(.succeeded)
            XCTAssertEqual(
                step3,
                .pressConversation(
                    sessionID: originID,
                    logMessage: "Background session processed; returning to origin session"
                )
            )
            XCTAssertEqual(scheduler.state, .returningTo(originID: originID, startedAt: now))
            XCTAssertTrue(scheduler.isTargetCoolingDown(targetID))

            // 4. returningTo -> cooldown
            now += .milliseconds(200)
            let step4 = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(step4, .logAndScheduleCheck("Returned to origin session", after: 0.5))
            XCTAssertEqual(scheduler.state, .cooldown(until: now + ConversationScheduler.defaultGlobalCooldown))

            // 5. cooldown -> idle
            now += .milliseconds(600)
            let step5 = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(step5, .none)
            XCTAssertEqual(scheduler.state, .idle)
        }
    }

    func testAwaitTimeoutAndFailureForceReturnWithTenSecondAntiPingPongCooldown() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0 })
            var scheduler = ConversationScheduler(now: { now })

            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )

            // Advance past 3.2s awaitCardTimeout -> 1st empty-card timeout applies 15s backoff
            now += .milliseconds(3_300)
            let timeoutAction = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                timeoutAction,
                .pressConversation(
                    sessionID: originID,
                    logMessage: "Red-flag session wait timed out (no auto-approvable card); returning to origin session with 15s backoff"
                )
            )
            XCTAssertEqual(scheduler.state, .returningTo(originID: originID, startedAt: now))
            XCTAssertEqual(scheduler.emptyCardStreakCount(for: targetID), 1)
            XCTAssertTrue(scheduler.isTargetCoolingDown(targetID))

            // Return lands and global cooldown expires, but targetID is still within 15s cooldown at 10s
            now += .milliseconds(200)
            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            now += .seconds(10)
            let blockedByCooldown = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            if case .scheduleCheck(let remaining) = blockedByCooldown {
                XCTAssertEqual(remaining, 4.8, accuracy: 0.3)
                XCTAssertEqual(scheduler.state, .idle)
            } else {
                XCTFail("Expected targetID to stay blocked during 15s backoff at 10s, got \(blockedByCooldown)")
            }

            // After 16s cooldown expires, targetID can be retried; if attempt fails, must return and apply 10s cooldown
            now += .seconds(6)
            let retrySwitch = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                retrySwitch,
                .pressConversation(
                    sessionID: targetID,
                    logMessage: "Polling sidebar Red-Flag (Needs Attention) session"
                )
            )

            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            let failureReturn = scheduler.finishTargetAttempt(.failed)
            XCTAssertEqual(
                failureReturn,
                .pressConversation(
                    sessionID: originID,
                    logMessage: "Background approval failed or skipped; returning to origin session and entering cooldown"
                )
            )
            XCTAssertTrue(scheduler.isTargetCoolingDown(targetID))

            // Failure still uses 10s targetCooldown (blocked at 5s, retried after 11s)
            now += .milliseconds(200)
            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            now += .seconds(5)
            let blockedAfterFailure = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            if case .scheduleCheck(let remainingAfterFailure) = blockedAfterFailure {
                XCTAssertEqual(remainingAfterFailure, 4.8, accuracy: 0.3)
                XCTAssertEqual(scheduler.state, .idle)
            } else {
                XCTFail("Expected targetID to stay blocked during 10s failure cooldown, got \(blockedAfterFailure)")
            }

            now += .seconds(6)
            let retryAfterFailureCooldown = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                retryAfterFailureCooldown,
                .pressConversation(
                    sessionID: targetID,
                    logMessage: "Polling sidebar Red-Flag (Needs Attention) session"
                )
            )
        }
    }

    func testUserIdleGateDefersWhenFrontmostAndActiveAllowsWhenIdleOrBackground() {
        L10n.withLanguage(.en) {
            let now = ContinuousClock.now

            // Frontmost + active (< 10.0s default) -> defer
            let activeGate = UserIdleGate(idleThreshold: 30.0, isGeminiFrontmost: { true }, idleSeconds: { 1.2 })
            XCTAssertTrue(activeGate.isUserActivelyUsingGemini)
            if case .deferUntilIdle(let retryAfter) = activeGate.decision() {
                XCTAssertEqual(retryAfter, 28.8, accuracy: 0.01)
            } else {
                XCTFail("Expected deferUntilIdle when frontmost and idle < 30.0s")
            }

            var scheduler = ConversationScheduler(now: { now })
            let deferredAction = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: activeGate
            )
            if case .scheduleCheck(let delay) = deferredAction {
                XCTAssertEqual(delay, 28.8, accuracy: 0.01)
                XCTAssertEqual(scheduler.state, .idle)
            } else {
                XCTFail("Expected deferred scheduleCheck, got \(deferredAction)")
            }

            // Frontmost + idle (>= 30.0s) -> allow
            let idleFrontmostGate = UserIdleGate(idleThreshold: 30.0, isGeminiFrontmost: { true }, idleSeconds: { 30.0 })
            XCTAssertFalse(idleFrontmostGate.isUserActivelyUsingGemini)
            XCTAssertEqual(idleFrontmostGate.decision(), .allow)

            let allowedFrontmost = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: idleFrontmostGate
            )
            XCTAssertEqual(
                allowedFrontmost,
                .pressConversation(
                    sessionID: targetID,
                    logMessage: "Polling sidebar Red-Flag (Needs Attention) session"
                )
            )

            // Manual switch to a third session aborts to idle
            let aborted = scheduler.tick(
                selectedID: thirdID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: idleFrontmostGate
            )
            XCTAssertEqual(
                aborted,
                .logOnly("Manual switch to another session detected; aborted current sidebar poll round")
            )
            XCTAssertEqual(scheduler.state, .idle)

            // Background Gemini -> allow even if user is typing in another app (idle = 0.1s)
            let backgroundGate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0.1 })
            XCTAssertFalse(backgroundGate.isUserActivelyUsingGemini)
            XCTAssertEqual(backgroundGate.decision(), .allow)
        }
    }

    func testDryRunNeverTriggersSidebarSwitch() {
        let now = ContinuousClock.now
        let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 10 })
        var scheduler = ConversationScheduler(now: { now })

        let action = scheduler.tick(
            selectedID: originID,
            backgroundCandidateIDs: [targetID],
            hasActiveCardInCurrentSession: false,
            dryRun: true,
            idleGate: gate
        )
        XCTAssertEqual(action, .none)
        XCTAssertEqual(scheduler.state, .idle)
    }

    func testRefusesBackgroundSwitchWhenSelectedSessionIsNil() {
        let now = ContinuousClock.now
        let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 10 })
        var scheduler = ConversationScheduler(now: { now })

        let action = scheduler.tick(
            selectedID: nil,
            backgroundCandidateIDs: [targetID],
            hasActiveCardInCurrentSession: false,
            dryRun: false,
            idleGate: gate
        )
        XCTAssertEqual(action, .none)
        XCTAssertEqual(scheduler.state, .idle)
    }

    func testNilSessionIDNeverMatchesAwaitingCard() {
        var now = ContinuousClock.now
        let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 10 })
        var scheduler = ConversationScheduler(now: { now })

        _ = scheduler.tick(
            selectedID: originID,
            backgroundCandidateIDs: [targetID],
            hasActiveCardInCurrentSession: false,
            dryRun: false,
            idleGate: gate
        )
        now += .milliseconds(100)
        _ = scheduler.tick(
            selectedID: targetID,
            backgroundCandidateIDs: [],
            hasActiveCardInCurrentSession: false,
            dryRun: false,
            idleGate: gate
        )

        XCTAssertTrue(scheduler.isAwaitingCard(for: targetID))
        XCTAssertFalse(scheduler.isAwaitingCard(for: originID))
        XCTAssertFalse(scheduler.isAwaitingCard(for: nil))
    }

    func testBurstChainingAcrossMultipleBackgroundTasksThenReturnsToOrigin() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 10 })
            var scheduler = ConversationScheduler(now: { now })
            let targets = [
                "sidebar.conversation.c_batch00000001",
                "sidebar.conversation.c_batch00000002",
                "sidebar.conversation.c_batch00000003",
            ]

            // Hop 1: origin -> targets[0]
            let hop1 = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: targets,
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                hop1,
                .pressConversation(
                    sessionID: targets[0],
                    logMessage: "Polling sidebar Red-Flag (Needs Attention) session"
                )
            )

            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targets[0],
                backgroundCandidateIDs: Array(targets[1...]),
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertTrue(scheduler.isAwaitingCard(for: targets[0]))

            // Hop 2 (chained directly): targets[0] -> targets[1]
            now += .milliseconds(100)
            let hop2 = scheduler.finishTargetAttempt(.succeeded)
            if case .pressConversation(let nextID, _) = hop2 {
                XCTAssertEqual(nextID, targets[1])
            } else {
                XCTFail("Expected chained hop to targets[1], got \(hop2)")
            }

            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targets[1],
                backgroundCandidateIDs: [targets[2]],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )

            // Hop 3 (chained directly): targets[1] -> targets[2]
            now += .milliseconds(100)
            let hop3 = scheduler.finishTargetAttempt(.succeeded)
            if case .pressConversation(let nextID, _) = hop3 {
                XCTAssertEqual(nextID, targets[2])
            } else {
                XCTFail("Expected chained hop to targets[2], got \(hop3)")
            }

            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targets[2],
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )

            // All burst targets serviced -> returns to originID
            now += .milliseconds(100)
            let finalReturn = scheduler.finishTargetAttempt(.succeeded)
            XCTAssertEqual(
                finalReturn,
                .pressConversation(
                    sessionID: originID,
                    logMessage: "Background session processed; returning to origin session"
                )
            )

            now += .milliseconds(100)
            let landedAction = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(landedAction, .logAndScheduleCheck("Returned to origin session", after: 0.5))
        }
    }

    func testReturnTimeoutAndPressFailureAlwaysScheduleCooldownWakeup() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 10 })
            var scheduler = ConversationScheduler(now: { now })

            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            _ = scheduler.finishTargetAttempt(.succeeded)
            now += .milliseconds(1_600)
            let timeoutWithoutCandidates = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                timeoutWithoutCandidates,
                .logAndScheduleCheck("Return to origin session timed out; entered cooldown", after: 0.5)
            )

            now += .seconds(11)
            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID, thirdID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            let retryDelay = scheduler.handlePressFailure()
            XCTAssertNotNil(retryDelay)
            XCTAssertEqual(retryDelay ?? 0, 0.5, accuracy: 0.01)

            now += .milliseconds(600)
            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(scheduler.state, .idle)
            XCTAssertNil(scheduler.handlePressFailure())
        }
    }

    func testApprovalTriggeredEntersAwaitingRetirementAndReturnsOnClear() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0 })
            var scheduler = ConversationScheduler(now: { now })

            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertTrue(scheduler.isAwaitingCard(for: targetID))

            now += .milliseconds(100)
            let awaitAction = scheduler.markTargetApprovalTriggered()
            XCTAssertEqual(
                scheduler.state,
                .awaitingRetirement(targetID: targetID, returnTo: originID, chainCount: 1, enteredAt: now)
            )
            XCTAssertTrue(scheduler.isAwaitingRetirement(for: targetID))
            XCTAssertFalse(scheduler.isAwaitingCard(for: targetID))
            if case .scheduleCheck(let delay) = awaitAction {
                XCTAssertEqual(delay, 1.5, accuracy: 0.01)
            } else {
                XCTFail("Expected scheduleCheck while awaiting retirement, got \(awaitAction)")
            }

            now += .milliseconds(250)
            let returnAction = scheduler.finishTargetAttempt(.succeeded)
            XCTAssertEqual(
                returnAction,
                .pressConversation(
                    sessionID: originID,
                    logMessage: "Background session processed; returning to origin session"
                )
            )
            XCTAssertEqual(scheduler.state, .returningTo(originID: originID, startedAt: now))
            XCTAssertTrue(scheduler.isTargetCoolingDown(targetID))
        }
    }

    func testAwaitingRetirementTimeoutForcesReturnToOrigin() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0 })
            var scheduler = ConversationScheduler(now: { now })

            _ = scheduler.tick(
                selectedID: originID,
                backgroundCandidateIDs: [targetID],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            now += .milliseconds(100)
            _ = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            _ = scheduler.markTargetApprovalTriggered()

            now += .milliseconds(1_600)
            let timeoutAction = scheduler.tick(
                selectedID: targetID,
                backgroundCandidateIDs: [],
                hasActiveCardInCurrentSession: false,
                dryRun: false,
                idleGate: gate
            )
            XCTAssertEqual(
                timeoutAction,
                .pressConversation(
                    sessionID: originID,
                    logMessage: "Background card retirement wait timed out; returning to origin session and entering cooldown"
                )
            )
            XCTAssertEqual(scheduler.state, .returningTo(originID: originID, startedAt: now))
            XCTAssertTrue(scheduler.isTargetCoolingDown(targetID))
        }
    }

    func testNeedsManualAttentionAppliesExponentialBackoff() {
        L10n.withLanguage(.en) {
            var now = ContinuousClock.now
            let gate = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0 })
            var scheduler = ConversationScheduler(now: { now })

            let expectedCooldowns: [Int] = [15, 120, 600]
            for (index, expectedSeconds) in expectedCooldowns.enumerated() {
                _ = scheduler.tick(
                    selectedID: originID,
                    backgroundCandidateIDs: [targetID],
                    hasActiveCardInCurrentSession: false,
                    dryRun: false,
                    idleGate: gate
                )
                now += .milliseconds(100)
                _ = scheduler.tick(
                    selectedID: targetID,
                    backgroundCandidateIDs: [],
                    hasActiveCardInCurrentSession: false,
                    dryRun: false,
                    idleGate: gate
                )

                let returnAction = scheduler.finishTargetAttempt(.needsManualAttention)
                XCTAssertEqual(
                    returnAction,
                    .pressConversation(
                        sessionID: originID,
                        logMessage: "Background session requires manual confirmation; returning to origin session with \(expectedSeconds)s cooldown"
                    )
                )
                XCTAssertEqual(scheduler.emptyCardStreakCount(for: targetID), index + 1)

                now += .milliseconds(100)
                _ = scheduler.tick(
                    selectedID: originID,
                    backgroundCandidateIDs: [targetID],
                    hasActiveCardInCurrentSession: false,
                    dryRun: false,
                    idleGate: gate
                )
                now += .seconds(expectedSeconds - 1)
                let stillBlocked = scheduler.tick(
                    selectedID: originID,
                    backgroundCandidateIDs: [targetID],
                    hasActiveCardInCurrentSession: false,
                    dryRun: false,
                    idleGate: gate
                )
                if case .scheduleCheck = stillBlocked {
                    XCTAssertEqual(scheduler.state, .idle)
                } else {
                    XCTFail("Expected targetID to remain blocked before \(expectedSeconds)s, got \(stillBlocked)")
                }

                now += .seconds(2)
            }
        }
    }

    func testDefaultUserIdleGateThresholdIsTenSeconds() {
        XCTAssertEqual(UserIdleGate.defaultIdleThreshold, 10.0)

        let almostIdle = UserIdleGate(isGeminiFrontmost: { true }, idleSeconds: { 9.0 })
        XCTAssertTrue(almostIdle.isUserActivelyUsingGemini)
        if case .deferUntilIdle(let retryAfter) = almostIdle.decision() {
            XCTAssertEqual(retryAfter, 1.0, accuracy: 0.01)
        } else {
            XCTFail("Expected deferUntilIdle at 9.0s")
        }

        let idleAtThreshold = UserIdleGate(isGeminiFrontmost: { true }, idleSeconds: { 10.0 })
        XCTAssertFalse(idleAtThreshold.isUserActivelyUsingGemini)
        XCTAssertEqual(idleAtThreshold.decision(), .allow)

        let backgroundActive = UserIdleGate(isGeminiFrontmost: { false }, idleSeconds: { 0.1 })
        XCTAssertFalse(backgroundActive.isUserActivelyUsingGemini)
        XCTAssertEqual(backgroundActive.decision(), .allow)
    }
}
