import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { api, connectDevice, descriptor, enroll, makeDevice, registerHost, Wire, type TestDevice } from '../src/qualification.js';
import { createRelayService } from '../src/relay.js';
import { MAX_CONTROL_FRAME_BYTES } from '../vendor/dsh-remote/packages/protocol/src/index.js';

const accountA = 'fixture-gateway-account-one';
const accountB = 'fixture-gateway-account-two';
const auth = (device: TestDevice) => ({ scope: device.credentials!.accountScope, token: device.credentials!.accessToken });

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'opl-evil-relay-'));
  const app = createRelayService({
    publicOrigin: 'http://127.0.0.1:0', dataDir: directory, serverSecret: randomBytes(32),
    allowInsecureLoopbackForTests: true, logLevel: 'silent',
    gatewayFetch: async (_url, init) => {
      const token = new Headers(init?.headers).get('authorization');
      const id = token === 'Bearer ' + accountA ? 1 : token === 'Bearer ' + accountB ? 2 : undefined;
      return id ? Response.json({ code: 0, data: { id, email: id + '@example.test', status: 'active', role: 'user' } })
        : Response.json({ code: 401 }, { status: 401 });
    },
  });
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + (app.server.address() as { port: number }).port;
  async function connect(device: TestDevice) {
    const wire = await connectDevice(origin, device);
    sockets.push(wire.socket);
    return wire;
  }
  async function onlineHost(account = accountA) {
    const host = await registerHost(origin, account);
    return { host, wire: await connect(host) };
  }
  async function open(scope: string) {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/connect', { headers: { 'X-OPL-Account': scope } });
    sockets.push(socket);
    const wire = new Wire(socket);
    await once(socket, 'open');
    return wire;
  }
  return { origin, onlineHost, open, connect };
}

test('Relay enforces account, device identity and role boundaries', async t => {
  const { origin, onlineHost, open } = await fixture(t);
  const { host } = await onlineHost();
  const { host: other } = await onlineHost(accountB);
  const client = await enroll(origin, host);
  const { scope, token } = auth(host);
  assert.equal((await api(origin, '/api/v1/me', { scope: auth(other).scope, token })).status, 401);
  assert.equal((await api(origin, '/api/v1/devices', auth(host))).status, 403);
  assert.equal((await api(origin, '/api/v1/devices/register', { method: 'POST', token: auth(client).token,
    body: { v: 1, device: descriptor(makeDevice('host')) } })).status, 401);
  assert.equal((await api(origin, '/api/v1/link/account/grants/' + client.deviceId, auth(client))).status, 403);
  assert.equal((await api(origin, '/api/v1/link/account/hosts', { scope: auth(other).scope, token: accountA })).status, 403);

  const hello = { role: 'host', deviceId: host.deviceId, accessToken: token, protocols: [1], capabilities: ['transport.relay'], clientVersion: host.clientVersion };
  for (const [targetScope, fields] of [
    [auth(other).scope, hello],
    [scope, { ...hello, role: 'client' }],
    [scope, { ...hello, deviceId: other.deviceId }],
    [scope, { ...hello, accessToken: randomBytes(32).toString('base64url') }],
  ] as const) {
    const wire = await open(targetScope);
    wire.send('hello', fields);
    assert.equal((await wire.next('error')).code, 'AUTH_INVALID');
    await wire.closed();
  }
  const directory = await api(origin, '/api/v1/devices', auth(client));
  assert.equal(directory.status, 200);
  assert.deepEqual(directory.data.items.map((item: { deviceId: string }) => item.deviceId), [host.deviceId]);
  assert.equal((await api(origin, '/api/v1/me', auth(other))).status, 200);
});

test('Relay rejects invalid control messages without disconnecting an authenticated Host', async t => {
  const { onlineHost, open } = await fixture(t);
  const { host, wire: legitimate } = await onlineHost();
  for (const raw of ['{', JSON.stringify({ v: 1, id: 'fixture', timestamp: Date.now(), type: 'ping',
    payload: { nonce: 'x'.repeat(MAX_CONTROL_FRAME_BYTES) } })]) {
    const wire = await open(auth(host).scope);
    wire.socket.send(raw);
    assert.equal((await wire.next('error')).code, 'INVALID_MESSAGE');
    await wire.closed();
  }
  legitimate.send('ping', { nonce: 'fixture-ping' });
  assert.equal((await legitimate.next('pong')).nonce, 'fixture-ping');
});

test('Relay keeps one listener per device and rejects rebinding an existing Host grant', async t => {
  const { origin, onlineHost, connect } = await fixture(t);
  const { host, wire } = await onlineHost();
  const { host: other } = await onlineHost();
  const client = await enroll(origin, host);
  const replacement = await connect(host);
  await wire.closed();
  assert.equal(replacement.socket.readyState, WebSocket.OPEN);

  const invitation = await api(origin, '/api/v1/link/invitations', { method: 'POST', ...auth(other), body: { ttlSeconds: 120 } });
  assert.equal(invitation.status, 200);
  const denied = await api(origin, '/api/v1/link/enroll', { method: 'POST', scope: auth(other).scope,
    body: { enrollmentToken: invitation.data.enrollmentToken, device: descriptor(client) } });
  assert.equal(denied.status, 409);
  assert.equal((await api(origin, '/api/v1/devices/' + host.deviceId, auth(client))).status, 200);
  assert.equal((await api(origin, '/api/v1/devices/' + other.deviceId, auth(client))).status, 403);
});
