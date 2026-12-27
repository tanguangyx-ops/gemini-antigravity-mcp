// From AutoGemini v0.4.14 GeminiMonitor.swift, under MIT. See LICENSE.
import Foundation

struct RetryBudget {
    private let delays: [TimeInterval]
    private var attempts = 0

    init(delays: [TimeInterval] = [0.3, 0.6, 1.2]) {
        self.delays = delays
    }

    mutating func nextDelay() -> TimeInterval? {
        guard attempts < delays.count else { return nil }
        defer { attempts += 1 }
        return delays[attempts]
    }

    mutating func reset() {
        attempts = 0
    }
}
