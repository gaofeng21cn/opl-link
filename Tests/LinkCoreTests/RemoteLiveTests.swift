import XCTest
@testable import LinkCore

actor TestCredentialStore: RemoteCredentialStore {
    var accounts: [String: RemoteAccount] = [:]
    func loadAccount(key: String) -> RemoteAccount? { accounts[key] }
    func saveAccount(_ account: RemoteAccount, key: String) { accounts[key] = account }
    func removeAccount(key: String) { accounts.removeValue(forKey: key) }
}

final class RemoteLiveTests: XCTestCase {
    func testManagedRelayRealHost() async throws {
        guard let file = ProcessInfo.processInfo.environment["OPL_LINK_PAIRING_FILE"] else { throw XCTSkip("Provide a private pairing file for the actual Node Relay/Studio lane") }
        let pairing = try PairingLink(String(contentsOfFile: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), allowLoopbackHTTP: ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1")
        let store = TestCredentialStore(), client = LinkAPI(pairing: pairing, store: store)
        try await client.enroll(token: XCTUnwrap(pairing.enrollmentToken), deviceName: "OPL Link Native Integration")
        print("OPL_LINK_LIVE_STAGE enrolled")
        let connection = try await client.claim(code: pairing.code, deviceName: "OPL Link Native Integration")
        print("OPL_LINK_LIVE_STAGE claimed")
        XCTAssertNotNil(connection.remote)
        let bootstrap = try await client.bootstrap()
        XCTAssertEqual(bootstrap["schema"].string, "opl_link_studio_wire.v2")
        print("OPL_LINK_LIVE_STAGE bootstrap")
        let directory = try await client.invoke("listThreads")
        _ = try await client.invoke("listPendingServerRequests")
        if let thread = ProcessInfo.processInfo.environment["OPL_LINK_TEST_THREAD_ID"] ?? Conversation.directory(directory).first?.id {
            let detail = try await client.invoke("readThread", .object(["threadId": .string(thread), "includeTurns": .bool(true)]))
            XCTAssertEqual(try Conversation(detail["thread"].object == nil ? detail : detail["thread"]).id, thread)
            let source = Data((0..<(1024 * 1024 + 117)).map { UInt8($0 % 251) })
            let attachment = try Attachment(name: "opl-link-range-test.bin", mimeType: "application/octet-stream", data: source)
            let reference = try await client.upload(attachment, threadID: thread, cwd: nil, requestID: UUID().uuidString)
            print("OPL_LINK_LIVE_STAGE uploaded")
            let uploadID = try XCTUnwrap(reference["uploadId"].string)
            let receipt = try await client.inspectUpload(uploadID)
            XCTAssertEqual(receipt["status"].string, "ready"); XCTAssertEqual(receipt["receivedBytes"].number, Double(source.count))
            try await client.removeUpload(uploadID)
            if let path = ProcessInfo.processInfo.environment["OPL_LINK_TEST_FILE_PATH"] {
                let downloaded = try await client.download(threadID: thread, relativePath: path)
                print("OPL_LINK_LIVE_STAGE downloaded")
                defer { try? FileManager.default.removeItem(at: downloaded) }
                if let sourcePath = ProcessInfo.processInfo.environment["OPL_LINK_TEST_FILE_SOURCE"] { XCTAssertEqual(try Data(contentsOf: downloaded), try Data(contentsOf: URL(fileURLWithPath: sourcePath))) }
            }
        }
        let events = Task {
            for try await event in await client.events() { if event.method == "host/ready" { return true } }
            return false
        }
        let watchdog = Task { try await Task.sleep(for: .seconds(25)); events.cancel() }
        let ready = try await events.value; watchdog.cancel(); XCTAssertTrue(ready)
        let currentTransport = await client.transportEvidence()
        let transport = try XCTUnwrap(currentTransport)
        XCTAssertGreaterThan(transport.bytesSent, 0); XCTAssertGreaterThan(transport.bytesReceived, 0)
        if let expected = ProcessInfo.processInfo.environment["OPL_LINK_EXPECT_TRANSPORT"] { XCTAssertEqual(transport.selectedTransport, expected) }
        if transport.selectedTransport == "relay" { XCTAssertNil(transport.candidatePairState) }
        else {
            XCTAssertEqual(transport.candidatePairState, "succeeded")
            if transport.selectedTransport == "turn" { XCTAssertTrue(transport.localCandidateType == "relay" || transport.remoteCandidateType == "relay") }
            else { XCTAssertNotEqual(transport.localCandidateType, "relay"); XCTAssertNotEqual(transport.remoteCandidateType, "relay") }
        }
        let evidence = try JSONEncoder().encode(transport)
        print("OPL_LINK_TRANSPORT_EVIDENCE " + String(decoding: evidence, as: UTF8.self))
        if let output = ProcessInfo.processInfo.environment["OPL_LINK_TRANSPORT_EVIDENCE_FILE"] { try evidence.write(to: URL(fileURLWithPath: output), options: .atomic) }
        await client.close()
        let reconnected = LinkAPI(connection: connection, store: store)
        let afterReconnect = try await reconnected.bootstrap()
        XCTAssertEqual(afterReconnect["schema"].string, "opl_link_studio_wire.v2")
        try await reconnected.disconnect()
    }
    #if os(macOS)
    func testLiveNodeSwiftBidirectionalNoise() throws {
        guard let moduleRoot = ProcessInfo.processInfo.environment["OPL_NOISE_NODE_MODULE_ROOT"] else { throw XCTSkip("Set OPL_NOISE_NODE_MODULE_ROOT to the temporary clatterjs@1.0.0 install") }
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", Bundle.module.url(forResource: "node-noise-peer", withExtension: "mjs", subdirectory: "Fixtures")!.path]
        process.standardInput = input; process.standardOutput = output
        process.environment = ProcessInfo.processInfo.environment.merging(["OPL_NOISE_NODE_MODULE_ROOT": moduleRoot]) { _, new in new }
        try process.run()
        defer { input.fileHandleForWriting.closeFile(); if process.isRunning { process.terminate() }; process.waitUntilExit() }
        func exchange(_ value: JSONValue) throws -> JSONValue {
            var bytes = try JSONEncoder().encode(value); bytes.append(10); try input.fileHandleForWriting.write(contentsOf: bytes)
            var response = Data()
            while let byte = try output.fileHandleForReading.read(upToCount: 1), !byte.isEmpty {
                if byte[0] == 10 { return try RemoteWire.decode(response, maximum: 1024 * 1024) }
                response.append(byte); guard response.count <= 1024 * 1024 else { throw LinkError.invalidResponse }
            }
            throw LinkError.disconnected
        }
        let phone = RemoteAccount(), host = RemoteAccount(), prologue = NoiseChannel.prologue(connection: UUID().uuidString, host: host.deviceID, client: phone.deviceID)
        let channel = try NoiseChannel(privateKey: phone.privateKey, remoteKey: RemoteWire.unbase64URL(host.publicKey), prologue: prologue)
        let handshake = try exchange(.object(["op": .string("init"), "prologue": .string(RemoteWire.base64URL(prologue)), "privateKey": .string(RemoteWire.base64URL(host.privateKey)), "publicKey": .string(try host.publicKey), "remotePublicKey": .string(try phone.publicKey), "message": .string(RemoteWire.base64URL(try channel.writeHandshake()))]))
        try channel.readHandshake(RemoteWire.unbase64URL(XCTUnwrap(handshake["message"].string)))
        for size in [0, 1, 49152, 49169] {
            let message = Data((0..<size).map { UInt8($0 % 251) }), reply = Data(message.reversed())
            let result = try exchange(.object(["op": .string("exchange"), "ciphertext": .string(RemoteWire.base64URL(try channel.encrypt(message))), "reply": .string(RemoteWire.base64URL(reply))]))
            XCTAssertEqual(result["plaintext"].string, RemoteWire.base64URL(message))
            XCTAssertEqual(try channel.decrypt(RemoteWire.unbase64URL(XCTUnwrap(result["ciphertext"].string))), reply)
        }
    }
    #endif
}
