import { authenticationString, crockfordCode, randomId, randomToken, tokenHash, validOpaqueId, validPublicKey } from './crypto';
import { channels, issueScopedJwt, probeAbly, publishRevocation } from './ably';
import { configDigest, configSummary, SecretConfigurationError, serviceConfig } from './config';
import { errors, errorResult, HttpError, logError } from './errors';
import { idempotencyKey, runIdempotent } from './idempotency';
import {
  MANUAL_CODE_MAX_ATTEMPTS,
  PROTOCOL_VERSION,
  type AuthContext,
  type DeviceAuthRow,
  type Env,
  type MutationResult,
  type PairRow,
  type RequestContext,
  type RevocationRow,
  type ServiceConfig,
} from './types';

const MAX_BODY_BYTES = 1 << 20;
const BASE_PATH = '/v1/remote-companion';

export default { fetch: handleRequest };

export async function handleRequest(request: Request, env: Env, executionContext?: ExecutionContext): Promise<Response> {
  const requestId = request.headers.get('X-Request-ID')?.trim() || randomId('req');
  const context: RequestContext = { requestId, now: new Date() };
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname.replace(/\/$/, '') || '/';
  } catch {
    return response(errorResult(errors.invalidRequest(), requestId), requestId);
  }
  try {
    if (request.method === 'GET' && (pathname === '/healthz' || pathname === `${BASE_PATH}/healthz`)) {
      return response(jsonResult(200, { status: 'ok' }), requestId);
    }
    const config = serviceConfig(env);
    if (isProbePath(pathname) && config.environment !== 'validation') throw errors.invalidRequest();
    // Missing Idempotency-Key must be a zero-side-effect rejection for every
    // mutation. Do not let background retention cleanup turn that rejection
    // into a D1 write before the route validates its request.
    if (executionContext && env.OPL_LINK_DB && shouldScheduleRetention(request)) {
      executionContext.waitUntil(cleanupRetention(env.OPL_LINK_DB, context.now).catch(() => undefined));
    }
    if (request.method === 'GET' && (pathname === '/metadata' || pathname === `${BASE_PATH}/metadata`)) {
      return response(await metadataResult(env, config), requestId);
    }
    if (pathname === '/readyz' || pathname === `${BASE_PATH}/readyz`) {
      return await ready(request, env, config, context);
    }
    if (request.method === 'GET' && isProbePath(pathname)) {
      return await probe(request, env, config, context);
    }
    if (request.method === 'GET' && pathname === `${BASE_PATH}/capacity`) {
      requireOperator(request, env);
      const seat = await readLockedCapacity(env.OPL_LINK_DB, config);
      return response(jsonResult(200, {
        protocol_version: PROTOCOL_VERSION,
        active_pair_count: seat.active_pair_count,
        active_pair_limit: seat.active_pair_limit,
        warning_threshold: seat.warning_threshold,
        warning: seat.active_pair_count >= seat.warning_threshold,
      }), requestId);
    }
    const result = await routeMutationOrRead(request, env, config, context, pathname, executionContext);
    return response(result, requestId);
  } catch (error) {
    logError(requestId, pathname, error);
    return response(errorResult(error instanceof SecretConfigurationError ? errors.serviceUnavailable() : error, requestId), requestId);
  }
}

async function metadataResult(env: Env, config: ServiceConfig): Promise<MutationResult> {
  await readLockedCapacity(env.OPL_LINK_DB, config);
  return jsonResult(200, {
    protocol_version: config.protocolVersion,
    provider: config.provider,
    environment: config.environment,
    cohort_id: config.cohortId,
    service_origin: config.serviceOrigin,
    service_origin_source: config.serviceOriginSource,
    deployment_state: 'not_live_qualified',
    config_summary: configSummary(config),
    config_digest: await configDigest(config),
  });
}

async function readLockedCapacity(db: D1Database, config: ServiceConfig): Promise<{ active_pair_count: number; active_pair_limit: number; warning_threshold: number }> {
  const seat = await db.prepare('SELECT active_pair_count, active_pair_limit, warning_threshold FROM service_capacity WHERE id = ?').bind('remote-companion').first<{ active_pair_count: number; active_pair_limit: number; warning_threshold: number }>();
  if (!seat || seat.active_pair_limit !== config.activePairLimit || seat.warning_threshold !== config.warningThreshold) throw errors.serviceUnavailable();
  return seat;
}

async function ready(request: Request, env: Env, config: ServiceConfig, context: RequestContext): Promise<Response> {
  if (request.method !== 'GET') throw errors.invalidRequest();
  requireOperator(request, env);
  try {
    await readLockedCapacity(env.OPL_LINK_DB, config);
    const marker = `ready-${randomToken(12)}`;
    const now = context.now.toISOString();
    const write = await env.OPL_LINK_DB.batch([
      env.OPL_LINK_DB.prepare('INSERT INTO idempotency_responses(route, actor, idempotency_key, request_digest, response_status, response_headers, response_ciphertext, response_iv, created_at, expires_at) VALUES (?, ?, ?, ?, 204, \'{}\', \'\', \'\', ?, ?)').bind('/readyz', 'operator', marker, marker, now, now),
      env.OPL_LINK_DB.prepare('DELETE FROM idempotency_responses WHERE route = ? AND actor = ? AND idempotency_key = ?').bind('/readyz', 'operator', marker),
    ]);
    if ((write[0]?.meta?.changes ?? 0) !== 1) throw errors.serviceUnavailable();
    const after = await readLockedCapacity(env.OPL_LINK_DB, config);
    const testPair = fakeReadinessPair();
    if (!env.ABLY_API_KEY?.trim()) throw errors.providerUnavailable();
    await issueScopedJwt(env, testPair, 'desktop', 'readiness', context.now, 60);
    return response(jsonResult(200, {
      status: 'ready',
      protocol_version: PROTOCOL_VERSION,
      database_read: true,
      database_write: true,
      scoped_jwt_issuance: true,
      secrets_validated: true,
      provider: config.provider,
      active_pair_count: after.active_pair_count,
    }), context.requestId);
  } catch (error) {
    const result = errorResult(error instanceof HttpError ? error : errors.serviceUnavailable(), context.requestId);
    return response(result, context.requestId);
  }
}

async function probe(request: Request, env: Env, config: ServiceConfig, context: RequestContext): Promise<Response> {
  if (request.method !== 'GET' || config.environment !== 'validation') throw errors.invalidRequest();
  requireOperator(request, env);
  try {
    await readLockedCapacity(env.OPL_LINK_DB, config);
    const marker = `probe-${randomToken(12)}`;
    const now = context.now.toISOString();
    const write = await env.OPL_LINK_DB.batch([
      env.OPL_LINK_DB.prepare('INSERT INTO idempotency_responses(route, actor, idempotency_key, request_digest, response_status, response_headers, response_ciphertext, response_iv, created_at, expires_at) VALUES (?, ?, ?, ?, 204, \'{}\', \'\', \'\', ?, ?)').bind('/probe', 'operator', marker, marker, now, now),
      env.OPL_LINK_DB.prepare('DELETE FROM idempotency_responses WHERE route = ? AND actor = ? AND idempotency_key = ?').bind('/probe', 'operator', marker),
    ]);
    if ((write[0]?.meta?.changes ?? 0) !== 1) throw errors.serviceUnavailable();
    const jwt = await issueScopedJwt(env, fakeReadinessPair(), 'desktop', 'probe', context.now, 60);
    if (!jwt.token || !(await probeAbly(env, marker))) throw errors.providerUnavailable();
    return response(jsonResult(200, {
      status: 'ok',
      protocol_version: config.protocolVersion,
      database_read: true,
      database_write: true,
      scoped_jwt_issuance: true,
      ably_reachability: true,
    }), context.requestId);
  } catch (error) {
    const result = errorResult(error instanceof HttpError ? error : errors.serviceUnavailable(), context.requestId);
    return response(result, context.requestId);
  }
}

async function routeMutationOrRead(request: Request, env: Env, config: ServiceConfig, context: RequestContext, pathname: string, executionContext?: ExecutionContext): Promise<MutationResult> {
  if (request.method === 'POST' && pathname === `${BASE_PATH}/invitations`) return createInvitation(request, env, config, context);
  if (request.method === 'POST' && pathname === `${BASE_PATH}/pairings`) return createPairing(request, env, config, context);
  if (request.method === 'POST' && pathname === `${BASE_PATH}/pairings/resolve`) return resolvePairing(request, env, config, context);
  if (request.method === 'POST' && pathname === `${BASE_PATH}/pairings/claim`) return claimPairing(request, env, config, context);

  const pairingMatch = pathname.match(new RegExp(`^${BASE_PATH}/pairings/([^/]+)$`));
  if (pairingMatch && request.method === 'GET') return readPairing(request, env, decodeSegment(pairingMatch[1]), context);
  const confirmMatch = pathname.match(new RegExp(`^${BASE_PATH}/pairings/([^/]+)/confirm$`));
  if (confirmMatch && request.method === 'POST') return confirmPairing(request, env, config, decodeSegment(confirmMatch[1]), context);
  const credentialsMatch = pathname.match(new RegExp(`^${BASE_PATH}/pairings/([^/]+)/credentials$`));
  if (credentialsMatch && request.method === 'POST') return credentials(request, env, config, decodeSegment(credentialsMatch[1]), context);
  const revokeMatch = pathname.match(new RegExp(`^${BASE_PATH}/pairings/([^/]+)$`));
  if (revokeMatch && request.method === 'DELETE') return revokePairing(request, env, config, decodeSegment(revokeMatch[1]), context, executionContext);

  const deviceMatch = pathname.match(new RegExp(`^${BASE_PATH}/pairings/([^/]+)/devices/([^/]+)$`));
  if (deviceMatch && request.method === 'PATCH') return renameDevice(request, env, decodeSegment(deviceMatch[1]), decodeSegment(deviceMatch[2]), context);
  const pushMatch = pathname.match(new RegExp(`^${BASE_PATH}/pairings/([^/]+)/devices/([^/]+)/push-registration$`));
  if (pushMatch && (request.method === 'PUT' || request.method === 'DELETE')) return pushRegistration(request, env, decodeSegment(pushMatch[1]), decodeSegment(pushMatch[2]), context);

  const receiptMatch = pathname.match(new RegExp(`^${BASE_PATH}/revocations/([^/]+)$`));
  if (receiptMatch && request.method === 'GET') return readRevocation(request, env, config, decodeSegment(receiptMatch[1]), context);
  const detachMatch = pathname.match(new RegExp(`^${BASE_PATH}/revocations/([^/]+)/desktop-detach$`));
  if (detachMatch && request.method === 'POST') return desktopDetach(request, env, config, decodeSegment(detachMatch[1]), context);

  throw errors.invalidRequest();
}

async function createInvitation(request: Request, env: Env, config: ServiceConfig, context: RequestContext): Promise<MutationResult> {
  requireOperator(request, env);
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'label', 'expires_at']);
  requireProtocol(body);
  const label = optionalString(body.label, 256);
  const actor = `operator:${await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, requireBearer(request))}`;
  return runIdempotent(env, `${BASE_PATH}/invitations`, actor, key, body, context.now, async () => {
    const now = context.now;
    const expiresAt = invitationExpiry(body.expires_at, now, config);
    const code = randomToken(32);
    const id = randomId('inv');
    const hash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, code);
    await env.OPL_LINK_DB.prepare('INSERT INTO invitations(id, code_hash, label, status, expires_at, created_at, updated_at, consumed_at, created_by) VALUES (?, ?, ?, \'active\', ?, ?, ?, \'\', \'operator\')').bind(id, hash, label, expiresAt, now.toISOString(), now.toISOString()).run();
    return jsonResult(201, { invitation_code: code, expires_at: expiresAt });
  });
}

async function createPairing(request: Request, env: Env, config: ServiceConfig, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'invitation_code', 'desktop_device_id', 'desktop_device_label', 'desktop_public_key']);
  requireProtocol(body);
  const invitationCode = requiredString(body.invitation_code, 256);
  const deviceId = requiredOpaqueId(body.desktop_device_id, 256);
  const deviceLabel = optionalString(body.desktop_device_label, 256);
  const publicKey = requiredPublicKey(body.desktop_public_key);
  const actor = `invitation:${await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, invitationCode)}`;
  return runIdempotent(env, `${BASE_PATH}/pairings`, actor, key, body, context.now, async () => {
    await reclaimExpired(env.OPL_LINK_DB, context.now);
    const invitationHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, invitationCode);
    const invitation = await env.OPL_LINK_DB.prepare('SELECT id, status, expires_at FROM invitations WHERE code_hash = ?').bind(invitationHash).first<{ id: string; status: string; expires_at: string }>();
    if (!invitation) throw errors.invitationInvalid();
    if (invitation.status !== 'active') throw errors.invitationInvalid();
    if (Date.parse(invitation.expires_at) <= context.now.getTime()) {
      await env.OPL_LINK_DB.prepare('UPDATE invitations SET status = \'expired\', updated_at = ? WHERE id = ? AND status = \'active\'').bind(context.now.toISOString(), invitation.id).run();
      throw errors.invitationExpired();
    }
    const pairingId = randomId('pair');
    const desktopPairToken = randomToken();
    const claimSecret = randomToken();
    const manualCode = crockfordCode();
    const expiresAt = new Date(context.now.getTime() + config.pairTtlSeconds * 1000).toISOString();
    const now = context.now.toISOString();
    const pairHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, desktopPairToken);
    const claimHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, claimSecret);
    const manualHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, manualCode);
    const authID = randomId('auth');
    const batch = await env.OPL_LINK_DB.batch([
      env.OPL_LINK_DB.prepare('INSERT INTO pairings(id, invitation_id, state, desktop_pair_token_hash, claim_secret_hash, manual_code_hash, manual_attempts, expires_at, reservation_expires_at, desktop_device_id, desktop_device_label, ios_device_id, ios_device_label, desktop_public_key, ios_public_key, authentication_string, channel_epoch, created_at, updated_at, confirmed_at, revoked_at, seat_released) SELECT ?, i.id, \'reserved\', ?, ?, ?, 0, ?, ?, ?, ?, \'\', \'\', ?, \'\', \'\', 1, ?, ?, \'\', \'\', 0 FROM invitations i, service_capacity c WHERE i.id = ? AND i.status = \'active\' AND i.expires_at > ? AND c.id = ? AND c.active_pair_count < c.active_pair_limit ON CONFLICT(invitation_id) DO NOTHING').bind(pairingId, pairHash, claimHash, manualHash, expiresAt, expiresAt, deviceId, deviceLabel, publicKey, now, now, invitation.id, now, 'remote-companion'),
      env.OPL_LINK_DB.prepare('UPDATE invitations SET status = \'consumed\', consumed_at = ?, updated_at = ? WHERE id = ? AND status = \'active\' AND changes() = 1').bind(now, now, invitation.id),
      env.OPL_LINK_DB.prepare('UPDATE service_capacity SET active_pair_count = active_pair_count + 1, updated_at = ? WHERE id = ? AND active_pair_count < active_pair_limit AND changes() = 1').bind(now, 'remote-companion'),
      env.OPL_LINK_DB.prepare('INSERT INTO device_authorizations(id, pairing_id, device_id, role, bearer_hash, status, created_at, updated_at, revoked_at, latest_jwt_expires_at) SELECT ?, ?, ?, \'desktop\', ?, \'active\', ?, ?, \'\', \'\' WHERE changes() = 1').bind(authID, pairingId, deviceId, pairHash, now, now),
    ]);
    if ((batch[0]?.meta?.changes ?? 0) !== 1) {
      const currentInvitation = await env.OPL_LINK_DB.prepare('SELECT status FROM invitations WHERE id = ?').bind(invitation.id).first<{ status: string }>();
      if (!currentInvitation || currentInvitation.status !== 'active') throw errors.invitationInvalid();
      const capacity = await env.OPL_LINK_DB.prepare('SELECT active_pair_count, active_pair_limit FROM service_capacity WHERE id = ?').bind('remote-companion').first<{ active_pair_count: number; active_pair_limit: number }>();
      if (capacity && capacity.active_pair_count >= capacity.active_pair_limit) throw errors.capacityUnavailable();
      throw errors.invitationInvalid();
    }
    return jsonResult(201, {
      protocol_version: PROTOCOL_VERSION,
      pairing_id: pairingId,
      desktop_pair_token: desktopPairToken,
      claim_secret: claimSecret,
      manual_code: manualCode,
      expires_at: expiresAt,
      service_url: config.serviceOrigin,
    });
  });
}

async function resolvePairing(request: Request, env: Env, config: ServiceConfig, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'manual_code']);
  requireProtocol(body);
  const manualCode = normalizeManualCode(requiredString(body.manual_code, 64));
  const actor = `manual:${await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, manualCode)}`;
  return runIdempotent(env, `${BASE_PATH}/pairings/resolve`, actor, key, body, context.now, async () => {
    await reclaimExpired(env.OPL_LINK_DB, context.now);
    const manualHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, manualCode);
    const pair = await env.OPL_LINK_DB.prepare('SELECT id, state, desktop_public_key, expires_at, reservation_expires_at, seat_released FROM pairings WHERE manual_code_hash = ? AND state = \'reserved\' AND seat_released = 0').bind(manualHash).first<Pick<PairRow, 'id' | 'state' | 'desktop_public_key' | 'expires_at' | 'reservation_expires_at' | 'seat_released'>>();
    if (!pair) throw errors.claimInvalid();
    if (Date.parse(pair.reservation_expires_at) <= context.now.getTime()) {
      await reclaimExpired(env.OPL_LINK_DB, context.now);
      throw errors.pairingExpired();
    }
    return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pair.id, service_url: config.serviceOrigin, desktop_public_key: pair.desktop_public_key, expires_at: pair.expires_at });
  });
}

async function claimPairing(request: Request, env: Env, config: ServiceConfig, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'pairing_id', 'claim_secret_or_manual_code', 'ios_device_id', 'ios_device_label', 'ios_public_key']);
  requireProtocol(body);
  const pairingId = requiredOpaqueId(body.pairing_id, 256);
  const claimValue = requiredString(body.claim_secret_or_manual_code, 256);
  const deviceId = body.ios_device_id === undefined ? randomId('ios') : requiredOpaqueId(body.ios_device_id, 256);
  const deviceLabel = optionalString(body.ios_device_label, 256);
  const publicKey = requiredPublicKey(body.ios_public_key);
  const actor = `claim:${pairingId}`;
  return runIdempotent(env, `${BASE_PATH}/pairings/claim`, actor, key, body, context.now, async () => {
    await reclaimExpired(env.OPL_LINK_DB, context.now);
    const pair = await getPair(env.OPL_LINK_DB, pairingId);
    if (!pair) throw errors.claimInvalid();
    if (pair.state === 'expired') throw errors.pairingExpired();
    if (pair.state === 'revoked' || pair.seat_released !== 0) throw errors.pairingRevoked();
    if (pair.state !== 'reserved' || pair.ios_device_id) throw errors.claimInvalid();
    if (Date.parse(pair.reservation_expires_at) <= context.now.getTime()) {
      await reclaimExpired(env.OPL_LINK_DB, context.now);
      throw errors.pairingExpired();
    }
    const compact = normalizeManualCodeMaybe(claimValue);
    const manual = compact !== null;
    const suppliedHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, manual ? compact : claimValue);
    const expectedHash = manual ? pair.manual_code_hash : pair.claim_secret_hash;
    if (suppliedHash !== expectedHash) {
      const exhausted = manual ? await registerManualFailure(env.OPL_LINK_DB, pair, context.now) : false;
      throw exhausted ? errors.claimAttempts() : errors.claimInvalid();
    }
    const iosToken = randomToken();
    const iosHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, iosToken);
    const auth = await authenticationString(pair.id, pair.desktop_public_key, publicKey);
    const now = context.now.toISOString();
    const authId = randomId('auth');
    const writes = await env.OPL_LINK_DB.batch([
      env.OPL_LINK_DB.prepare('UPDATE pairings SET state = \'awaiting_desktop_confirmation\', ios_device_id = ?, ios_device_label = ?, ios_public_key = ?, authentication_string = ?, updated_at = ? WHERE id = ? AND state = \'reserved\' AND seat_released = 0 AND ios_device_id = \'\'').bind(deviceId, deviceLabel, publicKey, auth, now, pairingId),
      env.OPL_LINK_DB.prepare('INSERT INTO device_authorizations(id, pairing_id, device_id, role, bearer_hash, status, created_at, updated_at, revoked_at, latest_jwt_expires_at) SELECT ?, ?, ?, \'ios\', ?, \'active\', ?, ?, \'\', \'\' WHERE changes() = 1').bind(authId, pairingId, deviceId, iosHash, now, now),
    ]);
    if ((writes[0]?.meta?.changes ?? 0) !== 1) throw errors.claimInvalid();
    return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, ios_claim_token: iosToken, state: 'awaiting_desktop_confirmation', authentication_string: auth, expires_at: pair.expires_at });
  });
}

async function readPairing(request: Request, env: Env, pairingId: string, context: RequestContext): Promise<MutationResult> {
  const auth = await authenticateDevice(request, env, pairingId, undefined, false);
  await reclaimExpired(env.OPL_LINK_DB, context.now);
  const pair = await getPair(env.OPL_LINK_DB, pairingId);
  if (!pair) throw errors.credentialInvalid();
  if (pair.state === 'expired') throw errors.pairingExpired();
  if (pair.state === 'revoked' || pair.seat_released !== 0) throw errors.pairingRevoked();
  const active = pair.state === 'active';
  const activation = active ? {
    device_id: auth.device.device_id,
    device_label: auth.device.role === 'desktop' ? pair.desktop_device_label : pair.ios_device_label,
    peer_device_id: auth.device.role === 'desktop' ? pair.ios_device_id : pair.desktop_device_id,
    peer_device_label: auth.device.role === 'desktop' ? pair.ios_device_label : pair.desktop_device_label,
    peer_public_key: auth.device.role === 'desktop' ? pair.ios_public_key : pair.desktop_public_key,
    key_epoch: pair.channel_epoch,
  } : null;
  return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pair.id, state: pair.state, authentication_string: pair.authentication_string, expires_at: pair.expires_at, device_activation: activation });
}

async function confirmPairing(request: Request, env: Env, config: ServiceConfig, pairingId: string, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'authentication_string']);
  requireProtocol(body);
  const authString = requiredString(body.authentication_string, 64);
  const actor = await bearerActor(request, env);
  return runIdempotent(env, `${BASE_PATH}/pairings/${pairingId}/confirm`, actor, key, body, context.now, async () => {
    await reclaimExpired(env.OPL_LINK_DB, context.now);
    await authenticateDevice(request, env, pairingId, 'desktop', false);
    const pair = await getPair(env.OPL_LINK_DB, pairingId);
    if (!pair) throw errors.credentialInvalid();
    if (pair.state === 'revoked') throw errors.pairingRevoked();
    if (pair.state === 'active') return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, state: 'active' });
    if (pair.state !== 'awaiting_desktop_confirmation' || !pair.ios_device_id) throw errors.pairingNotReady();
    if (authString !== pair.authentication_string) throw errors.authenticationMismatch();
    const now = context.now.toISOString();
    const writes = await env.OPL_LINK_DB.batch([
      env.OPL_LINK_DB.prepare('UPDATE pairings SET state = \'activating\', updated_at = ? WHERE id = ? AND state = \'awaiting_desktop_confirmation\' AND reservation_expires_at > ?').bind(now, pairingId, now),
      env.OPL_LINK_DB.prepare('UPDATE pairings SET state = \'active\', confirmed_at = ?, updated_at = ? WHERE id = ? AND state = \'activating\' AND reservation_expires_at > ? AND changes() = 1').bind(now, now, pairingId, now),
    ]);
    if ((writes[0]?.meta?.changes ?? 0) !== 1 || (writes[1]?.meta?.changes ?? 0) !== 1) {
      // A reservation can expire after the initial reclaim pass but before the
      // activation batch. Re-run the same owner cleanup before returning so a
      // failed confirmation cannot retain a seat or authorization.
      await reclaimExpired(env.OPL_LINK_DB, context.now);
      throw errors.pairingNotReady();
    }
    return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, state: 'active' });
  });
}

async function credentials(request: Request, env: Env, config: ServiceConfig, pairingId: string, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'device_id']);
  requireProtocol(body);
  const deviceId = requiredOpaqueId(body.device_id, 256);
  const actor = await bearerActor(request, env);
  return runIdempotent(env, `${BASE_PATH}/pairings/${pairingId}/credentials`, actor, key, body, context.now, async () => {
    const auth = await authenticateDevice(request, env, pairingId, undefined, false);
    if (deviceId !== auth.device.device_id) throw errors.forbidden();
    const pair = await getPair(env.OPL_LINK_DB, pairingId);
    if (!pair || pair.state === 'revoked' || pair.seat_released !== 0) throw errors.pairingRevoked();
    if (pair.state !== 'active') throw errors.pairingNotReady();
    const issued = await issueScopedJwt(env, pair, auth.device.role, auth.device.device_id, context.now, config.jwtMaxTtlSeconds).catch((error) => {
      if (error instanceof Error && error.message === 'ably_not_configured') throw errors.providerUnavailable();
      throw error;
    });
    const recorded = await env.OPL_LINK_DB.prepare('UPDATE device_authorizations SET latest_jwt_expires_at = ?, updated_at = ? WHERE id = ? AND status = \'active\' AND EXISTS (SELECT 1 FROM pairings WHERE id = ? AND state = \'active\' AND seat_released = 0 AND channel_epoch = ?)').bind(issued.expiresAt, context.now.toISOString(), auth.device.id, pairingId, pair.channel_epoch).run();
    if ((recorded.meta.changes ?? 0) !== 1) throw errors.pairingRevoked();
    // Revoke may linearize immediately after the expiry write. Re-read the
    // authorization and pair before returning so a committed revoke cannot
    // leak a newly issued capability response.
    const stillActive = await env.OPL_LINK_DB.prepare('SELECT 1 AS active FROM device_authorizations a JOIN pairings p ON p.id = a.pairing_id WHERE a.id = ? AND a.status = \'active\' AND p.id = ? AND p.state = \'active\' AND p.seat_released = 0 AND p.channel_epoch = ?').bind(auth.device.id, pairingId, pair.channel_epoch).first<{ active: number }>();
    if (!stillActive) throw errors.pairingRevoked();
    const push = await env.OPL_LINK_DB.prepare('SELECT push_recipient_id FROM push_registrations WHERE pairing_id = ? AND device_id = ?').bind(pairingId, auth.device.device_id).first<{ push_recipient_id: string }>();
    return jsonResult(200, {
      protocol_version: PROTOCOL_VERSION,
      transport_provider: 'ably',
      transport_credential: JSON.stringify({
        transport_client_id: issued.clientId,
        publish_channel: issued.publishChannel,
        subscribe_channel: issued.subscribeChannel,
        capability_token: issued.token,
      }),
      key_epoch: issued.channelEpoch,
      credential_expires_at: issued.expiresAt,
      push_recipient_id: push?.push_recipient_id ?? null,
    });
  });
}

async function revokePairing(request: Request, env: Env, config: ServiceConfig, pairingId: string, context: RequestContext, executionContext?: ExecutionContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version']);
  requireProtocol(body);
  const actor = await bearerActor(request, env);
  const pairForPublish: { value: { pair: PairRow; receiptId: string } | null } = { value: null };
  const result = await runIdempotent(env, `${BASE_PATH}/pairings/${pairingId}`, actor, key, body, context.now, async () => {
    const auth = await authenticateDevice(request, env, pairingId, undefined, true);
    if (auth.device.status === 'revoked') {
      if (auth.pair.state === 'revoking') throw errors.pairingNotReady();
      if (auth.pair.state === 'revoked' || auth.pair.seat_released !== 0) throw errors.pairingRevoked();
      throw errors.credentialInvalid();
    }
    const pair = await getPair(env.OPL_LINK_DB, pairingId);
    if (!pair) throw errors.credentialInvalid();
    if (pair.state === 'revoked' || pair.seat_released !== 0) throw errors.pairingRevoked();
    if (pair.state === 'revoking') throw errors.pairingNotReady();
    const receiptId = randomId('receipt');
    const receiptToken = randomToken();
    const receiptHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, receiptToken);
    const desktopLatest = await env.OPL_LINK_DB.prepare('SELECT MAX(latest_jwt_expires_at) AS latest FROM device_authorizations WHERE pairing_id = ?').bind(pairingId).first<{ latest: string | null }>();
    const latest = desktopLatest?.latest ? Date.parse(desktopLatest.latest) : NaN;
    const offlineTerminalAt = new Date((Number.isFinite(latest) ? latest : context.now.getTime()) + config.clockSkewSeconds * 1000).toISOString();
    const now = context.now.toISOString();
    let writes: D1Result[];
    try {
      writes = await env.OPL_LINK_DB.batch([
        env.OPL_LINK_DB.prepare('UPDATE device_authorizations SET status = \'revoked\', revoked_at = ?, updated_at = ? WHERE pairing_id = ? AND status = \'active\'').bind(now, now, pairingId),
        env.OPL_LINK_DB.prepare('UPDATE pairings SET state = \'revoking\', updated_at = ? WHERE id = ? AND state NOT IN (\'revoked\', \'revoking\')').bind(now, pairingId),
        env.OPL_LINK_DB.prepare('INSERT INTO revocations(id, pairing_id, receipt_token_hash, state, device_authorization_revoked, token_renewal_denied, desktop_connector_detached, push_registration_removed, channel_epoch_retired, pair_admission_released, detachment_basis, revocation_requested_at, offline_terminal_at, completed_at, updated_at) VALUES (?, ?, ?, \'revoking\', 1, 1, 0, 0, 0, 0, \'\', ?, ?, \'\', ?) ON CONFLICT(pairing_id) DO NOTHING').bind(receiptId, pairingId, receiptHash, now, offlineTerminalAt, now),
      ]);
    } catch (error) {
      // D1 normally resolves the pairing uniqueness race through ON CONFLICT,
      // but an implementation/provider-level unique error must not become a
      // spurious 500 when another revoke already owns the terminal path.
      const existing = await env.OPL_LINK_DB.prepare('SELECT id FROM revocations WHERE pairing_id = ?').bind(pairingId).first<{ id: string }>();
      if (existing) throw errors.pairingNotReady();
      throw error;
    }
    if ((writes[1]?.meta?.changes ?? 0) !== 1 || (writes[2]?.meta?.changes ?? 0) !== 1) throw errors.pairingNotReady();
    pairForPublish.value = { pair, receiptId };
    return jsonResult(202, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, state: 'revoking', revocation_receipt_id: receiptId, revocation_receipt_token: receiptToken });
  });
  const signal = pairForPublish.value;
  if (signal && result.status === 202 && executionContext) executionContext.waitUntil(publishRevocation(env, signal.pair, signal.receiptId));
  return result;
}

async function readRevocation(request: Request, env: Env, config: ServiceConfig, receiptId: string, context: RequestContext): Promise<MutationResult> {
  const bearer = requireBearer(request);
  const hash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, bearer);
  let receipt = await env.OPL_LINK_DB.prepare('SELECT id, pairing_id, state, device_authorization_revoked, token_renewal_denied, desktop_connector_detached, push_registration_removed, channel_epoch_retired, pair_admission_released, detachment_basis, revocation_requested_at, offline_terminal_at, completed_at, updated_at FROM revocations WHERE id = ? AND receipt_token_hash = ?').bind(receiptId, hash).first<RevocationRow>();
  if (!receipt) throw errors.credentialInvalid();
  if (receipt.state === 'revoking' && Date.parse(receipt.offline_terminal_at) <= context.now.getTime()) {
    await finalizeRevocation(env.OPL_LINK_DB, receipt, context.now, 'authorization_expired');
    receipt = await env.OPL_LINK_DB.prepare('SELECT id, pairing_id, state, device_authorization_revoked, token_renewal_denied, desktop_connector_detached, push_registration_removed, channel_epoch_retired, pair_admission_released, detachment_basis, revocation_requested_at, offline_terminal_at, completed_at, updated_at FROM revocations WHERE id = ?').bind(receiptId).first<RevocationRow>();
    if (!receipt) throw errors.credentialInvalid();
  }
  return receiptResult(receipt);
}

async function renameDevice(request: Request, env: Env, pairingId: string, deviceId: string, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'display_name']);
  requireProtocol(body);
  const label = optionalString(body.display_name, 256);
  const actor = await bearerActor(request, env);
  return runIdempotent(env, `${BASE_PATH}/pairings/${pairingId}/devices/${deviceId}`, actor, key, body, context.now, async () => {
    const auth = await authenticateDevice(request, env, pairingId, undefined, false);
    if (auth.device.device_id !== deviceId) throw errors.forbidden();
    const column = auth.device.role === 'desktop' ? 'desktop_device_label' : 'ios_device_label';
    await env.OPL_LINK_DB.prepare(`UPDATE pairings SET ${column} = ?, updated_at = ? WHERE id = ? AND state IN ('awaiting_desktop_confirmation', 'activating', 'active')`).bind(label, context.now.toISOString(), pairingId).run();
    return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, device_id: deviceId, display_name: label });
  });
}

async function pushRegistration(request: Request, env: Env, pairingId: string, deviceId: string, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, request.method === 'PUT' ? ['protocol_version', 'push_recipient_id'] : ['protocol_version']);
  requireProtocol(body);
  const actor = await bearerActor(request, env);
  return runIdempotent(env, `${BASE_PATH}/pairings/${pairingId}/devices/${deviceId}/push-registration`, actor, key, body, context.now, async () => {
    const auth = await authenticateDevice(request, env, pairingId, undefined, false);
    if (auth.device.device_id !== deviceId) throw errors.forbidden();
    const pair = await getPair(env.OPL_LINK_DB, pairingId);
    if (!pair || pair.state === 'revoked' || pair.seat_released !== 0) throw errors.pairingRevoked();
    if (request.method === 'PUT') {
      const recipient = requiredOpaqueId(body.push_recipient_id, 512);
      const now = context.now.toISOString();
      const registration = await env.OPL_LINK_DB.prepare('INSERT INTO push_registrations(pairing_id, device_id, push_recipient_id, created_at, updated_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM device_authorizations a JOIN pairings p ON p.id = a.pairing_id WHERE a.id = ? AND a.pairing_id = ? AND a.device_id = ? AND a.status = \'active\' AND p.state = \'active\' AND p.seat_released = 0) ON CONFLICT(pairing_id, device_id) DO UPDATE SET push_recipient_id = excluded.push_recipient_id, updated_at = excluded.updated_at WHERE EXISTS (SELECT 1 FROM device_authorizations a JOIN pairings p ON p.id = a.pairing_id WHERE a.id = ? AND a.pairing_id = ? AND a.device_id = ? AND a.status = \'active\' AND p.state = \'active\' AND p.seat_released = 0)').bind(pairingId, deviceId, recipient, now, now, auth.device.id, pairingId, deviceId, auth.device.id, pairingId, deviceId).run();
      if ((registration.meta.changes ?? 0) !== 1) throw errors.pairingRevoked();
      return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, device_id: deviceId, push_recipient_id: recipient });
    }
    await env.OPL_LINK_DB.prepare('DELETE FROM push_registrations WHERE pairing_id = ? AND device_id = ?').bind(pairingId, deviceId).run();
    return jsonResult(200, { protocol_version: PROTOCOL_VERSION, pairing_id: pairingId, device_id: deviceId, push_recipient_id: null });
  });
}

async function desktopDetach(request: Request, env: Env, config: ServiceConfig, receiptId: string, context: RequestContext): Promise<MutationResult> {
  const key = idempotencyKey(request);
  const body = await parseBody(request, ['protocol_version', 'detachment_basis']);
  requireProtocol(body);
  const bearer = requireBearer(request);
  const bearerHash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, bearer);
  const auth = await env.OPL_LINK_DB.prepare('SELECT id, pairing_id, device_id, role, bearer_hash, status, created_at, updated_at, revoked_at, latest_jwt_expires_at FROM device_authorizations WHERE bearer_hash = ? AND role = \'desktop\' AND status = \'revoked\'').bind(bearerHash).first<DeviceAuthRow>();
  if (!auth) throw errors.credentialInvalid();
  const receipt = await env.OPL_LINK_DB.prepare('SELECT id, pairing_id, state, device_authorization_revoked, token_renewal_denied, desktop_connector_detached, push_registration_removed, channel_epoch_retired, pair_admission_released, detachment_basis, revocation_requested_at, offline_terminal_at, completed_at, updated_at FROM revocations WHERE id = ? AND pairing_id = ?').bind(receiptId, auth.pairing_id).first<RevocationRow>();
  if (!receipt) throw errors.credentialInvalid();
  const actor = `desktop-detach:${auth.pairing_id}:${auth.device_id}`;
  return runIdempotent(env, `${BASE_PATH}/revocations/${receiptId}/desktop-detach`, actor, key, body, context.now, async () => {
    const basis = body.detachment_basis === undefined ? 'desktop_ack' : requiredString(body.detachment_basis, 32);
    if (basis !== 'desktop_ack') throw errors.invalidRequest();
    await finalizeRevocation(env.OPL_LINK_DB, receipt, context.now, basis);
    const current = await env.OPL_LINK_DB.prepare('SELECT id, pairing_id, state, device_authorization_revoked, token_renewal_denied, desktop_connector_detached, push_registration_removed, channel_epoch_retired, pair_admission_released, detachment_basis, revocation_requested_at, offline_terminal_at, completed_at, updated_at FROM revocations WHERE id = ?').bind(receiptId).first<RevocationRow>();
    if (!current) throw errors.credentialInvalid();
    return receiptResult(current);
  });
}

async function authenticateDevice(request: Request, env: Env, pairingId: string, requiredRole: 'desktop' | 'ios' | undefined, allowRevokedDesktop: boolean): Promise<AuthContext> {
  const bearer = requireBearer(request);
  const hash = await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, bearer);
  const device = await env.OPL_LINK_DB.prepare('SELECT id, pairing_id, device_id, role, bearer_hash, status, created_at, updated_at, revoked_at, latest_jwt_expires_at FROM device_authorizations WHERE pairing_id = ? AND bearer_hash = ?').bind(pairingId, hash).first<DeviceAuthRow>();
  if (!device || (requiredRole && device.role !== requiredRole) || (!allowRevokedDesktop && device.status !== 'active')) throw errors.credentialInvalid();
  const pair = await getPair(env.OPL_LINK_DB, pairingId);
  if (!pair) throw errors.credentialInvalid();
  return { pair, device, bearer };
}

async function bearerActor(request: Request, env: Env): Promise<string> {
  return `bearer:${await tokenHash(env.OPL_LINK_TOKEN_HASH_KEY, requireBearer(request))}`;
}

function requireOperator(request: Request, env: Env): void {
  const bearer = requireBearer(request);
  if (!env.OPL_LINK_OPERATOR_TOKEN || !constantTime(bearer, env.OPL_LINK_OPERATOR_TOKEN)) throw errors.credentialInvalid();
}

function requireBearer(request: Request): string {
  const value = request.headers.get('Authorization')?.trim() ?? '';
  if (!/^Bearer\s+/i.test(value)) throw errors.credentialInvalid();
  const token = value.replace(/^Bearer\s+/i, '').trim();
  if (!token || token.length > 512) throw errors.credentialInvalid();
  return token;
}

function shouldScheduleRetention(request: Request): boolean {
  if (request.method === 'GET') return true;
  const key = request.headers.get('Idempotency-Key')?.trim() ?? '';
  return key.length > 0 && key.length <= 256;
}

function isProbePath(pathname: string): boolean {
  return pathname === '/probe' || pathname === `${BASE_PATH}/probe`;
}

function constantTime(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let diff = leftBytes.length ^ rightBytes.length;
  for (let index = 0; index < length; index += 1) diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  return diff === 0;
}

async function parseBody(request: Request, allowed: string[]): Promise<Record<string, any>> {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) throw errors.invalidRequest();
  if (!raw.trim()) throw errors.invalidRequest();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw errors.invalidRequest();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw errors.invalidRequest();
  const object = value as Record<string, any>;
  if (Object.keys(object).some((key) => !allowed.includes(key))) throw errors.invalidRequest();
  return object;
}

function requireProtocol(body: Record<string, any>): void {
  if (body.protocol_version !== PROTOCOL_VERSION) throw errors.unsupportedProtocol();
}

function requiredString(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw errors.invalidRequest();
  return value.trim();
}

function optionalString(value: unknown, max: number): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max) throw errors.invalidRequest();
  return value.trim();
}

function requiredOpaqueId(value: unknown, max: number): string {
  const normalized = requiredString(value, max);
  if (!validOpaqueId(normalized, max)) throw errors.invalidRequest();
  return normalized;
}

function requiredPublicKey(value: unknown): string {
  const normalized = requiredString(value, 128);
  if (!validPublicKey(normalized)) throw errors.invalidRequest();
  return normalized;
}

function invitationExpiry(value: unknown, now: Date, config: ServiceConfig): string {
  if (value === undefined || value === '') return new Date(now.getTime() + config.invitationDefaultTtlSeconds * 1000).toISOString();
  if (typeof value !== 'string') throw errors.invalidRequest();
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= now.getTime() || timestamp > now.getTime() + config.invitationMaxTtlSeconds * 1000) throw errors.invalidRequest();
  return new Date(timestamp).toISOString();
}

function normalizeManualCode(value: string): string {
  const normalized = normalizeManualCodeMaybe(value);
  if (!normalized) throw errors.claimInvalid();
  return normalized;
}

function normalizeManualCodeMaybe(value: string): string | null {
  const compact = value.toUpperCase().replace(/[\s-]/g, '');
  if (compact.length !== 12 || !/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{12}$/.test(compact)) return null;
  return compact;
}

async function getPair(db: D1Database, pairingId: string): Promise<PairRow | null> {
  return db.prepare('SELECT id, invitation_id, state, desktop_pair_token_hash, claim_secret_hash, manual_code_hash, manual_attempts, expires_at, reservation_expires_at, desktop_device_id, desktop_device_label, ios_device_id, ios_device_label, desktop_public_key, ios_public_key, authentication_string, channel_epoch, created_at, updated_at, confirmed_at, revoked_at, seat_released FROM pairings WHERE id = ?').bind(pairingId).first<PairRow>();
}

async function reclaimExpired(db: D1Database, now: Date): Promise<void> {
  const rows = await db.prepare("SELECT id FROM pairings WHERE state IN ('reserved', 'awaiting_desktop_confirmation', 'activating') AND seat_released = 0 AND reservation_expires_at <= ?").bind(now.toISOString()).all<{ id: string }>();
  const ids = rows.results.map((row) => row.id);
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(',');
  await db.batch([
    db.prepare(`UPDATE pairings SET state = 'expired', seat_released = 1, revoked_at = ?, updated_at = ? WHERE id IN (${placeholders}) AND state IN ('reserved', 'awaiting_desktop_confirmation', 'activating') AND seat_released = 0`).bind(now.toISOString(), now.toISOString(), ...ids),
    db.prepare("UPDATE service_capacity SET active_pair_count = MAX(0, active_pair_count - changes()), updated_at = ? WHERE id = 'remote-companion' AND changes() > 0").bind(now.toISOString()),
    db.prepare(`UPDATE device_authorizations SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE pairing_id IN (${placeholders}) AND status = 'active' AND changes() > 0`).bind(now.toISOString(), now.toISOString(), ...ids),
  ]);
}

async function cleanupRetention(db: D1Database, now: Date): Promise<void> {
  const expiredBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const revokedBefore = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const expired = await db.prepare("SELECT id FROM pairings WHERE state = 'expired' AND revoked_at <> '' AND revoked_at <= ?").bind(expiredBefore).all<{ id: string }>();
  const revoked = await db.prepare("SELECT pairing_id FROM revocations WHERE state = 'revoked' AND completed_at <> '' AND completed_at <= ?").bind(revokedBefore).all<{ pairing_id: string }>();
  const statements: D1PreparedStatement[] = [
    db.prepare('DELETE FROM idempotency_responses WHERE expires_at <= ?').bind(now.toISOString()),
  ];
  const expiredIds = expired.results.map((row) => row.id);
  const revokedIds = revoked.results.map((row) => row.pairing_id);
  if (expiredIds.length > 0) {
    const placeholders = expiredIds.map(() => '?').join(',');
    statements.push(
      db.prepare(`DELETE FROM push_registrations WHERE pairing_id IN (${placeholders})`).bind(...expiredIds),
      db.prepare(`DELETE FROM device_authorizations WHERE pairing_id IN (${placeholders})`).bind(...expiredIds),
      db.prepare(`DELETE FROM pairings WHERE id IN (${placeholders})`).bind(...expiredIds),
    );
  }
  if (revokedIds.length > 0) {
    const placeholders = revokedIds.map(() => '?').join(',');
    statements.push(
      db.prepare(`DELETE FROM push_registrations WHERE pairing_id IN (${placeholders})`).bind(...revokedIds),
      db.prepare(`DELETE FROM device_authorizations WHERE pairing_id IN (${placeholders})`).bind(...revokedIds),
      db.prepare(`DELETE FROM revocations WHERE pairing_id IN (${placeholders})`).bind(...revokedIds),
      db.prepare(`DELETE FROM pairings WHERE id IN (${placeholders})`).bind(...revokedIds),
    );
  }
  await db.batch(statements);
}

async function registerManualFailure(db: D1Database, pair: PairRow, now: Date): Promise<boolean> {
  await db.prepare("UPDATE pairings SET manual_attempts = MIN(5, manual_attempts + 1), updated_at = ? WHERE id = ? AND state = 'reserved' AND seat_released = 0").bind(now.toISOString(), pair.id).run();
  const current = await getPair(db, pair.id);
  if (!current) return true;
  if (current.manual_attempts >= MANUAL_CODE_MAX_ATTEMPTS && current.seat_released === 0) {
    await db.batch([
      db.prepare("UPDATE pairings SET state = 'expired', seat_released = 1, revoked_at = ?, updated_at = ? WHERE id = ? AND state = 'reserved' AND seat_released = 0 AND manual_attempts >= 5").bind(now.toISOString(), now.toISOString(), pair.id),
      db.prepare("UPDATE service_capacity SET active_pair_count = MAX(0, active_pair_count - changes()), updated_at = ? WHERE id = 'remote-companion' AND changes() > 0").bind(now.toISOString()),
      db.prepare("UPDATE device_authorizations SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE pairing_id = ? AND status = 'active' AND changes() > 0").bind(now.toISOString(), now.toISOString(), pair.id),
    ]);
  }
  return current.manual_attempts >= MANUAL_CODE_MAX_ATTEMPTS;
}

async function finalizeRevocation(db: D1Database, receipt: RevocationRow, now: Date, basis: string): Promise<void> {
  const nowString = now.toISOString();
  await db.batch([
    db.prepare("UPDATE pairings SET state = 'revoked', seat_released = 1, channel_epoch = channel_epoch + 1, revoked_at = ?, updated_at = ? WHERE id = ? AND state = 'revoking' AND seat_released = 0").bind(nowString, nowString, receipt.pairing_id),
    db.prepare("UPDATE service_capacity SET active_pair_count = MAX(0, active_pair_count - changes()), updated_at = ? WHERE id = 'remote-companion' AND changes() > 0").bind(nowString),
    db.prepare("UPDATE device_authorizations SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE pairing_id = ? AND status = 'active' AND changes() > 0").bind(nowString, nowString, receipt.pairing_id),
    db.prepare('DELETE FROM push_registrations WHERE pairing_id = ?').bind(receipt.pairing_id),
    db.prepare("UPDATE revocations SET state = 'revoked', desktop_connector_detached = 1, push_registration_removed = 1, channel_epoch_retired = 1, pair_admission_released = 1, detachment_basis = ?, completed_at = ?, updated_at = ? WHERE id = ? AND state = 'revoking'").bind(basis, nowString, nowString, receipt.id),
  ]);
}

function receiptResult(receipt: RevocationRow): MutationResult {
  return jsonResult(200, {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: receipt.pairing_id,
    state: receipt.state,
    device_authorization_revoked: receipt.device_authorization_revoked === 1,
    token_renewal_denied: receipt.token_renewal_denied === 1,
    desktop_connector_detached: receipt.desktop_connector_detached === 1,
    pair_admission_released: receipt.pair_admission_released === 1,
    detachment_basis: receipt.detachment_basis || null,
  });
}

function deviceActor(auth: AuthContext): string {
  return `device:${auth.pair.id}:${auth.device.device_id}`;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw errors.invalidRequest();
  }
}

function jsonResult(status: number, body: unknown): MutationResult {
  return { status, body, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } };
}

function response(result: MutationResult, requestId: string): Response {
  const headers = new Headers(result.headers ?? {});
  headers.set('Content-Type', 'application/json');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Request-ID', requestId);
  return new Response(JSON.stringify(result.body), { status: result.status, headers });
}

function fakeReadinessPair(): PairRow {
  return {
    id: 'readiness', invitation_id: '', state: 'active', desktop_pair_token_hash: '', claim_secret_hash: '', manual_code_hash: '', manual_attempts: 0,
    expires_at: '', reservation_expires_at: '', desktop_device_id: 'readiness', desktop_device_label: '', ios_device_id: '', ios_device_label: '',
    desktop_public_key: '', ios_public_key: '', authentication_string: '', channel_epoch: 1, created_at: '', updated_at: '', confirmed_at: '', revoked_at: '', seat_released: 0,
  };
}
