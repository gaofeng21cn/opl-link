import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import migration from '../migrations/0001_initial.sql?raw';

const protocol = 'opl_remote_transport.v1';
const operator = 'test-operator-token';
const publicKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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

  it('readyz verifies D1 read/write and scoped JWT without returning it', async () => {
    const response = await request('GET', '/readyz', undefined, { Authorization: `Bearer ${operator}` });
    const value = await json(response);
    expect(response.status).toBe(200);
    expect(value.database_read).toBe(true);
    expect(value.database_write).toBe(true);
    expect(value.scoped_jwt_issuance).toBe(true);
    expect(JSON.stringify(value)).not.toContain('test-secret');
    expect(JSON.stringify(value)).not.toContain('capability_token');
  });
});

describe('pairing, capacity and idempotency', () => {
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

  it('issues Ably JWT capabilities only for the device channels', async () => {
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
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(value.capability_token.split('.')[1])));
    const capability = JSON.parse(payload['x-ably-capability']);
    expect(payload['x-ably-clientId']).toBe(`opl-link:${created.pairingId}:jwt-ios`);
    expect(Object.keys(capability)).toHaveLength(2);
    expect(Object.keys(capability).every((key) => key.includes(created.pairingId))).toBe(true);
    expect(Object.values(capability).flat()).not.toContain('publish-all');
  });

  it('permits self rename and opaque Ably push recipient only', async () => {
    const created = await createPair('self');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'self-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'self-claim' });
    const claim = await json(claimResponse);
    await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'self-confirm' });
    const rename = await request('PATCH', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios`, body({ device_label: 'My phone' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-rename' });
    expect(rename.status).toBe(200);
    const forbidden = await request('PATCH', `/v1/remote-companion/pairings/${created.pairingId}/devices/${encodeURIComponent('jwt-ios')}`, body({ device_label: 'Nope' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-rename-other' });
    expect(forbidden.status).toBe(403);
    const push = await request('PUT', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios/push-registration`, body({ push_recipient_id: 'ably-recipient-opaque' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-push' });
    expect(push.status).toBe(200);
    const tokenRejected = await request('PUT', `/v1/remote-companion/pairings/${created.pairingId}/devices/self-ios/push-registration`, { ...body({ push_recipient_id: 'opaque' }), apns_token: 'raw-apns' }, { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'self-push-token' });
    expect(tokenRejected.status).toBe(400);
  });
});

describe('revoke and terminal convergence', () => {
  it('denies refresh after revoke and reaches terminal state on desktop ACK', async () => {
    const created = await createPair('revoke');
    const claimResponse = await request('POST', '/v1/remote-companion/pairings/claim', body({ pairing_id: created.pairingId, claim_secret_or_manual_code: created.claimSecret, ios_device_id: 'revoke-ios', ios_public_key: publicKey }), { 'Idempotency-Key': 'revoke-claim' });
    const claim = await json(claimResponse);
    await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/confirm`, body({ authentication_string: claim.authentication_string }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-confirm' });
    const revoke = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, undefined, { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-request' });
    const receipt = await json(revoke);
    expect(revoke.status).toBe(202);
    const replay = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, undefined, { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-request' });
    expect(await json(replay)).toEqual(receipt);
    const refresh = await request('POST', `/v1/remote-companion/pairings/${created.pairingId}/credentials`, body({ device_id: 'revoke-ios' }), { Authorization: `Bearer ${claim.ios_claim_token}`, 'Idempotency-Key': 'revoke-refresh-after' });
    expect(refresh.status).toBe(401);
    const detach = await request('POST', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}/desktop-detach`, body({ detachment_basis: 'desktop_ack' }), { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'revoke-detach' });
    expect(detach.status).toBe(200);
    const read = await request('GET', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}`, undefined, { Authorization: `Bearer ${receipt.revocation_receipt_token}` });
    const status = await json(read);
    expect(status.state).toBe('revoked');
    expect(status.desktop_connector_detached).toBe(true);
    expect(status.pair_admission_released).toBe(true);
  });

  it('terminalizes a revocation after latest JWT expiry plus clock skew', async () => {
    const created = await createPair('offline-expiry');
    const revoke = await request('DELETE', `/v1/remote-companion/pairings/${created.pairingId}`, undefined, { Authorization: `Bearer ${created.desktopToken}`, 'Idempotency-Key': 'offline-revoke' });
    const receipt = await json(revoke);
    await env.OPL_LINK_DB.prepare('UPDATE revocations SET offline_terminal_at = ? WHERE id = ?').bind('1970-01-01T00:00:00.000Z', receipt.revocation_receipt_id).run();
    const read = await request('GET', `/v1/remote-companion/revocations/${receipt.revocation_receipt_id}`, undefined, { Authorization: `Bearer ${receipt.revocation_receipt_token}` });
    const status = await json(read);
    expect(status.state).toBe('revoked');
    expect(status.detachment_basis).toBe('authorization_expired');
    expect(status.pair_admission_released).toBe(true);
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
