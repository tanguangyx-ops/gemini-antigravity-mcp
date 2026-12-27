import XCTest
import ApplicationServices
@testable import GeminiReviewKit

final class TurboTests: XCTestCase {
    private func chat(_ name: String) -> Conversation {
        Conversation(window: AXUIElementCreateApplication(90001), title: nil, sessionID: "sidebar.conversation." + name)
    }
    private func card(_ tool: String, _ side: String = "a", _ value: Int = 1, _ provider: String = "antigravity-hub",
                      _ label: String = "允许一次") -> HubApproval? {
        let identity = CardIdentity(row: AXUIElementCreateApplication(90002),
                                    card: AXUIElementCreateApplication(90003), button: AXUIElementCreateApplication(90004))
        let details = #"{"ServerName":"\#(provider)","ToolName":"\#(tool)","Arguments":{"x":\#(value)}}"#
        let content = CardContent(heading: nil, text: ["详细信息", details], rejects: false, networkNotice: false,
                                  controls: .allowOnce, confirmID: "tab_stop_" + label, confirmLabel: label)
        return HubApproval(id: identity, chat: chat(side), body: content)
    }

    func testFullCatalogInBothLocales() {
        XCTAssertEqual(PermissionCard.registeredHubTools.count, 37)
        for name in PermissionCard.registeredHubTools {
            XCTAssertEqual(card(name)?.tool, name)
            XCTAssertEqual(card(name, "a", 1, "antigravity-hub", "Allow once")?.tool, name)
        }
        XCTAssertNil(card("read_file", "a", 1, "other"))
        XCTAssertNil(card("read_file", "a", 1, "antigravity-hub", "始终允许"))
        XCTAssertNil(card("unknown"))
    }

    func testDoubleReadAndPause() throws {
        let a = try XCTUnwrap(card("exec_command"))
        var gate = ApprovalGate()
        var pressed = 0
        func attempt(_ b: HubApproval?, _ target: String = "a", _ live: Bool = true) -> AXError? {
            gate.process(first: a, second: b, bound: chat(target), allowed: { live }) {
                pressed += 1
                return .success
            }
        }
        XCTAssertNil(attempt(nil))
        XCTAssertNil(attempt(card("edit_file")))
        XCTAssertNil(attempt(card("exec_command", "b")))
        XCTAssertNil(attempt(card("exec_command", "a", 2)))
        XCTAssertNil(attempt(a, "b"))
        XCTAssertNil(attempt(a, "a", false))
        XCTAssertEqual(pressed, 0)
        XCTAssertEqual(attempt(a), .success)
        XCTAssertNil(attempt(a))
        XCTAssertEqual(pressed, 1)
    }
    func testUncertainDeliveryIsNeverRetried() throws {
        let a = try XCTUnwrap(card("write_file"))
        var gate = ApprovalGate()
        XCTAssertEqual(gate.process(first: a, second: a, bound: chat("a"), allowed: { true }, press: { .cannotComplete }), .cannotComplete)
        XCTAssertNil(gate.process(first: a, second: a, bound: chat("a"), allowed: { true }, press: { XCTFail(); return .success }))
    }
    func testResultsAndTime() throws {
        let json = #"{"server":"gemini-antigravity-mcp","version":"1.3.0","profile":"full","baseProfile":"standard","writesFrozen":false,"activeTools":37,"totalTools":37,"running":1,"turbo":{"enabled":true,"remaining":899},"last":{"ok":true,"execution":{"state":"exit","code":1}}}"#
        let status = try JSONDecoder().decode(HubStatus.self, from: Data(json.utf8))
        XCTAssertEqual(status.commandResult, "EXIT 1")
        XCTAssertEqual(status.remainingText, "14:59")
    }
}
