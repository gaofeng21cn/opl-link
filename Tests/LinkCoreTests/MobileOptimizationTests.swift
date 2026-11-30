import XCTest
import zlib
@testable import LinkCore

final class MobileOptimizationTests: XCTestCase {
    private func gzip(_ data: Data) throws -> Data {
        var stream = z_stream()
        guard deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 16 + MAX_WBITS, 8, Z_DEFAULT_STRATEGY,
                            ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { throw LinkError.invalidResponse }
        defer { deflateEnd(&stream) }
        var buffer = [UInt8](repeating: 0, count: Int(deflateBound(&stream, uLong(data.count))))
        let status = data.withUnsafeBytes { input in
            buffer.withUnsafeMutableBufferPointer { output in
                stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress)
                stream.avail_in = uInt(input.count)
                stream.next_out = output.baseAddress
                stream.avail_out = uInt(output.count)
                return deflate(&stream, Z_FINISH)
            }
        }
        guard status == Z_STREAM_END else { throw LinkError.invalidResponse }
        return Data(buffer.prefix(Int(stream.total_out)))
    }

    private func invalidResponse<T>(_ operation: @autoclosure () throws -> T, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try operation(), file: file, line: line) {
            XCTAssertEqual($0 as? LinkError, .invalidResponse, file: file, line: line)
        }
    }

    func testGzipRoundTripAndExactOutputLimit() throws {
        let payload = Data(String(repeating: "OPL Link 猫\n", count: 13_000).utf8)
        let compressed = try gzip(payload)
        XCTAssertEqual(try Gzip.decompress(compressed, maximum: payload.count), payload)
        XCTAssertEqual(try Gzip.decompress(gzip(Data()), maximum: 0), Data())
        invalidResponse(try Gzip.decompress(compressed, maximum: payload.count - 1))
        invalidResponse(try Gzip.decompress(compressed, maximum: 32 * 1024))
    }

    func testGzipRejectsEmptyTruncatedCorruptAndTrailingData() throws {
        let compressed = try gzip(Data("example".utf8))
        var badCRC = compressed
        badCRC[badCRC.count - 8] ^= 1
        for malformed in [Data(), Data("invalid".utf8), Data(compressed.dropLast()), badCRC, compressed + Data([0]), compressed + compressed] {
            invalidResponse(try Gzip.decompress(malformed, maximum: 1_024))
        }
    }

    func testJSONResponseCompressionForRelayAndURLSession() throws {
        let payload = Data(#"{"schema":"opl_link_studio_wire.v2"}"#.utf8)
        let compressed = try gzip(payload)
        let expected = try JSONValue.decode(payload)
        for viaRelay in [true, false] {
            XCTAssertEqual(try LinkAPI.decodeJSONResponse(status: 200, contentEncoding: "GZip", data: compressed, maximum: 1_024, viaRelay: viaRelay), expected)
            XCTAssertEqual(try LinkAPI.decodeJSONResponse(status: 200, contentEncoding: nil, data: payload, maximum: 1_024, viaRelay: viaRelay), expected)
        }
        XCTAssertEqual(try LinkAPI.decodeJSONResponse(status: 200, contentEncoding: "gzip", data: payload, maximum: payload.count, viaRelay: false), expected)
        invalidResponse(try LinkAPI.decodeJSONResponse(status: 200, contentEncoding: "gzip", data: payload, maximum: 1_024, viaRelay: true))
        invalidResponse(try LinkAPI.decodeJSONResponse(status: 200, contentEncoding: "gzip", data: compressed, maximum: payload.count - 1, viaRelay: true))
        let errorBody = try gzip(Data(#"{"error":{"code":"thread_not_found","message":"Missing"}}"#.utf8))
        XCTAssertThrowsError(try LinkAPI.decodeJSONResponse(status: 404, contentEncoding: "gzip", data: errorBody, maximum: 1_024, viaRelay: true)) {
            XCTAssertEqual($0 as? LinkError, .server(404, "thread_not_found", "Missing"))
        }
    }

    func testLoopbackSerializesJSONEncodingHeaderInLowercase() throws {
        let encoded = try LinkAPI.remoteOpenParameters(id: UUID().uuidString, path: "bootstrap", method: "GET", body: nil, headers: ["Accept-Encoding": "gzip"])
        XCTAssertTrue(encoded["headers"].array.contains(.array([.string("accept-encoding"), .string("gzip")])))
        for path in ["events", "download"] {
            let request = try LinkAPI.remoteOpenParameters(id: UUID().uuidString, path: path, method: "GET", body: nil, headers: [:])
            XCTAssertFalse(request["headers"].array.contains { $0.array.first?.string == "accept-encoding" })
        }
    }

    func testLegacyLoopbackRetriesOnlyAfterExplicitHeaderRejection() async throws {
        let headers = ["Accept-Encoding": "gzip", "Authorization": "Bearer test"]
        var attempts: [[String: String]] = []
        let (head, legacyHost) = try await LinkAPI.openLoopback(headers: headers) { sent in
            attempts.append(sent)
            if sent["Accept-Encoding"] != nil { throw RelayTransport.loopbackHeaderRejection }
            return .object(["status": .number(200)])
        }
        XCTAssertEqual(attempts, [headers, ["Authorization": "Bearer test"]])
        XCTAssertEqual(head["status"], .number(200))
        XCTAssertTrue(legacyHost)

        for error in [LinkError.disconnected, .server(503, "INVALID_MESSAGE", "The RPC parameters are invalid.")] {
            attempts.removeAll()
            do {
                _ = try await LinkAPI.openLoopback(headers: headers) { sent in
                    attempts.append(sent)
                    throw error
                }
                XCTFail("Expected the original failure")
            } catch let failure as LinkError {
                XCTAssertEqual(failure, error)
            }
            XCTAssertEqual(attempts, [headers])
        }
    }

    private func json(_ source: String) throws -> JSONValue {
        try JSONValue.decode(Data(source.utf8))
    }

    func testConversationParsesSlimThreadAndRoundTripsCache() throws {
        let thread = try Conversation(json(#"""
        {"id":"t","cwd":"/workspace","revision":"r1","totalTurns":4,"hasOlderTurns":true,"oldestTurnId":"tail",
         "artifactsSummary":[{"relativePath":"report.pdf","kind":"changed"}],"harnessId":"antigravity-cli",
         "harnessKind":"antigravity","harnessName":"Antigravity CLI","readOnly":true,"turns":[
           {"id":"tail","status":"completed","items":[
             {"id":"m","type":"agentMessage","text":"partial","truncated":true,"fullBytes":4096},
             {"id":"c","type":"fileChange","changes":[{"path":"report.pdf","diff":"diff content","kind":"update"}]}
           ]}
         ]}
        """#))
        XCTAssertEqual(thread.revision, "r1")
        XCTAssertEqual(thread.totalTurns, 4)
        XCTAssertTrue(thread.hasOlderTurns)
        XCTAssertEqual(thread.oldestTurnId, "tail")
        XCTAssertEqual(thread.artifactsSummary, [ArtifactReference(relativePath: "report.pdf", kind: .changed)])
        XCTAssertEqual(thread.harnessID, "antigravity-cli")
        XCTAssertEqual(thread.harnessKind, "antigravity")
        XCTAssertEqual(thread.harnessName, "Antigravity CLI")
        XCTAssertTrue(thread.readOnly)
        XCTAssertEqual(thread.turns[0].items[0].fullBytes, 4096)
        XCTAssertTrue(thread.turns[0].items[0].truncated)
        XCTAssertEqual(thread.turns[0].items[1].changes[0].diff, "diff content")
        XCTAssertEqual(try JSONDecoder().decode(Conversation.self, from: JSONEncoder().encode(thread)), thread)
        let alias = try Conversation(json(#"{"id":"t","harnessID":"dsh","totalTurns":1e30}"#))
        XCTAssertEqual(alias.harnessID, "dsh")
        XCTAssertNil(alias.totalTurns)
        XCTAssertNil(TimelineItem(.object(["fullBytes": .number(1e30)])).fullBytes)
    }

    func testLegacyCacheDefaultsForMissingAdditiveFields() throws {
        let oldSnapshot = Data(#"""
        {"id":"t","title":"Old","preview":"","workspace":"","isTemporaryWorkspace":false,"updatedAt":0,
         "archived":false,"state":"idle","turns":[{"id":"turn","status":"completed","items":[
           {"id":"m","kind":"assistant","text":"cached","title":"","status":"","changedPaths":[],"changes":[]}
         ]}]}
        """#.utf8)
        let thread = try JSONDecoder().decode(Conversation.self, from: oldSnapshot)
        XCTAssertNil(thread.revision)
        XCTAssertNil(thread.artifactsSummary)
        XCTAssertNil(thread.harnessID)
        XCTAssertFalse(thread.readOnly)
        XCTAssertFalse(thread.hasOlderTurns)
        XCTAssertFalse(thread.turns[0].items[0].truncated)
        XCTAssertNil(thread.turns[0].items[0].fullBytes)
    }

    func testArtifactSummaryMergesHiddenHistoryAndPrefersChangedPaths() throws {
        let thread = try Conversation(json(#"""
        {"id":"t","cwd":"/workspace","artifactsSummary":[
          {"relativePath":"hidden.pdf","kind":"changed"},{"relativePath":"./later.md","kind":"referenced"},
          {"relativePath":"../private.txt","kind":"changed"},{"relativePath":"/outside.csv","kind":"referenced"},
          {"relativePath":"hidden.pdf","kind":"referenced"}],
         "turns":[{"id":"tail","items":[
           {"id":"m","type":"agentMessage","text":"[old](hidden.pdf) [new](/workspace/visible.pdf) [dup](later.md)"},
           {"id":"f","type":"fileChange","changes":[{"path":"later.md"},{"path":"new.txt"},{"path":"./new.txt"}]}
         ]}]}
        """#))
        let artifacts = ArtifactReference.collect(thread)
        XCTAssertEqual(artifacts.map(\.relativePath), ["hidden.pdf", "later.md", "visible.pdf", "new.txt"])
        XCTAssertEqual(artifacts.map(\.kind), [.changed, .changed, .referenced, .changed])
    }

    func testConversationMergesWindowsAndPrependsUniqueOlderTurns() throws {
        var thread = try Conversation(json(#"{"id":"t","revision":"r1","hasOlderTurns":true,"oldestTurnId":"c","totalTurns":4,"turns":[{"id":"c","status":"inProgress"}]}"#))
        let page = try Conversation(json(#"{"id":"t","revision":"r2","hasOlderTurns":true,"oldestTurnId":"b","totalTurns":4,"turns":[{"id":"b"},{"id":"c","status":"completed"},{"id":"b"}]}"#))
        thread.prependOlderTurns(from: page)
        XCTAssertEqual(thread.turns.map(\.id), ["b", "c"])
        XCTAssertEqual(thread.turns.last?.status, "inProgress")
        XCTAssertEqual(thread.revision, "r2")
        let fresh = try Conversation(json(#"""
        {"id":"t","title":"Renamed","summary":"Latest preview","cwd":"/project","archived":true,"canonicalProjectId":"p",
         "projectLabel":"Project","isTemporaryWorkspace":true,"updatedAt":100,"harnessId":"dsh","harnessName":"DSH",
         "harnessKind":"dsh","readOnly":true,"revision":"r3","totalTurns":4,"hasOlderTurns":true,"oldestTurnId":"c",
         "artifactsSummary":[],"status":"active","turns":[{"id":"c","status":"completed"},{"id":"d","status":"inProgress"}]}
        """#))
        thread.mergeWindow(fresh)
        XCTAssertEqual(thread.turns.map(\.id), ["b", "c", "d"])
        XCTAssertEqual(thread.turns[1].status, "completed")
        XCTAssertTrue(thread.hasOlderTurns)
        XCTAssertEqual(thread.oldestTurnId, "b")
        var metadata = fresh
        metadata.turns = thread.turns
        metadata.oldestTurnId = "b"
        XCTAssertEqual(thread, metadata)

        let firstPage = try Conversation(json(#"{"id":"t","turns":[{"id":"a","status":"completed"}]}"#))
        thread.prependOlderTurns(from: firstPage)
        thread.mergeWindow(fresh)
        XCTAssertEqual(thread.turns.map(\.id), ["a", "b", "c", "d"])
        XCTAssertFalse(thread.hasOlderTurns)
        XCTAssertEqual(thread.oldestTurnId, "a")
        XCTAssertEqual(thread.totalTurns, 4)

        var directoryRow = try Conversation(json(#"{"id":"t"}"#))
        directoryRow.mergeWindow(fresh)
        XCTAssertTrue(directoryRow.hasOlderTurns)
        XCTAssertEqual(directoryRow.oldestTurnId, "c")
    }

    func testExpandedItemReplacesOnlyTheMatchingTurn() throws {
        var thread = try Conversation(json(#"{"id":"t","turns":[{"id":"a","items":[{"id":"m","type":"agentMessage","text":"A"}]},{"id":"b","items":[{"id":"m","type":"agentMessage","text":"B","truncated":true}]}]}"#))
        let full = TimelineItem(id: "m", kind: .assistant, text: "Full")
        XCTAssertFalse(thread.replaceItem(full, turnID: "unknown"))
        XCTAssertTrue(thread.replaceItem(full, turnID: "b"))
        XCTAssertEqual(thread.turns[0].items[0].text, "A")
        XCTAssertEqual(thread.turns[1].items[0], full)
        XCTAssertTrue(thread.replaceItem(full, turnID: nil))
        XCTAssertEqual(thread.turns[0].items[0], full)
    }

    private func event(_ method: String, threadID: String? = nil) throws -> OwnerEvent {
        try OwnerEvent(.object(["method": .string(method), "params": .object(threadID.map { ["threadId": .string($0)] } ?? [:])]))
    }

    func testProjectionSeparatesRefreshFlagsAndRevalidatesWithoutDroppingCache() throws {
        var projection = SessionProjection()
        projection.apply(try event("item/agentMessage/delta", threadID: "t"))
        XCTAssertFalse(projection.needsThreadRefresh)
        try projection.replaceThread(json(#"{"id":"t","revision":"r1","turns":[{"id":"tail","items":[{"id":"m","type":"agentMessage","text":"cached"}]}]}"#))
        projection.apply(try event("item/reasoning/textDelta", threadID: "other"))
        XCTAssertFalse(projection.needsThreadRefresh)
        projection.apply(try event("item/agentMessage/delta", threadID: "t"))
        XCTAssertTrue(projection.needsActiveTurnRefresh)
        XCTAssertFalse(projection.needsDirectoryRefresh)
        projection.apply(try event("thread/archived", threadID: "other"))
        XCTAssertTrue(projection.needsDirectoryRefresh)

        let unchanged = try json(#"{"thread":{"id":"t","unchanged":true,"revision":"r2"}}"#)
        XCTAssertFalse(try projection.mergeThreadWindow(unchanged, epoch: UUID()))
        XCTAssertTrue(try projection.mergeThreadWindow(unchanged, epoch: projection.epoch))
        XCTAssertEqual(projection.selected?.revision, "r2")
        XCTAssertEqual(projection.selected?.turns.first?.items.first?.text, "cached")
        XCTAssertFalse(projection.needsActiveTurnRefresh)
        XCTAssertTrue(projection.needsThreadRefresh)
        XCTAssertTrue(projection.replaceDirectory(.array([])))
        XCTAssertFalse(projection.needsThreadRefresh)
    }

    func testProjectionKeepsOlderTurnsAndRejectsStalePageAndItem() throws {
        var projection = SessionProjection()
        projection.replaceDirectory(try json(#"[{"id":"t","title":"Old"}]"#))
        try projection.replaceThread(json(#"{"id":"t","hasOlderTurns":true,"oldestTurnId":"b","totalTurns":2,"turns":[{"id":"b"}]}"#))
        let page = try json(#"{"thread":{"id":"t","hasOlderTurns":false,"turns":[{"id":"a"}]}}"#)
        XCTAssertFalse(try projection.prependOlderTurns(page, epoch: UUID()))
        XCTAssertFalse(try projection.prependOlderTurns(json(#"{"id":"other","turns":[{"id":"x"}]}"#)))
        XCTAssertTrue(try projection.prependOlderTurns(page, epoch: projection.epoch))

        let latest = try json(#"{"id":"t","title":"Renamed","hasOlderTurns":true,"oldestTurnId":"b","totalTurns":3,"turns":[{"id":"b"},{"id":"c","items":[{"id":"m","type":"agentMessage","text":"part","truncated":true}]}]}"#)
        XCTAssertTrue(try projection.mergeThreadWindow(latest))
        XCTAssertEqual(projection.selected?.turns.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(projection.selected?.hasOlderTurns, false)
        XCTAssertEqual(projection.selected?.oldestTurnId, "a")
        XCTAssertEqual(projection.conversations.first?.title, "Renamed")
        XCTAssertEqual(projection.conversations.first?.turns, [])
        let expanded = try json(#"{"threadId":"t","turnId":"c","item":{"id":"m","type":"agentMessage","text":"full"}}"#)
        XCTAssertFalse(projection.replaceExpandedItem(expanded, turnID: "c", epoch: UUID()))
        XCTAssertFalse(projection.replaceExpandedItem(expanded, turnID: "b"))
        XCTAssertTrue(projection.replaceExpandedItem(expanded, turnID: "c", epoch: projection.epoch))
        XCTAssertEqual(projection.selected?.turns.last?.items.first?.text, "full")
        XCTAssertEqual(projection.selected?.turns.last?.items.first?.truncated, false)

        projection.apply(try event("turn/completed", threadID: "t"))
        XCTAssertTrue(projection.needsDirectoryRefresh)
        XCTAssertTrue(projection.needsActiveTurnRefresh)
        projection.replaceDirectory(.array([]))
        XCTAssertTrue(projection.needsThreadRefresh)
        XCTAssertFalse(projection.needsDirectoryRefresh)
    }

    func testHarnessInfoParsesCapabilitiesAndKeepsLegacyCodexDefaults() throws {
        let harness = try HarnessInfo(json(#"{"id":"antigravity-desktop","kind":"antigravity","name":"Antigravity Desktop","mode":"readonly","online":false,"statusDetail":"offline","capabilities":["listThreads","readThread","listThreads"]}"#))
        XCTAssertEqual(harness, HarnessInfo(id: "antigravity-desktop", kind: "antigravity", name: "Antigravity Desktop", mode: "readonly", online: false, statusDetail: "offline", capabilities: ["listThreads", "readThread"]))
        XCTAssertTrue(harness.isReadOnly)
        XCTAssertEqual(try JSONDecoder().decode(HarnessInfo.self, from: JSONEncoder().encode(harness)), harness)
        XCTAssertEqual(HarnessInfo.legacyCodex.id, "codex")
        XCTAssertTrue(HarnessInfo.legacyCodex.online)
        XCTAssertFalse(HarnessInfo.legacyCodex.isReadOnly)
        XCTAssertEqual(HarnessInfo.legacyCodex.capabilities, ["listThreads", "readThread", "readThreadItem", "startTurn", "steerTurn", "interruptTurn",
                                                            "listPendingServerRequests", "respondToServerRequest", "readCodexModels", "listThreadWorkspace",
                                                            "readThreadWorkspaceFile", "readThreadWorkspaceGit", "renameThread", "setArchived"])
    }

    func testThreadCachePersistsAcrossInstancesAndIsolatesOwners() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = ThreadCache(directory: root)
        let ownerA = "../account a/电脑"
        let ownerB = "account b"
        let first = try Conversation(json(#"{"id":"../same-thread","title":"First"}"#))
        let second = try Conversation(json(#"{"id":"../same-thread","title":"Second"}"#))
        await cache.saveDirectory([first], ownerKey: ownerA)
        await cache.saveThread(first, ownerKey: ownerA)
        await cache.saveDirectory([second], ownerKey: ownerB)
        await cache.saveThread(second, ownerKey: ownerB)

        let partitions = try FileManager.default.contentsOfDirectory(atPath: root.path)
        XCTAssertEqual(partitions.count, 2)
        XCTAssertTrue(partitions.allSatisfy { $0.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil })
        for partition in partitions {
            let names = try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent(partition).path)
            XCTAssertTrue(names.contains("directory.json"))
            XCTAssertTrue(names.contains { $0.range(of: #"^[0-9a-f]{64}\.json$"#, options: .regularExpression) != nil })
        }
        let reopened = ThreadCache(directory: root)
        let cachedDirectory = await reopened.loadDirectory(ownerKey: ownerA)
        let cachedThread = await reopened.loadThread(ownerKey: ownerA, threadID: first.id)
        XCTAssertEqual(cachedDirectory, [first])
        XCTAssertEqual(cachedThread, first)
        await reopened.removeThread(ownerKey: ownerA, threadID: first.id)
        let removedThread = await reopened.loadThread(ownerKey: ownerA, threadID: first.id)
        let retainedDirectory = await reopened.loadDirectory(ownerKey: ownerA)
        XCTAssertNil(removedThread)
        XCTAssertEqual(retainedDirectory, [first])
        await reopened.clear(ownerKey: ownerA)
        let removedDirectory = await reopened.loadDirectory(ownerKey: ownerA)
        let otherDirectory = await reopened.loadDirectory(ownerKey: ownerB)
        let otherThread = await reopened.loadThread(ownerKey: ownerB, threadID: second.id)
        XCTAssertNil(removedDirectory)
        XCTAssertEqual(otherDirectory, [second])
        XCTAssertEqual(otherThread, second)
        let unrelated = root.appendingPathComponent("preferences.json")
        try Data("{}".utf8).write(to: unrelated)
        await reopened.clearAll()
        let cleared = await reopened.loadThread(ownerKey: ownerB, threadID: second.id)
        let usage = await reopened.usageBytes()
        XCTAssertNil(cleared)
        XCTAssertEqual(usage, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: unrelated.path))
    }

    func testThreadCacheCountEvictsLeastRecentlyUsedThreadAcrossOwners() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = ThreadCache(directory: root, maxThreads: 2)
        let a = try Conversation(json(#"{"id":"a"}"#))
        let b = try Conversation(json(#"{"id":"b"}"#))
        let c = try Conversation(json(#"{"id":"c"}"#))
        await cache.saveDirectory([a], ownerKey: "a")
        await cache.saveThread(a, ownerKey: "a")
        await cache.saveThread(b, ownerKey: "b")
        let files = FileManager.default
        let owners = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        let contents = try owners.flatMap { try files.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil) }
        for url in contents where url.pathExtension == "json" {
            try files.setAttributes([.modificationDate: Date(timeIntervalSince1970: 100)], ofItemAtPath: url.path)
        }
        let touched = await cache.loadThread(ownerKey: "a", threadID: a.id)
        XCTAssertEqual(touched, a)
        await cache.saveThread(c, ownerKey: "b")
        let keptDirectory = await cache.loadDirectory(ownerKey: "a")
        let keptA = await cache.loadThread(ownerKey: "a", threadID: a.id)
        let evictedB = await cache.loadThread(ownerKey: "b", threadID: b.id)
        let keptC = await cache.loadThread(ownerKey: "b", threadID: c.id)
        XCTAssertEqual(keptDirectory, [a])
        XCTAssertEqual(keptA, a)
        XCTAssertNil(evictedB)
        XCTAssertEqual(keptC, c)
    }

    func testThreadCacheByteBudgetIncludesDirectoryAndRejectsOversizeEntries() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let a = try Conversation(json(#"{"id":"a"}"#))
        let b = try Conversation(json(#"{"id":"b"}"#))
        let budget = try JSONEncoder().encode([a]).count
        let cache = ThreadCache(directory: root, maxBytes: budget)
        await cache.saveDirectory([a], ownerKey: "owner")
        let initialUsage = await cache.usageBytes()
        XCTAssertEqual(initialUsage, budget)

        await cache.saveThread(b, ownerKey: "owner")
        let directory = await cache.loadDirectory(ownerKey: "owner")
        let thread = await cache.loadThread(ownerKey: "owner", threadID: b.id)
        let usage = await cache.usageBytes()
        XCTAssertNil(directory)
        XCTAssertEqual(thread, b)
        XCTAssertEqual(usage, try JSONEncoder().encode(b).count)

        var oversized = a
        oversized.preview = String(repeating: "x", count: budget)
        await cache.saveThread(oversized, ownerKey: "owner")
        let missing = await cache.loadThread(ownerKey: "owner", threadID: a.id)
        let finalUsage = await cache.usageBytes()
        XCTAssertNil(missing)
        XCTAssertEqual(finalUsage, usage)
    }
}
