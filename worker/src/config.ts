import releaseCohort from '../../release-cohort.json';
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

export function serviceConfig(env: Env): ServiceConfig {
  requireLockedValue(env.OPL_LINK_ENVIRONMENT, releaseCohort.environment, 'environment');
  requireLockedValue(env.OPL_LINK_COHORT_ID, releaseCohort.cohort_id, 'cohort_id');
  requireLockedValue(env.OPL_LINK_SERVICE_ORIGIN, releaseCohort.service_origin, 'service_origin');
  requireLockedValue(env.OPL_LINK_ACTIVE_PAIR_LIMIT, String(COHORT_LIMIT), 'active_pair_limit');
  requireLockedValue(env.OPL_LINK_WARNING_THRESHOLD, String(COHORT_WARNING), 'warning_threshold');
  requireLockedValue(
    env.OPL_LINK_CLOCK_SKEW_SECONDS,
    String(releaseCohort.config_summary.clock_skew_seconds),
    'clock_skew_seconds',
  );
  if (releaseCohort.provider !== 'ably') throw new Error('invalid_release_cohort_provider');
  if (!isHttpsOrigin(releaseCohort.service_origin)) throw new Error('invalid_service_origin');
  if (!['deployment_config', 'validation_placeholder'].includes(releaseCohort.service_origin_source)) {
    throw new Error('invalid_service_origin_source');
  }
  const activePairLimit = COHORT_LIMIT;
  const warningThreshold = COHORT_WARNING;
  if (warningThreshold > activePairLimit) throw new Error('invalid_warning_threshold');
  return {
    environment: releaseCohort.environment,
    cohortId: releaseCohort.cohort_id,
    protocolVersion: PROTOCOL_VERSION,
    provider: 'ably',
    serviceOrigin: releaseCohort.service_origin,
    serviceOriginSource: releaseCohort.service_origin_source as 'deployment_config' | 'validation_placeholder',
    activePairLimit,
    warningThreshold,
    pairTtlSeconds: PAIR_TTL_SECONDS,
    invitationDefaultTtlSeconds: INVITATION_DEFAULT_TTL_SECONDS,
    invitationMaxTtlSeconds: INVITATION_MAX_TTL_SECONDS,
    manualCodeMaxAttempts: MANUAL_CODE_MAX_ATTEMPTS,
    jwtMaxTtlSeconds: JWT_MAX_TTL_SECONDS,
    idempotencyTtlSeconds: IDEMPOTENCY_TTL_SECONDS,
    clockSkewSeconds: releaseCohort.config_summary.clock_skew_seconds,
  };
}

export async function configDigest(config: ServiceConfig): Promise<string> {
  const digest = `sha256:${await sha256Hex(canonicalJson({
    environment: config.environment,
    cohort_id: config.cohortId,
    protocol_version: config.protocolVersion,
    provider: config.provider,
    service_origin: config.serviceOrigin,
    config_summary: configSummary(config),
  }))}`;
  if (digest !== releaseCohort.config_digest) throw new Error('release_cohort_digest_mismatch');
  return digest;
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

function requireLockedValue(value: string | undefined, expected: string, name: string): void {
  if (value !== undefined && value.trim() !== expected) throw new Error(`release_cohort_${name}_mismatch`);
}

function isHttpsOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && (parsed.pathname === '' || parsed.pathname === '/') && parsed.search === '' && parsed.hash === '';
  } catch {
    return false;
  }
}
