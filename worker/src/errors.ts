import { randomId } from './crypto';
import { PROTOCOL_VERSION, type MutationResult } from './types';

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly retryable = false) {
    super(code);
  }
}

export const errors = {
  invalidRequest: () => new HttpError(400, 'invalid_request'),
  unsupportedProtocol: () => new HttpError(400, 'unsupported_protocol'),
  credentialInvalid: () => new HttpError(401, 'credential_invalid'),
  forbidden: () => new HttpError(403, 'forbidden'),
  invitationInvalid: () => new HttpError(400, 'invitation_invalid'),
  invitationExpired: () => new HttpError(410, 'invitation_expired'),
  capacityUnavailable: () => new HttpError(409, 'capacity_unavailable'),
  claimInvalid: () => new HttpError(409, 'claim_invalid'),
  claimAttempts: () => new HttpError(409, 'claim_attempts_exhausted'),
  pairingExpired: () => new HttpError(410, 'pairing_expired'),
  pairingRevoked: () => new HttpError(410, 'pair_revoked'),
  pairingNotReady: () => new HttpError(409, 'pairing_not_ready'),
  authenticationMismatch: () => new HttpError(409, 'authentication_mismatch'),
  idempotencyConflict: () => new HttpError(409, 'idempotency_conflict'),
  idempotencyInFlight: () => new HttpError(409, 'idempotency_in_flight', true),
  providerUnavailable: () => new HttpError(503, 'provider_unavailable', true),
  serviceUnavailable: () => new HttpError(503, 'service_unavailable', true),
};

export function errorResult(error: unknown, requestId = randomId('req')): MutationResult {
  const normalized = error instanceof HttpError ? error : new HttpError(500, 'internal_error');
  return {
    status: normalized.status,
    body: {
      protocol_version: PROTOCOL_VERSION,
      error_code: normalized.code,
      retryable: normalized.retryable,
      request_id: requestId,
    },
    headers: { 'X-Request-ID': requestId },
  };
}

export function logError(requestId: string, route: string, error: unknown): void {
  const code = error instanceof HttpError ? error.code : 'internal_error';
  console.warn(JSON.stringify({ request_id: requestId, route, error_code: code }));
}
