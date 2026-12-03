import Foundation
import WebRTC

/// libwebrtc owns ICE, DTLS and SCTP. This adapter creates only an ordered data
/// channel: no audio/video source, track, capture device or media permission.
final class NativeRTCConnection: NSObject, @unchecked Sendable {
    enum Event: Sendable { case signal(String, JSONValue), data(Data), closed }
    let events: AsyncStream<Event>
    private let continuation: AsyncStream<Event>.Continuation
    private let queue = DispatchQueue(label: "com.onepersonlab.link.rtc")
    private static let factory = RTCPeerConnectionFactory()
    private var peer: RTCPeerConnection?
    private var channel: RTCDataChannel?
    private var opening: CheckedContinuation<RTCSelectedPath, Error>?
    private var deadline: DispatchWorkItem?
    private var remoteSet = false
    private var remoteCandidates: [RTCIceCandidate] = []
    private var outgoing = RTCChunkCodec()
    private var incoming = RTCChunkCodec()
    private var closed = false
    private var resolvingPath = false
    private var localCandidateTypes: [String: Int] = [:]
    private var remoteCandidateTypes: [String: Int] = [:]
    private var iceServerCount = 0
    private var credentialServerCount = 0
    private var dataChannelBytesSent = 0
    private var dataChannelBytesReceived = 0
    private var receivedFrameCount = 0

    override init() {
        let stream = AsyncStream<Event>.makeStream(bufferingPolicy: .bufferingOldest(256))
        events = stream.stream; continuation = stream.continuation
        super.init()
    }
    func connect(servers: [RTCIceServer], turnOnly: Bool, timeout: Double) async throws -> RTCSelectedPath {
        try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { result in
                queue.async {
                    guard !self.closed, self.peer == nil else { result.resume(throwing: LinkError.disconnected); return }
                    self.opening = result
                    self.iceServerCount = servers.count
                    self.credentialServerCount = servers.filter { $0.username?.isEmpty == false && $0.credential?.isEmpty == false }.count
                    let timer = DispatchWorkItem { self.finish("negotiation_timeout") }
                    self.deadline = timer; self.queue.asyncAfter(deadline: .now() + timeout, execute: timer)
                    let config = RTCConfiguration()
                    config.sdpSemantics = .unifiedPlan
                    config.iceTransportPolicy = turnOnly ? .relay : .all
                    config.iceServers = servers.map { WebRTC.RTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential) }
                    let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
                    guard let peer = Self.factory.peerConnection(with: config, constraints: constraints, delegate: self) else { self.finish(); return }
                    self.peer = peer
                    let options = RTCDataChannelConfiguration(); options.isOrdered = true
                    guard let channel = peer.dataChannel(forLabel: "dsh", configuration: options) else { self.finish(); return }
                    self.channel = channel; channel.delegate = self
                    peer.offer(for: constraints) { offer, error in
                        self.queue.async {
                            guard !self.closed, let offer, error == nil else { self.finish(); return }
                            peer.setLocalDescription(offer) { error in
                                self.queue.async {
                                    guard !self.closed, error == nil else { self.finish(); return }
                                    self.emit(.signal("signal.offer", .object(["sdp": .string(offer.sdp)])))
                                }
                            }
                        }
                    }
                }
            }
        }, onCancel: { self.close() })
    }
    func answer(_ sdp: String) {
        queue.async {
            guard !self.closed, !self.remoteSet, let peer = self.peer else { self.finish(); return }
            // The control parser already bounds the entire SDP frame.
            peer.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: sdp)) { error in
                self.queue.async {
                    guard !self.closed, error == nil else { self.finish(); return }
                    self.remoteSet = true
                    let pending = self.remoteCandidates; self.remoteCandidates.removeAll()
                    for candidate in pending { peer.add(candidate, completionHandler: { _ in }) }
                }
            }
        }
    }
    func candidate(_ payload: JSONValue) throws {
        guard let sdp = payload["candidate"].string, !sdp.isEmpty, sdp.utf8.count <= 16 * 1024,
              payload["sdpMid"] == .null || payload["sdpMid"].string != nil else { throw LinkError.invalidResponse }
        let index = try RemoteWire.integer(payload["sdpMLineIndex"], maximum: 65535)
        guard !Self.isIgnoredCandidate(sdp) else { return }
        let candidate = RTCIceCandidate(sdp: sdp, sdpMLineIndex: Int32(index), sdpMid: payload["sdpMid"].string)
        queue.async {
            guard !self.closed, let peer = self.peer else { return }
            self.remoteCandidateTypes[Self.candidateType(sdp), default: 0] += 1
            if self.remoteSet { peer.add(candidate, completionHandler: { _ in }) }
            else if self.remoteCandidates.count < 256 { self.remoteCandidates.append(candidate) }
            else { self.finish() }
        }
    }
    func send(_ data: Data) async throws {
        try await withCheckedThrowingContinuation { result in
            queue.async {
                do { try self.sendFrames(self.outgoing.encode(data), index: 0, started: .now, result: result) }
                catch { result.resume(throwing: error); self.finish() }
            }
        }
    }
    private func sendFrames(_ frames: [Data], index: Int, started: ContinuousClock.Instant, result: CheckedContinuation<Void, Error>) throws {
        guard !closed, let channel, channel.readyState == .open else { throw LinkError.disconnected }
        guard started.duration(to: .now) < .seconds(15) else { throw LinkError.disconnected }
        if index == frames.count { result.resume(); return }
        if channel.bufferedAmount > 256 * 1024 {
            queue.asyncAfter(deadline: .now() + 0.005) {
                do { try self.sendFrames(frames, index: index, started: started, result: result) }
                catch { result.resume(throwing: error); self.finish() }
            }
            return
        }
        guard channel.sendData(RTCDataBuffer(data: frames[index], isBinary: true)) else { throw LinkError.disconnected }
        dataChannelBytesSent += frames[index].count
        try sendFrames(frames, index: index + 1, started: started, result: result)
    }
    func selectedPath() async -> RTCSelectedPath? {
        await withCheckedContinuation { result in queue.async { self.inspectPath { result.resume(returning: $0) } } }
    }
    private func inspectPath(_ result: @escaping (RTCSelectedPath?) -> Void) {
        guard !closed, let peer else { result(nil); return }
        var delivered = false
        let finish: (RTCSelectedPath?) -> Void = { path in
            guard !delivered else { return }; delivered = true; result(path)
        }
        queue.asyncAfter(deadline: .now() + 0.25) { finish(nil) }
        peer.statistics { report in
            // Extract only the exact candidate/transport fields needed by RTCSelectedPath
            // without passing raw libwebrtc NSNumber/NaN/Infinity values into JSONSerialization
            // (which throws an uncatchable NSInvalidArgumentException on iOS).
            let entries: [JSONValue] = report.statistics.values.compactMap { entry in
                guard ["local-candidate", "remote-candidate", "candidate-pair", "transport"].contains(entry.type) else { return nil }
                var fields: [String: JSONValue] = [
                    "id": .string(entry.id),
                    "type": .string(entry.type),
                ]
                for key in ["selectedCandidatePairId", "state", "localCandidateId", "remoteCandidateId", "candidateType", "address", "ip"] {
                    if let string = entry.values[key] as? String {
                        fields[key] = .string(string)
                    }
                }
                for key in ["nominated", "selected"] {
                    if let flag = entry.values[key] as? Bool {
                        fields[key] = .bool(flag)
                    } else if let number = entry.values[key] as? NSNumber {
                        fields[key] = .bool(number.boolValue)
                    }
                }
                return .object(fields)
            }
            self.queue.async { finish(self.closed ? nil : RTCSelectedPath.inspect(entries)) }
        }
    }
    private func resolvePath(attempt: Int = 0) {
        guard !closed, opening != nil else { return }
        inspectPath { path in
            guard !self.closed else { return }
            if let path {
                self.deadline?.cancel(); self.deadline = nil
                let result = self.opening; self.opening = nil; result?.resume(returning: path)
            } else if attempt < 20 {
                self.queue.asyncAfter(deadline: .now() + 0.05) { self.resolvePath(attempt: attempt + 1) }
            } else { self.finish() }
        }
    }
    private func emit(_ event: Event) {
        guard !closed else { return }
        if case .dropped = continuation.yield(event) { finish() }
    }
    func close() { queue.async { self.finish("requested") } }
    private func finish(_ reason: String = "failed") {
        guard !closed else { return }
        #if DEBUG
        if ProcessInfo.processInfo.environment["OPL_LINK_TRACE_RTC"] == "1" {
            let diagnostic: [String: Any] = ["reason": reason, "negotiating": opening != nil, "iceServerCount": iceServerCount, "credentialServerCount": credentialServerCount, "localCandidateTypes": localCandidateTypes, "remoteCandidateTypes": remoteCandidateTypes, "iceState": peer?.iceConnectionState.rawValue ?? -1, "gatheringState": peer?.iceGatheringState.rawValue ?? -1, "channelState": channel?.readyState.rawValue ?? -1, "dataChannelBytesSent": dataChannelBytesSent, "dataChannelBytesReceived": dataChannelBytesReceived, "receivedFrameCount": receivedFrameCount]
            if let data = try? JSONSerialization.data(withJSONObject: diagnostic, options: [.sortedKeys]) { print("OPL_LINK_RTC_CLOSED " + String(decoding: data, as: UTF8.self)) }
        }
        #endif
        closed = true; deadline?.cancel(); deadline = nil
        let result = opening; opening = nil; result?.resume(throwing: LinkError.disconnected)
        channel?.delegate = nil; channel?.close(); channel = nil
        peer?.delegate = nil; peer?.close(); peer = nil
        remoteCandidates.removeAll(); incoming = RTCChunkCodec(); outgoing = RTCChunkCodec()
        continuation.yield(.closed); continuation.finish()
    }
    private static func candidateType(_ sdp: String) -> String {
        let words = sdp.split(separator: " ")
        guard let index = words.firstIndex(of: "typ"), words.indices.contains(index + 1) else { return "unknown" }
        let value = String(words[index + 1])
        return ["host", "srflx", "prflx", "relay"].contains(value) ? value : "unknown"
    }
    static func isIgnoredCandidate(_ sdp: String) -> Bool {
        // ICE candidate grammar puts the connection address after priority.
        let fields = sdp.split(whereSeparator: \.isWhitespace)
        guard fields.count >= 8 else { return false }
        return fields[4].lowercased().hasPrefix("fe80:")
    }
}

extension NativeRTCConnection: RTCPeerConnectionDelegate, RTCDataChannelDelegate {
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        // ICE disconnected is a recoverable consent/network state. Like the
        // upstream adapter, keep the established channel until failure/close;
        // send and control deadlines still bound an unusable carrier.
        if newState == .failed || newState == .closed { queue.async { self.finish("ice_" + String(newState.rawValue)) } }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        queue.async {
            guard !Self.isIgnoredCandidate(candidate.sdp) else { return }
            self.localCandidateTypes[Self.candidateType(candidate.sdp), default: 0] += 1
            self.emit(.signal("signal.ice", .object(["candidate": .object(["candidate": .string(candidate.sdp), "sdpMid": candidate.sdpMid.map(JSONValue.string) ?? .null, "sdpMLineIndex": .number(Double(candidate.sdpMLineIndex))])])))
        }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        // This endpoint initiated the only supported channel.
        queue.async { if dataChannel !== self.channel { dataChannel.close() } }
    }
    func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        queue.async {
            guard !self.closed, dataChannel === self.channel else { return }
            if dataChannel.readyState == .open, !self.resolvingPath { self.resolvingPath = true; self.resolvePath() }
            if dataChannel.readyState == .closed || dataChannel.readyState == .closing { self.finish("channel_" + String(dataChannel.readyState.rawValue)) }
        }
    }
    func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        queue.async {
            if dataChannel === self.channel { self.dataChannelBytesReceived += buffer.data.count; self.receivedFrameCount += 1 }
            guard !self.closed, dataChannel === self.channel, buffer.isBinary, buffer.data.count <= RTCChunkCodec.chunkBytes + 12 else { self.finish(); return }
            do {
                if let complete = try self.incoming.decode(buffer.data) {
                    guard complete.count <= 65535 else { self.finish(); return }
                    self.emit(.data(complete))
                }
            }
            catch { self.finish() }
        }
    }
}
