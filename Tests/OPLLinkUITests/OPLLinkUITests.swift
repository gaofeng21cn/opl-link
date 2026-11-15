import XCTest

final class OPLLinkUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false; XCUIDevice.shared.orientation = .portrait }
    func testDemoShowsProjectsAndCanonicalStyleConversation() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        XCTAssertTrue(app.staticTexts["演示 MacBook Pro"].waitForExistence(timeout: 10))
        let research = app.staticTexts["结直肠癌多组学研究汇报"]
        XCTAssertTrue(research.waitForExistence(timeout: 5)); capture(app, "conversation-directory"); research.tap()
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
        capture(app, "conversation-files")
        app.swipeDown()
        capture(app, "conversation-markdown")
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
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
    func testDraftSurvivesNativeOrientationChange() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let research = app.staticTexts["结直肠癌多组学研究汇报"]
        XCTAssertTrue(research.waitForExistence(timeout: 10)); research.tap()
        let composer = app.textFields["messageComposer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5)); composer.tap()
        composer.typeText("Draft stays here.\n")
        XCTAssertTrue((composer.value as? String ?? "").contains("Draft stays here."))
        capture(app, "keyboard-portrait")
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
        XCTAssertTrue((app.textFields["messageComposer"].value as? String ?? "").contains("Draft stays here."))
        capture(app, "keyboard-landscape")
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue((app.textFields["messageComposer"].value as? String ?? "").contains("Draft stays here."))
    }
    private func capture(_ app: XCUIApplication, _ name: String) {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = name; screenshot.lifetime = .keepAlways; add(screenshot)
    }
    func testStructuredQuestionKeepsAnswersWithKeyboard() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let conversation = app.staticTexts["讲课幻灯片：术后随访"]
        if !conversation.isHittable { app.swipeUp() }
        XCTAssertTrue(conversation.waitForExistence(timeout: 10)); conversation.tap()
        let request = app.buttons["pendingRequest"]
        XCTAssertTrue(request.waitForExistence(timeout: 5)); request.tap()
        let option = app.buttons.containing(.staticText, identifier: "按临床问题组织").firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 5)); option.tap()
        app.buttons["下一题"].tap()
        let answer = app.textFields["questionAnswer"]
        XCTAssertTrue(answer.waitForExistence(timeout: 5)); answer.tap(); answer.typeText("Clinical evidence.")
        XCTAssertTrue(app.buttons["提交回答"].isEnabled)
        XCTAssertTrue(app.buttons["上一题"].isHittable)
        capture(app, "question-keyboard-actions")
        app.buttons["上一题"].tap(); app.buttons["下一题"].tap()
        XCTAssertEqual(app.textFields["questionAnswer"].value as? String, "Clinical evidence.")
    }
    func testSourceHostCanonicalLoopWhenExplicitlyConfigured() throws {
        let env = ProcessInfo.processInfo.environment
        guard let file = env["OPL_LINK_LIVE_PAIRING_FILE"], let threadID = env["OPL_LINK_LIVE_THREAD"] else {
            throw XCTSkip("Requires an explicitly configured source Host and one-time pairing file")
        }
        let pairing = try String(contentsOfFile: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        let app = XCUIApplication()
        app.launchEnvironment["OPL_LINK_PAIRING_URL"] = pairing
        app.launchEnvironment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] = "1"
        app.launch()
        app.swipeDown()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 20)); search.tap(); search.typeText("OPL_LINK_SOURCE_OK")
        let row = app.descendants(matching: .any)["thread-\(threadID)"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The paired source Host should expose its canonical thread")
        row.tap()
        let composer = app.textFields["messageComposer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        let connected = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", " · 已完成")).firstMatch
        XCTAssertTrue(connected.waitForExistence(timeout: 20))
        let answer = app.staticTexts["OPL_LINK_IOS_OK"].firstMatch
        if env["OPL_LINK_LIVE_READONLY"] == "1" { XCTAssertTrue(answer.waitForExistence(timeout: 20)) }
        else if !answer.exists {
            composer.tap()
            composer.typeText("Only reply OPL_LINK_IOS_OK\n")
            let send = app.buttons["sendMessage"]
            let enabled = expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: send)
            wait(for: [enabled], timeout: 5); send.tap()
            XCTAssertTrue(answer.waitForExistence(timeout: 60))
        }
        capture(app, "source-host-ios-reply")
        XCUIDevice.shared.press(.home); app.activate()
        XCTAssertTrue(answer.waitForExistence(timeout: 20))
        let restored = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", " · 已完成")).firstMatch
        XCTAssertTrue(restored.waitForExistence(timeout: 20))
        app.buttons["对话操作"].tap(); app.buttons["项目文件"].tap()
        let fileRow = app.buttons.containing(.staticText, identifier: "source-result.md").firstMatch
        XCTAssertTrue(fileRow.waitForExistence(timeout: 10)); fileRow.tap()
        XCTAssertTrue(app.navigationBars["source-result.md"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["This file belongs to the task-owned workspace."].waitForExistence(timeout: 10))
        capture(app, "source-host-file-preview")
    }
}
