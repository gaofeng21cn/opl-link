import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRelayService, type RelayConfig } from '../src/relay.js';
import { api, connectDevice, descriptor, makeDevice, registerHost, type TestDevice } from '../src/qualification.js';
import { createPushForwarder, type APNsSendRequest } from '../src/push.js';

const account = 'push-test-account-credential';
let directory: string;
const services: ReturnType<typeof createRelayService>[] = [];
const sockets: { terminate(): void }[] = [];

function config(overrides: Partial<RelayConfig> = {}): RelayConfig {
  return {
    publicOrigin: 'http://127.0.0.1:0', dataDir: directory, serverSecret: randomBytes(32),
    gatewayOrigin: 'https://gateway.example', allowInsecureLoopbackForTests: true, logLevel: 'silent',
    gatewayFetch: async () => new Response(JSON.stringify({ code: 0, data: { id: 101, email: 'push@example.com', status: 'active', role: 'user' } })),
    ...overrides,
  };
}

async function start(overrides: Partial<RelayConfig> = {}) {
  const service = createRelayService(config(overrides)); services.push(service);
  service.server.listen(0, '127.0.0.1'); await once(service.server, 'listening');
  return { service, base: `http://127.0.0.1:${(service.server.address() as { port: number }).port}` };
}

async function fixtureDevices(base: string): Promise<{ host: TestDevice; client: TestDevice }> {
  const host = await registerHost(base, account);
  const hostWire = await connectDevice(base, host); sockets.push(hostWire.socket);
  const invitation = await api(base, '/api/v1/link/invitations', {
    method: 'POST', token: host.credentials!.accessToken, scope: host.credentials!.accountScope,
    body: { ttlSeconds: 120 },
  });
  const client = makeDevice('client');
  const enrollment = await api(base, '/api/v1/link/enroll', {
    method: 'POST', scope: host.credentials!.accountScope,
    body: { enrollmentToken: invitation.data.enrollmentToken, device: descriptor(client) },
  });
  assert.equal(enrollment.status, 200);
  client.credentials = enrollment.data;
  return { host, client };
}

function request(base: string, device: TestDevice, value: unknown) {
  return fetch(`${base}/api/v1/link/push/send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${device.credentials!.accessToken}`, 'x-opl-account': device.credentials!.accountScope, 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });
}

function registerPushToken(base: string, device: TestDevice, apnsToken: string, sandbox?: boolean) {
  return fetch(`${base}/api/v1/link/push/register`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${device.credentials!.accessToken}`, 'x-opl-account': device.credentials!.accountScope, 'content-type': 'application/json' },
    body: JSON.stringify(sandbox === undefined ? { apnsToken } : { apnsToken, sandbox }),
  });
}

test.beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), 'opl-link-push-test-')); });
test.afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const service of services.splice(0)) await service.close();
  rmSync(directory, { recursive: true, force: true });
});

test('rejects unauthenticated and client callers and reports an unconfigured APNs service', async () => {
  const { base } = await start({ push: { config: {} } });
  const { host, client } = await fixtureDevices(base);
  const valid = { apnsToken: 'aa'.repeat(32), enc: Buffer.alloc(32).toString('base64url'), ct: Buffer.alloc(16).toString('base64url'), v: 1 };
  const unauthenticated = await fetch(`${base}/api/v1/link/push/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(valid) });
  assert.equal(unauthenticated.status, 401);
  const clientResponse = await request(base, client, valid);
  assert.equal(clientResponse.status, 403);
  const unconfigured = await request(base, host, valid);
  assert.equal(unconfigured.status, 503);
  assert.deepEqual(await unconfigured.json(), { error: 'PUSH_UNCONFIGURED' });
  const health = await (await fetch(`${base}/healthz`)).json();
  assert.deepEqual(health, { status: 'ok' });
});

test('uses a host-only authenticated request and invokes the injected APNs HTTP/2 sender', async () => {
  const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const senderCalls: APNsSendRequest[] = [];
  const { base } = await start({ push: {
    config: { teamId: 'TEAMID1234', keyId: 'KEYID12345', privateKey: signing.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), bundleId: 'com.onepersonlab.link' },
    now: () => 1_700_000_000_000,
    sender: async request => { senderCalls.push(request); return { status: 200 }; },
  } });
  const { host, client } = await fixtureDevices(base);
  const registered = await registerPushToken(base, client, 'ab'.repeat(32), true);
  assert.equal(registered.status, 200);
  const valid = { apnsToken: 'ab'.repeat(32), enc: Buffer.alloc(32, 1).toString('base64url'), ct: Buffer.alloc(1600, 2).toString('base64url'), v: 1 };
  const tooLarge = await request(base, host, { ...valid, ct: Buffer.alloc(3500, 3).toString('base64url') });
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(await tooLarge.json(), { error: 'PUSH_PAYLOAD_TOO_LARGE' });
  assert.equal(senderCalls.length, 0);
  const rejectedClient = await request(base, client, valid);
  assert.equal(rejectedClient.status, 403);
  const response = await request(base, host, { ...valid, sandbox: false });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { delivered: true });
  assert.equal(senderCalls.length, 1);
  const call = senderCalls[0]!;
  // Registered binding pins sandbox mode so caller cannot override it.
  assert.equal(call.host, 'api.sandbox.push.apple.com');
  assert.equal(call.path, `/3/device/${'ab'.repeat(32)}`);
  assert.equal(call.headers['apns-push-type'], 'alert');
  assert.equal(call.headers['apns-topic'], 'com.onepersonlab.link');
  assert.match(call.headers.authorization, /^bearer [^.]+\.[^.]+\.[^.]+$/);
  const payload = JSON.parse(call.body.toString('utf8'));
  assert.deepEqual(payload, {
    aps: { alert: { title: 'OPL Link', body: '收到一条加密更新' }, 'mutable-content': 1, sound: 'default' },
    opl: { v: 1, enc: valid.enc, ct: valid.ct },
  });
});

test('blocks cross-tenant, unregistered, and revoked client APNs targets', async () => {
  const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const senderCalls: APNsSendRequest[] = [];
  const { base } = await start({
    gatewayFetch: async (_url, init) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      const id = auth.includes('other') ? 202 : 101;
      const email = id === 202 ? 'other@example.com' : 'push@example.com';
      return new Response(JSON.stringify({ code: 0, data: { id, email, status: 'active', role: 'user' } }));
    },
    push: {
      config: { teamId: 'TEAMID1234', keyId: 'KEYID12345', privateKey: signing.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), bundleId: 'com.onepersonlab.link' },
      sender: async req => { senderCalls.push(req); return { status: 200 }; },
    },
  });
  const { host: hostA, client: clientA } = await fixtureDevices(base);
  const hostB = await registerHost(base, 'other-tenant-account-credential');
  const tokenA = 'ef'.repeat(32);
  const unregistered = { apnsToken: 'de'.repeat(32), enc: Buffer.alloc(32, 1).toString('base64url'), ct: Buffer.alloc(16, 2).toString('base64url'), v: 1 };
  assert.equal((await request(base, hostA, unregistered)).status, 403);
  assert.equal((await registerPushToken(base, clientA, tokenA, false)).status, 200);
  // Host from another tenant cannot target tenant A's APNs token.
  const crossTenant = await request(base, hostB, { ...unregistered, apnsToken: tokenA });
  assert.equal(crossTenant.status, 403);
  assert.equal(senderCalls.length, 0);
  // Revoking client A removes its APNs token binding immediately.
  const revoke = await api(base, `/api/v1/link/devices/${clientA.deviceId}`, {
    method: 'DELETE', token: hostA.credentials!.accessToken, scope: hostA.credentials!.accountScope,
  });
  assert.equal(revoke.status, 200);
  assert.equal((await request(base, hostA, { ...unregistered, apnsToken: tokenA })).status, 403);
  assert.equal(senderCalls.length, 0);
});

test('provider JWT uses the 50-minute cache and P1363 ES256 signatures', async () => {
  const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const call: { headers?: Record<string, string> } = {};
  let now = 1_700_000_000_000;
  const forwarder = createPushForwarder({
    config: { teamId: 'TEAMID1234', keyId: 'KEYID12345', privateKey: signing.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), bundleId: 'com.onepersonlab.link' },
    now: () => now,
    sender: async request => { call.headers = request.headers; return { status: 200 }; },
  });
  const push = { apnsToken: 'cd'.repeat(32), enc: Buffer.alloc(32, 1).toString('base64url'), ct: Buffer.alloc(16, 2).toString('base64url'), v: 1 as const };
  await forwarder.forward(push);
  const token = call.headers!.authorization!.slice(7);
  const [header, claims, encodedSignature] = token.split('.');
  const signature = Buffer.from(encodedSignature!, 'base64url');
  assert.equal(signature.length, 64);
  assert.deepEqual(JSON.parse(Buffer.from(header!, 'base64url').toString()), { alg: 'ES256', kid: 'KEYID12345' });
  assert.deepEqual(JSON.parse(Buffer.from(claims!, 'base64url').toString()), { iss: 'TEAMID1234', iat: now / 1000 });
  const verifier = createVerify('SHA256').update(`${header}.${claims}`);
  assert.ok(verifier.verify({ key: signing.publicKey, dsaEncoding: 'ieee-p1363' }, signature));
  now += 50 * 60 * 1000 - 1;
  await forwarder.forward(push);
  assert.equal(call.headers!.authorization, 'bearer ' + token);
  now++;
  await forwarder.forward(push);
  assert.notEqual(call.headers!.authorization, 'bearer ' + token);
});
