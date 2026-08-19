export interface Env {
  OPL_LINK_DB: D1Database;
  OPL_LINK_TOKEN_HASH_KEY: string;
  OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY: string;
  OPL_LINK_OPERATOR_TOKEN: string;
  ABLY_API_KEY: string;
  OPL_LINK_ENVIRONMENT?: string;
  OPL_LINK_COHORT_ID?: string;
  OPL_LINK_SERVICE_ORIGIN?: string;
  OPL_LINK_ACTIVE_PAIR_LIMIT?: string;
  OPL_LINK_WARNING_THRESHOLD?: string;
  OPL_LINK_CLOCK_SKEW_SECONDS?: string;
}

export interface ServiceConfig {
  environment: string;
  cohortId: string;
  protocolVersion: string;
  provider: 'ably';
  serviceOrigin: string;
  serviceOriginSource: 'deployment_config' | 'validation_placeholder';
  activePairLimit: number;
  warningThreshold: number;
  pairTtlSeconds: number;
  invitationDefaultTtlSeconds: number;
  invitationMaxTtlSeconds: number;
  manualCodeMaxAttempts: number;
  jwtMaxTtlSeconds: number;
  idempotencyTtlSeconds: number;
  clockSkewSeconds: number;
}

export interface PairRow {
  id: string;
  invitation_id: string;
  state: string;
  desktop_pair_token_hash: string;
  claim_secret_hash: string;
  manual_code_hash: string;
  manual_attempts: number;
  expires_at: string;
  reservation_expires_at: string;
  desktop_device_id: string;
  desktop_device_label: string;
  ios_device_id: string;
  ios_device_label: string;
  desktop_public_key: string;
  ios_public_key: string;
  authentication_string: string;
  channel_epoch: number;
  created_at: string;
  updated_at: string;
  confirmed_at: string;
  revoked_at: string;
  seat_released: number;
}

export interface DeviceAuthRow {
  id: string;
  pairing_id: string;
  device_id: string;
  role: 'desktop' | 'ios';
  bearer_hash: string;
  status: 'active' | 'revoked';
  created_at: string;
  updated_at: string;
  revoked_at: string;
  latest_jwt_expires_at: string;
}

export interface RevocationRow {
  id: string;
  pairing_id: string;
  state: 'revoking' | 'revoked';
  device_authorization_revoked: number;
  token_renewal_denied: number;
  desktop_connector_detached: number;
  push_registration_removed: number;
  channel_epoch_retired: number;
  pair_admission_released: number;
  detachment_basis: string;
  revocation_requested_at: string;
  offline_terminal_at: string;
  completed_at: string;
  updated_at: string;
}

export interface MutationResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface RequestContext {
  requestId: string;
  now: Date;
}

export interface AuthContext {
  pair: PairRow;
  device: DeviceAuthRow;
  bearer: string;
}

export const PROTOCOL_VERSION = 'opl_remote_transport.v1';
export const COHORT_LIMIT = 20;
export const COHORT_WARNING = 15;
export const IDEMPOTENCY_TTL_SECONDS = 10 * 60;
export const PAIR_TTL_SECONDS = 5 * 60;
export const INVITATION_DEFAULT_TTL_SECONDS = 72 * 60 * 60;
export const INVITATION_MAX_TTL_SECONDS = 7 * 24 * 60 * 60;
export const MANUAL_CODE_MAX_ATTEMPTS = 5;
export const JWT_MAX_TTL_SECONDS = 60 * 60;
