import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { x25519 } from "@noble/curves/ed25519";
import { BrowserSession, type ClientDevice } from "../src/protocol/index.ts";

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
