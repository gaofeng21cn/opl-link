import { randomBytes } from 'node:crypto';
import { PROTOCOL_VERSION } from './constants.js';
import { normalizeServiceOrigin } from './content-lock.js';
import type {
  CredentialRefreshResponse,
  DeviceActivation,
  PairingConfirmResponse,
  PairingReadResponse,
  PairingStartResponse,
  RenameDeviceResponse,
  RevocationReadResponse,
  RevokeResponse,
} from './types.js';

export type WorkerFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class WorkerError extends Error {
  readonly status: number;
  readonly errorCode: string | null;
  readonly retryable: boolean;
  readonly requestId: string | null;

  constructor(input: {
    status: number;
    errorCode?: string | null;
    retryable?: boolean;
    requestId?: string | null;
  }) {
    const code = input.errorCode ?? 'worker_request_failed';
    super(`OPL Link Worker request failed (${input.status}, ${code}).`);
    this.name = 'WorkerError';
    this.status = input.status;
    this.errorCode = input.errorCode ?? null;
    this.retryable = input.retryable ?? input.status >= 500;
    this.requestId = input.requestId ?? null;
  }
}

type WorkerClientOptions = {
  origin: string;
  fetchImpl?: WorkerFetch;
  requestId?: () => string;
};

type ErrorEnvelope = {
  protocol_version?: unknown;
  error_code?: unknown;
  retryable?: unknown;
  request_id?: unknown;
};

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new WorkerError({ status: 502, errorCode: `invalid_${field}` });
  }
  return value.trim();
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return nonEmptyString(value, field);
}

function safeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new WorkerError({ status: 502, errorCode: `invalid_${field}` });
  }
  return value as number;
}

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new WorkerError({ status: 502, errorCode: 'invalid_worker_response' });
  }
  return value as Record<string, unknown>;
}

function exactKeys(object: Record<string, unknown>, allowed: readonly string[], field: string): void {
  const expected = new Set(allowed);
  if (Object.keys(object).some((key) => !expected.has(key))) {
    throw new WorkerError({ status: 502, errorCode: `invalid_${field}` });
  }
}

function protocolValue(value: unknown): void {
  if (value !== PROTOCOL_VERSION) {
    throw new WorkerError({ status: 502, errorCode: 'unsupported_protocol' });
  }
}

function expiresAt(value: unknown): string {
  const text = nonEmptyString(value, 'expires_at');
  if (!Number.isFinite(Date.parse(text))) {
    throw new WorkerError({ status: 502, errorCode: 'invalid_expires_at' });
  }
  return text;
}

function parseDeviceActivation(value: unknown): DeviceActivation | null {
  if (value === null || value === undefined) return null;
  const object = objectValue(value);
  exactKeys(object, [
    'device_id',
    'device_label',
    'peer_device_id',
    'peer_device_label',
    'peer_public_key',
    'transport_provider',
    'transport_client_id',
    'publish_channel',
    'subscribe_channel',
    'channel_epoch',
    'capability_token',
    'capability_expires_at',
    'push_recipient_id',
  ], 'device_activation');
  const provider = object.transport_provider;
  if (provider !== undefined && provider !== null && provider !== 'ably') {
    throw new WorkerError({ status: 502, errorCode: 'unsupported_provider' });
  }
  const activation: DeviceActivation = {
    device_id: nonEmptyString(object.device_id, 'device_id'),
  };
  for (const [key, value] of [
    ['device_label', object.device_label],
    ['peer_device_id', object.peer_device_id],
    ['peer_device_label', object.peer_device_label],
    ['peer_public_key', object.peer_public_key],
    ['transport_client_id', object.transport_client_id],
    ['publish_channel', object.publish_channel],
    ['subscribe_channel', object.subscribe_channel],
    ['capability_token', object.capability_token],
    ['capability_expires_at', object.capability_expires_at],
  ] as const) {
    if (value !== undefined && value !== null) {
      (activation as Record<string, unknown>)[key] = nonEmptyString(value, key);
    }
  }
  if (provider !== undefined && provider !== null) activation.transport_provider = 'ably';
  if (object.channel_epoch !== undefined && object.channel_epoch !== null) {
    activation.channel_epoch = safeInteger(object.channel_epoch, 'channel_epoch');
  }
  if (object.push_recipient_id !== undefined) {
    activation.push_recipient_id = optionalString(object.push_recipient_id, 'push_recipient_id');
  }
  return activation;
}

function parsePairingStart(value: unknown): PairingStartResponse {
  const object = objectValue(value);
  exactKeys(object, [
    'protocol_version',
    'pairing_id',
    'desktop_pair_token',
    'claim_secret',
    'manual_code',
    'expires_at',
    'service_url',
  ], 'pairing_start');
  protocolValue(object.protocol_version);
  const serviceUrl = normalizeServiceOrigin(nonEmptyString(object.service_url, 'service_url'));
  return {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: nonEmptyString(object.pairing_id, 'pairing_id'),
    desktop_pair_token: nonEmptyString(object.desktop_pair_token, 'desktop_pair_token'),
    claim_secret: nonEmptyString(object.claim_secret, 'claim_secret'),
    manual_code: nonEmptyString(object.manual_code, 'manual_code'),
    expires_at: expiresAt(object.expires_at),
    service_url: serviceUrl,
  };
}

function parsePairingRead(value: unknown): PairingReadResponse {
  const object = objectValue(value);
  exactKeys(object, [
    'protocol_version',
    'pairing_id',
    'state',
    'authentication_string',
    'expires_at',
    'device_activation',
  ], 'pairing_read');
  protocolValue(object.protocol_version);
  const state = nonEmptyString(object.state, 'state') as PairingReadResponse['state'];
  if (!['reserved', 'claimed', 'awaiting_desktop_confirmation', 'activating', 'active', 'revoking', 'revoked', 'expired'].includes(state)) {
    throw new WorkerError({ status: 502, errorCode: 'invalid_pairing_state' });
  }
  return {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: nonEmptyString(object.pairing_id, 'pairing_id'),
    state,
    authentication_string: optionalString(object.authentication_string, 'authentication_string'),
    expires_at: expiresAt(object.expires_at),
    device_activation: parseDeviceActivation(object.device_activation),
  };
}

function parseConfirm(value: unknown): PairingConfirmResponse {
  const object = objectValue(value);
  exactKeys(object, ['protocol_version', 'pairing_id', 'state'], 'pairing_confirm');
  protocolValue(object.protocol_version);
  const state = nonEmptyString(object.state, 'state') as PairingConfirmResponse['state'];
  return {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: nonEmptyString(object.pairing_id, 'pairing_id'),
    state,
  };
}

function parseCredentials(value: unknown): CredentialRefreshResponse {
  const object = objectValue(value);
  exactKeys(object, [
    'protocol_version',
    'transport_provider',
    'transport_client_id',
    'publish_channel',
    'subscribe_channel',
    'channel_epoch',
    'capability_token',
    'capability_expires_at',
    'push_recipient_id',
  ], 'credentials');
  protocolValue(object.protocol_version);
  if (object.transport_provider !== 'ably') {
    throw new WorkerError({ status: 502, errorCode: 'unsupported_provider' });
  }
  const expires = expiresAt(object.capability_expires_at);
  const now = Date.now();
  const ttl = Date.parse(expires) - now;
  if (ttl <= 0 || ttl > 60 * 60 * 1000) {
    throw new WorkerError({ status: 502, errorCode: 'invalid_credential_ttl' });
  }
  return {
    protocol_version: PROTOCOL_VERSION,
    transport_provider: 'ably',
    transport_client_id: nonEmptyString(object.transport_client_id, 'transport_client_id'),
    publish_channel: nonEmptyString(object.publish_channel, 'publish_channel'),
    subscribe_channel: nonEmptyString(object.subscribe_channel, 'subscribe_channel'),
    channel_epoch: safeInteger(object.channel_epoch, 'channel_epoch'),
    capability_token: nonEmptyString(object.capability_token, 'capability_token'),
    capability_expires_at: expires,
    push_recipient_id: optionalString(object.push_recipient_id, 'push_recipient_id'),
  };
}

function parseRevoke(value: unknown): RevokeResponse {
  const object = objectValue(value);
  exactKeys(object, [
    'protocol_version',
    'pairing_id',
    'state',
    'revocation_receipt_id',
    'revocation_receipt_token',
  ], 'revoke');
  protocolValue(object.protocol_version);
  const state = nonEmptyString(object.state, 'state') as RevokeResponse['state'];
  if (state !== 'revoking' && state !== 'revoked') {
    throw new WorkerError({ status: 502, errorCode: 'invalid_revocation_state' });
  }
  return {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: nonEmptyString(object.pairing_id, 'pairing_id'),
    state,
    revocation_receipt_id: nonEmptyString(object.revocation_receipt_id, 'revocation_receipt_id'),
    revocation_receipt_token: nonEmptyString(object.revocation_receipt_token, 'revocation_receipt_token'),
  };
}

function parseRevocationRead(value: unknown): RevocationReadResponse {
  const object = objectValue(value);
  exactKeys(object, [
    'protocol_version',
    'pairing_id',
    'state',
    'device_authorization_revoked',
    'token_renewal_denied',
    'desktop_connector_detached',
    'pair_admission_released',
    'detachment_basis',
  ], 'revocation_read');
  protocolValue(object.protocol_version);
  const state = nonEmptyString(object.state, 'state') as RevocationReadResponse['state'];
  if (state !== 'revoking' && state !== 'revoked') {
    throw new WorkerError({ status: 502, errorCode: 'invalid_revocation_state' });
  }
  const bool = (field: string): boolean => {
    if (typeof object[field] !== 'boolean') throw new WorkerError({ status: 502, errorCode: `invalid_${field}` });
    return object[field] as boolean;
  };
  return {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: nonEmptyString(object.pairing_id, 'pairing_id'),
    state,
    device_authorization_revoked: bool('device_authorization_revoked'),
    token_renewal_denied: bool('token_renewal_denied'),
    desktop_connector_detached: bool('desktop_connector_detached'),
    pair_admission_released: bool('pair_admission_released'),
    detachment_basis: optionalString(object.detachment_basis, 'detachment_basis'),
  };
}

function parseRenameDevice(value: unknown): RenameDeviceResponse {
  const object = objectValue(value);
  exactKeys(object, ['protocol_version', 'pairing_id', 'device_id', 'display_name'], 'rename_device');
  protocolValue(object.protocol_version);
  return {
    protocol_version: PROTOCOL_VERSION,
    pairing_id: nonEmptyString(object.pairing_id, 'pairing_id'),
    device_id: nonEmptyString(object.device_id, 'device_id'),
    display_name: nonEmptyString(object.display_name, 'display_name'),
  };
}

export class RemoteCompanionWorkerClient {
  private readonly origin: string;
  private readonly fetchImpl: WorkerFetch;
  private readonly requestId: () => string;

  constructor(options: WorkerClientOptions) {
    this.origin = normalizeServiceOrigin(options.origin);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.requestId = options.requestId ?? (() => cryptoRandomId());
  }

  async createPairing(input: {
    invitationCode: string;
    desktopDeviceId: string;
    desktopDeviceLabel: string;
    desktopPublicKey: string;
  }): Promise<PairingStartResponse> {
    const response = await this.request('/v1/remote-companion/pairings', {
      method: 'POST',
      body: {
        protocol_version: PROTOCOL_VERSION,
        invitation_code: input.invitationCode,
        desktop_device_id: input.desktopDeviceId,
        desktop_device_label: input.desktopDeviceLabel,
        desktop_public_key: input.desktopPublicKey,
      },
      idempotencyKey: this.requestId(),
    });
    return parsePairingStart(response);
  }

  async readPairing(pairingId: string, bearer: string): Promise<PairingReadResponse> {
    const response = await this.request(`/v1/remote-companion/pairings/${encodeURIComponent(pairingId)}`, {
      method: 'GET',
      bearer,
    });
    return parsePairingRead(response);
  }

  async confirmPairing(pairingId: string, bearer: string, authenticationString: string): Promise<PairingConfirmResponse> {
    const response = await this.request(`/v1/remote-companion/pairings/${encodeURIComponent(pairingId)}/confirm`, {
      method: 'POST',
      bearer,
      body: {
        protocol_version: PROTOCOL_VERSION,
        authentication_string: authenticationString,
      },
      idempotencyKey: this.requestId(),
    });
    return parseConfirm(response);
  }

  async refreshCredentials(pairingId: string, bearer: string, deviceId: string): Promise<CredentialRefreshResponse> {
    const response = await this.request(`/v1/remote-companion/pairings/${encodeURIComponent(pairingId)}/credentials`, {
      method: 'POST',
      bearer,
      body: {
        protocol_version: PROTOCOL_VERSION,
        device_id: deviceId,
      },
      idempotencyKey: this.requestId(),
    });
    return parseCredentials(response);
  }

  async renameDevice(
    pairingId: string,
    bearer: string,
    deviceId: string,
    displayName: string,
  ): Promise<RenameDeviceResponse> {
    const response = await this.request(`/v1/remote-companion/pairings/${encodeURIComponent(pairingId)}/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PATCH',
      bearer,
      body: {
        protocol_version: PROTOCOL_VERSION,
        display_name: displayName,
      },
      idempotencyKey: this.requestId(),
    });
    return parseRenameDevice(response);
  }

  async revokePairing(pairingId: string, bearer: string): Promise<RevokeResponse> {
    const response = await this.request(`/v1/remote-companion/pairings/${encodeURIComponent(pairingId)}`, {
      method: 'DELETE',
      bearer,
      body: {
        protocol_version: PROTOCOL_VERSION,
      },
      idempotencyKey: this.requestId(),
    });
    return parseRevoke(response);
  }

  async readRevocation(receiptId: string, receiptToken: string): Promise<RevocationReadResponse> {
    const response = await this.request(`/v1/remote-companion/revocations/${encodeURIComponent(receiptId)}`, {
      method: 'GET',
      bearer: receiptToken,
    });
    return parseRevocationRead(response);
  }

  async detachDesktopConnector(receiptId: string, bearer: string): Promise<RevocationReadResponse> {
    const response = await this.request(`/v1/remote-companion/revocations/${encodeURIComponent(receiptId)}/desktop-detach`, {
      method: 'POST',
      bearer,
      body: {
        protocol_version: PROTOCOL_VERSION,
        detachment_basis: 'desktop_ack',
      },
      idempotencyKey: this.requestId(),
    });
    return parseRevocationRead(response);
  }

  private async request(
    path: string,
    input: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      bearer?: string;
      body?: Record<string, unknown>;
      idempotencyKey?: string;
    },
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (input.body) headers['content-type'] = 'application/json';
    if (input.bearer) headers.authorization = `Bearer ${input.bearer}`;
    if (input.idempotencyKey) headers['idempotency-key'] = input.idempotencyKey;
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.origin).toString(), {
        method: input.method,
        headers,
        body: input.body ? JSON.stringify(input.body) : undefined,
      });
    } catch {
      throw new WorkerError({ status: 0, errorCode: 'network_error', retryable: true });
    }
    let parsed: unknown = null;
    try {
      const text = await response.text();
      if (text) parsed = JSON.parse(text);
    } catch {
      throw new WorkerError({ status: response.status, errorCode: 'invalid_json_response' });
    }
    if (!response.ok) {
      const error = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as ErrorEnvelope
        : {};
      throw new WorkerError({
        status: response.status,
        errorCode: typeof error.error_code === 'string' ? error.error_code : null,
        retryable: typeof error.retryable === 'boolean' ? error.retryable : undefined,
        requestId: typeof error.request_id === 'string' ? error.request_id : null,
      });
    }
    return parsed;
  }
}

function cryptoRandomId(): string {
  return randomBytes(16).toString('hex');
}
