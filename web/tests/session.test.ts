import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { x25519 } from "@noble/curves/ed25519";
import { BrowserSession, type ClientDevice } from "../src/protocol/index.ts";
import { envelope } from "../src/protocol/wire.ts";

const accountScope = randomBytes(32).toString("base64url");
const relayOrigin = "https://relay.example.test";
const hosts = ["First", "Second"].map(name => ({
  name, deviceId: randomUUID(), identityKey: Buffer.from(x25519.getPublicKey(randomBytes(32))).toString("base64url"),
  lastSeenAt: 0, online: true,
}));

test("one tab retains its Host-bound IDs and deduplicates concurrent enrollment", async () => {
  const enrollments: ClientDevice[] = [];
  const revoked: string[] = [];
  const session = new BrowserSession({
    fetchImplementation: async (path, init) => {
      if (path === "/api/hosts") return Response.json({ accountScope, relayOrigin, items: hosts });
      const body = JSON.parse(String(init?.body));
      if (path === "/api/session/revoke" || path === "/api/auth/logout") {
        revoked.push(body.clientDeviceId);
        return Response.json({});
      }
      assert.equal(path, "/api/enroll");
      enrollments.push(body.device);
      return Response.json({
        deviceId: body.device.deviceId, hostDeviceId: body.hostDeviceId, accountScope, serverUrl: relayOrigin,
        accessToken: "fixture-client-access", refreshToken: "fixture-client-refresh",
        accessTokenExpiresAt: Date.now() + 60_000, refreshTokenExpiresAt: Date.now() + 120_000,
      });
    },
  });
  const [first, duplicate, second] = await Promise.all([
    session.enrollHost(hosts[0].deviceId), session.enrollHost(hosts[0].deviceId), session.enrollHost(hosts[1].deviceId),
  ]);
  assert.deepEqual(first, duplicate);
  assert.equal(first.deviceId, session.clientDeviceId);
  assert.notEqual(first.deviceId, second.deviceId);
  assert.equal(enrollments.length, 2);
  await session.revokeClientSession(hosts[0].deviceId);
  assert.equal((await session.enrollHost(hosts[0].deviceId)).deviceId, first.deviceId);
  await session.logout();
  assert.deepEqual(revoked, [first.deviceId, second.deviceId, first.deviceId]);
  assert.notEqual(session.clientDeviceId, first.deviceId);
});

test("directory refresh retains the pinned Host identity when a Host disappears temporarily", async () => {
  let items = [hosts[0]];
  const session = new BrowserSession({
    fetchImplementation: async () => Response.json({ accountScope, relayOrigin, items }),
  });
  await session.fetchHosts();
  items = [];
  await session.fetchHosts();
  items = [{ ...hosts[0], identityKey: hosts[1].identityKey }];
  await assert.rejects(() => session.fetchHosts(), /Host identity changed/);
});

test("RelayTransport refreshes expiring tokens and falls back to Relay with one authenticated socket", async t => {
  const { RelayTransport } = await import("../src/protocol/relay-transport.ts");
  const { x25519 } = await import("@noble/curves/ed25519");
  const { base64url } = await import("../src/protocol/encoding.ts");
  const hostPriv = randomBytes(32);
  const hostPub = base64url(x25519.getPublicKey(hostPriv));
  const clientPriv = randomBytes(32);
  const seenTokens: string[] = [];
  const sentPreferred: string[][] = [];
  let refreshes = 0;

  const transport = new RelayTransport({
    peer: { relayOrigin, accountScope, hostDeviceId: hosts[0].deviceId, hostIdentityKey: hostPub },
    identity: {
      deviceId: "client-1",
      privateKey: clientPriv,
      accessToken: "stale-token",
      accessTokenExpiresAt: Date.now() - 5_000,
    },
    allowWebRTC: true,
    fetchImplementation: async () => Response.json({ iceServers: [] }),
    peerFactory: () => ({
      connectionState: "new",
      iceConnectionState: "new",
      onicecandidate: null,
      onconnectionstatechange: null,
      oniceconnectionstatechange: null,
      createDataChannel: () => ({
        readyState: "connecting",
        bufferedAmount: 0,
        bufferedAmountLowThreshold: 0,
        binaryType: "arraybuffer",
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        onbufferedamountlow: null,
        send() {},
        close() {},
      }) as unknown as RTCDataChannel,
      createOffer: async () => ({ type: "offer", sdp: "v=0" }),
      setLocalDescription: async () => {},
      setRemoteDescription: async () => {},
      addIceCandidate: async () => {},
      getStats: async () => new Map() as unknown as RTCStatsReport,
      close() {},
    }) as unknown as RTCPeerConnection,
    refreshAccessToken: async () => {
      refreshes++;
      return { accessToken: "fresh-token", accessTokenExpiresAt: Date.now() + 3600_000 };
    },
    socketFactory: () => {
      const listeners = new Map<string, ((ev: unknown) => void)[]>();
      const sock = {
        readyState: 1,
        bufferedAmount: 0,
        addEventListener(type: string, cb: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
        },
        emit(type: string, ev: unknown) {
          for (const cb of listeners.get(type) ?? []) cb(ev);
        },
        send(raw: string) {
          const msg = JSON.parse(raw);
          queueMicrotask(async () => {
            if (msg.type === "hello") {
              seenTokens.push(msg.payload.accessToken);
              sock.emit("message", {
                data: envelope("hello.ack", {
                  protocol: 1,
                  capabilities: ["transport.lan", "transport.p2p", "transport.relay"],
                  maxControlFrameBytes: 65536,
                  maxRelayFrameBytes: 1048576,
                  webrtcEnabled: true,
                  webrtcFallbackTimeoutMs: 50,
                }),
              });
            } else if (msg.type === "connect.request") {
              sentPreferred.push(msg.payload.preferredTransports);
              if (msg.payload.preferredTransports.length === 1) {
                sock.emit("message", { data: envelope("error", { code: "HOST_OFFLINE", message: "fixture complete" }) });
              } else {
                sock.emit("message", { data: envelope("connect.accepted", { connectionId: "conn-1" }) });
              }
            } else if (msg.type === "signal.offer") {
              // Fail RTC negotiation cleanly via signaling error so Relay fallback runs next.
              sock.emit("message", { data: envelope("error", { code: "ICE_FAILED", message: "no peer" }) });
            } else if (msg.type === "secure.handshake") {
              assert.ok(msg.payload.data.length > 0);
            }
          });
        },
        close() {},
      };
      queueMicrotask(() => sock.emit("open", {}));
      return sock;
    },
  });
  t.after(() => transport.close());
  await assert.rejects(() => transport.connect(), { code: "HOST_OFFLINE" });
  assert.equal(refreshes, 1);
  assert.deepEqual(seenTokens, ["fresh-token"]);
  assert.deepEqual(sentPreferred[0], ["lan", "p2p", "relay"]);
  assert.deepEqual(sentPreferred[1], ["relay"]);
});

test("concurrent connects share the Relay redial after reuse fails", async t => {
  const { RelayError, RelayTransport } = await import("../src/protocol/relay-transport.ts");
  const attempts: string[][] = [];
  let follower: Promise<void> | undefined;
  let firstSocketClosed = false;
  const expectRelayResult = () => assert.rejects(() => transport.connect(), { code: "HOST_OFFLINE" });
  const transport = new RelayTransport({
    peer: { relayOrigin, accountScope, hostDeviceId: hosts[0].deviceId, hostIdentityKey: hosts[0].identityKey },
    identity: { deviceId: "client-redial", privateKey: randomBytes(32), accessToken: "token" },
    allowWebRTC: true,
    peerFactory: () => { throw new Error("ICE unavailable"); },
    fetchImplementation: async () => Response.json({ iceServers: [] }),
    socketFactory: () => {
      const first = attempts.length === 0;
      if (!first) assert.equal(firstSocketClosed, true);
      const preferences: string[] = [];
      attempts.push(preferences);
      const events = new EventTarget();
      const emit = (type: string, payload: object) => queueMicrotask(() =>
        events.dispatchEvent(new MessageEvent("message", { data: envelope(type, payload) })));
      queueMicrotask(() => events.dispatchEvent(new Event("open")));
      return {
        readyState: 1,
        bufferedAmount: 0,
        addEventListener: events.addEventListener.bind(events),
        close() { if (first) firstSocketClosed = true; },
        send(raw: string) {
          const frame = JSON.parse(raw);
          if (frame.type === "hello") {
            emit("hello.ack", { protocol: 1, capabilities: ["transport.lan", "transport.relay"],
              maxControlFrameBytes: 65536, maxRelayFrameBytes: 1048576 });
          } else if (frame.type === "connect.request") {
            preferences.push(frame.payload.preferredTransports.join(","));
            if (first && preferences.length === 1) {
              follower = expectRelayResult();
              emit("connect.accepted", { connectionId: "direct" });
            } else if (first) {
              throw new RelayError("TRANSPORT_CLOSED", "socket closed during reuse");
            } else {
              emit("error", { code: "HOST_OFFLINE", message: "fixture complete" });
            }
          }
        },
      };
    },
  });
  t.after(() => transport.close());
  await expectRelayResult();
  assert.ok(follower);
  await follower;
  assert.deepEqual(attempts, [["lan,relay", "relay"], ["relay"]]);
});

test("RelayTransport emits onStatsChange on state change and BrowserSession scopes stats by hostDeviceId", async () => {
  const { RelayTransport } = await import("../src/protocol/relay-transport.ts");
  const { base64url } = await import("../src/protocol/encoding.ts");
  const hostPub = base64url(x25519.getPublicKey(randomBytes(32)));
  const clientPriv = randomBytes(32);
  const transitions: string[] = [];

  const transport = new RelayTransport({
    peer: { relayOrigin, accountScope, hostDeviceId: hosts[0].deviceId, hostIdentityKey: hostPub },
    identity: {
      deviceId: "client-stats",
      privateKey: clientPriv,
      accessToken: "token",
      accessTokenExpiresAt: Date.now() + 60_000,
    },
    allowWebRTC: false,
    onStatsChange: next => transitions.push(`${next.state}:${next.mode}`),
    socketFactory: () => {
      const listeners = new Map<string, ((ev: unknown) => void)[]>();
      const sock = {
        readyState: 1,
        bufferedAmount: 0,
        addEventListener(type: string, cb: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
        },
        emit(type: string, ev: unknown) {
          for (const cb of listeners.get(type) ?? []) cb(ev);
        },
        send() {
          queueMicrotask(() => sock.emit("message", { data: envelope("error", { code: "HOST_OFFLINE", message: "offline" }) }));
        },
        close() {},
      };
      queueMicrotask(() => sock.emit("open", {}));
      return sock;
    },
  });
  await assert.rejects(() => transport.connect(), /offline/);
  assert.ok(transitions.some(item => item.startsWith("idle:")));

  const session = new BrowserSession({
    fetchImplementation: async path => {
      if (path === "/api/hosts") return Response.json({ accountScope, relayOrigin, items: hosts });
      return Response.json({});
    },
  });
  let unsubscribeCalled = false;
  const off = session.subscribeTransportStats(() => { unsubscribeCalled = true; });
  assert.equal(session.transportStats(hosts[0].deviceId).state, "idle");
  off();
  assert.equal(unsubscribeCalled, false);
});

test("RelayTransport emits coalesced stats updates on relay traffic and flushes on close", async () => {
  const { RelayTransport } = await import("../src/protocol/relay-transport.ts");
  const { generateKeyPairSync } = await import("node:crypto");
  const hostPair = generateKeyPairSync("x25519");
  const hostRaw = hostPair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const hostPub = Buffer.from(hostRaw).toString("base64url");
  const relayUpdates: number[] = [];
  const transport = new RelayTransport({
    httpBaseUrl: relayOrigin,
    peer: { relayOrigin, accountScope, hostDeviceId: hosts[0].deviceId, hostIdentityKey: hostPub },
    identity: {
      deviceId: "client-relay-stats",
      privateKey: new Uint8Array(32).fill(7),
      accessToken: "token",
      accessTokenExpiresAt: Date.now() + 60_000,
    },
    allowWebRTC: false,
    onStatsChange: next => relayUpdates.push(next.sessionRelayBytes),
    socketFactory: () => {
      throw new Error("socket unused");
    },
  });
  (transport as unknown as { send(c: unknown, t: string, p: unknown): void }).send(
    {
      socket: { readyState: 1, bufferedAmount: 0, send() {} },
      relayMax: 65536,
      controlMax: 65536,
      lastSent: 0,
      sentBytes: 0,
      relaySentBytes: 0,
      connectionId: "c1",
    },
    "relay",
    { data: "abc" },
  );
  assert.ok(transport.stats().sessionRelayBytes > 0);
  transport.close();
  assert.ok(relayUpdates.some(bytes => bytes > 0));
});
