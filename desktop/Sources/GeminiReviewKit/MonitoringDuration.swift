// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
/// User-selectable monitoring session duration before automatic pause.
enum MonitoringDuration: String, CaseIterable {
    case always
    case fifteenMinutes
    case oneHour
    case sixHours
    case twelveHours
    case twentyFourHours

    static let defaultChoice = Self.fifteenMinutes
    static let preferenceKey = "MonitoringDuration"

    init(savedValue: String?) {
        self = savedValue.flatMap(Self.init(rawValue:)) ?? Self.defaultChoice
    }

    var label: String {
        switch self {
        case .always: return tr("Always On", "一直开启")
        case .fifteenMinutes: return tr("15 Minutes", "15 分钟")
        case .oneHour: return tr("1 Hour", "1 小时")
        case .sixHours: return tr("6 Hours", "6 小时")
        case .twelveHours: return tr("12 Hours", "12 小时")
        case .twentyFourHours: return tr("24 Hours", "24 小时")
        }
    }

    var length: Duration? {
        switch self {
        case .always: return nil
        case .fifteenMinutes: return .seconds(15 * 60)
        case .oneHour: return .seconds(60 * 60)
        case .sixHours: return .seconds(6 * 60 * 60)
        case .twelveHours: return .seconds(12 * 60 * 60)
        case .twentyFourHours: return .seconds(24 * 60 * 60)
        }
    }
}

struct MonitoringSession {
    let deadline: ContinuousClock.Instant?

    init(duration: MonitoringDuration, startedAt start: ContinuousClock.Instant) {
        deadline = duration.length.map { start.advanced(by: $0) }
    }

    func hasExpired(at now: ContinuousClock.Instant) -> Bool {
        deadline.map { now >= $0 } ?? false
    }

    func remainingSeconds(at now: ContinuousClock.Instant) -> Int64? {
        guard let deadline else { return nil }
        let remaining = now.duration(to: deadline)
        guard remaining > .zero else { return 0 }
        let (seconds, attoseconds) = remaining.components
        return seconds + (attoseconds > 0 ? 1 : 0)
    }
}
