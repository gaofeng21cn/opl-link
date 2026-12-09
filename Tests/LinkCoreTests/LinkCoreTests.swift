import XCTest
@testable import LinkCore

final class LinkCoreTests: XCTestCase {
    func testHostDisplayNameRefreshPreservesThePairedIdentity() throws {
        let endpoint = try Endpoint("https://example.test")
        let saved = Connection(id: "device", name: "Former Mac.localdomain", hostID: "verified-host",
                               endpoint: endpoint, token: "existing-token", expiresAt: "")
        XCTAssertEqual(saved.displayName, "Former Mac")
        let unrelated: JSONValue = .object(["host": .object(["id": .string("wrong-host"), "name": .string("Other Mac")])])
        XCTAssertEqual(saved.updatingHostName(from: unrelated), saved)
        let bootstrap: JSONValue = .object(["host": .object(["id": .string(saved.hostID), "name": .string("Current Mac")])])
        XCTAssertEqual(saved.updatingHostName(from: bootstrap),
                       Connection(id: saved.id, name: "Current Mac", hostID: saved.hostID,
                                  endpoint: saved.endpoint, token: saved.token, expiresAt: saved.expiresAt))
    }
    func testTransportFailuresExposeStableChineseDiagnosticsWithoutRelaxingTLS() {
        let tls = LinkError.normalizeTransportError(NSError(domain: NSURLErrorDomain, code: -1200))
        XCTAssertEqual(tls as? LinkError, .network(-1200))
        XCTAssertTrue(tls.localizedDescription.contains("TLS"))
        XCTAssertTrue(tls.localizedDescription.contains("-1200"))
        XCTAssertTrue(tls.localizedDescription.contains("VPN"))

        let timeout = LinkError.normalizeTransportError(NSError(domain: NSURLErrorDomain, code: URLError.timedOut.rawValue))
        XCTAssertEqual(timeout as? LinkError, .network(URLError.timedOut.rawValue))
        XCTAssertTrue(timeout.localizedDescription.contains("超时"))

        let wrapped = NSError(domain: "NSURLErrorDomain", code: -1001, userInfo: [NSUnderlyingErrorKey: NSError(domain: NSURLErrorDomain, code: -1201)])
        XCTAssertEqual(LinkError.normalizeTransportError(wrapped) as? LinkError, .network(-1201))
        XCTAssertThrowsError(try Endpoint("http://example.com")) { XCTAssertEqual($0 as? LinkError, .insecureEndpoint) }
    }

    func testPairingRequiresSecureOriginAndUniqueSecret() throws {
        XCTAssertThrowsError(try PairingLink("opllink://pair?endpoint=http%3A%2F%2Fexample.com&code=abcdefghijklmnopqrstuvwxyz"))
        XCTAssertThrowsError(try PairingLink("opllink://pair?endpoint=https%3A%2F%2Fa.test&code=abcdefghijklmnopqrstuvwxyz&code=anotherlongsecretvalue"))
        XCTAssertThrowsError(try Endpoint("https://user:password@example.com"))
        XCTAssertThrowsError(try Endpoint("https://example.com/?token=secret"))
        XCTAssertThrowsError(try Endpoint("https://example.com/%2e%2e/path"))
        XCTAssertThrowsError(try PairingLink("opllink://pair?endpoint=https%3A%2F%2Fexample.com%2Fworkspace%2F&code=abcdefghijklmnopqrstuvwxyz"))
        let pair = try PairingLink("opllink://pair?endpoint=http%3A%2F%2F127.0.0.1%3A3080&code=abcdefghijklmnopqrstuvwxyz", allowLoopbackHTTP: true)
        XCTAssertEqual(pair.endpoint.route("claim").absoluteString, "http://127.0.0.1:3080/api/link/claim")
        XCTAssertThrowsError(try Endpoint("http://192.168.1.8", allowLoopbackHTTP: true))
        XCTAssertEqual(try Endpoint("http://127.0.0.1:3080", allowLoopbackHTTP: true).route("events").absoluteString, "http://127.0.0.1:3080/api/link/events")
    }
    func testSSEFramesCommentsAndMultilineJSON() throws {
        var parser = SSEParser()
        XCTAssertNil(try parser.line(": heartbeat"))
        XCTAssertNil(try parser.line("data: {\"method\":\"turn/started\","))
        XCTAssertNil(try parser.line("data: \"params\":{\"threadId\":\"a\"}}"))
        XCTAssertEqual(try parser.line("")?["method"].string, "turn/started")
        XCTAssertNil(try parser.line(""))
    }
    func testSSEWireBytesPreserveBlankFramesAndUTF8() throws {
        let wire = "data: {\"method\":\"host/ready\",\"params\":{}}\n\n: heartbeat\r\n\r\ndata: {\"method\":\"item/agentMessage/delta\",\"params\":{\"delta\":\"结果\"}}\r\n\r\n"
        var parser = SSEByteParser(), events: [JSONValue] = []
        for byte in wire.utf8 { if let event = try parser.byte(byte) { events.append(event) } }
        XCTAssertEqual(events.map { $0["method"].string }, ["host/ready", "item/agentMessage/delta"])
        XCTAssertEqual(events.last?["params"]["delta"].string, "结果")
    }
    func testSSEIdLinesAndOwnerSequenceAreAdditive() throws {
        var parser = SSEByteParser()
        let wire = "id: 12\ndata: {\"seq\":12,\"method\":\"host/ready\",\"params\":{}}\n\n"
        var value: JSONValue?
        for byte in wire.utf8 { value = try parser.byte(byte) ?? value }
        let event = try OwnerEvent(try XCTUnwrap(value))
        XCTAssertEqual(event.seq, 12)
        XCTAssertEqual(event.method, "host/ready")
    }
    func testEventQueryKeepsLegacyPathAndAddsResumptionOptions() throws {
        let legacy = try LinkAPI.remoteOpenParameters(id: UUID().uuidString, path: "events", method: "GET", body: nil, headers: [:])
        XCTAssertEqual(legacy["path"].string, "/api/link/events")
        let resumed = try LinkAPI.remoteOpenParameters(id: UUID().uuidString, path: "events",
                                                        query: [URLQueryItem(name: "partial", value: "1"), URLQueryItem(name: "afterSeq", value: "8")],
                                                        method: "GET", body: nil, headers: [:])
        XCTAssertEqual(resumed["path"].string, "/api/link/events?partial=1&afterSeq=8")
    }
    func testDecodedEndpointIsRevalidatedBeforeRequest() async throws {
        let decoded = try JSONDecoder().decode(Endpoint.self, from: Data(#"{"url":"http://192.168.1.8/"}"#.utf8))
        let api = LinkAPI(endpoint: decoded)
        do { _ = try await api.bootstrap(); XCTFail("Decoded non-HTTPS endpoint must never reach the network") }
        catch { XCTAssertEqual(error as? LinkError, .insecureEndpoint) }
        #if !DEBUG
        let loopback = try JSONDecoder().decode(Endpoint.self, from: Data(#"{"url":"http://127.0.0.1:3080/"}"#.utf8))
        do { _ = try await LinkAPI(endpoint: loopback).bootstrap(); XCTFail("Release must reject persisted Debug loopback endpoints") }
        catch { XCTAssertEqual(error as? LinkError, .insecureEndpoint) }
        #endif
    }
    func testCanonicalHistoryAndDeltasShareIdentity() throws {
        let data = Data(#"{"id":"t","cwd":"/work/research","turns":[{"id":"u","status":"inProgress","items":[{"id":"m","type":"agentMessage","text":"研究"}]}]}"#.utf8)
        var projection = SessionProjection()
        try projection.replaceThread(JSONValue.decode(data))
        projection.isSynchronized = true
        projection.apply(try OwnerEvent(.object(["method": .string("item/agentMessage/delta"), "params": .object(["threadId": .string("t"), "turnId": .string("u"), "itemId": .string("m"), "delta": .string("结果")])])))
        XCTAssertEqual(projection.selected?.turns[0].items.count, 1)
        XCTAssertEqual(projection.selected?.turns[0].items[0].text, "研究")
        XCTAssertTrue(projection.needsThreadRefresh, "Uncursorred deltas invalidate canonical content rather than duplicating recovery text")
        projection.disconnected(); XCTAssertFalse(projection.canWrite)
        try projection.replaceThread(JSONValue.decode(data))
        XCTAssertEqual(projection.selected?.turns[0].items[0].text, "研究")
        XCTAssertFalse(projection.canWrite, "A cached snapshot alone cannot authorize sending")
    }
    func testStreamingDraftAndResetUpdateProjectionWithoutDeltaRefresh() throws {
        var projection = SessionProjection()
        try projection.replaceThread(JSONValue.decode(Data(#"{"id":"draft-thread","turns":[{"id":"turn","status":"inProgress","items":[]}]}"#.utf8)))
        projection.apply(try OwnerEvent(.object(["seq": .number(4), "method": .string("agent/draft"), "params": .object([
            "threadId": .string("draft-thread"), "turnId": .string("turn"), "itemId": .string("message"),
            "text": .string("实时"), "reasoning": .string("思考"), "whole": .bool(true)
        ])])))
        XCTAssertFalse(projection.needsActiveTurnRefresh)
        XCTAssertEqual(projection.lastEventSeq, 4)
        XCTAssertEqual(projection.selected?.turns[0].items.first(where: { $0.kind == .assistant })?.text, "实时")
        XCTAssertEqual(projection.selected?.turns[0].items.first(where: { $0.kind == .reasoning })?.text, "思考")
        projection.apply(try OwnerEvent(.object(["seq": .number(5), "method": .string("agent/draft"), "params": .object([
            "threadId": .string("draft-thread"), "turnId": .string("turn"), "clear": .bool(true), "text": .string(""), "reasoning": .string(""), "whole": .bool(true)
        ])])))
        XCTAssertFalse(projection.needsActiveTurnRefresh)
        XCTAssertTrue(projection.selected?.turns[0].items.isEmpty == true)
        projection.apply(try OwnerEvent(.object(["method": .string("host/ready"), "params": .object(["streamReset": .bool(true), "latestSeq": .number(99)])])))
        XCTAssertTrue(projection.needsDirectoryRefresh)
        XCTAssertTrue(projection.needsActiveTurnRefresh)
        XCTAssertEqual(projection.lastEventSeq, 99)
    }
    func testTurnFailureDecodesFromTurnAndFailureEvent() throws {
        let turn = ConversationTurn(.object(["id": .string("turn"), "status": .string("failed"), "failure": .object([
            "kind": .string("TIMEOUT"), "hint": .string("重试"), "detail": .string("owner"), "recoverable": .bool(true)
        ])]))
        XCTAssertEqual(turn.failure, TurnFailure(kind: "TIMEOUT", hint: "重试", detail: "owner", recoverable: true))
        var projection = SessionProjection()
        try projection.replaceThread(JSONValue.decode(Data(#"{"id":"failure-thread","turns":[{"id":"turn","status":"inProgress","items":[] }]}"#.utf8)))
        projection.apply(try OwnerEvent(.object(["method": .string("turn/stalled"), "params": .object([
            "threadId": .string("failure-thread"), "turnId": .string("turn"), "failure": .object(["kind": .string("STALL"), "hint": .string("等待")])
        ])])))
        XCTAssertEqual(projection.selected?.turns[0].failure?.kind, "STALL")
    }
    func testLateResponseCannotReplaceAnotherOwnerAndRecoveryDeltasDoNotDuplicate() throws {
        var projection = SessionProjection()
        let old = projection.epoch
        projection = SessionProjection()
        let value = try JSONValue.decode(Data(#"{"id":"late-thread","turns":[]}"#.utf8))
        XCTAssertFalse(try projection.replaceThread(value, epoch: old))
        XCTAssertNil(projection.selected)
        let current = projection.epoch
        XCTAssertTrue(try projection.replaceThread(value, epoch: current))
        let restored = try JSONValue.decode(Data(#"{"id":"late-thread","turns":[{"id":"turn","status":"inProgress","items":[{"id":"message","type":"agentMessage","text":"already included"}]}]}"#.utf8))
        try projection.replaceThread(restored, epoch: current)
        let duplicate = try OwnerEvent(.object(["method": .string("item/agentMessage/delta"), "params": .object(["threadId": .string("late-thread"), "turnId": .string("turn"), "itemId": .string("message"), "delta": .string("included")])]))
        projection.apply(duplicate)
        XCTAssertEqual(projection.selected?.turns[0].items[0].text, "already included")
        XCTAssertTrue(projection.needsThreadRefresh)
        try projection.replaceThread(restored, epoch: current)
        XCTAssertFalse(projection.needsThreadRefresh)
    }
    func testArtifactsOnlyReferenceCanonicalWorkspaceFiles() throws {
        let value = try JSONValue.decode(Data(#"{"id":"t","cwd":"/work/research","turns":[{"id":"u","status":"completed","items":[{"id":"m","type":"agentMessage","text":"[报告](report.pdf) [PPT](/work/research/talk.pptx) [外链](https://example.com/x.pdf) [越界](../secret)"},{"id":"c","type":"fileChange","changes":[{"path":"analysis.py"}]}]}]}"#.utf8))
        let artifacts = ArtifactReference.collect(try Conversation(value))
        XCTAssertEqual(artifacts.map(\.relativePath), ["report.pdf", "talk.pptx", "analysis.py"])
        XCTAssertEqual(artifacts.last?.kind, .changed)
        XCTAssertNil(WorkspaceEntry(.object(["name": .string("secret"), "relativePath": .string("../secret")])) )
    }
    func testApprovalOnlyOffersOneTimeKnownDecisions() {
        let permission = PendingRequest(.object(["id": .number(4), "method": .string("item/permissions/requestApproval"), "params": .object([:])]))
        XCTAssertFalse(permission.canApprove)
        let command = PendingRequest(.object(["id": .number(5), "method": .string("item/commandExecution/requestApproval"), "params": .object(["threadId": .string("t")])]))
        XCTAssertTrue(command.canApprove)
        XCTAssertEqual(command.decision(true)["response"]["result"]["decision"].string, "accept")
        XCTAssertEqual(command.decision(false)["id"], .number(5))
        XCTAssertEqual(command.answers(["q": ["yes"]])["response"]["result"]["answers"]["q"]["answers"].array, [.string("yes")])
    }
    func testWorkspaceIdentitySurvivesIdenticalDisplayNames() {
        let first = WorkspaceGroup(workspace: "/research/a/report", conversations: [])
        let second = WorkspaceGroup(workspace: "/projects/b/report", conversations: [])
        XCTAssertEqual(first.title, second.title)
        XCTAssertNotEqual(first.id, second.id)
    }
    func testDirectoryKeepsFreshestCanonicalIdentityWithoutMergingEqualTitles() throws {
        let value = try JSONValue.decode(Data(#"{"data":[{"id":"same","name":"Current title","updatedAt":300},{"id":"another","name":"Current title","updatedAt":250},{"id":"same","name":"Old title","updatedAt":100},{"id":"another","name":"Older title","updatedAt":200}]}"#.utf8))
        let directory = Conversation.directory(value)
        XCTAssertEqual(directory.map(\.id), ["same", "another"])
        XCTAssertEqual(directory.map(\.title), ["Current title", "Current title"])
        XCTAssertEqual(directory[0].updatedAt, Date(timeIntervalSince1970: 300))
    }
    func testTemporaryDirectoriesStayTogetherAndCanonicalProjectWins() throws {
        let value = try JSONValue.decode(Data(#"{"data":[{"id":"mac","cwd":"/Users/test/Documents/Codex/2026-11-16/first"},{"id":"windows","cwd":"C:\\Users\\test\\Documents\\Codex\\second"},{"id":"wsl","cwd":"/mnt/c/Users/test/Documents/Codex/third"},{"id":"explicit","cwd":"/ordinary/location","isTemporaryWorkspace":true},{"id":"app","cwd":"/Users/test/.opl-app-data/conversations/date/codex-temp-abcd"},{"id":"none","cwd":""},{"id":"project","cwd":"/Users/test/Documents/Codex/project","canonicalProjectId":"project-123","projectLabel":"Real project","isTemporaryWorkspace":true},{"id":"regular","cwd":"/work/research"}]}"#.utf8))
        let groups = WorkspaceGroup.grouped(Conversation.directory(value))
        XCTAssertEqual(groups.count, 3)
        let recent = try XCTUnwrap(groups.first { $0.isProjectless })
        XCTAssertEqual(recent.title, "临时对话 · Codex")
        XCTAssertEqual(Set(recent.conversations.map(\.id)), Set(["mac", "windows", "wsl", "explicit", "app", "none"]))
        let project = try XCTUnwrap(groups.first { $0.id == "project:project-123" })
        XCTAssertEqual(project.title, "Real project")
        XCTAssertEqual(groups.last?.id, "projectless:codex")
    }
    func testTemporaryConversationsStaySeparatedByCanonicalHarness() throws {
        let value = try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"codex-temp","cwd":"/Users/test/Documents/Codex/one","harnessId":"codex","harnessKind":"codex"},
          {"id":"dsh-temp","cwd":"/Users/test/Documents/Codex/two","harnessId":"dsh","harnessKind":"dsh","harnessName":"DSH"},
          {"id":"claude-temp","cwd":"","harnessId":"claude","harnessKind":"claude","harnessName":"Claude Code"},
          {"id":"cursor-temp","cwd":"","harnessId":"cursor","harnessKind":"acp","harnessName":"Cursor"},
          {"id":"gemini-temp","cwd":"","harnessId":"gemini","harnessKind":"acp","harnessName":"Gemini CLI"},
          {"id":"agy-desk-temp","cwd":"","harnessId":"antigravity-desktop","harnessKind":"antigravity","harnessName":"Antigravity 桌面"},
          {"id":"agy-cli-temp","cwd":"","harnessId":"antigravity-cli","harnessKind":"antigravity","harnessName":"Antigravity CLI"}
        ]}
        """#.utf8))
        let groups = WorkspaceGroup.grouped(Conversation.directory(value))
        XCTAssertEqual(groups.map(\.id), [
            "projectless:antigravity",
            "projectless:claude",
            "projectless:codex",
            "projectless:cursor",
            "projectless:dsh",
            "projectless:gemini"
        ])
        XCTAssertEqual(groups.map(\.title), [
            "临时对话 · Antigravity",
            "临时对话 · Claude Code",
            "临时对话 · Codex",
            "临时对话 · Cursor",
            "临时对话 · 协作工作台",
            "临时对话 · Gemini CLI"
        ])
        XCTAssertEqual(groups[0].conversations.count, 2)
    }
    func testAgyCliAndDesktopConversationsShareProjectGroupAboveTemporary() throws {
        let value = try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"desk-proj","cwd":"/work/app","updatedAt":10,"harnessId":"antigravity-desktop","harnessKind":"antigravity"},
          {"id":"cli-proj","cwd":"/work/app","updatedAt":90,"harnessId":"antigravity-cli","harnessKind":"antigravity"},
          {"id":"temp","cwd":"","updatedAt":100,"harnessId":"antigravity-desktop","harnessKind":"antigravity"}
        ]}
        """#.utf8))
        let groups = WorkspaceGroup.grouped(Conversation.directory(value))
        XCTAssertEqual(groups.map(\.id), ["workspace:/work/app", "projectless:antigravity"])
        XCTAssertEqual(groups.map(\.title), ["app", "临时对话 · Antigravity"])
        XCTAssertEqual(groups[0].conversations.map(\.id), ["cli-proj", "desk-proj"])
    }
    func testProjectlessAgyLabelUsesHarnessIDWhenKindIsMissing() throws {
        let value = try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"agy-cli-temp","cwd":"","harnessId":"antigravity-cli","harnessName":"Antigravity CLI"},
          {"id":"agy-desktop-temp","cwd":"","harnessId":"antigravity-desktop","harnessName":"Antigravity Desktop"}
        ]}
        """#.utf8))
        let groups = WorkspaceGroup.grouped(Conversation.directory(value))
        XCTAssertEqual(groups.map(\.id), ["projectless:antigravity"])
        XCTAssertEqual(groups.map(\.title), ["临时对话 · Antigravity"])
        XCTAssertEqual(groups.first?.conversations.count, 2)
    }
    func testApprovalDecisionsRespectOwnerAvailability() {
        func request(_ decisions: [String]) -> PendingRequest {
            PendingRequest(.object(["id": .string("request"), "method": .string("item/commandExecution/requestApproval"), "params": .object(["availableDecisions": .array(decisions.map(JSONValue.string))])]))
        }
        XCTAssertFalse(request([]).canApprove)
        XCTAssertTrue(request(["accept"]).canAccept)
        XCTAssertFalse(request(["accept"]).canDecline)
        XCTAssertFalse(request(["decline"]).canAccept)
        XCTAssertTrue(request(["decline"]).canDecline)
        XCTAssertFalse(request(["acceptForSession", "acceptWithExecpolicyAmendment"]).canApprove)
    }
    func testPendingRequestCannotCrossOwnerEpochEvenWhenWireIDCollides() throws {
        let value = try JSONValue.decode(Data(#"[{"id":4,"method":"item/commandExecution/requestApproval","params":{"threadId":"thread"}}]"#.utf8))
        var old = SessionProjection(); old.replaceRequests(value)
        let stale = try XCTUnwrap(old.requests.first)
        var current = SessionProjection(); current.replaceRequests(value)
        XCTAssertTrue(old.owns(stale))
        XCTAssertFalse(current.owns(stale))
        let live = try XCTUnwrap(current.requests.first)
        current.requests = []
        XCTAssertFalse(current.owns(live))
    }
    func testFileApprovalDiffBelongsToExactThreadTurnAndItem() throws {
        let conversation = try Conversation(JSONValue.decode(Data(#"{"id":"thread","turns":[{"id":"older","items":[{"id":"same-item","type":"fileChange","changes":[{"path":"old.swift","diff":"old"}]}]},{"id":"current","items":[{"id":"same-item","type":"fileChange","changes":[{"path":"current.swift","diff":"+safe"}]}]}]}"#.utf8)))
        func request(thread: String = "thread", turn: String = "current", item: String = "same-item") -> PendingRequest {
            PendingRequest(.object(["id": .number(7), "method": .string("item/fileChange/requestApproval"), "params": .object(["threadId": .string(thread), "turnId": .string(turn), "itemId": .string(item)])]))
        }
        XCTAssertEqual(request().scopedChanges(in: conversation).first?.diff, "+safe")
        XCTAssertTrue(request(thread: "another").scopedChanges(in: conversation).isEmpty)
        XCTAssertTrue(request(turn: "missing").scopedChanges(in: conversation).isEmpty)
        XCTAssertTrue(request(item: "missing").scopedChanges(in: conversation).isEmpty)
    }
    func testAttachmentBoundAndBasename() throws {
        XCTAssertThrowsError(try Attachment(name: "too-big", mimeType: "image/png", data: Data(count: 10 * 1024 * 1024 + 1)))
        let file = try Attachment(name: "/tmp/photo.png", mimeType: "image/png", data: Data([1,2]))
        XCTAssertEqual(file.name, "photo.png")
    }
    func testSanitizeDisplayTextAndAgyScratchPatterns() throws {
        let noisy = """
        <USER_REQUEST>
        Browser time zone for this request: Asia/Shanghai.
        <system-reminder>
        If the user names a skill:
        <available_skills>
        - demo
        </available_skills>
        </system-reminder>
        当前用户请求：
        理解这个目录的现状、进度
        </USER_REQUEST>
        """
        XCTAssertEqual(Conversation.sanitizeDisplayText(noisy), "理解这个目录的现状、进度")

        let data = Data(#"""
        {"data":[
          {"id":"desk","name":"<USER_REQUEST>\n<system-reminder>x</system-reminder>\n桌面任务\n</USER_REQUEST>","cwd":"/tmp/antigravity-chain-smoke-1","harnessId":"antigravity-desktop","harnessKind":"antigravity"},
          {"id":"cli","name":"user: [model changed: gemini]\n修复回归","cwd":"/Users/me/agy-route-check-9","harnessId":"antigravity-cli","harnessKind":"antigravity"}
        ]}
        """#.utf8)
        let threads = Conversation.directory(try JSONValue.decode(data))
        XCTAssertEqual(threads.map(\.title), ["桌面任务", "修复回归"])
        XCTAssertEqual(threads[0].sourceBadge(harnessFilter: "antigravity"), "桌面")
        XCTAssertEqual(threads[0].sourceBadge(harnessFilter: nil), "Antigravity")
        XCTAssertEqual(threads[1].sourceBadge(harnessFilter: "antigravity"), "CLI")
        XCTAssertEqual(threads[1].sourceBadge(harnessFilter: nil), "Antigravity CLI")
        XCTAssertEqual(threads[0].harnessExecutionName, "Antigravity 桌面版")
        XCTAssertEqual(threads[1].harnessExecutionName, "Antigravity CLI")
        let groups = WorkspaceGroup.grouped(threads)
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(Set(groups[0].conversations.map(\.title)), Set(["桌面任务", "修复回归"]))
        XCTAssertTrue(groups[0].isProjectless)
    }

    func testCompositeDeduplicationPreservesCrossHarnessIDsAndSegmentedTitles() throws {
        let payload = try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"shared-id","title":"Codex 原始标题","cwd":"/work/a","updatedAt":100,"harnessId":"codex","harnessKind":"codex"},
          {"id":"shared-id","title":"","cwd":"","updatedAt":250,"harnessId":"codex","harnessKind":"codex"},
          {"id":"shared-id","title":"Claude 独立会话","cwd":"/work/b","updatedAt":200,"harnessId":"claude","harnessKind":"claude"}
        ]}
        """#.utf8))
        let rows = Conversation.directory(payload)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].harnessID, "codex")
        XCTAssertEqual(rows[0].title, "Codex 原始标题")
        XCTAssertEqual(rows[0].workspace, "/work/a")
        XCTAssertEqual(rows[0].updatedAt, Date(timeIntervalSince1970: 250))
        XCTAssertEqual(rows[1].harnessID, "claude")
        XCTAssertEqual(rows[1].title, "Claude 独立会话")
    }

    func testConversationOrderStateFreezesConcurrentRunningAndMarksBackgroundUnread() throws {
        var order = ConversationOrderState()
        let initial = Conversation.directory(try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"a","title":"任务 A","cwd":"/work/proj-a","updatedAt":200,"status":"active","harnessId":"codex"},
          {"id":"b","title":"任务 B","cwd":"/work/proj-b","updatedAt":100,"status":"active","harnessId":"claude"}
        ]}
        """#.utf8)))
        order.reconcile(initial)
        let firstGroups = WorkspaceGroup.grouped(initial, orderState: order)
        XCTAssertEqual(firstGroups.map(\.id), ["workspace:/work/proj-a", "workspace:/work/proj-b"])
        XCTAssertEqual(firstGroups[0].activeCount, 1)

        // Task B updates more recently while both are running: order must NOT jump!
        let streaming = Conversation.directory(try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"a","title":"任务 A","cwd":"/work/proj-a","updatedAt":210,"status":"active","harnessId":"codex"},
          {"id":"b","title":"任务 B","cwd":"/work/proj-b","updatedAt":500,"status":"active","harnessId":"claude"}
        ]}
        """#.utf8)))
        order.reconcile(streaming)
        let secondGroups = WorkspaceGroup.grouped(streaming, orderState: order)
        XCTAssertEqual(secondGroups.map(\.id), ["workspace:/work/proj-a", "workspace:/work/proj-b"])

        // Task B finishes in the background while user is reading Task A: stays in place + marks unreadCompleted!
        let completed = Conversation.directory(try JSONValue.decode(Data(#"""
        {"data":[
          {"id":"a","title":"任务 A","cwd":"/work/proj-a","updatedAt":220,"status":"active","harnessId":"codex"},
          {"id":"b","title":"任务 B","cwd":"/work/proj-b","updatedAt":600,"status":"idle","harnessId":"claude"}
        ]}
        """#.utf8)))
        let selectedKey = completed[0].compositeKey
        order.reconcile(completed, selectedKey: selectedKey)
        // Reconcile a second time with same timestamps to prove idempotence across 350ms polls!
        order.reconcile(completed, selectedKey: selectedKey)
        let thirdGroups = WorkspaceGroup.grouped(completed, orderState: order)
        XCTAssertEqual(thirdGroups.map(\.id), ["workspace:/work/proj-a", "workspace:/work/proj-b"])
        XCTAssertTrue(order.isUnreadCompleted(completed[1]))
        XCTAssertFalse(order.isUnreadCompleted(completed[0]))

        // Opening Task B clears unreadCompleted; explicit user send promotes Task B above Task A.
        order.markRead(completed[1].compositeKey)
        XCTAssertFalse(order.isUnreadCompleted(completed[1]))
        order.promote(completed[1].compositeKey, at: Date(timeIntervalSince1970: 900), active: true)
        let promotedGroups = WorkspaceGroup.grouped(completed, orderState: order)
        XCTAssertEqual(promotedGroups.map(\.id), ["workspace:/work/proj-b", "workspace:/work/proj-a"])
    }

    func testCanonicalAgentFullNamesAndMinuteGranularityTimeLabel() {
        let cases: [(String, String, String)] = [
            ("codex", "codex", "Codex"),
            ("claude", "claude", "Claude Code"),
            ("antigravity-cli", "antigravity", "Antigravity"),
            ("dsh", "dsh", "协作工作台"),
            ("opencode", "acp", "OpenCode"),
            ("cursor", "acp", "Cursor"),
            ("copilot", "acp", "Copilot CLI"),
            ("kimi", "acp", "Kimi"),
            ("qwen", "acp", "Qwen Code"),
            ("gemini", "acp", "Gemini CLI")
        ]
        for (id, kind, expected) in cases {
            XCTAssertEqual(HarnessInfo.canonicalDisplayName(id: id, kind: kind), expected)
        }
        XCTAssertEqual(HarnessInfo.canonicalExecutionName(id: "antigravity-cli", kind: "antigravity"), "Antigravity CLI")
        XCTAssertEqual(HarnessInfo.canonicalExecutionName(id: "antigravity-desktop", kind: "antigravity"), "Antigravity 桌面版")
        let agyCLI = HarnessInfo(id: "antigravity-cli", kind: "antigravity", name: "Antigravity CLI", mode: "readwrite", online: true, capabilities: ["startTurn"])
        XCTAssertEqual(agyCLI.modelBehaviorDescription, "沿用当前设备的 Antigravity 默认模型")
        XCTAssertEqual(
            HarnessInfo.formatHostDirectoryError(LinkError.server(502, "relay_request_failed", "relay_request_failed")),
            "云端目录同步暂时失败，正在自动重试"
        )
        XCTAssertEqual(
            HarnessInfo.formatHostDirectoryError(LinkError.server(503, "upstream_unavailable", "upstream_unavailable")),
            "云端连接服务暂时不可达，正在自动重试"
        )
        let mac = HostPlatformInfo.resolve(platform: "darwin", fallbackName: "Studio Mac")
        XCTAssertEqual(mac.kind, .darwin)
        XCTAssertEqual(mac.label, "Mac")
        XCTAssertEqual(mac.symbolName, "laptopcomputer")
        XCTAssertEqual(HostPlatformInfo.resolve(platform: "android", fallbackName: "Pad").label, "Android 平板")
        XCTAssertEqual(HostPlatformInfo.resolve(platform: "cloud", fallbackName: "Workspace").label, "云端工作空间")
        XCTAssertEqual(HostPlatformInfo.resolve(platform: "container", fallbackName: "Container").kind, .cloud)
        XCTAssertEqual(HostPlatformInfo.resolve(platform: nil, fallbackName: "Box").label, "设备")
        let gitSummary = WorkspaceGitSummary(.object([
            "branch": .string("main"),
            "summary": .string("2 files changed"),
            "diff": .string("+added line"),
            "files": .array([.object(["path": .string("README.md"), "status": .string("M")])])
        ]))
        XCTAssertTrue(gitSummary.available)
        XCTAssertEqual(gitSummary.branch, "main")
        XCTAssertEqual(gitSummary.files.first?.path, "README.md")
        let now = Date(timeIntervalSince1970: 10_000)
        XCTAssertEqual(Conversation.relativeTimeLabel(for: Date(timeIntervalSince1970: 9_955), now: now), "刚刚")
        XCTAssertEqual(Conversation.relativeTimeLabel(for: Date(timeIntervalSince1970: 9_700), now: now), "5 分钟前")
        XCTAssertEqual(Conversation.relativeTimeLabel(for: Date(timeIntervalSince1970: 2_800), now: now), "2 小时前")
    }
}
