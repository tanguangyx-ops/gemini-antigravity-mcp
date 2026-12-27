// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import Foundation

/// Resolved active UI and runtime log language for AutoGemini.
enum AppLanguage: String, CaseIterable, Equatable {
    case en
    case zh

    var displayName: String {
        switch self {
        case .en: return "English"
        case .zh: return "简体中文"
        }
    }
}

/// User-selectable language preference stored in `UserDefaults`.
enum AppLanguagePreference: String, CaseIterable, Equatable {
    case system
    case en
    case zh

    init(savedValue: String?) {
        guard let raw = savedValue?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
            self = .system
            return
        }
        if raw == "en" || raw.hasPrefix("en-") || raw.hasPrefix("en_") || raw == "english" {
            self = .en
        } else if raw == "zh" || raw.hasPrefix("zh-") || raw.hasPrefix("zh_") || raw == "chinese" {
            self = .zh
        } else {
            self = .system
        }
    }

    func resolve(preferredLanguages: [String] = Locale.preferredLanguages) -> AppLanguage {
        switch self {
        case .en:
            return .en
        case .zh:
            return .zh
        case .system:
            return Self.detectSystemLanguage(preferredLanguages: preferredLanguages)
        }
    }

    static func detectSystemLanguage(preferredLanguages: [String] = Locale.preferredLanguages) -> AppLanguage {
        if let primary = preferredLanguages.first?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !primary.isEmpty {
            return primary.hasPrefix("zh") ? .zh : .en
        }
        if let envLang = ProcessInfo.processInfo.environment["LANG"]?.lowercased(),
           envLang.hasPrefix("zh") {
            return .zh
        }
        return .en
    }

    func menuOptionTitle(systemLanguage: AppLanguage = detectSystemLanguage()) -> String {
        switch self {
        case .system:
            return L10n.tr(
                "Follow System (\(systemLanguage.displayName))",
                "跟随系统（\(systemLanguage.displayName)）"
            )
        case .en:
            return "English"
        case .zh:
            return "简体中文 (Chinese)"
        }
    }
}

/// Thread-safe localization coordinator for menu bar UI, panels, HUDs, CLI output, and local logs.
enum L10n {
    static let preferenceKey = "GeminiAutoApprove.uiLanguage"
    static let didChangeNotification = Notification.Name("AutoGeminiLanguageDidChange")
    static let versionString = "0.4.14"

    private static let lock = NSLock()
    private static var storedPreference: AppLanguagePreference = {
        if let envOverride = parseExplicitLanguageToken(ProcessInfo.processInfo.environment["AUTOGEMINI_LANG"]) {
            return envOverride
        }
        return AppLanguagePreference(savedValue: UserDefaults.standard.string(forKey: preferenceKey))
    }()
    private static var runtimeOverride: AppLanguage? = {
        if let envRaw = ProcessInfo.processInfo.environment["AUTOGEMINI_LANG"],
           let parsed = parseExplicitLanguageToken(envRaw),
           parsed != .system {
            return parsed.resolve()
        }
        return nil
    }()

    static func parseExplicitLanguageToken(_ raw: String?) -> AppLanguagePreference? {
        guard let cleaned = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !cleaned.isEmpty else {
            return nil
        }
        switch cleaned {
        case "en", "en-us", "en_us", "english":
            return .en
        case "zh", "zh-cn", "zh_cn", "zh-hans", "zh_hans", "chinese":
            return .zh
        case "system", "auto":
            return .system
        default:
            return nil
        }
    }

    static var preference: AppLanguagePreference {
        lock.lock()
        defer { lock.unlock() }
        return storedPreference
    }

    static var current: AppLanguage {
        lock.lock()
        let override = runtimeOverride
        let pref = storedPreference
        lock.unlock()
        if let override {
            return override
        }
        return pref.resolve()
    }

    static var isEnglish: Bool {
        current == .en
    }

    static func configure(defaults: UserDefaults = .standard, cliOverride: AppLanguagePreference? = nil) {
        lock.lock()
        let saved = AppLanguagePreference(savedValue: defaults.string(forKey: preferenceKey))
        storedPreference = cliOverride ?? saved
        if let cliOverride {
            runtimeOverride = cliOverride == .system ? nil : cliOverride.resolve()
        } else if let envOverride = parseExplicitLanguageToken(ProcessInfo.processInfo.environment["AUTOGEMINI_LANG"]) {
            storedPreference = envOverride
            runtimeOverride = envOverride == .system ? nil : envOverride.resolve()
        } else {
            runtimeOverride = nil
        }
        lock.unlock()
    }

    static func setPreference(_ newPreference: AppLanguagePreference, defaults: UserDefaults? = .standard) {
        lock.lock()
        let previousResolved = runtimeOverride ?? storedPreference.resolve()
        let previousPref = storedPreference
        storedPreference = newPreference
        runtimeOverride = nil
        let nextResolved = newPreference.resolve()
        lock.unlock()

        defaults?.set(newPreference.rawValue, forKey: preferenceKey)
        if previousPref != newPreference || previousResolved != nextResolved {
            notifyDidChange()
        }
    }

    /// Temporarily forces a specific language (used by unit tests and `--check` self-checks).
    static func withLanguage<T>(_ language: AppLanguage, perform body: () throws -> T) rethrows -> T {
        lock.lock()
        let savedOverride = runtimeOverride
        runtimeOverride = language
        lock.unlock()
        defer {
            lock.lock()
            runtimeOverride = savedOverride
            lock.unlock()
        }
        return try body()
    }

    static func menuSummaryTitle() -> String {
        let active = current
        let pref = preference
        switch (active, pref) {
        case (.en, .system):
            return "Language / 语言 · Auto (English)"
        case (.en, _):
            return "Language / 语言 · English"
        case (.zh, .system):
            return "界面语言 / Language · 跟随系统（简体中文）"
        case (.zh, _):
            return "界面语言 / Language · 简体中文"
        }
    }

    static func tr(_ en: String, _ zh: String) -> String {
        current == .en ? en : zh
    }

    private static func notifyDidChange() {
        if Thread.isMainThread {
            NotificationCenter.default.post(name: didChangeNotification, object: nil)
        } else {
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: didChangeNotification, object: nil)
            }
        }
    }
}

@inline(__always)
func tr(_ en: String, _ zh: String) -> String {
    L10n.tr(en, zh)
}
