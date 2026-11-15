import XCTest

final class OPLLinkUITests: XCTestCase {
    func testDemoShowsProjectsAndCanonicalStyleConversation() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        XCTAssertTrue(app.staticTexts["演示 MacBook Pro"].waitForExistence(timeout: 10))
        let research = app.staticTexts["结直肠癌多组学研究汇报"]
        XCTAssertTrue(research.waitForExistence(timeout: 5)); research.tap()
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["演示模式 · 示例内容"].exists)
        capture(app, "conversation-files")
        app.swipeDown()
        capture(app, "conversation-markdown")
        XCUIDevice.shared.orientation = .landscapeLeft
        let rotated = expectation(for: NSPredicate { _, _ in app.frame.width > app.frame.height }, evaluatedWith: app)
        wait(for: [rotated], timeout: 5)
        capture(app, "conversation-landscape")
        XCUIDevice.shared.orientation = .portrait
    }
    func testFirstRunAndNativeApprovalSheet() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let approval = app.staticTexts["整理项目参考材料"]
        XCTAssertTrue(approval.waitForExistence(timeout: 5)); approval.tap()
        let request = app.buttons["pendingRequest"]
        XCTAssertTrue(request.waitForExistence(timeout: 5)); request.tap()
        XCTAssertTrue(app.buttons["approveOnce"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["mkdir -p results/references"].exists)
        capture(app, "approval-sheet")
    }
    private func capture(_ app: XCUIApplication, _ name: String) {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = name; screenshot.lifetime = .keepAlways; add(screenshot)
    }
}
