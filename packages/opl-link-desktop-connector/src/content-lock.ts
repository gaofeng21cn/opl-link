import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { PROVIDER, PROTOCOL_VERSION } from './constants.js';
import type { JsonObject, ContentLock, RuntimeContentConfig } from './types.js';

export class ContentLockError extends Error {
  readonly code: 'invalid' | 'mismatch';

  constructor(code: ContentLockError['code'], message: string) {
    super(message);
    this.name = 'ContentLockError';
    this.code = code;
  }
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ContentLockError('invalid', `Content lock ${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ContentLockError('invalid', `Content lock ${field} is required.`);
  }
  return value.trim();
}

function asJsonObject(value: unknown, field: string): JsonObject {
  const record = asRecord(value, field);
  return JSON.parse(JSON.stringify(record)) as JsonObject;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function computeConfigDigest(
  config: Omit<RuntimeContentConfig, 'config_digest'>,
): `sha256:${string}` {
  const canonical = canonicalJson({
    environment: config.environment,
    cohort_id: config.cohort_id,
    protocol_version: config.protocol_version,
    provider: config.provider,
    service_origin: config.service_origin,
    config_summary: config.config_summary,
  });
  return `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

export function normalizeServiceOrigin(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ContentLockError('invalid', 'Content lock service origin is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new ContentLockError('invalid', 'Content lock service origin is invalid.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ContentLockError('invalid', 'Content lock service origin must be an HTTPS origin.');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new ContentLockError('invalid', 'Content lock service origin must not contain a path.');
  }
  return parsed.origin;
}

/** Normalize the Framework-provided release cohort. */
export function readContentLock(value: unknown): ContentLock {
  const record = asRecord(value, 'root');
  const environment = asNonEmptyString(record.environment, 'environment');
  const cohortId = asNonEmptyString(record.cohort_id, 'cohort_id');
  const protocolVersion = asNonEmptyString(record.protocol_version, 'protocol_version');
  if (protocolVersion !== PROTOCOL_VERSION) {
    throw new ContentLockError('invalid', 'Content lock protocol is not opl_remote_transport.v1.');
  }
  const provider = typeof record.provider === 'string' ? record.provider.trim() : null;
  if (provider !== PROVIDER) {
    throw new ContentLockError('invalid', 'Content lock provider must be Ably.');
  }
  const service_origin = normalizeServiceOrigin(record.service_origin);
  const config_summary = asJsonObject(record.config_summary, 'config_summary');
  const config_digest = asNonEmptyString(record.config_digest, 'config_digest');
  if (!/^sha256:[a-f0-9]{64}$/u.test(config_digest)) {
    throw new ContentLockError('invalid', 'Content lock config digest must be sha256 hex.');
  }
  const normalized: RuntimeContentConfig = {
    environment,
    cohort_id: cohortId,
    protocol_version: PROTOCOL_VERSION,
    provider: PROVIDER,
    service_origin,
    config_summary,
    config_digest: config_digest as `sha256:${string}`,
  };
  if (normalized.config_digest !== computeConfigDigest(normalized)) {
    throw new ContentLockError('invalid', 'Content lock config digest does not match its canonical fields.');
  }
  return normalized;
}

export function validateContentLock(lockValue: unknown, runtimeValue: unknown): ContentLock {
  const lock = readContentLock(lockValue);
  const runtime = readContentLock(runtimeValue);
  for (const field of [
    'environment',
    'cohort_id',
    'protocol_version',
    'provider',
    'service_origin',
    'config_digest',
  ] as const) {
    if (runtime[field] !== lock[field]) {
      throw new ContentLockError('mismatch', `Framework content configuration does not match ${field}.`);
    }
  }
  if (canonicalJson(runtime.config_summary) !== canonicalJson(lock.config_summary)) {
    throw new ContentLockError('mismatch', 'Framework content configuration does not match config_summary.');
  }
  return lock;
}

export function readPackagedContentLock(): ContentLock {
  try {
    const bytes = fs.readFileSync(new URL('../release-cohort.json', import.meta.url));
    return readContentLock(JSON.parse(bytes.toString('utf8')));
  } catch (error) {
    if (error instanceof ContentLockError) throw error;
    throw new ContentLockError('invalid', 'Packaged release-cohort.json is unreadable.');
  }
}

// Test fixture only. Runtime code must use the Framework activation context.
export const IMPLEMENTATION_CONTENT_LOCK = readContentLock({
  environment: 'validation',
  cohort_id: 'ably-validation-20260819',
  protocol_version: PROTOCOL_VERSION,
  provider: PROVIDER,
  service_origin: 'https://validation.invalid',
  config_summary: {
    active_pair_limit: 20,
    warning_threshold: 15,
    pair_ttl_seconds: 300,
    invitation_default_ttl_seconds: 259200,
    invitation_max_ttl_seconds: 604800,
    manual_code_max_attempts: 5,
    jwt_max_ttl_seconds: 3600,
    idempotency_response_ttl_seconds: 600,
    clock_skew_seconds: 30,
  },
  config_digest: 'sha256:721fce8b69d45bc311857fe774201427add86e038cf36243d80b3efa673a9718',
});
