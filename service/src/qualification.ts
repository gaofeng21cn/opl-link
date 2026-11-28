import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createControlFrame, decodeControlFrame, type ControlFrame, type ControlFrameType, type AccountDeviceDescriptor } from '../vendor/dsh-remote/packages/protocol/src/index.js';
import { NoiseIkSession, createNoisePrologue, generateKeyPair, fromBase64Url, toBase64Url } from '../vendor/dsh-remote/packages/crypto/src/index.js';

export type TokenPair = { accessToken: string; refreshToken: string; accessTokenExpiresAt: number; refreshTokenExpiresAt: number };
export type Registration = TokenPair & { accountScope: string; serverUrl: string; hostDeviceId?: string };
export type TestDevice = AccountDeviceDescriptor & { keys: ReturnType<typeof generateKeyPair>; credentials?: Registration };
export type QualificationOptions = { healthPath?: '/healthz' | '/readyz' };

function selectedHealthPath(options: QualificationOptions = {}): '/healthz' | '/readyz' {
  const healthPath = options.healthPath ?? '/healthz';
  if (healthPath !== '/healthz' && healthPath !== '/readyz') throw new Error('Invalid health path.');
  return healthPath;
}

export function makeDevice(role: 'host' | 'client'): TestDevice {
  const keys = generateKeyPair();
  return { deviceId: randomUUID(), name: `OPL Link ${role} qualification`, role, platform: 'node', identityKey: keys.publicKey, clientVersion: '0.6.5', keys };
}
export function descriptor(device: TestDevice): AccountDeviceDescriptor {
  const { keys: _keys, credentials: _credentials, ...value } = device; return value;
}
export async function api(origin: string, route: string, options: { method?: string; body?: unknown; token?: string; scope?: string } = {}) {
  const response = await fetch(`${origin}${route}`, {
    method: options.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}), ...(options.scope ? { 'X-OPL-Account': options.scope } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  if (text.length > 1024 * 1024) throw new Error('Unexpected response size.');
  const data = JSON.parse(text) as any;
  return { status: response.status, data };
}
export class Wire {
  readonly messages: ControlFrame[] = [];
  constructor(readonly socket: WebSocket) {
    socket.on('message', value => {
      try { this.messages.push(decodeControlFrame(value.toString())); }
      catch { socket.close(1002, 'INVALID_MESSAGE'); }
    });
    socket.on('error', () => {});
  }
  send(type: ControlFrameType, payload: unknown): void { this.socket.send(JSON.stringify(createControlFrame(type, payload))); }
  async next(type: ControlFrameType, timeout = 5000): Promise<any> {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const index = this.messages.findIndex(frame => frame.type === type);
      if (index >= 0) return this.messages.splice(index, 1)[0]!.payload;
      if (this.socket.readyState === WebSocket.CLOSED) throw new Error('Connection closed before expected frame.');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Expected frame did not arrive.');
  }
  async closed(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    await Promise.race([once(this.socket, 'close').then(() => {}), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Connection remained open.')), 3000).unref())]);
  }
}
export async function connectDevice(origin: string, device: TestDevice, credentials = device.credentials!): Promise<Wire> {
  const url = new URL('/ws/v1/connect', origin); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url, { headers: { 'X-OPL-Account': credentials.accountScope }, handshakeTimeout: 5000 });
  const wire = new Wire(socket);
  await once(socket, 'open');
  wire.send('hello', { role: device.role, deviceId: device.deviceId, accessToken: credentials.accessToken, protocols: [1], capabilities: ['transport.relay'], clientVersion: device.clientVersion });
  await wire.next('hello.ack');
  return wire;
}
export async function registerHost(origin: string, token: string): Promise<TestDevice> {
  const host = makeDevice('host');
  const result = await api(origin, '/api/v1/devices/register', { method: 'POST', body: { v: 1, device: descriptor(host) }, token });
  assert.equal(result.status, 200); host.credentials = result.data; return host;
}
export async function enroll(origin: string, host: TestDevice): Promise<TestDevice> {
  const invite = await api(origin, '/api/v1/link/invitations', { method: 'POST', body: { ttlSeconds: 120 }, token: host.credentials!.accessToken, scope: host.credentials!.accountScope });
  assert.equal(invite.status, 200);
  const client = makeDevice('client');
  const result = await api(origin, '/api/v1/link/enroll', { method: 'POST', body: { enrollmentToken: invite.data.enrollmentToken, device: descriptor(client) }, scope: host.credentials!.accountScope });
  assert.equal(result.status, 200); client.credentials = result.data; return client;
}

export async function encryptedRoundTrip(host: TestDevice, client: TestDevice, h: Wire, c: Wire): Promise<void> {
  c.send('connect.request', { hostDeviceId: host.deviceId, preferredTransports: ['relay'] });
  const incoming = await h.next('connect.incoming');
  assert.equal(incoming.clientDeviceId, client.deviceId); assert.equal(incoming.clientIdentityKey, client.identityKey);
  h.send('connect.accepted', { connectionId: incoming.connectionId });
  const accepted = await c.next('connect.accepted');
  const connectionId = accepted.connectionId as string;
  const prologue = createNoisePrologue(connectionId, host.deviceId, client.deviceId);
  const initiator = new NoiseIkSession({ role: 'initiator', localPrivateKey: client.keys.privateKey, localPublicKey: client.identityKey, remotePublicKey: host.identityKey, prologue });
  const responder = new NoiseIkSession({ role: 'responder', localPrivateKey: host.keys.privateKey, localPublicKey: host.identityKey, remotePublicKey: client.identityKey, prologue });
  try {
    c.send('secure.handshake', { connectionId, targetDeviceId: host.deviceId, step: 1, data: toBase64Url(initiator.writeHandshake()) });
    responder.readHandshake(fromBase64Url((await h.next('secure.handshake')).data));
    h.send('secure.handshake', { connectionId, targetDeviceId: client.deviceId, step: 2, data: toBase64Url(responder.writeHandshake()) });
    initiator.readHandshake(fromBase64Url((await c.next('secure.handshake')).data));
    const request = new TextEncoder().encode('OPL_LINK_RELAY_REQUEST');
    c.send('relay', { connectionId, targetDeviceId: host.deviceId, counter: 0, ciphertext: toBase64Url(initiator.encrypt(request)) });
    assert.deepEqual(responder.decrypt(fromBase64Url((await h.next('relay')).ciphertext)), request);
    const response = new TextEncoder().encode('OPL_LINK_RELAY_RESPONSE');
    h.send('relay', { connectionId, targetDeviceId: client.deviceId, counter: 0, ciphertext: toBase64Url(responder.encrypt(response)) });
    assert.deepEqual(initiator.decrypt(fromBase64Url((await c.next('relay')).ciphertext)), response);
  } finally { initiator.destroy(); responder.destroy(); }
}

export async function qualifyPublic(input: { gatewayAccessToken: string; otherAccountAccessToken: string }, origin = 'https://link.medopl.com', options: QualificationOptions = {}) {
  const healthPath = selectedHealthPath(options);
  const wires: Wire[] = []; const hosts: TestDevice[] = []; const clients: Array<{ host: TestDevice; client: TestDevice }> = [];
  try {
    assert.equal((await api(origin, healthPath)).status, 200);
    const host = await registerHost(origin, input.gatewayAccessToken); hosts.push(host);
    const h = await connectDevice(origin, host); wires.push(h);
    const client = await enroll(origin, host); clients.push({ host, client });
    const c = await connectDevice(origin, client); wires.push(c);
    await encryptedRoundTrip(host, client, h, c);
    const otherHost = await registerHost(origin, input.otherAccountAccessToken); hosts.push(otherHost);
    assert.notEqual(otherHost.credentials!.accountScope, host.credentials!.accountScope);
    const otherWire = await connectDevice(origin, otherHost); wires.push(otherWire);
    const otherClient = await enroll(origin, otherHost); clients.push({ host: otherHost, client: otherClient });
    const other = await connectDevice(origin, otherClient); wires.push(other);
    const forbidden = await api(origin, `/api/v1/devices/${host.deviceId}`, { token: otherClient.credentials!.accessToken, scope: otherClient.credentials!.accountScope });
    assert.ok([401, 403, 404].includes(forbidden.status));
    other.send('connect.request', { hostDeviceId: host.deviceId, preferredTransports: ['relay'] });
    assert.equal((await other.next('error')).code, 'HOST_OFFLINE');
    const hostAuth = { token: host.credentials!.accessToken, scope: host.credentials!.accountScope };
    const discovery = '/api/v1/link/account/hosts';
    const accountPhone = makeDevice('client');
    const accountEnroll = (token: string) => api(origin, '/api/v1/link/account/enroll', {
      method: 'POST', token, body: { hostDeviceId: host.deviceId, device: descriptor(accountPhone) },
    });
    const publish = (enabled: boolean) => api(origin, '/api/v1/link/account/host', { method: 'PUT', body: { enabled }, ...hostAuth });
    assert.deepEqual((await publish(true)).data, { enabled: true });
    const discovered = await api(origin, discovery, { token: input.gatewayAccessToken });
    assert.equal(discovered.status, 200);
    assert.ok(discovered.data.items.some((item: AccountDeviceDescriptor & { online: boolean }) =>
      item.deviceId === host.deviceId && item.identityKey === host.identityKey && item.online));
    const isolated = await api(origin, discovery, { token: input.otherAccountAccessToken });
    assert.equal(isolated.status, 200);
    assert.ok(!isolated.data.items.some((item: AccountDeviceDescriptor) => item.deviceId === host.deviceId));
    assert.equal((await accountEnroll(input.otherAccountAccessToken)).status, 404);
    const accountEnrollment = await accountEnroll(input.gatewayAccessToken);
    assert.equal(accountEnrollment.status, 200);
    accountPhone.credentials = accountEnrollment.data;
    clients.push({ host, client: accountPhone });
    const accountWire = await connectDevice(origin, accountPhone); wires.push(accountWire);
    await encryptedRoundTrip(host, accountPhone, h, accountWire);
    assert.deepEqual((await api(origin, `/api/v1/link/account/grants/${accountPhone.deviceId}`, hostAuth)).data,
      { authorized: true, identityKey: accountPhone.identityKey });
    assert.deepEqual((await publish(false)).data, { enabled: false });
    await accountWire.closed();
    assert.equal((await accountEnroll(input.gatewayAccessToken)).status, 404);
    const revoked = await api(origin, `/api/v1/link/devices/${client.deviceId}`, { method: 'DELETE', token: host.credentials!.accessToken, scope: host.credentials!.accountScope });
    assert.equal(revoked.status, 200); await c.closed();
    const after = await api(origin, '/api/v1/me', { token: client.credentials!.accessToken, scope: client.credentials!.accountScope });
    assert.ok([401, 403].includes(after.status));
    return { schema: 'opl_link_public_qualification.v1', ok: true, origin, health: true, wssRelay: true, encryptedRoundTrip: true, accountIsolation: true, revocationClosesConnection: true };
  } finally {
    for (const { host, client } of clients) await api(origin, `/api/v1/link/devices/${client.deviceId}`, { method: 'DELETE', token: host.credentials!.accessToken, scope: host.credentials!.accountScope }).catch(() => {});
    for (const host of hosts) {
      const auth = { token: host.credentials!.accessToken, scope: host.credentials!.accountScope };
      await api(origin, '/api/v1/link/account/host', { method: 'PUT', body: { enabled: false }, ...auth }).catch(() => {});
      await api(origin, '/api/v1/devices/self', { method: 'DELETE', ...auth }).catch(() => {});
    }
    for (const wire of wires) wire.socket.terminate();
  }
}
