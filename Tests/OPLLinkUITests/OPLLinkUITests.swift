import XCTest

final class OPLLinkUITests: XCTestCase {
    func testLaunchPairingFlowWithManualFallback() {
        let app = makeApp(arguments: ["-opl-link-ui-test", "-opl-link-reset"])
        app.launch()

        assertModernFullScreen(app)
        XCTAssertTrue(app.buttons["continueInviteButton"].waitForExistence(timeout: 5))
        app.buttons["continueInviteButton"].tap()
        XCTAssertTrue(app.buttons["scanCodeButton"].waitForExistence(timeout: 5))
        app.textFields["manualPairingCode"].tap()
        app.textFields["manualPairingCode"].typeText("DEMO-PAIR")
        app.buttons["claimCodeButton"].tap()
        XCTAssertTrue(app.buttons["completePairingButton"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["authenticationString"].exists)
        app.buttons["completePairingButton"].tap()

        XCTAssertTrue(app.otherElements["pairedShell"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["任务"].exists)
    }

    func testFakePairedTaskConversationStopSettingsAndRevoke() {
        let app = makeApp(arguments: ["-opl-link-ui-test", "-opl-link-start-paired", "-opl-link-reset"])
        app.launch()

        assertModernFullScreen(app)
        XCTAssertTrue(app.otherElements["pairedShell"].waitForExistence(timeout: 8))
        let taskRow = app.buttons["taskRow-task-demo-1"]
        XCTAssertTrue(taskRow.waitForExistence(timeout: 5))
        taskRow.tap()
        XCTAssertTrue(app.textFields["conversationComposer"].waitForExistence(timeout: 5))
        app.textFields["conversationComposer"].tap()
        app.textFields["conversationComposer"].typeText("继续处理")
        app.buttons["sendTextButton"].tap()
        XCTAssertTrue(app.buttons["stopTurnButton"].waitForExistence(timeout: 5))
        app.buttons["stopTurnButton"].tap()

        XCTAssertTrue(app.buttons["dismissKeyboardButton"].waitForExistence(timeout: 3))
        app.buttons["dismissKeyboardButton"].tap()
        app.tabBars.buttons["设置"].tap()
        let revokeButton = app.buttons["revokePairingButton"]
        let settingsList = app.collectionViews.firstMatch
        settingsList.swipeUp()
        XCTAssertTrue(revokeButton.waitForExistence(timeout: 5))
        revokeButton.tap()
        let revokeConfirmation = app.buttons["撤销配对"]
        XCTAssertTrue(revokeConfirmation.waitForExistence(timeout: 3))
        revokeConfirmation.tap()
        XCTAssertTrue(app.buttons["continueInviteButton"].waitForExistence(timeout: 8))
    }

    private func makeApp(arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = arguments
        return app
    }

    private func assertModernFullScreen(_ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        let window = app.windows.firstMatch
        XCTAssertTrue(window.waitForExistence(timeout: 5), file: file, line: line)
        let frame = window.frame
        XCTAssertLessThan(frame.minY, 2, "App window is vertically letterboxed", file: file, line: line)
        XCTAssertGreaterThan(frame.height / frame.width, 1.75, "App is running in a legacy 3:2 compatibility canvas", file: file, line: line)
    }
}
