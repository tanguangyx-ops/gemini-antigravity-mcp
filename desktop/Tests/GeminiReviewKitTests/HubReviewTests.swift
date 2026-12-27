import XCTest
import GeminiReviewKit

final class HubReviewTests: XCTestCase {
    let target = "sidebar.conversation.c_example"
    func testBilingualBadgeHints() {
        XCTAssertEqual(GeminiReview.hint(id: target, description: "任务，需要注意"), .waitingForUser)
        XCTAssertEqual(GeminiReview.hint(id: target, description: "Test, Ready"), .unread)
        XCTAssertEqual(GeminiReview.hint(id: target, description: "任务", badges: ["未读", "Needs Attention"]), .waitingForUser)
        XCTAssertEqual(GeminiReview.hint(id: "sidebar.menu", description: "未读"), .unknown)
        XCTAssertEqual(GeminiReview.hint(id: target, description: "准备就绪实验"), .noBadge)
    }
    func testStructuredHubLabelsOnly() {
        for label in ["read_file", "exec_command", "read_output", "agy_run_checks", "checkpoints_manage"] {
            let data = #"{"ServerName":"antigravity-hub","ToolName":"\#(label)","Arguments":{"path":"private-text"}}"#
            XCTAssertEqual(GeminiReview.hubLabel(details: data), label)
        }
        XCTAssertNil(GeminiReview.hubLabel(details: "antigravity-hub read_file"))
        XCTAssertNil(GeminiReview.hubLabel(details: #"{"ServerName":"other","ToolName":"read_file","Arguments":{}}"#))
        XCTAssertNil(GeminiReview.hubLabel(details: #"{"ServerName":"antigravity-hub","ToolName":"unknown","Arguments":{}}"#))
        XCTAssertNil(GeminiReview.hubLabel(details: #"{"ServerName":"antigravity-hub","ToolName":"read_file"}"#))
    }
    func testOneConversationOnly() {
        func check(_ id: String?, _ h: GeminiReview.Hint) -> GeminiReview.Hold? {
            GeminiReview.hold(enabled: true, expired: false, idleSeconds: 25, draft: false,
                              busy: false, expectedID: target, selectedID: id, hint: h)
        }
        XCTAssertEqual(check(nil, .noBadge), .sessionUnverified)
        XCTAssertEqual(check("sidebar.conversation.other", .selected), .sessionUnverified)
        XCTAssertEqual(check(target, .unknown), .sessionUnverified)
        XCTAssertEqual(check(target, .waitingForUser), .needsReview)
        XCTAssertEqual(check(target, .unread), .needsReview)
        XCTAssertNil(check(target, .selected))
    }
    func testStopsBeforeReview() {
        func check(_ idle: Double = 10, draft: Bool = false, busy: Bool = false,
                   enabled: Bool = true, expired: Bool = false) -> GeminiReview.Hold? {
            GeminiReview.hold(enabled: enabled, expired: expired, idleSeconds: idle, draft: draft,
                              busy: busy, expectedID: target, selectedID: target, hint: .selected)
        }
        for n in [Double.nan, .infinity, -1, 0, 9.99] { XCTAssertEqual(check(n), .inUse) }
        XCTAssertEqual(check(enabled: false), .paused)
        XCTAssertEqual(check(expired: true), .expired)
        XCTAssertEqual(check(draft: true), .draft)
        XCTAssertEqual(check(busy: true), .busy)
        XCTAssertNil(check())
    }
}
