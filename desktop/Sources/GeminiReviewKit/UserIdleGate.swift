// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import AppKit
import CoreGraphics
import Foundation

enum SwitchGateDecision: Equatable {
    case allow
    case deferUntilIdle(retryAfter: TimeInterval)
}

struct UserIdleGate {
    static let defaultIdleThreshold: TimeInterval = 10.0
    static let idleThresholdPreferenceKey = "GeminiAutoApprove.sidebarIdleThresholdSeconds"
    static let supportedIdleChoices: [Int] = [5, 10, 15, 30]
    static let defaultRetryFloor: TimeInterval = 0.5

    private let idleThresholdProvider: () -> TimeInterval
    private let isGeminiFrontmost: () -> Bool
    private let idleSeconds: () -> TimeInterval

    var idleThreshold: TimeInterval {
        max(1.0, idleThresholdProvider())
    }

    init(
        idleThreshold: TimeInterval = defaultIdleThreshold,
        isGeminiFrontmost: @escaping () -> Bool = {
            NSWorkspace.shared.frontmostApplication?.bundleIdentifier == geminiBundleID
        },
        idleSeconds: @escaping () -> TimeInterval = {
            // kCGAnyInputEventType is ((CGEventType)(~0)) in CGEventTypes.h.
            let anyInput = CGEventType(rawValue: UInt32.max)!
            return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput)
        }
    ) {
        self.idleThresholdProvider = { idleThreshold }
        self.isGeminiFrontmost = isGeminiFrontmost
        self.idleSeconds = idleSeconds
    }

    init(
        idleThresholdProvider: @escaping () -> TimeInterval,
        isGeminiFrontmost: @escaping () -> Bool = {
            NSWorkspace.shared.frontmostApplication?.bundleIdentifier == geminiBundleID
        },
        idleSeconds: @escaping () -> TimeInterval = {
            let anyInput = CGEventType(rawValue: UInt32.max)!
            return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput)
        }
    ) {
        self.idleThresholdProvider = idleThresholdProvider
        self.isGeminiFrontmost = isGeminiFrontmost
        self.idleSeconds = idleSeconds
    }

    var isFrontmost: Bool { isGeminiFrontmost() }

    var isUserActivelyUsingGemini: Bool {
        guard isGeminiFrontmost() else { return false }
        let idle = idleSeconds()
        guard idle.isFinite, idle >= 0 else { return true }
        return idle < idleThreshold
    }

    func decision() -> SwitchGateDecision {
        guard isGeminiFrontmost() else { return .allow }
        let threshold = idleThreshold
        let idle = idleSeconds()
        guard idle.isFinite, idle >= 0 else {
            return .deferUntilIdle(retryAfter: threshold)
        }
        if idle >= threshold {
            return .allow
        }
        let remaining = max(Self.defaultRetryFloor, threshold - idle)
        return .deferUntilIdle(retryAfter: remaining)
    }
}
