import { openJson, requestDigest, sealJson } from './crypto';
import { errorResult, errors, HttpError } from './errors';
import type { Env, MutationResult } from './types';

interface IdempotencyRow {
  route: string;
  actor: string;
  idempotency_key: string;
  request_digest: string;
  response_status: number;
  response_headers: string;
  response_ciphertext: string;
  response_iv: string;
  expires_at: string;
}

export function idempotencyKey(request: Request): string {
  const key = request.headers.get('Idempotency-Key')?.trim() ?? '';
  if (!key || key.length > 256) throw errors.invalidRequest();
  return key;
}

export async function runIdempotent(
  env: Env,
  route: string,
  actor: string,
  key: string,
  requestBody: unknown,
  now: Date,
  operation: () => Promise<MutationResult>,
): Promise<MutationResult> {
  const db = env.OPL_LINK_DB;
  const digest = await requestDigest(route, actor, requestBody);
  const existing = await db
    .prepare('SELECT route, actor, idempotency_key, request_digest, response_status, response_headers, response_ciphertext, response_iv, expires_at FROM idempotency_responses WHERE route = ? AND actor = ? AND idempotency_key = ?')
    .bind(route, actor, key)
    .first<IdempotencyRow>();
  if (existing) {
    const expiry = Date.parse(existing.expires_at);
    if (Number.isFinite(expiry) && expiry <= now.getTime()) {
      await db.prepare('DELETE FROM idempotency_responses WHERE route = ? AND actor = ? AND idempotency_key = ?').bind(route, actor, key).run();
    } else {
      if (existing.request_digest !== digest) throw errors.idempotencyConflict();
      if (!existing.response_ciphertext || !existing.response_iv || existing.response_status === 0) throw errors.idempotencyInFlight();
      try {
        const value = await openJson<MutationResult>(env.OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY, {
          ciphertext: existing.response_ciphertext,
          iv: existing.response_iv,
        }, aad(route, actor, digest));
        return value;
      } catch {
        throw errors.serviceUnavailable();
      }
    }
  }

  const reservation = await db
    .prepare('INSERT OR IGNORE INTO idempotency_responses(route, actor, idempotency_key, request_digest, response_status, response_headers, response_ciphertext, response_iv, created_at, expires_at) VALUES (?, ?, ?, ?, 0, \'{}\', \'\', \'\', ?, ?)')
    .bind(route, actor, key, digest, now.toISOString(), new Date(now.getTime() + 10 * 60 * 1000).toISOString())
    .run();
  if ((reservation.meta?.changes ?? 0) === 0) {
    const concurrent = await db
      .prepare('SELECT route, actor, idempotency_key, request_digest, response_status, response_headers, response_ciphertext, response_iv, expires_at FROM idempotency_responses WHERE route = ? AND actor = ? AND idempotency_key = ?')
      .bind(route, actor, key)
      .first<IdempotencyRow>();
    if (!concurrent || concurrent.request_digest !== digest) throw errors.idempotencyConflict();
    if (!concurrent.response_ciphertext) throw errors.idempotencyInFlight();
    return openJson<MutationResult>(env.OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY, {
      ciphertext: concurrent.response_ciphertext,
      iv: concurrent.response_iv,
    }, aad(route, actor, digest));
  }

  let result: MutationResult;
  try {
    result = await operation();
  } catch (error) {
    if (error instanceof HttpError) {
      result = errorResult(error);
    } else {
      await db.prepare('DELETE FROM idempotency_responses WHERE route = ? AND actor = ? AND idempotency_key = ?').bind(route, actor, key).run();
      throw error;
    }
  }
  const sealed = await sealJson(env.OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY, result, aad(route, actor, digest));
  await db
    .prepare('UPDATE idempotency_responses SET response_status = ?, response_headers = ?, response_ciphertext = ?, response_iv = ? WHERE route = ? AND actor = ? AND idempotency_key = ? AND request_digest = ?')
    .bind(result.status, JSON.stringify(result.headers ?? {}), sealed.ciphertext, sealed.iv, route, actor, key, digest)
    .run();
  return result;
}

function aad(route: string, actor: string, digest: string): string {
  return `${route}\n${actor}\n${digest}`;
}
