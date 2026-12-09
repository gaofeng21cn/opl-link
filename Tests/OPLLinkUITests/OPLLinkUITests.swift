import XCTest

final class OPLLinkUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false; XCUIDevice.shared.orientation = .portrait }
    func testFirstRunOffersGatewaySignInAndPreservesScan() {
        let app = XCUIApplication()
        app.launch()
        let signIn = app.buttons["gatewaySignIn"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["connectComputer"].exists)
        signIn.tap()
        XCTAssertTrue(app.textFields["gatewayEmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.secureTextFields["gatewayPassword"].exists)
        XCTAssertFalse(app.buttons["gatewaySubmitSignIn"].isEnabled)
        capture(app, "gateway-sign-in")
    }
    func testAllComputersAndOneComputerKeepSameThreadIDsSeparate() {
        let app = XCUIApplication()
        app.launchArguments = ["--demo-computers"]
        app.launch()
        let filter = app.buttons["computerFilter"]
        XCTAssertTrue(filter.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["2 台已连接"].exists)
        XCTAssertTrue(app.staticTexts["研究对话"].firstMatch.exists)
        capture(app, "all-computers")
        let travelRow = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "thread-same-thread-id", "旅行对话")).firstMatch
        reveal(travelRow, in: app)
        XCTAssertTrue(travelRow.exists)
        for _ in 0..<4 where !filter.isHittable { app.swipeDown() }

        filter.tap()
        let travel = app.buttons["filter-computer-f8db4175-eb02-4a97-9fea-000000000002"]
        XCTAssertTrue(travel.waitForExistence(timeout: 5))
        travel.tap()
        XCTAssertTrue(travelRow.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["研究对话"].exists)
        capture(app, "one-computer")
        travelRow.tap()
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars.descendants(matching: .staticText).matching(NSPredicate(format: "label CONTAINS %@", "旅行对话")).firstMatch.exists)
        capture(app, "conversation-on-selected-computer")
    }
    func testDuplicateGatewayComputerNamesCanBeRemovedAndRestoredOnThisPhone() {
        let app = XCUIApplication()
        app.launchArguments = ["--demo-computers"]
        app.launch()
        let firstHostID = "f8db4175-eb02-4a97-9fea-000000000001"
        let secondHostID = "f8db4175-eb02-4a97-9fea-000000000002"
        let failedHostID = "f8db4175-eb02-4a97-9fea-000000000003"
        let filter = app.buttons["computerFilter"]
        XCTAssertTrue(filter.waitForExistence(timeout: 10))
        filter.tap()
        app.buttons["账号与设备"].tap()

        let firstHost = app.buttons["manageGatewayHost-\(firstHostID)"]
        let secondHost = app.buttons["manageGatewayHost-\(secondHostID)"]
        let failedHost = app.buttons["manageGatewayHost-\(failedHostID)"]
        XCTAssertTrue(firstHost.waitForExistence(timeout: 5))
        XCTAssertTrue(secondHost.waitForExistence(timeout: 5))
        XCTAssertTrue(failedHost.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Gaofeng-Mini · 00000001")).firstMatch.exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Gaofeng-Mini · 00000002")).firstMatch.exists)
        XCTAssertTrue(app.staticTexts["连接失败"].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "目标设备当前离线")).firstMatch.exists)
        capture(app, "duplicate-computers-with-identity-suffixes")

        firstHost.tap()
        app.buttons["hideGatewayHost-\(firstHostID)"].tap()
        XCTAssertTrue(app.buttons["restoreGatewayHost-\(firstHostID)"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["manageGatewayHost-\(secondHostID)"].exists)
        capture(app, "computer-removed-from-this-phone")
        app.buttons["restoreGatewayHost-\(firstHostID)"].tap()
        XCTAssertTrue(app.buttons["manageGatewayHost-\(firstHostID)"].waitForExistence(timeout: 5))
    }
    func testScannedComputerRequiresIdentityConfirmation() {
        var url = URLComponents(); url.scheme = "opllink"; url.host = "pair"
        url.queryItems = [URLQueryItem(name: "serverUrl", value: "https://link.medopl.com"), URLQueryItem(name: "accountScope", value: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), URLQueryItem(name: "hostDeviceId", value: "26fe3c55-eedc-40b5-bf07-5688fe9d3547"), URLQueryItem(name: "hostIdentityKey", value: "NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ"), URLQueryItem(name: "enrollmentToken", value: "public-preview-token-only"), URLQueryItem(name: "code", value: "public-preview-claim-not-valid"), URLQueryItem(name: "expiresAt", value: String(Int(Date().timeIntervalSince1970 * 1000) + 120000))]
        let app = XCUIApplication(); app.launchEnvironment["OPL_LINK_PAIRING_URL"] = url.string!
        app.launch()
        XCTAssertTrue(app.buttons["confirmComputer"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["hostFingerprint"].exists)
        XCTAssertTrue(app.staticTexts["确认这台设备"].exists)
        capture(app, "scanned-computer-identity-confirmation")
    }
    func testDemoShowsProjectsAndCanonicalStyleConversation() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        XCTAssertTrue(app.staticTexts["演示 MacBook Pro"].waitForExistence(timeout: 10))
        let research = app.buttons["thread-demo-research"].firstMatch
        capture(app, "conversation-directory")
        reveal(research, in: app)
        XCTAssertTrue(research.waitForExistence(timeout: 5)); research.tap()
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
        capture(app, "conversation-files")
        app.swipeDown()
        capture(app, "conversation-markdown")
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(app.textFields["messageComposer"].waitForExistence(timeout: 5))
        capture(app, "conversation-landscape")
        XCUIDevice.shared.orientation = .portrait
    }
    // Start Tests/Fixtures/large-conversation.mjs on the Mac
    // and pass OPL_LINK_LARGE_FIXTURE_PORT to the UI test runner.
    private func launchConversationFixture() throws -> XCUIApplication {
        guard let port = ProcessInfo.processInfo.environment["OPL_LINK_LARGE_FIXTURE_PORT"].flatMap(UInt16.init), port > 0 else {
            throw XCTSkip("Requires a local Link conversation fixture")
        }
        var pairing = URLComponents()
        pairing.scheme = "opllink"
        pairing.host = "pair"
        pairing.queryItems = [
            URLQueryItem(name: "endpoint", value: "http://127.0.0.1:\(port)"),
            URLQueryItem(name: "code", value: "simulator-only-pairing-code")
        ]
        let app = XCUIApplication()
        app.launchEnvironment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] = "1"
        app.launchEnvironment["OPL_LINK_PAIRING_URL"] = try XCTUnwrap(pairing.string)
        app.launch()
        return app
    }
    func testArchiveAndConfiguredDefaultsWhenConfigured() throws {
        let app = try launchConversationFixture()
        let small = app.descendants(matching: .any)["thread-small-fixture"].firstMatch
        let archived = app.descendants(matching: .any)["thread-archived-fixture"].firstMatch
        XCTAssertTrue(small.waitForExistence(timeout: 15))
        XCTAssertFalse(archived.exists)
        app.buttons["已归档"].tap()
        XCTAssertTrue(archived.waitForExistence(timeout: 10))
        XCTAssertFalse(small.exists)
        app.buttons["最近对话"].tap()
        XCTAssertTrue(small.waitForExistence(timeout: 10))
        small.tap()
        XCTAssertTrue(app.staticTexts["SMALL_CONVERSATION_BODY"].waitForExistence(timeout: 10))
        app.buttons["添加附件与选择模型"].firstMatch.tap()
        app.buttons["模型"].firstMatch.tap()
        let defaultModel = app.buttons["沿用设备默认（Astra）"].firstMatch
        XCTAssertTrue(defaultModel.waitForExistence(timeout: 5))
        defaultModel.tap()
        app.buttons["添加附件与选择模型"].firstMatch.tap()
        app.buttons["思考深度"].firstMatch.tap()
        XCTAssertTrue(app.buttons["沿用设备默认（极高）"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["极限"].firstMatch.exists)
        capture(app, "configured-reasoning-on-duo")
    }
    func testLargeConversationAndSwitchWhenConfigured() throws {
        let app = try launchConversationFixture()
        let large = app.descendants(matching: .any)["thread-large-fixture"].firstMatch
        let small = app.descendants(matching: .any)["thread-small-fixture"].firstMatch
        let unavailable = app.descendants(matching: .any)["thread-unavailable-fixture"].firstMatch
        let sidebar = app.descendants(matching: .any)["BackButton"].firstMatch
        XCTAssertTrue(large.waitForExistence(timeout: 20))
        large.tap()
        XCTAssertTrue(app.staticTexts["LARGE_CONVERSATION_BODY"].waitForExistence(timeout: 30))
        if !unavailable.exists { sidebar.tap() }
        XCTAssertTrue(unavailable.waitForExistence(timeout: 10))
        unavailable.tap()
        XCTAssertTrue(app.buttons["重新载入对话"].waitForExistence(timeout: 10))
        if !small.exists { sidebar.tap() }
        XCTAssertTrue(small.waitForExistence(timeout: 10))
        small.tap()
        XCTAssertTrue(app.staticTexts["SMALL_CONVERSATION_BODY"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["重新载入对话"].exists)
        if !large.exists { sidebar.tap() }
        XCTAssertTrue(large.waitForExistence(timeout: 10))
        large.tap()
        XCTAssertTrue(app.staticTexts["LARGE_CONVERSATION_BODY"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.staticTexts["设备返回了无法识别的数据，请更新两端后重试。"].exists)
        capture(app, "large-conversation-after-switch")
    }
    func testFirstRunAndNativeApprovalSheet() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let approval = app.buttons["thread-demo-approval"].firstMatch
        reveal(approval, in: app)
        XCTAssertTrue(approval.isHittable); approval.tap()
        let request = app.buttons["pendingRequest"]
        XCTAssertTrue(request.waitForExistence(timeout: 5)); request.tap()
        XCTAssertTrue(app.buttons["approveOnce"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["mkdir -p results/references"].exists)
        capture(app, "approval-sheet")
    }
    func testSettingsExposeObservedTransportWithoutClaimingDemoConnection() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        XCTAssertTrue(app.buttons["settingsButton"].waitForExistence(timeout: 10)); app.buttons["settingsButton"].tap()
        let title = app.staticTexts["transportDiagnosticsTitle"]
        for _ in 0..<3 {
            if title.isHittable { break }
            app.collectionViews.firstMatch.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(title.exists)
        if !app.staticTexts["transportPath"].exists { title.tap() }
        XCTAssertTrue(app.staticTexts["transportPath"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["transportPath"].label.contains("示例数据，未连接设备"))
        XCTAssertTrue(app.staticTexts["局域网直连"].exists)
        reveal(app.staticTexts["云端安全中转"], in: app)
        XCTAssertTrue(app.staticTexts["云端安全中转"].exists)
        capture(app, "connection-diagnostics")
    }
    func testDirectorySeparatesTemporaryChatsAndExposesFiles() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let research = app.buttons["thread-demo-research"].firstMatch
        reveal(research, in: app)
        XCTAssertTrue(research.waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(identifier: "thread-demo-research").count, 1)
        XCTAssertFalse(app.staticTexts["过时研究标题"].exists)
        for _ in 0..<3 { if app.staticTexts["临时旅行查询"].isHittable { break }; app.swipeUp() }
        XCTAssertTrue(app.staticTexts["临时对话 · Codex"].exists)
        XCTAssertTrue(app.staticTexts["临时旅行查询"].exists)
        XCTAssertTrue(app.staticTexts["临时资料查询"].exists)
        XCTAssertFalse(app.staticTexts["travel"].exists)
        capture(app, "temporary-conversations-group")
        for _ in 0..<3 { if research.isHittable { break }; app.swipeDown() }
        research.tap()
        let files = app.buttons["workspaceFiles"]
        XCTAssertTrue(files.waitForExistence(timeout: 5)); XCTAssertTrue(files.isHittable)
        capture(app, "visible-files-toolbar")
        files.tap()
        XCTAssertTrue(app.staticTexts["连接设备后可浏览项目文件。"].waitForExistence(timeout: 5))
        capture(app, "workspace-files-entry")
    }
    func testDraftSurvivesNativeOrientationChange() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let research = app.buttons["thread-demo-research"].firstMatch
        reveal(research, in: app)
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
    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        let list = app.collectionViews.firstMatch
        for _ in 0..<4 where !element.isHittable {
            if list.exists { list.swipeUp(velocity: .slow) }
            else { app.swipeUp(velocity: .slow) }
        }
    }
    private func capture(_ app: XCUIApplication, _ name: String) {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = name; screenshot.lifetime = .keepAlways; add(screenshot)
    }
    func testStructuredQuestionKeepsAnswersWithKeyboard() {
        let app = XCUIApplication(); app.launchArguments = ["--demo"]; app.launch()
        let conversation = app.buttons["thread-demo-review"].firstMatch
        reveal(conversation, in: app)
        XCTAssertTrue(conversation.waitForExistence(timeout: 10)); conversation.tap()
        let request = app.buttons["pendingRequest"]
        XCTAssertTrue(request.waitForExistence(timeout: 5)); request.tap()
        let finalOption = app.staticTexts["依次介绍队列、方法、结果与讨论。"]
        XCTAssertTrue(finalOption.waitForExistence(timeout: 5))
        let next = app.buttons["下一题"]
        let actionsVisible = expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: next)
        wait(for: [actionsVisible], timeout: 8)
        XCTAssertGreaterThan(finalOption.frame.minY, app.navigationBars.firstMatch.frame.maxY)
        XCTAssertLessThanOrEqual(finalOption.frame.maxY, next.frame.minY - 4, "The last option must be fully readable above the sheet actions without expanding the sheet")
        capture(app, "question-options-fully-visible")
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
        let confirmation = app.buttons["confirmComputer"]
        if confirmation.waitForExistence(timeout: 5) { confirmation.tap() }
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
    func testManagedRelayNativeKeychainAndResumeWhenConfigured() throws {
        let env = ProcessInfo.processInfo.environment
        guard let file = env["OPL_LINK_LIVE_PAIRING_FILE"], let thread = env["OPL_LINK_LIVE_THREAD"] else { throw XCTSkip("Requires a private managed Relay pairing file and task-owned thread") }
        let app = XCUIApplication()
        app.launchEnvironment["OPL_LINK_PAIRING_URL"] = try String(contentsOfFile: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        app.launchEnvironment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] = env["OPL_LINK_ALLOW_LOOPBACK_HTTP"] ?? "0"
        app.launch()
        let confirm = app.buttons["confirmComputer"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10)); capture(app, "managed-relay-host-identity"); confirm.tap()
        let row = app.descendants(matching: .any)["thread-\(thread)"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 25)); row.tap()
        let composer = app.textFields["messageComposer"], send = app.buttons["sendMessage"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10)); composer.tap(); composer.typeText("Native Relay draft.")
        let writable = expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: send)
        wait(for: [writable], timeout: 20); capture(app, "managed-relay-canonical-conversation")
        XCUIDevice.shared.press(.home); app.activate()
        XCTAssertTrue(composer.waitForExistence(timeout: 20))
        XCTAssertTrue((composer.value as? String ?? "").contains("Native Relay draft."))
        let restored = expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: send)
        wait(for: [restored], timeout: 20); capture(app, "managed-relay-foreground-resume")
        app.terminate(); app.launchEnvironment.removeValue(forKey: "OPL_LINK_PAIRING_URL"); app.launch()
        XCTAssertTrue(row.waitForExistence(timeout: 25), "Relaunch must load the saved Keychain identity and local bearer without consuming the QR again")
        row.tap(); XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertTrue((composer.value as? String ?? "").contains("Native Relay draft."))
        let persisted = expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: send)
        wait(for: [persisted], timeout: 20); capture(app, "managed-relay-keychain-relaunch")
    }
}
