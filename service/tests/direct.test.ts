import assert from 'node:assert/strict';
import test, { beforeEach, afterEach, mock } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once, EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { createRelayService, type RelayConfig } from '../src/relay.js';
import { requireHostGrant } from '../src/grant-control.js';
import type { Gateway } from '../vendor/dsh-remote/apps/server/src/gateway.js';
import { parseIceConfig } from '../vendor/dsh-remote/apps/server/src/ice.js';
import { createControlFrame } from '../vendor/dsh-remote/packages/protocol/src/index.js';
import { api, registerHost, enroll, encryptedRoundTrip, Wire, type TestDevice } from '../src/qualification.js';

const accountA = 'gateway-account-direct-a-credentials', accountB = 'gateway-account-direct-b-credentials';
const capabilities = ['transport.lan', 'transport.p2p', 'transport.turn', 'transport.relay'];
const turnSecret = 'task-only-turn-shared-secret-of-at-least-32-bytes';
const stun = { urls: 'stun:stun.cloudflare.com:3478' };
let directory: string, app: ReturnType<typeof createRelayService>, base: string, config: RelayConfig;
const wires: Wire[] = [];
const connected = new Map<TestDevice, Wire>();

async function start(ice?: RelayConfig['ice'], logLevel: RelayConfig['logLevel'] = 'silent') {
  app = createRelayService({ ...config, ice, logLevel }); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}
async function connect(device: TestDevice) {
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws/v1/connect', { headers: { 'X-OPL-Account': device.credentials!.accountScope } });
  const wire = new Wire(socket); wires.push(wire); connected.set(device, wire); await once(socket, 'open');
  wire.send('hello', { role: device.role, deviceId: device.deviceId, accessToken: device.credentials!.accessToken, protocols: [1], capabilities, clientVersion: device.clientVersion });
  return { wire, ack: await wire.next('hello.ack') };
}
async function pair(token = accountA) {
  const host = await registerHost(base, token); const h = await connect(host);
  const client = await enroll(base, host); const c = await connect(client);
  return { host, client, h: h.wire, c: c.wire, ack: c.ack };
}
async function request(ctx: Awaited<ReturnType<typeof pair>>, accept = true) {
  ctx.c.send('connect.request', { hostDeviceId: ctx.host.deviceId, preferredTransports: ['lan', 'p2p', 'turn', 'relay'] });
  const incoming = await ctx.h.next('connect.incoming');
  if (accept) { ctx.h.send('connect.accepted', { connectionId: incoming.connectionId }); await ctx.c.next('connect.accepted'); }
  return incoming;
}
const auth = (device: TestDevice) => ({ scope: device.credentials!.accountScope, token: device.credentials!.accessToken });
const credentials = (device: TestDevice, connectionId: string) => api(base, `/api/v1/turn/credentials?connection_id=${encodeURIComponent(connectionId)}`, auth(device));

beforeEach(async () => {
  directory = mkdtempSync(path.join(tmpdir(), 'opl-link-direct-test-'));
  config = { publicOrigin: 'http://127.0.0.1:0', dataDir: directory, serverSecret: randomBytes(32), allowInsecureLoopbackForTests: true, gatewayOrigin: 'https://gateway.example', gatewayFetch: async (_url, init) => {
    const id = (init.headers as Record<string, string>).Authorization === `Bearer ${accountA}` ? 101 : 202;
    return new Response(JSON.stringify({ code: 0, data: { id, email: `${id}@example.com`, status: 'active', role: 'user' } }));
  } };
  await start();
});
afterEach(async () => {
  const current = wires.splice(0); for (const wire of current) wire.socket.terminate(); connected.clear();
  await Promise.all(current.map(wire => wire.closed()));
  await app.close(); mock.restoreAll(); rmSync(directory, { recursive: true, force: true });
});

test('default STUN and negotiated LAN/P2P are available without advertising TURN', async () => {
  const ctx = await pair();
  assert.deepEqual(ctx.ack.capabilities, ['transport.lan', 'transport.p2p', 'transport.relay']);
  assert.equal(ctx.ack.webrtcFallbackTimeoutMs, 12000);
  const incoming = await request(ctx, false);
  assert.deepEqual(incoming.preferredTransports, ['lan', 'p2p', 'relay']);
  assert.equal((await credentials(ctx.client, incoming.connectionId)).status, 404);
  ctx.h.send('connect.accepted', { connectionId: incoming.connectionId }); await ctx.c.next('connect.accepted');
  for (const device of [ctx.host, ctx.client]) {
    const result = await credentials(device, incoming.connectionId);
    assert.equal(result.status, 200); assert.deepEqual(result.data, { iceServers: [stun] });
  }
  ctx.c.send('secure.handshake', { connectionId: incoming.connectionId, targetDeviceId: ctx.host.deviceId, step: 1, data: 'AA' }); await ctx.h.next('secure.handshake');
  assert.equal((await credentials(ctx.client, incoming.connectionId)).status, 200);
  ctx.h.send('secure.handshake', { connectionId: incoming.connectionId, targetDeviceId: ctx.client.deviceId, step: 2, data: 'AA' }); await ctx.c.next('secure.handshake');
  assert.equal((await credentials(ctx.client, incoming.connectionId)).status, 404);
});

test('ICE requires scoped device auth, active participants and the exact host grant with strict upstream query', async () => {
  const ctx = await pair(); const incoming = await request(ctx);
  const sibling = await pair(), foreign = await pair(accountB);
  const route = `/api/v1/turn/credentials?connection_id=${incoming.connectionId}`;
  assert.equal((await api(base, route, { scope: ctx.client.credentials!.accountScope })).status, 401);
  assert.equal((await api(base, route, { token: ctx.client.credentials!.accessToken })).status, 401);
  assert.equal((await api(base, route, { token: ctx.client.credentials!.accessToken, scope: foreign.client.credentials!.accountScope })).status, 401);
  for (const device of [sibling.host, sibling.client, foreign.host, foreign.client]) assert.equal((await credentials(device, incoming.connectionId)).status, 404);
  assert.equal((await credentials(ctx.client, randomUUID())).status, 404);
  for (const suffix of ['', '?connectionId=' + incoming.connectionId, '?connection_id=', '?connection_id=' + incoming.connectionId + '&extra=x', '?connection_id=' + incoming.connectionId + '&connection_id=' + incoming.connectionId]) assert.equal((await api(base, '/api/v1/turn/credentials' + suffix, auth(ctx.client))).status, 400);
  await api(base, `/api/v1/link/devices/${ctx.client.deviceId}`, { method: 'DELETE', ...auth(ctx.host) });
  await ctx.c.closed();
  assert.equal((await credentials(ctx.client, incoming.connectionId)).status, 401);
  assert.equal((await credentials(ctx.host, incoming.connectionId)).status, 404);
});

test('another same-account host receives no connect or ICE signaling for an ungranted client', async () => {
  const ctx = await pair(); const other = await pair();
  ctx.c.send('connect.request', { hostDeviceId: other.host.deviceId, preferredTransports: ['lan', 'p2p', 'relay'] });
  ctx.c.send('signal.ice', { connectionId: randomUUID(), targetDeviceId: other.host.deviceId, candidate: { candidate: 'candidate:1 1 UDP 1 203.0.113.7 40000 typ host' } });
  assert.equal((await ctx.c.next('error')).code, 'MEMBERSHIP_REQUIRED'); await ctx.c.closed();
  const nonce = randomUUID(); other.h.send('ping', { nonce }); await other.h.next('pong');
  assert.equal(other.h.messages.filter((frame) => frame.type === 'connect.incoming' || frame.type.startsWith('signal.')).length, 0);
  assert.equal((await credentials(other.host, randomUUID())).status, 404);
});

test('unmodified offer, answer, ICE and transport selection pass only within an authorized establishing connection; fresh Relay Noise still works', async () => {
  const ctx = await pair(); const { connectionId } = await request(ctx);
  const offer = { connectionId, targetDeviceId: ctx.host.deviceId, sdp: 'v=0\r\no=- 1 1 IN IP4 203.0.113.7\r\n' };
  ctx.c.send('signal.offer', offer); assert.deepEqual(await ctx.h.next('signal.offer'), offer);
  const answer = { connectionId, targetDeviceId: ctx.client.deviceId, sdp: 'v=0\r\no=- 2 1 IN IP4 203.0.113.8\r\n' };
  ctx.h.send('signal.answer', answer); assert.deepEqual(await ctx.c.next('signal.answer'), answer);
  const candidate = { connectionId, targetDeviceId: ctx.host.deviceId, candidate: { candidate: 'candidate:1 1 UDP 1 203.0.113.7 40000 typ host', sdpMid: '0', sdpMLineIndex: 0 } };
  ctx.c.send('signal.ice', candidate); assert.deepEqual(await ctx.h.next('signal.ice'), candidate);
  const selected = { connectionId, targetDeviceId: ctx.host.deviceId, transport: 'p2p' };
  ctx.c.send('transport.selected', selected); assert.deepEqual(await ctx.h.next('transport.selected'), selected);
  ctx.c.socket.terminate(); await ctx.c.closed();
  const replacement = await connect(ctx.client);
  await encryptedRoundTrip(ctx.host, ctx.client, ctx.h, replacement.wire);
});

test('a second connect.request replaces only the pending Direct link on the authenticated socket', async () => {
  const ctx = await pair();
  const { connectionId } = await request(ctx);
  await encryptedRoundTrip(ctx.host, ctx.client, ctx.h, ctx.c);
  const replaced = await ctx.c.next('error');
  assert.equal(replaced.code, 'CONNECTION_REPLACED');
  assert.equal(replaced.connectionId, connectionId);
  assert.deepEqual(await ctx.h.next('error'), replaced);
  assert.equal(ctx.c.socket.readyState, WebSocket.OPEN);
  assert.equal(ctx.h.socket.readyState, WebSocket.OPEN);
  assert.equal((await credentials(ctx.client, connectionId)).status, 404);
  // A late frame tied to the dropped link cannot poison the new Noise channel.
  ctx.c.send('signal.offer', { connectionId, targetDeviceId: ctx.host.deviceId, sdp: 'v=0' });
  const nonce = randomUUID();
  ctx.c.send('ping', { nonce });
  assert.equal((await ctx.c.next('pong')).nonce, nonce);
  assert.equal(ctx.c.messages.some(frame => frame.type === 'error'), false);
});

test('connect.request detects a quiet Host immediately while the quiet Client can still ping', async () => {
  const ctx = await pair();
  const liveNow = Date.now.bind(Date);
  mock.method(Date, 'now', () => liveNow() + 76_000);
  ctx.c.send('connect.request', { hostDeviceId: ctx.host.deviceId, preferredTransports: ['relay'] });
  assert.equal((await ctx.c.next('error')).code, 'HOST_OFFLINE');
  await ctx.h.closed();
  const nonce = randomUUID();
  ctx.c.send('ping', { nonce });
  assert.equal((await ctx.c.next('pong')).nonce, nonce);
  assert.equal(ctx.c.socket.readyState, WebSocket.OPEN);
});

test('configured TURN advertises capability and issues per-device short-lived coturn HMAC credentials without logging SDP, IP or secrets', async () => {
  await app.close();
  const logs: string[] = [];
  for (const method of ['info', 'warn', 'error'] as const) mock.method(console, method, (value: unknown) => { logs.push(String(value)); });
  await start(parseIceConfig({ DSH_SERVER_STUN_URLS: 'stun:stun.cloudflare.com:3478', DSH_SERVER_TURN_URLS: 'turn:turn.example.com:3478,turns:turn.example.com:5349', DSH_SERVER_TURN_SECRET: turnSecret, DSH_SERVER_TURN_TTL_SECONDS: '300' }), 'info');
  const ctx = await pair(); assert.ok(ctx.ack.capabilities.includes('transport.turn'));
  const { connectionId } = await request(ctx);
  const now = Date.now();
  for (const device of [ctx.host, ctx.client]) {
    const result = await credentials(device, connectionId); assert.equal(result.status, 200);
    assert.deepEqual(result.data.iceServers[0], stun);
    const turn = result.data.iceServers[1];
    assert.deepEqual(turn.urls, ['turn:turn.example.com:3478', 'turns:turn.example.com:5349']);
    const split = turn.username.indexOf(':');
    const expiry = Number(turn.username.slice(0, split));
    assert.equal(turn.username.slice(split + 1), device.deviceId);
    assert.ok(expiry >= Math.floor(now / 1000) + 299 && expiry <= Math.floor(Date.now() / 1000) + 300);
    assert.equal(turn.credential, createHmac('sha1', turnSecret).update(turn.username).digest('base64'));
    assert.ok(!JSON.stringify(result.data).includes(turnSecret));
  }
  const sdp = 'v=0\r\no=- 1 1 IN IP4 203.0.113.7\r\n';
  ctx.c.send('signal.offer', { connectionId, targetDeviceId: ctx.host.deviceId, sdp }); await ctx.h.next('signal.offer');
  ctx.c.send('signal.ice', { connectionId, targetDeviceId: ctx.host.deviceId, candidate: { candidate: 'candidate:1 1 UDP 1 203.0.113.7 40000 typ srflx' } }); await ctx.h.next('signal.ice');
  const selected = { connectionId, targetDeviceId: ctx.host.deviceId, transport: 'turn' };
  ctx.c.send('transport.selected', selected); assert.deepEqual(await ctx.h.next('transport.selected'), selected);
  assert.ok(!logs.join('\n').includes('203.0.113.7')); assert.ok(!logs.join('\n').includes(sdp)); assert.ok(!logs.join('\n').includes(turnSecret));
});

test('incomplete, weak or permanent TURN credentials fail startup before claiming TURN availability', () => {
  const baseline = parseIceConfig({ DSH_SERVER_STUN_URLS: stun.urls });
  assert.throws(() => createRelayService({ ...config, ice: { ...baseline, turnUrls: ['turn:turn.example.com:3478'] } }));
  assert.throws(() => createRelayService({ ...config, ice: { ...baseline, turnUrls: ['turn:turn.example.com:3478'], turnSecret: 'too-short' } }));
  assert.throws(() => createRelayService({ ...config, ice: { ...baseline, turnUrls: ['turn:turn.example.com:3478'], turnUsername: 'permanent', turnPassword: 'permanent' } }));
});

function boundary(upstream: (this: EventEmitter, raw: unknown, binary: boolean) => unknown, allowed = () => true) {
  const disconnects: string[] = [], sent: string[] = [];
  const peers = new Map<string, any>();
  const gateway = { peers, disconnect: (id: string) => { disconnects.push(id); peers.delete(id); } } as unknown as Gateway;
  requireHostGrant(gateway, allowed);
  const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send: (message: string) => sent.push(message) });
  socket.on('message', upstream);
  const peer = { id: 'client', role: 'client', ws: socket };
  peers.set(peer.id, peer);
  return { gateway, peers, peer, socket, disconnects, sent };
}
test('public registration boundary preserves listener binding and registration order and ignores replaced peer frames', () => {
  let calls = 0;
  const fixture = boundary(function (raw, binary) { assert.equal(this, fixture.socket); assert.equal(fixture.peers.get('client'), fixture.peer); assert.equal(binary, false); assert.equal(raw, message); calls++; });
  const message = JSON.stringify(createControlFrame('ping', { nonce: 'test' }));
  fixture.socket.emit('message', message, false); assert.equal(calls, 1);
  fixture.peers.set('client', { ...fixture.peer, ws: Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send() {} }).on('message', () => {}) });
  fixture.socket.emit('message', message, false); assert.equal(calls, 1); assert.deepEqual(fixture.disconnects, []);
});
test('public registration boundary contains sync or async listener errors without closing a replacement', async () => {
  for (const upstream of [() => { throw new Error('private upstream error'); }, async () => { throw new Error('private upstream error'); }]) {
    const f = boundary(upstream); f.socket.emit('message', JSON.stringify(createControlFrame('ping', { nonce: 'test' })), false);
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(f.disconnects, ['client']);
    assert.ok(!f.sent.join('').includes('private upstream error'));
  }
  let reject!: (error: Error) => void;
  const deferred = new Promise((_resolve, fail) => { reject = fail; });
  const f = boundary(() => deferred);
  f.socket.emit('message', JSON.stringify(createControlFrame('ping', { nonce: 'test' })), false);
  const replacement = { ...f.peer, ws: Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send() {} }).on('message', () => {}) };
  f.peers.set('client', replacement); reject(new Error('late old error'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.disconnects, []); assert.equal(f.peers.get('client'), replacement);
  assert.throws(() => f.peers.set('unsupported', { ...f.peer, ws: new EventEmitter() }));
});
