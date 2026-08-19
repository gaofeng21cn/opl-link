import { createHash } from 'node:crypto';
import { PROVIDER, PROTOCOL_VERSION } from './constants.js';
import type { ContentLock, RuntimeContentConfig } from './types.js';

export class ContentLockError extends Error {
  readonly code: 'invalid' | 'mismatch';

  constructor(code: ContentLockError['code'], message: string) {
    super(message);
    this.name = 'ContentLockError';
    this.code = code;
  }
}

const LOCK_FIELDS = ['environment', 'cohort', 'protocol', 'provider', 'service_origin', 'config_digest'] as const;

export function computeConfigDigest(config: Omit<RuntimeContentConfig, 'config_digest'>): `sha256:${string}` {
  const canonical = JSON.stringify({
    environment: config.environment,
    cohort: config.cohort,
    protocol: config.protocol,
    provider: config.provider,
    service_origin: config.service_origin,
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

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ContentLockError('invalid', `Content lock ${field} is required.`);
  }
  return value.trim();
}

export function readContentLock(value: unknown): ContentLock {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ContentLockError('invalid', 'Content lock must be an object.');
  }
  const record = value as Record<string, unknown>;
  const schema = record.schema;
  if (schema !== 'opl_link_desktop_connector_content_lock.v1') {
    throw new ContentLockError('invalid', 'Unsupported desktop connector content lock schema.');
  }
  const environment = asNonEmptyString(record.environment, 'environment');
  const cohort = asNonEmptyString(record.cohort, 'cohort');
  if (record.protocol !== PROTOCOL_VERSION) {
    throw new ContentLockError('invalid', 'Content lock protocol is not opl_remote_transport.v1.');
  }
  if (record.provider !== PROVIDER) {
    throw new ContentLockError('invalid', 'Content lock provider must be Ably.');
  }
  const service_origin = normalizeServiceOrigin(record.service_origin);
  const config_digest = asNonEmptyString(record.config_digest, 'config_digest');
  if (!/^sha256:[a-f0-9]{64}$/u.test(config_digest)) {
    throw new ContentLockError('invalid', 'Content lock config digest must be sha256 hex.');
  }
  const expectedDigest = computeConfigDigest({
    environment,
    cohort,
    protocol: PROTOCOL_VERSION,
    provider: PROVIDER,
    service_origin,
  });
  if (config_digest !== expectedDigest) {
    throw new ContentLockError('invalid', 'Content lock config digest does not match its fields.');
  }
  return {
    schema: 'opl_link_desktop_connector_content_lock.v1',
    environment,
    cohort,
    protocol: PROTOCOL_VERSION,
    provider: PROVIDER,
    service_origin,
    config_digest: config_digest as `sha256:${string}`,
  };
}

export function validateContentLock(lockValue: unknown, runtimeValue: unknown): ContentLock {
  const lock = readContentLock(lockValue);
  if (!runtimeValue || typeof runtimeValue !== 'object' || Array.isArray(runtimeValue)) {
    throw new ContentLockError('mismatch', 'Framework runtime content configuration is required.');
  }
  const runtime = runtimeValue as Record<string, unknown>;
  const normalizedRuntime: RuntimeContentConfig = {
    environment: asNonEmptyString(runtime.environment, 'environment'),
    cohort: asNonEmptyString(runtime.cohort, 'cohort'),
    protocol: runtime.protocol === PROTOCOL_VERSION ? PROTOCOL_VERSION : (runtime.protocol as RuntimeContentConfig['protocol']),
    provider: runtime.provider === PROVIDER ? PROVIDER : (runtime.provider as RuntimeContentConfig['provider']),
    service_origin: normalizeServiceOrigin(runtime.service_origin),
    config_digest: asNonEmptyString(runtime.config_digest, 'config_digest') as `sha256:${string}`,
  };
  for (const field of LOCK_FIELDS) {
    if (normalizedRuntime[field] !== lock[field]) {
      throw new ContentLockError('mismatch', `Framework content configuration does not match ${field}.`);
    }
  }
  return lock;
}

export const IMPLEMENTATION_CONTENT_LOCK = readContentLock({
  schema: 'opl_link_desktop_connector_content_lock.v1',
  environment: 'implementation',
  cohort: 'ably-free-implementation-20260819',
  protocol: PROTOCOL_VERSION,
  provider: PROVIDER,
  service_origin: 'https://opl-link-worker.invalid',
  config_digest: 'sha256:7f2c5f22313b0530c53255c53e14855d9ee026ea9f4e67b0e7c918cce49ea5f7',
});
