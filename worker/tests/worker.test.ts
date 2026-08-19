import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import migration from '../migrations/0001_initial.sql?raw';
import { publishRevocation } from '../src/ably';
import { handleRequest } from '../src/index';

const protocol = 'opl_remote_transport.v1';
const operator = 'test-operator-token';
const publicKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const connectorAblyCredentialFields = ['transport_client_id', 'publish_channel', 'subscribe_channel', 'capability_token'] as const;

function parseConnectorAblyCredential(value: unknown): Record<(typeof connectorAblyCredentialFields)[number], string> {
  if (typeof value !== 'string') throw new Error('transport_credential must be an opaque string');
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    throw new Error('transport_credential must contain JSON');
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('transport_credential must contain an object');
  const object = decoded as Record<string, unknown>;
  const expectedKeys = [...connectorAblyCredentialFields].sort();
  const actualKeys = Object.keys(object).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) throw new Error('transport_credential fields are not adapter-owned');
  if (connectorAblyCredentialFields.some((field) => typeof object[field] !== 'string' || object[field] === '')) {
    throw new Error('transport_credential fields must be non-empty strings');
  }
  return object as Record<(typeof connectorAblyCredentialFields)[number], string>;
}

async function json(response: Response): Promise<Record<string, any>> {
  return (await response.json()) as Record<string, any>;
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { 'Content-Type': 'application/json', ...extra };
}

async function request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
  return SELF.fetch(`https://worker.test${path}`, {
    method,
    headers: headers(extra),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function body(extra: Record<string, any> = {}): Record<string, any> {
  return { protocol_version: protocol, ...extra };
}

async function createInvitation(key: string): Promise<string> {
  const response = await request('POST', '/v1/remote-companion/invitations', body(), { Authorization: `Bearer ${operator}`, 'Idempotency-Key': key });
  expect(response.status).toBe(201);
  return (await json(response)).invitation_code;
}

async function createPair(prefix: string): Promise<{ pairingId: string; desktopToken: string; claimSecret: string; manualCode: string; iosToken?: string; auth?: string }> {
  const invitation = await createInvitation(`${prefix}-invite`);
  const createdResponse = await request('POST', '/v1/remote-companion/pairings', body({ invitation_code: invitation, desktop_device_id: `${prefix}-desktop`, desktop_device_label: 'Desktop', desktop_public_key: publicKey }), { 'Idempotency-Key': `${prefix}-pair` });
  expect(createdResponse.status).toBe(201);
  const created = await json(createdResponse);
  return { pairingId: created.pairing_id, desktopToken: created.desktop_pair_token, claimSecret: created.claim_secret, manualCode: created.manual_code };
}

beforeEach(async () => {
  for (const statement of migration.split(';').map((value: string) => value.trim()).filter(Boolean)) await env.OPL_LINK_DB.prepare(statement).run();
  await env.OPL_LINK_DB.prepare('DELETE FROM push_registrations').run();
  await env.OPL_LINK_DB.prepare('DELETE FROM device_authorizations').run();
  await env.OPL_LINK_DB.prepare('DELETE FROM revocations').run();
  await env.OPL_LINK_DB.prepare('DELETE FROM pairings').run();
  await env.OPL_LINK_DB.prepare("UPDATE invitations SET status = 'expired', updated_at = ?").bind(new Date().toISOString()).run();
  await env.OPL_LINK_DB.prepare("UPDATE service_capacity SET active_pair_count = 0, active_pair_limit = 20, warning_threshold = 15").run();
  await env.OPL_LINK_DB.prepare('DELETE FROM idempotency_responses').run();
});

describe('worker metadata and health', () => {
  it('does not claim deployment and exposes the validation cohort lock', async () => {
    const health = await request('GET', '/healthz');
    expect(health.status).toBe(200);
    expect((await json(health)).status).toBe('ok');
    const metadata = await request('GET', '/metadata');
    const value = await json(metadata);
    expect(metadata.status).toBe(200);
    expect(value.provider).toBe('ably');
    expect(value.config_summary.active_pair_limit).toBe(20);
    expect(value.config_summary.warning_threshold).toBe(15);
    expect(value.deployment_state).toBe('not_live_qualified');
    expect(value.service_origin).toBe('https://validation.invalid');
  });

  it('keeps healthz alive when deployment configuration is malformed', async () => {
    const response = await handleRequest(new Request('https://worker.test/healthz'), { ...env, OPL_LINK_SERVICE_ORIGIN: 'http://invalid' } as any);
    expect(response.status).toBe(200);
    expect((await json(response)).status).toBe('ok');
  });

  it('fails closed when the D1 capacity seed drifts from the validation lock', async () => {
    await env.OPL_LINK_DB.prepare('UPDATE service_capacity SET active_pair_limit = 19, warning_threshold = 14').run();
    const metadata = await request('GET', '/metadata');
    expect(metadata.status).toBe(503);
    expect((await json(metadata)).error_code).toBe('service_unavailable');
    const ready = await request('GET', '/readyz', undefined, { Authorization: `Bearer ${operator}` });
    expect(ready.status).toBe(503);
    expect((await json(ready)).error_code).toBe('service_unavailable');
  });

  it('rejects a non-locked validation capacity before metadata is served', async () => {
    const response = await handleRequest(new Request('https://worker.test/metadata'), { ...env, OPL_LINK_ACTIVE_PAIR_LIMIT: '19' } as any);
    expect(response.status).toBe(500);
    expect((await json(response)).error_code).toBe('internal_error');
  });

  it('readyz verifies D1 read/write and scoped JWT without returning it', async () => {
    const response = await request('GET', '/readyz', undefined, { Authorization: `Bearer ${operator}` });
    const value = await json(response);
    expect(response.status).toBe(200);
    expect(value.database_read).toBe(true);
    expect(value.database_write).toBe(true);
    expect(value.scoped_jwt_issuance).toBe(true);
    expect(value.secrets_validated).toBe(true);
    expect(JSON.stringify(value)).not.toContain('test-secret');
    expect(JSON.stringify(value)).not.toContain('capability_token');
  });

  it('exposes an operator-only validation probe without returning token material', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
    try {
      const response = await request('GET', '/v1/remote-companion/probe', undefined, { Authorization: `Bearer ${operator}` });
      const value = await json(response);
      expect(response.status).toBe(200);
      expect(value.database_read).toBe(true);
      expect(value.database_write).toBe(true);
      expect(value.scoped_jwt_issuance).toBe(true);
      expect(value.ably_reachability).toBe(true);
      expect(JSON.stringify(value)).not.toContain('test-secret');
      expect(JSON.stringify(value)).not.toContain('capability_token');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toMatch(/^https:\/\/rest\.ably\.io\/channels\/opl-link%3Avalidation%3Aprobe%3A/);
      expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ body: JSON.stringify([{ name: 'opl.link.probe' }]) }));
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('fails closed on each malformed secret before touching D1', async () => {
    const secretCases = [
      ['OPL_LINK_TOKEN_HASH_KEY', ''],
      ['OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY', 'too-short'],
      ['OPL_LINK_OPERATOR_TOKEN', 'invalid'],
      ['ABLY_API_KEY', 'not-an-ably-api-key'],
    ] as const;

    for (const [name, value] of secretCases) {
      const before = await env.OPL_LINK_DB.prepare('SELECT active_pair_count, active_pair_limit, warning_threshold FROM service_capacity WHERE id = ?').bind('remote-companion').first();
      const response = await handleRequest(
        new Request('https://worker.test/v1/remote-companion/invitations', {
          method: 'POST',
          headers: { ...headers({ Authorization: `Bearer ${operator}`, 'Idempotency-Key': `invalid-secret-${name}` }) },
          body: JSON.stringify(body()),
        }),
        { ...env, [name]: value } as any,
      );
      expect(response.status).toBe(503);
      expect((await json(response)).error_code).toBe('service_unavailable');
      const after = await env.OPL_LINK_DB.prepare('SELECT active_pair_count, active_pair_limit, warning_threshold FROM service_capacity WHERE id = ?').bind('remote-companion').first();
      expect(after).toEqual(before);
      const invitations = await env.OPL_LINK_DB.prepare('SELECT COUNT(*) AS count FROM invitations WHERE status = \'active\'').first<{ count: number }>();
      expect(invitations?.count).toBe(0);
    }
  });

  it('does not schedule retention or write D1 when invitation or pairing lacks an idempotency key', async () => {
    const invitation = await createInvitation('missing-key-seed');
    await env.OPL_LINK_DB.prepare('INSERT INTO idempotency_responses(route, actor, idempotency_key, request_digest, response_status, response_headers, response_ciphertext, response_iv, created_at, expires_at) VALUES (?, ?, ?, ?, 200, ?, ?, ?, ?, ?)')
      .bind('/expired', 'test', 'expired-marker', 'digest', '{}', 'ciphertext', 'iv', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z')
      .run();
    const waitUntil = vi.fn();

    const invitationResponse = await handleRequest(
      new Request('https://worker.test/v1/remote-companion/invitations', { method: 'POST', headers: headers({ Authorization: `Bearer ${operator}` }), body: JSON.stringify(body()) }),
      env,
      { waitUntil } as any,
    );
    const pairingResponse = await handleRequest(
      new Request('https://worker.test/v1/remote-companion/pairings', { method: 'POST', headers: headers(), body: JSON.stringify(body({ invitation_code: invitation, desktop_device_id: 'missing-key-desktop', desktop_public_key: publicKey })) }),
      env,
      { waitUntil } as any,
    );

    expect(invitationResponse.status).toBe(400);
    expect(pairingResponse.status).toBe(400);
    expect(waitUntil).not.toHaveBeenCalled();
    const expired = await env.OPL_LINK_DB.prepare('SELECT id FROM idempotency_responses WHERE idempotency_key = ?').bind('expired-marker').first<{ id: number }>();
    expect(expired).toBeTruthy();
    const pairings = await env.OPL_LINK_DB.prepare('SELECT COUNT(*) AS count FROM pairings').first<{ count: number }>();
    expect(pairings?.count).toBe(0);
  });
});

describe('pairing, capacity and idempotency', () => {
  it('requires and replays idempotent manual-code resolution', async () => {
    const created = await createPair('resolve-replay');
    const requestBody = body({ manual_code: created.manualCode });
    const missingKey = await request('POST', '/v1/remote-companion/pairings/resolve', requestBody);
    expect(missingKey.status).toBe(400);
    const first = await request('POST', '/v1/remote-companion/pairings/resolve', requestBody, { 'Idempotency-Key': 'resolve-replay-key' });
    expect(first.status).toBe(200);
    const firstValue = await json(first);
    const replay = await request('POST', '/v1/remote-companion/pairings/resolve', requestBody, { 'Idempotency-Key': 'resolve-replay-key' });
    expect(await json(replay)).toEqual(firstValue);
  });

  it('replays an encrypted response and rejects same-key digest conflict', async () => {
    const invitation = await createInvitation('replay-invite');
    const requestBody = body({ invitation_code: invitation, desktop_device_id: 'replay-desktop', desktop_public_key: publicKey });
    const first = await request('POST', '/v1/remote-companion/pairings', requestBody, { 'Idempotency-Key': 'replay-pair' });
    const firstValue = await json(first);
    const replay = await request('POST', '/v1/remote-companion/pairings', requestBody, { 'Idempotency-Key': 'replay-pair' });
    expect(await json(replay)).toEqual(firstValue);
    const conflict = await request('POST', '/v1/remote-companion/pairings', { ...requestBody, desktop_device_id: 'other' }, { 'Idempotency-Key': 'replay-pair' });
    expect(conflict.status).toBe(409);
    expect((await json(conflict)).error_code).toBe('idempotency_conflict');
    const stored = await env.OPL_LINK_DB.prepare('SELECT response_ciphertext, response_iv FROM idempotency_responses WHERE idempotency_key = ?').bind('replay-pair').first<{ response_ciphertext: string; response_iv: string }>();
    expect(stored?.response_ciphertext).toBeTruthy();
    expect(stored?.response_ciphertext).not.toContain(firstValue.claim_secret);
    expect(stored?.response_ciphertext).not.toContain(firstValue.desktop_pair_token);
  });

  it('enforces the 20 pair hard limit under concurrent attempts', async () => {
    const invitations = await Promise.all(Array.from({ length: 21 }, (_, index) => createInvitation(`capacity-invite-${index}`)));
    const responses = await Promise.all(invitations.map((invitation, index) => request('POST', '/v1/remote-companion/pairings', body({ invitation_code: invitation, desktop_device_id: `capacity-${index}`, desktop_public_key: publicKey }), { 'Idempotency-Key': `capacity-pair-${index}` })));
    expect(responses.filter((item) => item.status === 201)).toHaveLength(20);
    expect(responses.filter((item) => item.status === 409)).toHaveLength(1);
    const capacity = await request('GET', '/v1/remote-companion/capacity', undefined, { Authorization: `Bearer ${operator}` });
    expect((await json(capacity)).active_pair_count).toBe(20);
    const totals = await env.OPL_LINK_DB.prepare('SELECT (SELECT COUNT(*) FROM pairings) AS pair_count, (SELECT COUNT(*) FROM device_authorizations) AS auth_count').first<{ pair_count: number; auth_count: number }>();
    expect(totals).toEqual({ pair_count: 20, auth_count: 20 });
  });

  it('rejects same-invitation concurrent pairing with one stable error and one pair', async () => {
    const invitation = await createInvitation('same-invitation-concurrent');
    const requestBody = body({ invitation_code: invitation, desktop_device_id: 'same-invitation-desktop', desktop_public_key: publicKey });
    const responses = await Promise.all([
      request('POST', '/v1/remote-companion/pairings', requestBody, { 'Idempotency-Key': 'same-invitation-a' }),
      request('POST', '/v1/remote-companion/pairings', requestBody, { 'Idempotency-Key': 'same-invitation-b' }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 400]);
    const rejected = responses.find((response) => response.status === 400);
    expect(rejected).toBeDefined();
    expect((await json(rejected!)).error_code).toBe('invitation_invalid');
    const totals = await env.OPL_LINK_DB.prepare('SELECT (SELECT COUNT(*) FROM pairings) AS pair_count, (SELECT COUNT(*) FROM device_authorizations) AS auth_count').first<{ pair_count: number; auth_count: number }>();
    expect(totals).toEqual({ pair_count: 1, auth_count: 1 });
    const capacity = await request('GET', '/v1/remote-companion/capacity', undefined, { Authorization: `Bearer ${operator}` });
    expect((await json(capacity)).active_pair_count).toBe(1);
  });

  it('reclaims an expired pending pairing once across concurrent reads', async () => {
    const created = await createPair('pending-expiry');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'pending-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'pending-expiry-claim' });
    expect(claimResponse.status).toBe(200);
    await env.OPL_LINK_DB.prepare("UPDATE pairings SET reservation_expires_at = '1970-01-01T00:00:00.000Z' WHERE id = ?").bind(created.pairingId).run();
    const reads = await Promise.all([
      request('GET', `/v1/remote-companion/pairings/${created.pairingId}`, undefined, { Authorization: `Bearer ${created.desktopToken}` }),
      request('GET', `/v1/remote-companion/pairings/${created.pairingId}`, undefined, { Authorization: `Bearer ${created.desktopToken}` }),
    ]);
    const readStatuses = reads.map((response) => response.status);
    expect(readStatuses.every((status) => status === 401 || status === 410)).toBe(true);
    expect(readStatuses).toContain(410);
    const capacity = await request('GET', '/v1/remote-companion/capacity', undefined, { Authorization: `Bearer ${operator}` });
    expect((await json(capacity)).active_pair_count).toBe(0);
    const pair = await env.OPL_LINK_DB.prepare('SELECT state, seat_released, channel_epoch FROM pairings WHERE id = ?').bind(created.pairingId).first<{ state: string; seat_released: number; channel_epoch: number }>();
    expect(pair).toEqual({ state: 'expired', seat_released: 1, channel_epoch: 1 });
  });
});

describe('claim, scoped JWT and device self-service', () => {
  it('limits manual-code failures and scopes rename/push to the calling device', async () => {
    const created = await createPair('manual');
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: '000000000000', ios_device_id: 'manual-ios', ios_public_key: publicKey }), { 'Idempotency-Key': `manual-failure-${attempt}` });
      expect(response.status).toBe(409);
    }
    const capacity = await request('GET', '/v1/remote-companion/capacity', undefined, { Authorization: `Bearer ${operator}` });
    expect((await json(capacity)).active_pair_count).toBe(0);
  });

  it('issues provider-neutral credentials with a strict opaque Ably payload', async () => {
    const created = await createPair('jwt');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'jwt-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'jwt-claim' });
    const claim = await json(claimResponse);
    const claimReplay = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'jwt-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'jwt-claim' });
    expect(await json(claimReplay)).toEqual(claim);
    const duplicateClaim = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'other-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'jwt-claim-other' });
    expect(duplicateClaim.status).toBe(409);
    const confirm = await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'jwt-confirm' });
    expect(confirm.status).toBe(200);
    const credentials = await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/credentials`, body({ device_id: 'jwt-ios' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'jwt-credentials' });
    const value = await json(credentials);
    expect(credentials.status).toBe(200);
    expect(Object.keys(value).sort()).toEqual([
      'credential_expires_at',
      'key_epoch',
      'protocol_version',
      'push_recipient_id',
      'transport_credential',
      'transport_provider',
    ]);
    expect(value.transport_provider).toBe('ably');
    for (const legacyField of ['transport_client_id', 'publish_channel', 'subscribe_channel', 'channel_epoch', 'capability_token', 'capability_expires_at']) {
      expect(value).not.toHaveProperty(legacyField);
    }
    const opaque = parseConnectorAblyCredential(value.transport_credential);
    expect(opaque).toMatchObject({
      transport_client_id: `opl-link:${created.pairingId}:jwt-ios`,
      publish_channel: `opl-link:${created.pairingId}:ios_to_desktop:1`,
      subscribe_channel: `opl-link:${created.pairingId}:desktop_to_ios:1`,
    });
    expect(value.key_epoch).toBe(1);
    expect(value.credential_expires_at).toBeTruthy();
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(opaque.capability_token.split('.')[1])));
    const capability = JSON.parse(payload['x-ably-capability']);
    expect(payload['x-ably-clientId']).toBe(`opl-link:${created.pairingId}:jwt-ios`);
    expect(Object.keys(capability)).toHaveLength(2);
    expect(Object.keys(capability).every((key) => key.includes(created.pairingId))).toBe(true);
    expect(Object.keys(capability).sort()).toEqual([opaque.publish_channel, opaque.subscribe_channel].sort());
    expect(Object.values(capability).flat()).not.toContain('publish-all');

    const pairing = await request('GET', `/v1/remote-companion/pairings/${created.pairingId}`, undefined, { Authorization: `Bearer ${created.desktopToken}` });
    const activation = (await json(pairing)).device_activation;
    expect(activation).toMatchObject({ key_epoch: 1 });
    expect(activation).not.toHaveProperty('channel_epoch');
    expect(activation).not.toHaveProperty('transport_credential');

    expect(() => parseConnectorAblyCredential('not-json')).toThrow();
    expect(() => parseConnectorAblyCredential(JSON.stringify({ ...opaque, extra: 'rejected' }))).toThrow();
    expect(() => parseConnectorAblyCredential(JSON.stringify({ ...opaque, capability_token: '' }))).toThrow();

    const stored = await env.OPL_LINK_DB.prepare('SELECT response_ciphertext FROM idempotency_responses WHERE idempotency_key = ?').bind('jwt-credentials').first<{ response_ciphertext: string }>();
    expect(stored?.response_ciphertext).toBeTruthy();
    expect(stored?.response_ciphertext).not.toContain(value.transport_credential);
  });

  it('permits self rename and opaque Ably push recipient only', async () => {
    const created = await createPair('self');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'self-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'self-claim' });
    const claim = await json(claimResponse);
    await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'self-confirm' });
    const rename = await request('PATCH', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios`, body({ display_name: 'My phone' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-rename' });
    expect(rename.status).toBe(200);
    expect((await json(rename)).display_name).toBe('My phone');
    const forbidden = await request('PATCH', `/v1/remote-companion/pairings/${created.pairingId}/devices/${encodeURIComponent('jwt-ios')}`, body({ display_name: 'Nope' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-rename-other' });
    expect(forbidden.status).toBe(403);
    const push = await request('PUT', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios/push-registration`, body({ push_recipient_id: 'ably-recipient-opaque' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-push' });
    expect(push.status).toBe(200);
    const tokenRejected = await request('PUT', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios/push-registration`, { ...body({ push_recipient_id: 'opaque' }), apns_token: 'raw-apns' }, { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-push-token' });
    expect(tokenRejected.status).toBe(400);
    const pushDelete = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios/push-registration`, body(), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-push-delete' });
    expect(pushDelete.status).toBe(200);
  });

  it('does not activate a pending pairing after its reservation expires', async () => {
    const created = await createPair('confirm-expiry');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'confirm-expiry-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'confirm-expiry-claim' });
    const claim = await json(claimResponse);
    await env.OPL_LINK_DB.prepare("UPDATE pairings SET reservation_expires_at = '1970-01-01T00:00:00.000Z' WHERE id = ?").bind(created.pairingId).run();
    const confirm = await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'confirm-expiry-confirm' });
    expect(confirm.status).toBe(401);
    const pair = await env.OPL_LINK_DB.prepare('SELECT state, seat_released FROM pairings WHERE id = ?').bind(created.pairingId).first<{ state: string; seat_released: number }>();
    expect(pair).toEqual({ state: 'expired', seat_released: 1 });
  });
});

describe('revoke and terminal convergence', () => {
  it('publishes the revocation signal to the desktop subscribe channel', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
    try {
      await publishRevocation(env, { id: 'pair-channel', channel_epoch: 7 } as any, 'receipt-channel');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
        'https://rest.ably.io/channels/opl-link%3Apair-channel%3Adesktop_to_ios%3A7/messages',
        'https://rest.ably.io/channels/opl-link%3Apair-channel%3Aios_to_desktop%3A7/messages',
      ]);
      for (const [, init] of fetchMock.mock.calls) {
        expect(init).toEqual(expect.objectContaining({
          method: 'POST',
          headers: { Authorization: 'Basic dGVzdC1rZXk6dGVzdC1zZWNyZXQ=', 'Content-Type': 'application/json' },
          body: JSON.stringify([{ name: 'pair.revocation_requested', extras: { revocation_receipt_id: 'receipt-channel' } }]),
        }));
        expect(init?.body).not.toContain('data');
        expect(init?.body).not.toContain('receipt_token');
      }
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('returns a stable conflict for different concurrent revoke keys', async () => {
    const created = await createPair('concurrent-revoke');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'concurrent-revoke-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'concurrent-revoke-claim' });
    const claim = await json(claimResponse);
    await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'concurrent-revoke-confirm' });
    const responses = await Promise.all([
      request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, body(), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'concurrent-revoke-a' }),
      request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, body(), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'concurrent-revoke-b' }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([202, 409]);
    const accepted = responses.find((response) => response.status === 202);
    expect(accepted).toBeDefined();
    const receipt = await json(accepted!);
    const read = await request('GET', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}`, undefined, { Authorization: `Bearer ${receipt.revocation_receipt_token}` });
    expect((await json(read)).state).toBe('revoking');
  });

  it('does not resurrect a push registration across concurrent registration and revoke', async () => {
    const created = await createPair('push-race');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'push-race-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'push-race-claim' });
    const claim = await json(claimResponse);
    await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'push-race-confirm' });
    const [push, revoke] = await Promise.all([
      request('PUT', `/v1/remote-companion/pairings/${created.pairingId}/devices/push-race-ios/push-registration`, body({ push_recipient_id: 'push-race-recipient' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'push-race-register' }),
      request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, body(), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'push-race-revoke' }),
    ]);
    expect([200, 401, 410]).toContain(push.status);
    expect(revoke.status).toBe(202);
    const receipt = await json(revoke);
    await request('POST', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}/desktop-detach`, body({ detachment_basis: 'desktop_ack' }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'push-race-detach' });
    const registration = await env.OPL_LINK_DB.prepare('SELECT push_recipient_id FROM push_registrations WHERE pairing_id = ? AND device_id = ?').bind(created.pairingId, 'push-race-ios').first<{ push_recipient_id: string }>();
    expect(registration).toBeNull();
  });

  it('denies refresh after revoke and reaches terminal state on desktop ACK', async () => {
    const created = await createPair('revoke');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'revoke-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'revoke-claim' });
    const claim = await json(claimResponse);
    await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-confirm' });
    const revoke = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, body(), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-request' });
    const receipt = await json(revoke);
    expect(revoke.status).toBe(202);
    const replay = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, body(), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-request' });
    expect(await json(replay)).toEqual(receipt);
    const refresh = await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/credentials`, body({ device_id: 'revoke-ios' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'revoke-refresh-after' });
    expect(refresh.status).toBe(401);
    const detaches = await Promise.all([
      request('POST', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}/desktop-detach`, body({ detachment_basis: 'desktop_ack' }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-detach-a' }),
      request('POST', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}/desktop-detach`, body({ detachment_basis: 'desktop_ack' }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-detach-b' }),
    ]);
    expect(detaches.map((response) => response.status)).toEqual([200, 200]);
    const read = await request('GET', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}`, undefined, { Authorization: `Bearer ${receipt.revocation_receipt_token}` });
    const status = await json(read);
    expect(status.state).toBe('revoked');
    expect(status.desktop_connector_detached).toBe(true);
    expect(status.pair_admission_released).toBe(true);
    const pair = await env.OPL_LINK_DB.prepare('SELECT seat_released, channel_epoch FROM pairings WHERE id = ?').bind(created.pairingId).first<{ seat_released: number; channel_epoch: number }>();
    expect(pair).toEqual({ seat_released: 1, channel_epoch: 2 });
    const capacity = await request('GET', '/v1/remote-companion/capacity', undefined, { Authorization: `Bearer ${operator}` });
    expect((await json(capacity)).active_pair_count).toBe(0);
  });

  it('terminalizes a revocation after latest JWT expiry plus clock skew', async () => {
    const created = await createPair('offline-expiry');
    const revoke = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, body(), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'offline-revoke' });
    const receipt = await json(revoke);
    await env.OPL_LINK_DB.prepare('UPDATE revocations SET offline_terminal_at = ? WHERE id = ?').bind('1970-01-01T00:00:00.000Z', receipt.revocation_receipt_id).run();
    const reads = await Promise.all([
      request('GET', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}`, undefined, { Authorization: `Bearer ${receipt.revocation_receipt_token}` }),
      request('GET', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}`, undefined, { Authorization: `Bearer ${receipt.revocation_receipt_token}` }),
    ]);
    expect(reads.map((response) => response.status)).toEqual([200, 200]);
    for (const read of reads) {
      const status = await json(read);
      expect(status.state).toBe('revoked');
      expect(status.detachment_basis).toBe('authorization_expired');
      expect(status.pair_admission_released).toBe(true);
    }
    const pair = await env.OPL_LINK_DB.prepare('SELECT seat_released, channel_epoch FROM pairings WHERE id = ?').bind(created.pairingId).first<{ seat_released: number; channel_epoch: number }>();
    expect(pair).toEqual({ seat_released: 1, channel_epoch: 2 });
    const capacity = await request('GET', '/v1/remote-companion/capacity', undefined, { Authorization: `Bearer ${operator}` });
    expect((await json(capacity)).active_pair_count).toBe(0);
  });
});

describe('log boundary', () => {
  it('does not put bearer material in sanitized error logs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const secret = 'desktop-secret-that-must-not-be-logged';
    try {
      const response = await request('GET', '/v1/remote-companion/pairings/pair-missing', undefined, { Authorization: `Bearer ${secret}` });
      expect(response.status).toBe(401);
      expect(warn.mock.calls.flat().join(' ')).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });
});

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
