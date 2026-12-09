import XCTest

final class OPLLinkUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func attachScreenshot(_ name: String, from app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testAppLaunchesAndEntersInteractiveDemoMode() throws {
        let app = XCUIApplication()
        app.launch()

        let webView = app.webViews.firstMatch
        XCTAssertTrue(webView.waitForExistence(timeout: 15))

        let demoBtn = webView.buttons.matching(NSPredicate(format: "label CONTAINS '先看看演示'")).firstMatch
        XCTAssertTrue(demoBtn.waitForExistence(timeout: 15))
        attachScreenshot("ios-signin", from: app)
        demoBtn.tap()

        let exitBtn = webView.buttons.matching(NSPredicate(format: "label CONTAINS '演示模式'")).firstMatch
        XCTAssertTrue(exitBtn.waitForExistence(timeout: 10))
        attachScreenshot("ios-demo-overview", from: app)

        let threadButton = webView.buttons
            .matching(NSPredicate(format: "label CONTAINS '结直肠癌多组学研究汇报'"))
            .firstMatch
        XCTAssertTrue(threadButton.waitForExistence(timeout: 10))
        threadButton.tap()

        let renderedContent = webView.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS 'CMS2'"))
            .firstMatch
        XCTAssertTrue(renderedContent.waitForExistence(timeout: 10))
        attachScreenshot("ios-demo-thread", from: app)
    }
}
