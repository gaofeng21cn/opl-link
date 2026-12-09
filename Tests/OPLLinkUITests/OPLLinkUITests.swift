import XCTest

final class OPLLinkUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testAppLaunchesAndEntersInteractiveDemoMode() throws {
        let app = XCUIApplication()
        app.launch()

        let webView = app.webViews.firstMatch
        XCTAssertTrue(webView.waitForExistence(timeout: 15))

        let demoBtn = webView.buttons.matching(NSPredicate(format: "label CONTAINS '先看看演示'")).firstMatch
        XCTAssertTrue(demoBtn.waitForExistence(timeout: 15))
        demoBtn.tap()

        let threadTitle = webView.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS '结直肠癌多组学研究汇报'"))
            .firstMatch
        XCTAssertTrue(threadTitle.waitForExistence(timeout: 10))
        threadTitle.tap()

        let exitBtn = webView.buttons.matching(NSPredicate(format: "label CONTAINS '演示模式'")).firstMatch
        XCTAssertTrue(exitBtn.waitForExistence(timeout: 10))
    }
}
