import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserRtcClient, isIgnoredIceCandidate } from '../src/protocol/browser-rtc.ts';

test('IPv6 link-local ICE candidates are ignored in both directions', async () => {
  assert.equal(isIgnoredIceCandidate('candidate:1 1 UDP 2122260223 FE80::1%en0 53421 typ host'), true);
  assert.equal(isIgnoredIceCandidate('candidate:1 1 UDP 2122260223 fd7a:115c:a1e0::1 53421 typ host'), false);

  const signals: unknown[] = [];
  const added: RTCIceCandidateInit[] = [];
  let peer!: RTCPeerConnection;
  const channel = {
    readyState: 'connecting', bufferedAmount: 0, bufferedAmountLowThreshold: 0, binaryType: 'arraybuffer',
    onopen: null, onmessage: null, onclose: null, onerror: null, onbufferedamountlow: null,
    close() {}, send() {},
  } as unknown as RTCDataChannel;
  peer = {
    onicecandidate: null, onconnectionstatechange: null, oniceconnectionstatechange: null,
    createDataChannel: () => channel,
    createOffer: async () => ({ type: 'offer', sdp: 'v=0\\r\\n' }),
    setLocalDescription: async () => {},
    setRemoteDescription: async () => {},
    addIceCandidate: async (candidate: RTCIceCandidateInit) => { added.push(candidate); },
    close() {},
  } as unknown as RTCPeerConnection;
  const client = new BrowserRtcClient({
    iceServers: [], negotiateTimeoutMs: 1000,
    peerFactory: () => peer,
    onSignal: signal => signals.push(signal), onMessage() {}, onClose() {},
  });

  peer.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 UDP 2122260223 fe80::2%en0 53421 typ host' } as RTCIceCandidate } as RTCPeerConnectionIceEvent);
  peer.onicecandidate?.({ candidate: { candidate: 'candidate:2 1 UDP 2122260223 192.168.1.2 53422 typ host' } as RTCIceCandidate } as RTCPeerConnectionIceEvent);
  await client.handleIce({ candidate: 'candidate:3 1 UDP 2122260223 fe80::3%en0 53423 typ host' });
  await client.handleIce({ candidate: 'candidate:4 1 UDP 2122260223 192.168.1.3 53424 typ host' });
  await client.handleAnswer('v=0\\r\\n');

  assert.equal(signals.length, 1);
  assert.equal(added.length, 1);
  assert.match(added[0]!.candidate!, /192\.168\.1\.3/);
  const opening = client.connect();
  client.close();
  await opening.catch(() => {});
});
