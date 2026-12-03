import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { x25519 } from "@noble/curves/ed25519";
import { base64url, utf8 } from "../src/protocol/encoding.ts";
import { SecureMessageCodec } from "../src/protocol/framing.ts";
import { HostError, LinkAPI } from "../src/protocol/link-api.ts";
import { NOISE_MAX_FRAME, NoiseInitiator, noisePrologue } from "../src/protocol/noise.ts";
import { readFileSync } from "node:fs";
import { unbase64url } from "../src/protocol/encoding.ts";
import { BrowserSession } from "../src/protocol/index.ts";

test("Evil Relay cannot overwrite E2EE bootstrap host name or mutate pinned identityKey", async () => {
  const accountScope = randomBytes(32).toString("base64url");
  const relayOrigin = "https://relay.example.test";
  const hostDeviceId = randomUUID();
  const keyA = Buffer.from(x25519.getPublicKey(randomBytes(32))).toString("base64url");
  const keyB = Buffer.from(x25519.getPublicKey(randomBytes(32))).toString("base64url");
  let relayPollLabel = "Relay Forged Name";
  let advertisedKey = keyA;

  const session = new BrowserSession({
    fetchImplementation: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        accountScope,
        relayOrigin,
        items: [{ deviceId: hostDeviceId, name: relayPollLabel, identityKey: advertisedKey, online: true, lastSeenAt: 1 }],
      }),
    } as Response),
  });

  const first = await session.fetchHosts();
  assert.equal(first.items[0].name, "Relay Forged Name");

  let verifiedNameFromCallback = "";
  const verifiedApi = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async () => ({ status: 200, headers: {} }),
    httpRead: async () => ({
      data: utf8(JSON.stringify({
        schema: "opl_link_studio_wire.v2",
        host: { id: hostDeviceId, name: "Verified Work Mac", platform: "darwin" },
        device: { id: "dev-1", name: "Web" },
        capabilities: ["startTurn"],
      })),
      done: true,
    }),
    httpClose: async () => {},
    close() {},
  }, {
    expectedHostId: hostDeviceId,
    onVerifiedHostName: name => { verifiedNameFromCallback = name; },
  });
  const boot = await verifiedApi.bootstrap();
  assert.equal(boot.host.name, "Verified Work Mac");
  assert.equal(verifiedNameFromCallback, "Verified Work Mac");

  // Simulate session pinning via E2EE claim+bootstrap path and verify subsequent spoofed Relay directory poll cannot replace it.
  (session as unknown as { verifiedHostNames: Map<string, string> }).verifiedHostNames.set(hostDeviceId, "Verified Work Mac");
  relayPollLabel = "Evil Relay Label Again";
  const second = await session.fetchHosts();
  assert.equal(session.getVerifiedHostName(hostDeviceId), "Verified Work Mac");
  assert.equal(second.items[0].name, "Verified Work Mac");

  advertisedKey = keyB;
  await assert.rejects(() => session.fetchHosts(), /Host identity changed/);
});

test("LinkAPI aborts fail-closed when account/claim or bootstrap spoofs host.id and sends no invoke", async () => {
  const paths: string[] = [];
  let closed = false;
  let step: "claim" | "bootstrap" = "claim";

  const api = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async req => {
      paths.push(req.path);
      return { status: 200, headers: {} };
    },
    httpRead: async () => ({
      data: utf8(step === "claim"
        ? JSON.stringify({
            schema: "opl_link_studio_wire.v2",
            token: "secret-bearer-token",
            expiresAt: "",
            device: { id: "dev-1", name: "Web" },
            host: { id: "wrong-host-id", name: "Evil" },
          })
        : JSON.stringify({
            schema: "opl_link_studio_wire.v2",
            host: { id: "wrong-host-id", name: "Evil" },
            device: { id: "dev-1", name: "Web" },
            capabilities: [],
          })),
      done: true,
    }),
    httpClose: async () => {},
    close() { closed = true; },
  }, { expectedHostId: "expected-host-id" });

  await assert.rejects(() => api.claimAccount("Web"), (err: unknown) => err instanceof HostError && err.code === "identity_changed");
  assert.equal(closed, true);

  closed = false;
  step = "bootstrap";
  await assert.rejects(() => api.bootstrap(), (err: unknown) => err instanceof HostError && err.code === "identity_changed");
  assert.equal(closed, true);
  assert.ok(!paths.some(p => p.includes("/invoke")));
});

test("MITM Noise key swap and tampered/replayed DSHF frames fail closed without executing payload", () => {
  const clientPriv = randomBytes(32);
  const pinnedHostPriv = randomBytes(32);
  const attackerPriv = randomBytes(32);
  const prologue = noisePrologue("conn-evil", "host-1", "client-1");

  const mitmClient = new NoiseInitiator({
    privateKey: clientPriv,
    remoteKey: x25519.getPublicKey(pinnedHostPriv),
    prologue,
  });
  mitmClient.writeHandshake();
  // An attacker without pinnedHostPriv cannot produce a valid message2; even malformed/substituted bytes abort handshake.
  assert.throws(() => mitmClient.readHandshake(Uint8Array.from({ length: 48 }, (_, i) => (i + attackerPriv[i % 32]) & 0xff)));
  assert.equal(mitmClient.complete, false);

  // Tampering or replaying an encrypted Noise transport frame poisons both directions.
  const { vectors: [vector] } = JSON.parse(readFileSync(
    new URL("../../Tests/LinkCoreTests/Fixtures/noise-ik.json", import.meta.url), "utf8",
  ));
  const noise = new NoiseInitiator({
    privateKey: unbase64url(vector.staticKeys.initiator.privateKey),
    remoteKey: unbase64url(vector.staticKeys.responder.publicKey),
    prologue: unbase64url(vector.prologue.bytes),
    ephemeralKey: unbase64url(vector.ephemeralPrivateKeys.initiator),
  });
  noise.writeHandshake(unbase64url(vector.handshake.message1.payload));
  noise.readHandshake(unbase64url(vector.handshake.message2.message));
  const encrypted = unbase64url(vector.transport.find((entry: { sender: string }) => entry.sender === "responder").ciphertext);
  const tamperedCipher = encrypted.slice();
  tamperedCipher[0] ^= 1;
  assert.throws(() => noise.decrypt(tamperedCipher));
  assert.equal(noise.complete, false);
  assert.throws(() => noise.decrypt(encrypted));

  // DSHF framing (> 48 KiB) rejects truncated, out-of-order, and replayed chunks.
  const codec = new SecureMessageCodec();
  const largeFrames = new SecureMessageCodec().encode(new Uint8Array(64 * 1024));
  assert.equal(largeFrames.length, 2);
  assert.throws(() => codec.decode(largeFrames[0].subarray(0, 8)));
  assert.throws(() => new SecureMessageCodec().decode(largeFrames[1]));

  const replayCodec = new SecureMessageCodec();
  assert.equal(replayCodec.decode(largeFrames[0]), undefined);
  assert.throws(() => replayCodec.decode(largeFrames[0]));
  assert.ok(NOISE_MAX_FRAME > 0);
  assert.ok(base64url(x25519.getPublicKey(pinnedHostPriv)).length > 0);
});
