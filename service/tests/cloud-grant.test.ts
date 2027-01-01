import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createRelayService, type RelayConfig } from '../src/relay.js';
import { api, connectDevice, descriptor, makeDevice, encryptedRoundTrip, Wire, type TestDevice } from '../src/qualification.js';

function signGrantToken(options: {
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'];
  kid?: string;
  iss?: string;
  aud?: string;
  service?: string;
  scope?: string;
  sub?: string;
  email?: string;
  role?: string;
  iat?: number;
  exp?: number;
  jti?: string;
  limits?: unknown;
}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({
    alg: 'EdDSA',
    typ: 'JWT',
    ...(options.kid ? { kid: options.kid } : {}),
  })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: options.iss ?? 'https://cloud.example.test',
    sub: options.sub ?? '1042',
    email: options.email ?? 'user@example.test',
    aud: options.aud ?? 'opl-link-relay',
    service: options.service ?? 'link_relay',
    scope: options.scope ?? 'console:login',
    role: options.role ?? 'user',
    ...(options.limits !== undefined ? { limits: options.limits } : {}),
    iat: options.iat ?? now - 5,
    exp: options.exp ?? now + 115,
    jti: options.jti ?? 'grant-jti-1',
  })).toString('base64url');
  const input = Buffer.from(`${header}.${claims}`, 'ascii');
  const sig = sign(null, input, options.privateKey).toString('base64url');
  return `${header}.${claims}.${sig}`;
}

let tempDir: string;
let app: ReturnType<typeof createRelayService> | undefined;
let jwksServer: Server | undefined;
const wires: Wire[] = [];

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'opl-link-grant-test-'));
});

afterEach(async () => {
  for (const wire of wires.splice(0)) wire.socket.terminate();
  if (app) {
    await app.close();
    app = undefined;
  }
  if (jwksServer) {
    await new Promise<void>(resolve => jwksServer!.close(() => resolve()));
    jwksServer = undefined;
  }
  rmSync(tempDir, { recursive: true, force: true });
});

async function startService(overrides: Partial<RelayConfig>) {
  app = createRelayService({
    publicOrigin: 'http://127.0.0.1:0',
    dataDir: tempDir,
    serverSecret: randomBytes(32),
    gatewayOrigin: 'https://gateway.example.test',
    allowInsecureLoopbackForTests: true,
    logLevel: 'silent',
    ...overrides,
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  return `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}

test('Cloud Ed25519 grant_token authenticates control-plane routes offline via JWKS with kid rotation and zero Gateway HTTP calls', async () => {
  const key1 = generateKeyPairSync('ed25519');
  const key2 = generateKeyPairSync('ed25519');
  const jwk1 = { ...(key1.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), alg: 'EdDSA', use: 'sig', kid: 'kid-1' };
  const jwk2 = { ...(key2.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), alg: 'EdDSA', use: 'sig', kid: 'kid-2' };
  let activeKeys = [jwk1];

  jwksServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: activeKeys }));
  });
  jwksServer.listen(0, '127.0.0.1');
  await once(jwksServer, 'listening');
  const jwksOrigin = `http://127.0.0.1:${(jwksServer.address() as { port: number }).port}`;

  let gatewayCalls = 0;
  const origin = await startService({
    cloudGrant: {
      issuer: 'https://cloud.example.test',
      jwksUrl: `${jwksOrigin}/.well-known/opl-grant-jwks.json`,
      allowGatewayFallback: false,
      refreshCooldownMs: 0,
    },
    gatewayFetch: async () => {
      gatewayCalls += 1;
      throw new Error('Gateway must never be contacted for Ed25519 service-grant auth');
    },
  });

  const hostToken = signGrantToken({ privateKey: key1.privateKey, kid: 'kid-1', scope: 'device:enroll' });
  const host = await registerHostWithToken(origin, hostToken);
  wires.push(await connectDevice(origin, host));
  const advertiseRes = await api(origin, '/api/v1/link/account/host', {
    method: 'PUT',
    body: { enabled: true },
    scope: host.credentials!.accountScope,
    token: host.credentials!.accessToken,
  });
  assert.equal(advertiseRes.status, 200);

  // Rotate signing key on JWKS (kid-2) and mint a client console:login grant token
  activeKeys = [jwk1, jwk2];
  const clientToken = signGrantToken({ privateKey: key2.privateKey, kid: 'kid-2', scope: 'console:login' });
  const discovered = await api(origin, '/api/v1/link/account/hosts', { token: clientToken });
  assert.equal(discovered.status, 200);
  assert.equal(discovered.data.accountScope, host.credentials!.accountScope);
  assert.equal(discovered.data.items.length, 1);

  const phone = makeDevice('client');
  const enrolled = await api(origin, '/api/v1/link/account/enroll', {
    method: 'POST',
    body: { hostDeviceId: host.deviceId, device: descriptor(phone) },
    token: clientToken,
  });
  assert.equal(enrolled.status, 200);
  phone.credentials = enrolled.data;

  const phoneWire = await connectDevice(origin, phone);
  wires.push(phoneWire);
  await encryptedRoundTrip(host, phone, wires[0]!, phoneWire);

  // Legacy bearer rejected immediately without touching Gateway
  assert.equal((await api(origin, '/api/v1/link/account/hosts', { token: 'legacy-gateway-opaque-bearer-value' })).status, 401);
  assert.equal(gatewayCalls, 0);
});

test('Cloud grant verifier rejects bad signature, expired TTL, wrong aud/service/iss/sub and supports dual-mode migration fallback', async () => {
  const signer = generateKeyPairSync('ed25519');
  const rogue = generateKeyPairSync('ed25519');
  const publicKeyPem = signer.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const now = Math.floor(Date.now() / 1000);

  const origin = await startService({
    cloudGrant: {
      issuer: 'https://cloud.example.test',
      publicKeyRaw: publicKeyPem,
      allowGatewayFallback: true,
    },
    gatewayFetch: async (_url, init) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      if (auth === 'Bearer legacy-gateway-bearer-token') {
        return new Response(JSON.stringify({
          code: 0,
          data: { id: 1042, email: 'user@example.test', status: 'active', role: 'user' },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 401 }), { status: 401 });
    },
  });

  const badTokens = [
    signGrantToken({ privateKey: rogue.privateKey }),
    signGrantToken({ privateKey: signer.privateKey, iat: now - 300, exp: now - 120 }),
    signGrantToken({ privateKey: signer.privateKey, aud: 'opl-netfleet-cloud' }),
    signGrantToken({ privateKey: signer.privateKey, service: 'netfleet_cloud' }),
    signGrantToken({ privateKey: signer.privateKey, iss: 'https://evil.example.test' }),
    signGrantToken({ privateKey: signer.privateKey, sub: 'not-numeric-actor' }),
    signGrantToken({ privateKey: signer.privateKey, scope: 'admin:all' }),
  ];
  for (const token of badTokens) {
    assert.equal((await api(origin, '/api/v1/link/account/hosts', { token })).status, 401);
  }

  // Dual-mode preserves exact tenant accountScope continuity between legacy Gateway bearer and Cloud grant_token
  const legacyRes = await api(origin, '/api/v1/link/account/hosts', { token: 'legacy-gateway-bearer-token' });
  assert.equal(legacyRes.status, 200);
  const grantToken = signGrantToken({ privateKey: signer.privateKey, sub: '1042' });
  const grantRes = await api(origin, '/api/v1/link/account/hosts', { token: grantToken });
  assert.equal(grantRes.status, 200);
  assert.equal(grantRes.data.accountScope, legacyRes.data.accountScope);
});

async function registerHostWithToken(origin: string, token: string): Promise<TestDevice> {
  const host = makeDevice('host');
  const res = await api(origin, '/api/v1/devices/register', {
    method: 'POST',
    body: { v: 1, device: descriptor(host) },
    token,
  });
  assert.equal(res.status, 200);
  host.credentials = res.data;
  return host;
}

test('Cloud grant rejects malformed limits and enforces two-tier Remote control vs metered Relay/TURN forwarding', async () => {
  const signer = generateKeyPairSync('ed25519');
  const pem = signer.publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const origin = await startService({
    cloudGrant: {
      issuer: 'https://cloud.example.test',
      audience: 'opl-link-relay',
      service: 'link_relay',
      publicKeyRaw: pem,
      allowGatewayFallback: false,
    },
    ice: {
      stunUrls: ['stun:stun.example.test:3478'],
      turnUrls: ['turn:turn.example.test:3478', 'turns:turns.example.test:5349'],
      turnSecret: 'turn-shared-secret-with-at-least-32-bytes',
      turnUsername: undefined,
      turnPassword: undefined,
      turnTtlSeconds: 300,
    },
  });

  // Malformed limits claims fail authentication cleanly.
  for (const badLimits of ['invalid', ['relay'], { relay_data_enabled: 'yes' }, { turn_enabled: 1 }]) {
    const badToken = signGrantToken({ privateKey: signer.privateKey, sub: '2048', limits: badLimits });
    assert.equal((await api(origin, '/api/v1/link/account/hosts', { token: badToken })).status, 401);
  }

  // Active account with Remote control enabled and Relay/TURN disabled.
  const remoteOnlyToken = signGrantToken({
    privateKey: signer.privateKey,
    sub: '2048',
    limits: { relay_data_enabled: false, turn_enabled: false },
  });
  const host = await registerHostWithToken(origin, remoteOnlyToken);
  const enableHost = await api(origin, '/api/v1/link/account/host', {
    method: 'PUT',
    body: { enabled: true },
    token: host.credentials!.accessToken,
    scope: host.credentials!.accountScope,
  });
  assert.equal(enableHost.status, 200);

  const h = await connectDevice(origin, host);
  wires.push(h);

  const hostsList = await api(origin, '/api/v1/link/account/hosts', { token: remoteOnlyToken });
  assert.equal(hostsList.status, 200);
  assert.equal(hostsList.data.items.length, 1);

  const client = makeDevice('client');
  const enrollRes = await api(origin, '/api/v1/link/account/enroll', {
    method: 'POST',
    body: { hostDeviceId: host.deviceId, device: descriptor(client) },
    token: remoteOnlyToken,
  });
  assert.equal(enrollRes.status, 200);
  client.credentials = enrollRes.data;

  const c = await connectDevice(origin, client);
  wires.push(c);

  // Relay-only connect.request is denied with RELAY_NOT_ENTITLED without disconnecting client or host.
  c.send('connect.request', { hostDeviceId: host.deviceId, preferredTransports: ['relay'] });
  const relayOnlyDenied = await c.next('error');
  assert.equal(relayOnlyDenied.code, 'RELAY_NOT_ENTITLED');
  assert.equal(relayOnlyDenied.retryable, false);

  // Control plane LAN/P2P + public STUN still work.
  c.send('connect.request', { hostDeviceId: host.deviceId, preferredTransports: ['lan', 'p2p', 'relay'] });
  const incoming = await h.next('connect.incoming');
  h.send('connect.accepted', { connectionId: incoming.connectionId });
  const accepted = await c.next('connect.accepted');
  const connectionId = accepted.connectionId as string;

  const iceRes = await api(origin, `/api/v1/turn/credentials?connection_id=${encodeURIComponent(connectionId)}`, {
    token: client.credentials!.accessToken,
    scope: client.credentials!.accountScope,
  });
  assert.equal(iceRes.status, 200);
  const urls = (iceRes.data.iceServers as Array<{ urls: string | string[] }>).flatMap(s => Array.isArray(s.urls) ? s.urls : [s.urls]);
  assert.deepEqual(urls, ['stun:stun.example.test:3478']);

  // Disallowed transport.selected ('turn' / 'relay') and relay forwarding frames return RELAY_NOT_ENTITLED while keeping Host alive.
  for (const transport of ['turn', 'relay'] as const) {
    c.send('transport.selected', { connectionId, targetDeviceId: host.deviceId, transport });
    const errFrame = await c.next('error');
    assert.equal(errFrame.code, 'RELAY_NOT_ENTITLED');
    assert.equal(errFrame.retryable, false);
    assert.equal(errFrame.connectionId, connectionId);
  }
  c.send('relay', { connectionId, targetDeviceId: host.deviceId, counter: 0, ciphertext: 'AAAA' });
  const relayFrameErr = await c.next('error');
  assert.equal(relayFrameErr.code, 'RELAY_NOT_ENTITLED');
  assert.equal(relayFrameErr.retryable, false);

  h.send('ping', { nonce: 'host-alive-check' });
  assert.equal((await h.next('pong')).nonce, 'host-alive-check');

  // Re-authenticating with full Relay/TURN entitlement immediately enables TURN URLs and WSS relay forwarding.
  const entitledToken = signGrantToken({
    privateKey: signer.privateKey,
    sub: '2048',
    limits: { relay_data_enabled: true, turn_enabled: true },
  });
  const upgradedHosts = await api(origin, '/api/v1/link/account/hosts', { token: entitledToken });
  assert.equal(upgradedHosts.status, 200);

  const upgradedIce = await api(origin, `/api/v1/turn/credentials?connection_id=${encodeURIComponent(connectionId)}`, {
    token: client.credentials!.accessToken,
    scope: client.credentials!.accountScope,
  });
  assert.equal(upgradedIce.status, 200);
  const upgradedUrls = (upgradedIce.data.iceServers as Array<{ urls: string | string[] }>).flatMap(s => Array.isArray(s.urls) ? s.urls : [s.urls]);
  assert.ok(upgradedUrls.some(u => u.startsWith('turn:')));

  await encryptedRoundTrip(host, client, h, c);
});

test('Cloud grant verifier refreshes JWKS when cache expires or same kid rotates', async () => {
  const key1 = generateKeyPairSync('ed25519');
  const key2 = generateKeyPairSync('ed25519');
  const jwk1 = { ...(key1.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), alg: 'EdDSA', use: 'sig', kid: 'kid-shared' };
  const jwk2 = { ...(key2.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), alg: 'EdDSA', use: 'sig', kid: 'kid-shared' };
  let activeKeys = [jwk1];
  let jwksHits = 0;

  jwksServer = createServer((_req, res) => {
    jwksHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: activeKeys }));
  });
  jwksServer.listen(0, '127.0.0.1');
  await once(jwksServer, 'listening');
  const jwksOrigin = `http://127.0.0.1:${(jwksServer.address() as { port: number }).port}`;

  const origin = await startService({
    cloudGrant: {
      issuer: 'https://cloud.example.test',
      jwksUrl: `${jwksOrigin}/.well-known/opl-grant-jwks.json`,
      allowGatewayFallback: false,
      cacheTtlMs: 25,
      refreshCooldownMs: 0,
    },
  });

  const oldToken = signGrantToken({ privateKey: key1.privateKey, kid: 'kid-shared' });
  assert.equal((await api(origin, '/api/v1/link/account/hosts', { token: oldToken })).status, 200);
  const hitsAfterFirst = jwksHits;

  // Rotate key under the same kid; signature failure must force a cooldown-gated JWKS refresh.
  activeKeys = [jwk2];
  const newToken = signGrantToken({ privateKey: key2.privateKey, kid: 'kid-shared' });
  assert.equal((await api(origin, '/api/v1/link/account/hosts', { token: newToken })).status, 200);
  assert.ok(jwksHits > hitsAfterFirst);
  assert.equal((await api(origin, '/api/v1/link/account/hosts', { token: oldToken })).status, 401);

  // Removing kid-shared and letting cache TTL expire must reject old token even when kid was cached.
  const key3 = generateKeyPairSync('ed25519');
  activeKeys = [{ ...(key3.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), alg: 'EdDSA', use: 'sig', kid: 'kid-new' }];
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal((await api(origin, '/api/v1/link/account/hosts', { token: newToken })).status, 401);
});
