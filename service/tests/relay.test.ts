import assert from 'node:assert/strict';
import test, { beforeEach, afterEach, mock } from 'node:test';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createRelayService, type RelayConfig } from '../src/relay.js';
import { PassThrough } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { api, registerHost, enroll, connectDevice, descriptor, makeDevice, qualifyPublic, encryptedRoundTrip, Wire, type TestDevice } from '../src/qualification.js';

const accountA = 'gateway-account-a-credentials';
const accountB = 'gateway-account-b-credentials';
const webOrigin = 'https://remote.medopl.com';
const webHeaders = { Origin: webOrigin, 'Sec-Fetch-Site': 'cross-site' };
let temporary: string, app: ReturnType<typeof createRelayService>, base: string, config: RelayConfig;
const wires: Wire[] = [];

async function start(overrides: Partial<RelayConfig> = {}) {
  app = createRelayService({ ...config, ...overrides });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}
async function onlineHost(token = accountA): Promise<TestDevice> {
  const host = await registerHost(base, token); wires.push(await connectDevice(base, host)); return host;
}
async function invitation(host: TestDevice) {
  return api(base, '/api/v1/link/invitations', { method: 'POST', body: { ttlSeconds: 120 }, scope: host.credentials!.accountScope, token: host.credentials!.accessToken });
}
async function enrollBody(host: TestDevice, token: string, client = makeDevice('client')) {
  return api(base, '/api/v1/link/enroll', { method: 'POST', body: { enrollmentToken: token, device: descriptor(client) }, scope: host.credentials!.accountScope });
}
function advertise(host: TestDevice, enabled: boolean) {
  const { accountScope: scope, accessToken: token } = host.credentials!;
  return api(base, '/api/v1/link/account/host', { method: 'PUT', body: { enabled }, scope, token });
}
function accountEnroll(host: TestDevice, client: TestDevice, token = accountA) {
  return api(base, '/api/v1/link/account/enroll', { method: 'POST', body: { hostDeviceId: host.deviceId, device: descriptor(client) }, token });
}
function accountGrant(host: TestDevice, client: TestDevice) {
  const { accountScope: scope, accessToken: token } = host.credentials!;
  return api(base, `/api/v1/link/account/grants/${client.deviceId}`, { scope, token });
}
function diskContents(directory: string): string {
  return readdirSync(directory, { withFileTypes: true }).map(entry => entry.isDirectory() ? diskContents(path.join(directory, entry.name)) : readFileSync(path.join(directory, entry.name), 'utf8')).join('\n');
}
function assertCors(response: Response, status: number): void {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), webOrigin);
  assert.equal(response.headers.get('Vary'), 'Origin');
}
function rejectedUpgrade(socket: WebSocket): Promise<number> {
  return new Promise((resolve, reject) => {
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      socket.terminate();
      resolve(response.statusCode!);
    });
    socket.once('open', () => {
      socket.terminate();
      reject(new Error('Unexpected WebSocket upgrade.'));
    });
    socket.once('error', reject);
  });
}

beforeEach(async () => {
  temporary = mkdtempSync(path.join(tmpdir(), 'opl-link-relay-test-'));
  config = {
    publicOrigin: 'http://127.0.0.1:0', dataDir: temporary, serverSecret: randomBytes(32),
    gatewayOrigin: 'https://gateway.example', allowInsecureLoopbackForTests: true, logLevel: 'silent',
    push: { config: {} },
    gatewayFetch: async (url, init) => {
      assert.equal(url, 'https://gateway.example/api/v1/auth/me'); assert.equal(init.redirect, 'error');
      const token = (init.headers as Record<string, string>).Authorization;
      const id = token === `Bearer ${accountA}` ? 101 : token === `Bearer ${accountB}` ? 202 : undefined;
      return new Response(JSON.stringify(id ? { code: 0, data: { id, email: `${id}@example.com`, status: 'active', role: 'user' } } : { code: 401 }), { status: id ? 200 : 401 });
    },
  };
  await start();
});
afterEach(async () => {
  mock.restoreAll();
  for (const wire of wires.splice(0)) wire.socket.terminate();
  await app.close(); rmSync(temporary, { recursive: true, force: true });
});

test('real scoped WebSockets relay a pinned Noise round trip and reject another account before revocation closes the channel', async () => {
  const requests: string[] = [];
  app.server.on('request', req => { requests.push(req.url!); });
  const result = await qualifyPublic({ gatewayAccessToken: accountA, otherAccountAccessToken: accountB }, base);
  assert.deepEqual(result, { schema: 'opl_link_public_qualification.v1', ok: true, origin: base, health: true, wssRelay: true, encryptedRoundTrip: true, accountIsolation: true, revocationClosesConnection: true });
  assert.equal(requests[0], '/healthz');
  const stored = diskContents(temporary);
  assert.ok(!stored.includes(accountA)); assert.ok(!stored.includes(accountB));
  assert.ok(!stored.includes('OPL_LINK_RELAY_REQUEST')); assert.ok(!stored.includes('OPL_LINK_RELAY_RESPONSE'));
});

test('usage telemetry is memory-only and a failed report does not interrupt an encrypted Relay session', async () => {
  const telemetryToken = 'relay-usage-report-test-token';
  let now = Date.UTC(2026, 11, 7, 4, 0, 0);
  const reports: unknown[] = [];
  await app.close();
  await start({
    telemetry: {
      url: 'https://cloud.example/api/v2/companion/usage-reports', token: telemetryToken,
      serviceId: 'link_relay', reporterId: 'relay-node-01', flushIntervalMs: 15 * 60_000, now: () => now,
      fetch: async (_url, init) => {
        reports.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 500 });
      },
    },
  });
  const host = await onlineHost();
  const hostWire = wires.at(-1)!;
  const client = await enroll(base, host);
  const clientWire = await connectDevice(base, client); wires.push(clientWire);
  await encryptedRoundTrip(host, client, hostWire, clientWire);
  const disk = diskContents(temporary);
  assert.ok(!disk.includes(telemetryToken));
  assert.ok(!disk.includes('"actor_id"'));
  now += 120_000;
  await assert.doesNotReject(() => app.close());
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0], {
    service_id: 'link_relay', reporter_id: 'relay-node-01',
    window_start: '2026-12-07T04:00:00.000Z', window_end: '2026-12-07T04:02:00.000Z',
    records: [{ actor_id: '101', session_count: 1, client_active_seconds: 120, host_online_seconds: 120, last_used_at: '2026-12-07T04:02:00.000Z' }],
  });
  await hostWire.closed();
  await clientWire.closed();
});

test('public qualification uses the explicit readiness path and rejects invalid paths before sending requests', async () => {
  const requests: string[] = [];
  app.server.on('request', req => { requests.push(req.url!); });
  const input = { gatewayAccessToken: accountA, otherAccountAccessToken: accountB };
  await assert.rejects(() => qualifyPublic(input, base, { healthPath: '/readyz?probe=1' as '/readyz' }), /Invalid health path/);
  assert.deepEqual(requests, []);
  assert.equal((await qualifyPublic(input, base, { healthPath: '/readyz' })).health, true);
  assert.equal(requests[0], '/readyz');
});

test('Gateway validation accepts active user/admin with identical grants and rejects inactive/unknown/client/extra or duplicate input', async () => {
  const host = makeDevice('host');
  assert.equal((await api(base, '/api/v1/devices/register', { method: 'POST', body: { v: 1, device: descriptor(host) }, token: 'unrecognized-token-value' })).status, 401);
  assert.equal((await api(base, '/api/v1/devices/register', { method: 'POST', body: { v: 1, device: descriptor(makeDevice('client')) }, token: accountA })).status, 403);
  assert.equal((await api(base, '/api/v1/devices/register', { method: 'POST', body: { v: 1, device: descriptor(host), gatewayOrigin: 'https://attacker.invalid' }, token: accountA })).status, 400);
  const duplicate = await fetch(`${base}/api/v1/devices/register`, { method: 'POST', headers: { Authorization: `Bearer ${accountA}`, 'Content-Type': 'application/json' }, body: `{"v":1,"v":1,"device":${JSON.stringify(descriptor(host))}}` });
  assert.equal(duplicate.status, 400);
  await app.close();
  await start({ gatewayFetch: async () => new Response(JSON.stringify({ code: 0, data: { id: 101, email: '101@example.com', status: 'active', role: 'admin' } })) });
  const admin = await registerHost(base, accountA);
  const adminDirectory = await api(base, '/api/v1/me', { token: admin.credentials!.accessToken, scope: admin.credentials!.accountScope });
  assert.equal(adminDirectory.status, 200);
  assert.equal(adminDirectory.data.role, 'host');
  assert.equal((await api(base, '/api/v1/admin/users', { token: admin.credentials!.accessToken, scope: admin.credentials!.accountScope })).status, 404);
  await app.close();
  await start({ gatewayFetch: async () => new Response(JSON.stringify({ code: 0, data: { id: 101, email: '101@example.com', status: 'active', role: 'unknown' } })) });
  assert.equal((await api(base, '/api/v1/devices/register', { method: 'POST', body: { v: 1, device: descriptor(host) }, token: accountA })).status, 401);
  await app.close();
  await start({ gatewayFetch: async () => new Response(JSON.stringify({ code: 0, data: { id: 101, email: '101@example.com', status: 'disabled', role: 'user' } })) });
  assert.equal((await api(base, '/api/v1/devices/register', { method: 'POST', body: { v: 1, device: descriptor(host) }, token: accountA })).status, 401);
});

test('scope is only a routing hint for HTTP and WebSocket authentication and cannot create an anonymous account', async () => {
  const host = await onlineHost(); const other = await onlineHost(accountB);
  assert.notEqual(host.credentials!.accountScope, other.credentials!.accountScope);
  assert.equal((await api(base, '/api/v1/me', { token: host.credentials!.accessToken })).status, 401);
  assert.equal((await api(base, '/api/v1/me', { token: host.credentials!.accessToken, scope: other.credentials!.accountScope })).status, 401);
  const before = readdirSync(path.join(temporary, 'accounts')).length;
  assert.equal((await api(base, '/api/v1/me', { token: host.credentials!.accessToken, scope: 'Z'.repeat(43) })).status, 401);
  assert.equal(readdirSync(path.join(temporary, 'accounts')).length, before);
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/ws/v1/connect`, { headers: { 'X-OPL-Account': other.credentials!.accountScope } });
  const wire = new Wire(socket); wires.push(wire); await once(socket, 'open');
  wire.send('hello', { role: 'host', deviceId: host.deviceId, accessToken: host.credentials!.accessToken, protocols: [1], capabilities: ['transport.relay'], clientVersion: '0.6.5' });
  assert.equal((await wire.next('error')).code, 'AUTH_INVALID'); await wire.closed();
});

test('invitations are online-host-only, expire, and restore only the exact enrollment response without rotating credentials', async () => {
  const offline = await registerHost(base, accountA);
  assert.equal((await invitation(offline)).status, 409);
  wires.push(await connectDevice(base, offline));
  const invite = await invitation(offline); assert.equal(invite.status, 200);
  const client = makeDevice('client');
  const first = await enrollBody(offline, invite.data.enrollmentToken, client); assert.equal(first.status, 200);
  const repeated = await enrollBody(offline, invite.data.enrollmentToken, client); assert.equal(repeated.status, 200); assert.deepEqual(repeated.data, first.data);
  const stolen = await enrollBody(offline, invite.data.enrollmentToken); assert.equal(stolen.status, 409);
  const expired = await invitation(offline);
  const now = Date.now(); mock.method(Date, 'now', () => now + 121_000);
  assert.equal((await enrollBody(offline, expired.data.enrollmentToken)).status, 410);
});

test('a client is bound to one host and no other host or client can inspect, move, enroll or revoke that grant', async () => {
  const first = await onlineHost(); const second = await onlineHost();
  const client = await enroll(base, first);
  const params = { scope: client.credentials!.accountScope, token: client.credentials!.accessToken };
  assert.equal((await api(base, `/api/v1/devices/${first.deviceId}`, params)).status, 200);
  assert.equal((await api(base, `/api/v1/devices/${second.deviceId}`, params)).status, 403);
  const directory = await api(base, '/api/v1/devices?limit=50', params);
  assert.deepEqual(directory.data.items.map((d: any) => d.deviceId), [first.deviceId]);
  assert.equal((await api(base, '/api/v1/link/invitations', { ...params, method: 'POST', body: { ttlSeconds: 120 } })).status, 403);
  assert.equal((await api(base, `/api/v1/link/devices/${client.deviceId}`, { method: 'DELETE', scope: second.credentials!.accountScope, token: second.credentials!.accessToken })).status, 403);
  const invite = await invitation(second);
  const moved = await enrollBody(second, invite.data.enrollmentToken, client); assert.equal(moved.status, 409);
  assert.equal((await api(base, `/api/v1/devices/${client.deviceId}`, { scope: second.credentials!.accountScope, token: second.credentials!.accessToken })).status, 403);
});

test('Gateway account discovery and enrollment authorize one compatible host and preserve end-to-end Noise', async () => {
  const host = await onlineHost(); const hostWire = wires.at(-1)!;
  const legacyHost = await onlineHost(); const anotherAccount = await onlineHost(accountB);
  const directory = () => api(base, '/api/v1/link/account/hosts', { token: accountA });
  const phone = makeDevice('client');
  assert.equal((await directory()).data.items.length, 0);
  assert.equal((await accountEnroll(host, phone)).status, 404);
  assert.equal((await advertise(host, true)).status, 200);
  assert.equal((await advertise(anotherAccount, true)).status, 200);
  const discovered = await directory();
  assert.deepEqual(discovered.data.accountScope, host.credentials!.accountScope);
  assert.equal(discovered.data.items.length, 1);
  assert.deepEqual(discovered.data.items[0], { deviceId: host.deviceId, name: host.name, platform: host.platform, identityKey: host.identityKey, online: true, lastSeenAt: discovered.data.items[0].lastSeenAt });
  assert.ok(discovered.data.items[0].lastSeenAt > 0);
  assert.equal((await api(base, '/api/v1/link/account/hosts', { token: accountA, scope: anotherAccount.credentials!.accountScope })).status, 403);
  assert.equal((await accountEnroll(anotherAccount, phone)).status, 404);
  const admitted = await accountEnroll(host, phone);
  assert.equal(admitted.status, 200); phone.credentials = admitted.data;
  assert.equal(admitted.data.hostDeviceId, host.deviceId);
  assert.deepEqual((await accountGrant(host, phone)).data, { authorized: true, identityKey: phone.identityKey });
  assert.equal((await accountGrant(legacyHost, phone)).status, 403);
  assert.equal((await accountGrant(anotherAccount, phone)).status, 403);
  const phoneWire = await connectDevice(base, phone); wires.push(phoneWire);
  await encryptedRoundTrip(host, phone, hostWire, phoneWire);
  const conflictingKey = makeDevice('client'); conflictingKey.deviceId = phone.deviceId;
  const reset = await accountEnroll(host, conflictingKey);
  assert.equal(reset.status, 409); assert.equal(reset.data.error.code, 'PEER_IDENTITY_MISMATCH');
  assert.deepEqual((await accountGrant(host, phone)).data, { authorized: true, identityKey: phone.identityKey });
  const qrClient = await enroll(base, host);
  assert.equal((await accountGrant(host, qrClient)).status, 403);
  assert.equal((await accountEnroll(host, qrClient)).status, 409);
  const signout = `/api/v1/link/account/session/${phone.deviceId}`;
  assert.equal((await api(base, signout, { method: 'DELETE', token: host.credentials!.accessToken, scope: phone.credentials!.accountScope })).status, 403);
  assert.deepEqual((await api(base, signout, { method: 'DELETE', token: phone.credentials!.accessToken, scope: phone.credentials!.accountScope })).data, { status: 'disconnected' });
  await phoneWire.closed();
  assert.equal((await api(base, '/api/v1/me', { token: phone.credentials!.accessToken, scope: phone.credentials!.accountScope })).status, 401);
  assert.equal((await accountGrant(host, phone)).status, 403);
  assert.equal((await accountEnroll(host, phone)).status, 200);
  assert.ok(!diskContents(temporary).includes(accountA));
});

test('two same-account hosts carry simultaneous independent encrypted sessions', async () => {
  const first = await onlineHost(); const firstWire = wires.at(-1)!;
  const second = await onlineHost(); const secondWire = wires.at(-1)!;
  const phoneFirst = makeDevice('client'); const phoneSecond = makeDevice('client');
  await Promise.all([advertise(first, true), advertise(second, true)]);
  const { data } = await api(base, '/api/v1/link/account/hosts', { token: accountA });
  assert.deepEqual(new Set(data.items.map((item: { deviceId: string }) => item.deviceId)), new Set([first.deviceId, second.deviceId]));
  const enrolled = await Promise.all([accountEnroll(first, phoneFirst), accountEnroll(second, phoneSecond)]);
  assert.deepEqual(enrolled.map(item => item.status), [200, 200]);
  phoneFirst.credentials = enrolled[0]!.data; phoneSecond.credentials = enrolled[1]!.data;
  assert.equal((await accountGrant(second, phoneFirst)).status, 403);
  const [phoneFirstWire, phoneSecondWire] = await Promise.all([connectDevice(base, phoneFirst), connectDevice(base, phoneSecond)]);
  wires.push(phoneFirstWire, phoneSecondWire);
  await Promise.all([
    encryptedRoundTrip(first, phoneFirst, firstWire, phoneFirstWire),
    encryptedRoundTrip(second, phoneSecond, secondWire, phoneSecondWire),
  ]);
  await advertise(first, false);
  await phoneFirstWire.closed();
  assert.equal(phoneSecondWire.socket.readyState, WebSocket.OPEN);
  assert.equal((await accountGrant(second, phoneSecond)).status, 200);
  await encryptedRoundTrip(second, phoneSecond, secondWire, phoneSecondWire);
});

test('account host opt-out terminates account sessions and revocation survives restart', async () => {
  const host = await onlineHost(); const firstWire = wires.at(-1)!;
  const phone = makeDevice('client');
  assert.equal((await advertise(host, true)).status, 200);
  assert.equal((await accountGrant(host, phone)).status, 403);
  const result = await accountEnroll(host, phone);
  assert.equal(result.status, 200); phone.credentials = result.data;
  const phoneWire = await connectDevice(base, phone); wires.push(phoneWire);
  await encryptedRoundTrip(host, phone, firstWire, phoneWire);
  const qr = await enroll(base, host);
  const qrWire = await connectDevice(base, qr); wires.push(qrWire);
  assert.equal((await advertise(host, false)).status, 200);
  await phoneWire.closed();
  assert.equal(qrWire.socket.readyState, WebSocket.OPEN);
  assert.equal((await accountGrant(host, phone)).status, 403);
  assert.equal((await accountEnroll(host, phone)).status, 404);
  const refresh = () => api(base, '/api/v1/auth/refresh', { method: 'POST', scope: phone.credentials!.accountScope, body: { deviceId: phone.deviceId, refreshToken: phone.credentials!.refreshToken } });
  assert.equal((await refresh()).status, 401);
  for (const wire of wires.splice(0)) wire.socket.terminate(); await app.close(); await start();
  assert.deepEqual((await api(base, '/api/v1/link/account/hosts', { token: accountA })).data.items, []);
  assert.equal((await advertise(host, true)).status, 200);
  const offline = await accountEnroll(host, phone);
  assert.equal(offline.status, 409); assert.equal(offline.data.error.code, 'HOST_OFFLINE');
  wires.push(await connectDevice(base, host));
  assert.equal((await accountEnroll(host, phone)).status, 200);
  const { accountScope: scope, accessToken: token } = host.credentials!;
  assert.equal((await api(base, `/api/v1/link/devices/${phone.deviceId}`, { method: 'DELETE', scope, token })).status, 200);
  assert.equal((await accountGrant(host, phone)).status, 403);
  const blocked = await accountEnroll(host, phone);
  assert.equal(blocked.status, 403); assert.equal(blocked.data.error.code, 'DEVICE_REVOKED');
});

test('explicit client revocation closes the socket and rejects refresh but does not consume a fresh invitation for a new identity', async () => {
  const host = await onlineHost(); const client = await enroll(base, host);
  const c = await connectDevice(base, client); wires.push(c);
  assert.equal((await api(base, `/api/v1/link/devices/${client.deviceId}`, { method: 'DELETE', scope: host.credentials!.accountScope, token: host.credentials!.accessToken })).status, 200);
  await c.closed();
  const refresh = await api(base, '/api/v1/auth/refresh', { method: 'POST', scope: client.credentials!.accountScope, body: { deviceId: client.deviceId, refreshToken: client.credentials!.refreshToken } });
  assert.equal(refresh.status, 403); assert.equal(refresh.data.error.code, 'DEVICE_REVOKED');
  const fresh = await invitation(host);
  const revoked = await enrollBody(host, fresh.data.enrollmentToken, client); assert.equal(revoked.status, 403); assert.equal(revoked.data.error.code, 'DEVICE_REVOKED');
  assert.equal((await enrollBody(host, fresh.data.enrollmentToken)).status, 200);
});

test('durable hashed credentials, grants and upstream refresh recovery survive service restart', async () => {
  const host = await onlineHost(); const client = await enroll(base, host);
  const first = await api(base, '/api/v1/auth/refresh', { method: 'POST', scope: client.credentials!.accountScope, body: { deviceId: client.deviceId, refreshToken: client.credentials!.refreshToken } });
  assert.equal(first.status, 200);
  const stored = diskContents(temporary);
  for (const value of [host.credentials!.accessToken, host.credentials!.refreshToken, client.credentials!.accessToken, client.credentials!.refreshToken, first.data.accessToken, first.data.refreshToken]) assert.ok(!stored.includes(value));
  for (const wire of wires.splice(0)) wire.socket.terminate(); await app.close(); await start();
  assert.equal((await api(base, '/api/v1/me', { scope: client.credentials!.accountScope, token: first.data.accessToken })).status, 200);
  const recovered = await api(base, '/api/v1/auth/refresh', { method: 'POST', scope: client.credentials!.accountScope, body: { deviceId: client.deviceId, refreshToken: client.credentials!.refreshToken } });
  assert.equal(recovered.status, 200); assert.deepEqual(recovered.data, first.data);
  assert.equal((await api(base, `/api/v1/devices/${host.deviceId}`, { scope: client.credentials!.accountScope, token: first.data.accessToken })).status, 200);
});

test('host registration cannot replace an existing key and HTTP requests remain bounded and same-origin', async () => {
  const host = await onlineHost(); const changed = makeDevice('host'); changed.deviceId = host.deviceId;
  const replacement = await api(base, '/api/v1/devices/register', { method: 'POST', token: accountA, body: { v: 1, device: descriptor(changed) } });
  assert.equal(replacement.status, 409); assert.equal(replacement.data.error.code, 'PEER_IDENTITY_MISMATCH');
  const crossOrigin = await fetch(`${base}/healthz`, { headers: { Origin: 'https://attacker.invalid' } }); assert.equal(crossOrigin.status, 403);
  const oversized = await fetch(`${base}/api/v1/devices/register`, { method: 'POST', headers: { Authorization: `Bearer ${accountA}` }, body: 'x'.repeat(17 * 1024) }); assert.equal(oversized.status, 413);
  const invalidUtf8 = await fetch(`${base}/api/v1/devices/register`, { method: 'POST', headers: { Authorization: `Bearer ${accountA}` }, body: new Uint8Array([0x7b, 0xff, 0x7d]) }); assert.equal(invalidUtf8.status, 400);
});

test('web origins must be trusted origins and cross-origin access is disabled by default', async () => {
  for (const value of ['http://remote.medopl.com', `${webOrigin}/path`, '*']) {
    assert.throws(() => createRelayService({ ...config, allowedWebOrigins: [value] }), /Invalid URL|trusted HTTPS origin/);
  }
  const response = await fetch(`${base}/healthz`, { headers: webHeaders });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  await response.body?.cancel();
});

test('unknown origins fail HTTP, preflight and WebSocket admission', async () => {
  await app.close(); await start({ allowedWebOrigins: [webOrigin] });
  const host = await registerHost(base, accountA);
  const untrusted = { ...webHeaders, Origin: 'https://evil.example' };
  for (const method of ['GET', 'OPTIONS']) {
    const response = await fetch(`${base}/healthz`, { method, headers: untrusted });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal((await response.json()).error.code, 'AUTH_INVALID');
  }
  const wsUrl = `${base.replace('http:', 'ws:')}/ws/v1/connect`;
  const protocols = ['opl-link.v1', `opl-account.${host.credentials!.accountScope}`];
  assert.equal(await rejectedUpgrade(new WebSocket(wsUrl, protocols, { headers: untrusted, handshakeTimeout: 5000 })), 403);

  for (const headers of [new Headers(), new Headers({ Origin: base })]) {
    const preflight = await fetch(`${base}/healthz`, { method: 'OPTIONS', headers });
    assert.equal(preflight.status, 403);
    await preflight.body?.cancel();
    headers.set('Sec-Fetch-Site', 'cross-site');
    const response = await fetch(`${base}/healthz`, { headers });
    assert.equal(response.status, 403);
    await response.body?.cancel();
  }
  const sameOrigin = await fetch(`${base}/healthz`, { headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers.get('Access-Control-Allow-Origin'), null);
  await sameOrigin.body?.cancel();
});

test('configured web origin receives CORS headers on preflight, health and authenticated API responses', async () => {
  await app.close(); await start({ allowedWebOrigins: [webOrigin] });
  const preflight = await fetch(`${base}/api/v1/auth/refresh`, {
    method: 'OPTIONS',
    headers: { ...webHeaders, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-opl-account' },
  });
  assertCors(preflight, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, POST, PUT, DELETE, OPTIONS');
  assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Authorization, Content-Type, X-OPL-Account');
  assert.equal(preflight.headers.get('Access-Control-Max-Age'), '600');
  assert.equal(preflight.headers.get('Cache-Control'), 'no-store');
  assert.equal(preflight.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(await preflight.text(), '');
  const health = await fetch(`${base}/healthz`, { headers: webHeaders });
  assertCors(health, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const host = await onlineHost(); const hostWire = wires.at(-1)!;
  assert.equal((await advertise(host, true)).status, 200);
  const client = makeDevice('client');
  const enrollment = await accountEnroll(host, client);
  assert.equal(enrollment.status, 200);
  client.credentials = enrollment.data;
  const clientWire = await connectDevice(base, client); wires.push(clientWire);
  const { accountScope, accessToken, refreshToken } = client.credentials!;
  const scopeHeaders = { ...webHeaders, 'X-OPL-Account': accountScope };
  const authHeaders = { ...scopeHeaders, Authorization: `Bearer ${accessToken}` };

  clientWire.send('connect.request', { hostDeviceId: host.deviceId, preferredTransports: ['relay'] });
  const { connectionId } = await hostWire.next('connect.incoming');
  hostWire.send('connect.accepted', { connectionId });
  await clientWire.next('connect.accepted');
  const turnUrl = `${base}/api/v1/turn/credentials?connection_id=${connectionId}`;
  const credentials = await fetch(turnUrl, { headers: authHeaders });
  assertCors(credentials, 200);
  assert.deepEqual(await credentials.json(), { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });

  const unauthorized = await fetch(turnUrl, { headers: scopeHeaders });
  assertCors(unauthorized, 401);
  assert.equal((await unauthorized.json()).error.code, 'AUTH_REQUIRED');
  const missing = await fetch(`${base}/api/v1/turn/credentials?connection_id=unknown`, { headers: authHeaders });
  assertCors(missing, 404);
  assert.equal((await missing.json()).error.code, 'CONNECTION_NOT_FOUND');

  const refresh = await fetch(`${base}/api/v1/auth/refresh`, {
    method: 'POST', headers: { ...scopeHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: client.deviceId, refreshToken }),
  });
  assertCors(refresh, 200);
  const refreshed = await refresh.json();
  assert.notEqual(refreshed.accessToken, accessToken);
  const signout = await fetch(`${base}/api/v1/link/account/session/${client.deviceId}`, {
    method: 'DELETE', headers: { ...scopeHeaders, Authorization: `Bearer ${refreshed.accessToken}` },
  });
  assertCors(signout, 200);
  assert.deepEqual(await signout.json(), { status: 'disconnected' });
  await clientWire.closed();
});

test('browser-style WebSocket negotiates opl-link.v1 and relays encrypted frames with a native host', async () => {
  await app.close(); await start({ allowedWebOrigins: [webOrigin] });
  const host = await onlineHost(); const hostWire = wires.at(-1)!;
  const client = await enroll(base, host);
  const { accountScope, accessToken } = client.credentials!;
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/ws/v1/connect`, ['opl-link.v1', `opl-account.${accountScope}`], {
    headers: webHeaders, handshakeTimeout: 5000,
  });
  const wire = new Wire(socket); wires.push(wire);
  await once(socket, 'open');
  assert.equal(socket.protocol, 'opl-link.v1');
  wire.send('hello', { role: client.role, deviceId: client.deviceId, accessToken, protocols: [1], capabilities: ['transport.relay'], clientVersion: client.clientVersion });
  await wire.next('hello.ack');
  await encryptedRoundTrip(host, client, hostWire, wire);
});

test('WebSocket upgrades reject ambiguous or invalid account scope offers', async () => {
  await app.close(); await start({ allowedWebOrigins: [webOrigin] });
  const host = await registerHost(base, accountA);
  const other = await registerHost(base, accountB);
  const wsUrl = `${base.replace('http:', 'ws:')}/ws/v1/connect`;
  const accountProtocol = `opl-account.${host.credentials!.accountScope}`;
  const otherScope = other.credentials!.accountScope;
  const protocols = ['opl-link.v1', accountProtocol];
  const options = { headers: webHeaders, handshakeTimeout: 5000 };
  assert.equal(await rejectedUpgrade(new WebSocket(wsUrl, [...protocols, `opl-account.${otherScope}`], options)), 403);
  assert.equal(await rejectedUpgrade(new WebSocket(wsUrl, protocols, {
    ...options, headers: { ...webHeaders, 'X-OPL-Account': otherScope },
  })), 403);
  for (const offer of [['opl-link.v1'], ['opl-link.v1', 'opl-account.invalid']]) {
    assert.equal(await rejectedUpgrade(new WebSocket(wsUrl, offer, options)), 403);
  }
  const withProtocolHeader = (value: string | string[]) => new WebSocket(wsUrl, protocols, {
    ...options,
    finishRequest(request) { request.setHeader('Sec-WebSocket-Protocol', value); request.end(); },
  });
  assert.equal(await rejectedUpgrade(withProtocolHeader(protocols)), 403);
  assert.equal(await rejectedUpgrade(withProtocolHeader([...protocols, accountProtocol].join(', '))), 400);
});

test('configured account capacity refuses only a new authenticated account', async () => {
  await app.close(); await start({ maxAccounts: 1 });
  const host = await registerHost(base, accountA);
  const rejected = await api(base, '/api/v1/devices/register', { method: 'POST', token: accountB, body: { v: 1, device: descriptor(makeDevice('host')) } });
  assert.equal(rejected.status, 429); assert.equal(rejected.data.error.code, 'CAPACITY_REACHED');
  assert.equal((await api(base, '/api/v1/me', { token: host.credentials!.accessToken, scope: host.credentials!.accountScope })).status, 200);
});

test('a reset while rejecting a raw upgrade closes only that socket and keeps the Relay available', async () => {
  const socket = new PassThrough();
  const request = { url: '/invalid', headers: {}, rawHeaders: [], socket } as unknown as IncomingMessage;
  app.server.emit('upgrade', request, socket, Buffer.alloc(0));
  assert.doesNotThrow(() => socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })));
  assert.equal(socket.destroyed, true);
  assert.equal((await fetch(base + '/healthz')).status, 200);
});

test('control upgrade requires an existing scope and the exact protocol route without credential query strings', async () => {
  const host = await registerHost(base, accountA);
  for (const suffix of ['/ws/v1/connect?token=secret', '/api/link/invoke']) {
    const ws = new WebSocket(`${base.replace('http:', 'ws:')}${suffix}`, { headers: { 'X-OPL-Account': host.credentials!.accountScope } });
    ws.on('error', () => {});
    const status = await new Promise<number>((resolve, reject) => { ws.once('unexpected-response', (_request, response) => { response.resume(); ws.terminate(); resolve(response.statusCode!); }); ws.once('open', () => reject(new Error('Invalid route upgraded.'))); });
    assert.equal(status, 403);
  }
});

test('the outer dispatcher bounds unauthenticated as well as authenticated sockets before they enter a Gateway', async () => {
  await app.close(); await start({ maxConnections: 1, maxConnectionsPerAccount: 1 });
  const host = await onlineHost();
  const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws/v1/connect`, { headers: { 'X-OPL-Account': host.credentials!.accountScope } });
  ws.on('error', () => {});
  const status = await new Promise<number>((resolve, reject) => { ws.once('unexpected-response', (_request, response) => { response.resume(); ws.terminate(); resolve(response.statusCode!); }); ws.once('open', () => reject(new Error('Capacity boundary was bypassed.'))); });
  assert.equal(status, 429);
  assert.equal((await api(base, '/healthz')).status, 200);
});

test('a late identity response cannot create a new account after the service has shut down', async () => {
  await app.close();
  let begin!: () => void, complete!: (response: Response) => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  const delayed = new Promise<Response>(resolve => { complete = resolve; });
  await start({ gatewayFetch: async () => { begin(); return delayed; } });
  const request = api(base, '/api/v1/devices/register', { method: 'POST', token: accountA, body: { v: 1, device: descriptor(makeDevice('host')) } }).catch(() => null);
  await started; await app.close();
  complete(new Response(JSON.stringify({ code: 0, data: { id: 101, email: '101@example.com', status: 'active', role: 'user' } })));
  await request; await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(readdirSync(path.join(temporary, 'accounts')), []);
});

test('invitation enrollment retries idempotently across service restart within TTL without writing raw tokens to disk', async () => {
  const host = await onlineHost();
  const invite = await invitation(host);
  assert.equal(invite.status, 200);
  const client = makeDevice('client');
  const first = await enrollBody(host, invite.data.enrollmentToken, client);
  assert.equal(first.status, 200);
  assert.ok(!diskContents(temporary).includes(first.data.accessToken));
  assert.ok(!diskContents(temporary).includes(first.data.refreshToken));

  for (const wire of wires.splice(0)) wire.socket.terminate();
  await app.close();
  await start();
  const retried = await enrollBody(host, invite.data.enrollmentToken, client);
  assert.equal(retried.status, 200);
  assert.equal(retried.data.hostDeviceId, host.deviceId);
  assert.ok(!diskContents(temporary).includes(retried.data.accessToken));
  assert.equal((await api(base, '/api/v1/me', { scope: retried.data.accountScope, token: retried.data.accessToken })).status, 200);
  assert.equal((await enrollBody(host, invite.data.enrollmentToken)).status, 409);
});
