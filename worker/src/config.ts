import { sha256Hex, canonicalJson } from './crypto';
import {
  COHORT_LIMIT,
  COHORT_WARNING,
  IDEMPOTENCY_TTL_SECONDS,
  INVITATION_DEFAULT_TTL_SECONDS,
  INVITATION_MAX_TTL_SECONDS,
  JWT_MAX_TTL_SECONDS,
  MANUAL_CODE_MAX_ATTEMPTS,
  PAIR_TTL_SECONDS,
  PROTOCOL_VERSION,
  type Env,
  type ServiceConfig,
} from './types';

const VALIDATION_PLACEHOLDER = 'https://validation.invalid';

export function serviceConfig(env: Env): ServiceConfig {
  const originValue = env.OPL_LINK_SERVICE_ORIGIN?.trim() ?? '';
  const serviceOrigin = originValue || VALIDATION_PLACEHOLDER;
  const serviceOriginSource = originValue ? 'deployment_config' : 'validation_placeholder';
  if (!isHttpsOrigin(serviceOrigin)) throw new Error('invalid_service_origin');
  const activePairLimit = lockedCohortValue(env.OPL_LINK_ACTIVE_PAIR_LIMIT, COHORT_LIMIT, 'active_pair_limit');
  const warningThreshold = lockedCohortValue(env.OPL_LINK_WARNING_THRESHOLD, COHORT_WARNING, 'warning_threshold');
  if (warningThreshold > activePairLimit) throw new Error('invalid_warning_threshold');
  return {
    environment: env.OPL_LINK_ENVIRONMENT?.trim() || 'validation',
    cohortId: env.OPL_LINK_COHORT_ID?.trim() || 'ably-validation-20260819',
    protocolVersion: PROTOCOL_VERSION,
    provider: 'ably',
    serviceOrigin: serviceOrigin.replace(/\/$/, ''),
    serviceOriginSource,
    activePairLimit,
    warningThreshold,
    pairTtlSeconds: PAIR_TTL_SECONDS,
    invitationDefaultTtlSeconds: INVITATION_DEFAULT_TTL_SECONDS,
    invitationMaxTtlSeconds: INVITATION_MAX_TTL_SECONDS,
    manualCodeMaxAttempts: MANUAL_CODE_MAX_ATTEMPTS,
    jwtMaxTtlSeconds: JWT_MAX_TTL_SECONDS,
    idempotencyTtlSeconds: IDEMPOTENCY_TTL_SECONDS,
    clockSkewSeconds: positiveInteger(env.OPL_LINK_CLOCK_SKEW_SECONDS, 30),
  };
}

export async function configDigest(config: ServiceConfig): Promise<string> {
  return `sha256:${await sha256Hex(canonicalJson({
    environment: config.environment,
    cohort_id: config.cohortId,
    protocol_version: config.protocolVersion,
    provider: config.provider,
    service_origin: config.serviceOrigin,
    config_summary: configSummary(config),
  }))}`;
}

export function configSummary(config: ServiceConfig): Record<string, unknown> {
  return {
    active_pair_limit: config.activePairLimit,
    warning_threshold: config.warningThreshold,
    pair_ttl_seconds: config.pairTtlSeconds,
    invitation_default_ttl_seconds: config.invitationDefaultTtlSeconds,
    invitation_max_ttl_seconds: config.invitationMaxTtlSeconds,
    manual_code_max_attempts: config.manualCodeMaxAttempts,
    jwt_max_ttl_seconds: config.jwtMaxTtlSeconds,
    idempotency_response_ttl_seconds: config.idempotencyTtlSeconds,
    clock_skew_seconds: config.clockSkewSeconds,
  };
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('invalid_positive_integer');
  return parsed;
}

function lockedCohortValue(value: string | undefined, expected: number, name: string): number {
  if (value === undefined || value.trim() === '') return expected;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed !== expected) throw new Error(`invalid_validation_cohort_${name}`);
  return expected;
}

function isHttpsOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && (parsed.pathname === '' || parsed.pathname === '/') && parsed.search === '' && parsed.hash === '';
  } catch {
    return false;
  }
}
