import XCTest
@testable import GeminiReviewKit

final class ClientTests: XCTestCase {
    func testIsolatedMenuLifecycle() async throws {
        guard let raw = ProcessInfo.processInfo.environment["HUB_FIXTURE_PORT"],
              let port = UInt16(raw), port > 30000 else { throw XCTSkip("needs isolated Hub fixture") }
        let client = HubClient(port: port)
        let before = try await client.status()
        XCTAssertEqual(before.baseProfile, "standard")
        XCTAssertFalse(before.turbo.enabled)
        let start = try await client.status(action: "start", minutes: 15)
        XCTAssertEqual(start.activeTools, 37)
        XCTAssertTrue(start.turbo.enabled)
        XCTAssertNotNil(start.turbo.remaining)
        let renewal = try await client.status(action: "renew")
        XCTAssertEqual(renewal.profile, "full")
        let stop = try await client.status(action: "stop")
        XCTAssertEqual(stop.profile, "standard")
        XCTAssertFalse(stop.turbo.enabled)
        let again = try await client.status(action: "start")
        XCTAssertNil(again.turbo.remaining)
        let frozen = try await client.freeze(true)
        XCTAssertFalse(frozen.turbo.enabled)
        XCTAssertTrue(frozen.writesFrozen)
        let resumed = try await client.freeze(false)
        XCTAssertFalse(resumed.writesFrozen)
        XCTAssertFalse(resumed.turbo.enabled)
    }
}
