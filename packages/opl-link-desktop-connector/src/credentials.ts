import { Buffer } from 'node:buffer';
import { SECRET_FIELD_NAMES } from './constants.js';
import { validateContentLock } from './content-lock.js';
import type {
  ActiveCredentialRecord,
  CredentialDocument,
  EncryptedEvent,
  JsonObject,
  PendingRevocationRecord,
  PendingOperationName,
  PendingOperationRecord,
  ProtectedOpaqueBlobPort,
  RequestReceiptRecord,
  RuntimeContentConfig,
  TransportCredential,
  X25519KeyMaterial,
} from './types.js';

export const ACTIVE_CREDENTIAL_BLOB_KEY = 'opl-link-desktop-connector.active-credential.v1';
export const MAX_REQUEST_RECEIPTS = 256;
const REFRESH_LEAD_MS = 5 * 60 * 1000;

export class CredentialStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialStoreError';
  }
}

function objectValue(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CredentialStoreError(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new CredentialStoreError(`${field} is invalid.`);
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return stringValue(value, field);
}

function integerValue(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new CredentialStoreError(`${field} is invalid.`);
  return value as number;
}

function dateValue(value: unknown, field: string): string {
  const text = stringValue(value, field);
  if (!Number.isFinite(Date.parse(text))) throw new CredentialStoreError(`${field} is invalid.`);
  return text;
}

function parseTransport(value: unknown): TransportCredential {
  const object = objectValue(value, 'transport');
  if (typeof object.provider !== 'string' || !object.provider.trim()) {
    throw new CredentialStoreError('transport provider is invalid.');
  }
  return {
    provider: object.provider.trim(),
    opaque_payload: stringValue(object.opaque_payload, 'opaque_payload'),
    key_epoch: integerValue(object.key_epoch, 'key_epoch'),
    expires_at: dateValue(object.expires_at, 'expires_at'),
    push_recipient_id: nullableString(object.push_recipient_id, 'push_recipient_id'),
  };
}

function parseActive(value: unknown): ActiveCredentialRecord | null {
  if (value === null) return null;
  const object = objectValue(value, 'active');
  const recent = object.recent_inbound_nonces;
  if (!Array.isArray(recent) || recent.some((item) => typeof item !== 'string')) {
    throw new CredentialStoreError('recent_inbound_nonces is invalid.');
  }
  const refresh = objectValue(object.jwt_refresh, 'jwt_refresh');
  return {
    schema: 'opl_link_desktop_connector_active_credential.v1',
    pair_id: stringValue(object.pair_id, 'pair_id'),
    device_id: stringValue(object.device_id, 'device_id'),
    peer_device_id: stringValue(object.peer_device_id, 'peer_device_id'),
    display_name: stringValue(object.display_name, 'display_name'),
    peer_display_name: nullableString(object.peer_display_name, 'peer_display_name'),
    private_key: stringValue(object.private_key, 'private_key'),
    peer_public_key: stringValue(object.peer_public_key, 'peer_public_key'),
    device_credential: stringValue(object.device_credential, 'device_credential'),
    key_epoch: integerValue(object.key_epoch, 'key_epoch'),
    next_outbound_sequence: integerValue(object.next_outbound_sequence, 'next_outbound_sequence'),
    last_inbound_sequence: integerValue(object.last_inbound_sequence, 'last_inbound_sequence'),
    recent_inbound_nonces: recent as string[],
    transport: parseTransport(object.transport),
    jwt_refresh: {
      expires_at: dateValue(refresh.expires_at, 'jwt_refresh.expires_at'),
      refresh_after: dateValue(refresh.refresh_after, 'jwt_refresh.refresh_after'),
      last_refreshed_at: dateValue(refresh.last_refreshed_at, 'jwt_refresh.last_refreshed_at'),
      refresh_failures: integerValue(refresh.refresh_failures, 'jwt_refresh.refresh_failures'),
    },
  };
}

function parsePendingRevocation(value: unknown): PendingRevocationRecord | null {
  if (value === null || value === undefined) return null;
  const object = objectValue(value, 'pending_revocation');
  return {
    pair_id: stringValue(object.pair_id, 'pending_revocation.pair_id'),
    receipt_id: nullableString(object.receipt_id, 'pending_revocation.receipt_id'),
    receipt_token: nullableString(object.receipt_token, 'pending_revocation.receipt_token'),
    desktop_device_id: stringValue(object.desktop_device_id, 'pending_revocation.desktop_device_id'),
    desktop_credential: stringValue(object.desktop_credential, 'pending_revocation.desktop_credential'),
    display_name: nullableString(object.display_name, 'pending_revocation.display_name'),
    terminal_deadline: dateValue(object.terminal_deadline ?? '1970-01-01T00:00:00.000Z', 'pending_revocation.terminal_deadline'),
  };
}

const PENDING_OPERATION_NAMES = new Set<PendingOperationName>(['pair.start', 'pair.confirm', 'pair.revoke', 'pair.detach']);

function parsePendingOperations(value: unknown): PendingOperationRecord[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 8) throw new CredentialStoreError('pending_operations is invalid.');
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const object = objectValue(entry, `pending_operations[${index}]`);
    const operation = object.operation;
    if (typeof operation !== 'string' || !PENDING_OPERATION_NAMES.has(operation as PendingOperationName)) {
      throw new CredentialStoreError(`pending_operations[${index}].operation is invalid.`);
    }
    const record = {
      operation: operation as PendingOperationName,
      idempotency_key: stringValue(object.idempotency_key, `pending_operations[${index}].idempotency_key`),
      request_digest: stringValue(object.request_digest, `pending_operations[${index}].request_digest`),
      pairing_id: nullableString(object.pairing_id, `pending_operations[${index}].pairing_id`),
      created_at: dateValue(object.created_at, `pending_operations[${index}].created_at`),
    } satisfies PendingOperationRecord;
    if (seen.has(record.operation)) throw new CredentialStoreError('pending_operations contains a duplicate operation.');
    seen.add(record.operation);
    return record;
  });
}

function parseEvent(value: unknown): EncryptedEvent {
  const object = objectValue(value, 'request_receipt.response');
  const payload = objectValue(object.payload, 'request_receipt.response.payload') as JsonObject;
  const eventType = stringValue(object.event_type, 'request_receipt.response.event_type') as EncryptedEvent['event_type'];
  return {
    kind: 'event',
    event_id: stringValue(object.event_id, 'request_receipt.response.event_id'),
    request_id: nullableString(object.request_id, 'request_receipt.response.request_id'),
    event_type: eventType,
    canonical_revision: nullableString(object.canonical_revision, 'request_receipt.response.canonical_revision'),
    payload,
  };
}

function parseRequestReceipts(value: unknown): RequestReceiptRecord[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_REQUEST_RECEIPTS) {
    throw new CredentialStoreError('request_receipts is invalid.');
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const object = objectValue(entry, `request_receipts[${index}]`);
    const record = {
      pair_id: stringValue(object.pair_id, `request_receipts[${index}].pair_id`),
      key_epoch: integerValue(object.key_epoch, `request_receipts[${index}].key_epoch`),
      request_id: stringValue(object.request_id, `request_receipts[${index}].request_id`),
      response: parseEvent(object.response),
    } satisfies RequestReceiptRecord;
    const key = `${record.pair_id}:${record.key_epoch}:${record.request_id}`;
    if (seen.has(key)) throw new CredentialStoreError('request_receipts contains a duplicate scope.');
    seen.add(key);
    return record;
  });
}

function parseDocument(value: unknown, runtimeLock: RuntimeContentConfig): CredentialDocument {
  const object = objectValue(value, 'credential document');
  if (object.schema !== 'opl_link_desktop_connector_credentials.v1') {
    throw new CredentialStoreError('credential document schema is unsupported.');
  }
  const lock = validateContentLock(object.lock, runtimeLock);
  return {
    schema: 'opl_link_desktop_connector_credentials.v1',
    lock,
    active: parseActive(object.active),
    pending_revocation: parsePendingRevocation(object.pending_revocation),
    pending_operations: parsePendingOperations(object.pending_operations),
    request_receipts: parseRequestReceipts(object.request_receipts),
  };
}

export class ProtectedCredentialStore {
  constructor(
    private readonly blob: ProtectedOpaqueBlobPort,
    private readonly runtimeLock: RuntimeContentConfig,
  ) {}

  async load(): Promise<CredentialDocument> {
    const bytes = await this.blob.read(ACTIVE_CREDENTIAL_BLOB_KEY);
    if (!bytes) return this.empty();
    try {
      return parseDocument(JSON.parse(Buffer.from(bytes).toString('utf8')), this.runtimeLock);
    } catch (error) {
      if (error instanceof CredentialStoreError) throw error;
      throw new CredentialStoreError('protected credential blob is unreadable.');
    }
  }

  async save(document: CredentialDocument): Promise<void> {
    validateContentLock(document.lock, this.runtimeLock);
    if (document.request_receipts.length > MAX_REQUEST_RECEIPTS) {
      throw new CredentialStoreError('request_receipts exceeds the bounded limit.');
    }
    const encoded = Buffer.from(JSON.stringify(document), 'utf8');
    await this.blob.write(ACTIVE_CREDENTIAL_BLOB_KEY, encoded);
  }

  async saveState(input: {
    active: ActiveCredentialRecord | null;
    pendingRevocation: PendingRevocationRecord | null;
    pendingOperations: readonly PendingOperationRecord[];
    requestReceipts: readonly RequestReceiptRecord[];
  }): Promise<void> {
    await this.save({
      schema: 'opl_link_desktop_connector_credentials.v1',
      lock: this.runtimeLock,
      active: input.active,
      pending_revocation: input.pendingRevocation,
      pending_operations: [...input.pendingOperations],
      request_receipts: [...input.requestReceipts],
    });
  }

  async setActive(active: ActiveCredentialRecord | null): Promise<void> {
    const current = await this.load();
    await this.save({ ...current, active });
  }

  async clear(): Promise<void> {
    await this.blob.delete(ACTIVE_CREDENTIAL_BLOB_KEY);
  }

  private empty(): CredentialDocument {
    return {
      schema: 'opl_link_desktop_connector_credentials.v1',
      lock: this.runtimeLock,
      active: null,
      pending_revocation: null,
      pending_operations: [],
      request_receipts: [],
    };
  }
}

export function createActiveCredential(input: {
  pairId: string;
  deviceId: string;
  peerDeviceId: string;
  displayName: string;
  peerDisplayName: string | null;
  keyMaterial: X25519KeyMaterial;
  peerPublicKey: string;
  deviceCredential: string;
  keyEpoch: number;
  transport: TransportCredential;
  now?: Date;
}): ActiveCredentialRecord {
  const now = input.now ?? new Date();
  const expiresAt = Date.parse(input.transport.expires_at);
  const ttl = expiresAt - now.getTime();
  if (!Number.isFinite(expiresAt) || ttl <= 0 || ttl > 60 * 60 * 1000) {
    throw new CredentialStoreError('transport credential TTL is outside the one-hour contract.');
  }
  const refreshAfter = new Date(Math.max(now.getTime() + 1_000, expiresAt - REFRESH_LEAD_MS)).toISOString();
  return {
    schema: 'opl_link_desktop_connector_active_credential.v1',
    pair_id: input.pairId,
    device_id: input.deviceId,
    peer_device_id: input.peerDeviceId,
    display_name: input.displayName,
    peer_display_name: input.peerDisplayName,
    private_key: input.keyMaterial.private_key,
    peer_public_key: input.peerPublicKey,
    device_credential: input.deviceCredential,
    key_epoch: input.keyEpoch,
    next_outbound_sequence: 1,
    last_inbound_sequence: 0,
    recent_inbound_nonces: [],
    transport: input.transport,
    jwt_refresh: {
      expires_at: input.transport.expires_at,
      refresh_after: refreshAfter,
      last_refreshed_at: now.toISOString(),
      refresh_failures: 0,
    },
  };
}

export function needsCredentialRefresh(active: ActiveCredentialRecord, now = Date.now()): boolean {
  return Date.parse(active.jwt_refresh.refresh_after) <= now || Date.parse(active.jwt_refresh.expires_at) <= now + REFRESH_LEAD_MS;
}

export function updateCredentialTransport(
  active: ActiveCredentialRecord,
  transport: TransportCredential,
  now = new Date(),
): ActiveCredentialRecord {
  const expiresAt = Date.parse(transport.expires_at);
  const ttl = expiresAt - now.getTime();
  if (!Number.isFinite(expiresAt) || ttl <= 0 || ttl > 60 * 60 * 1000) {
    throw new CredentialStoreError('transport credential TTL is outside the one-hour contract.');
  }
  return {
    ...active,
    key_epoch: transport.key_epoch,
    transport,
    jwt_refresh: {
      expires_at: transport.expires_at,
      refresh_after: new Date(Math.max(now.getTime() + 1_000, expiresAt - REFRESH_LEAD_MS)).toISOString(),
      last_refreshed_at: now.toISOString(),
      refresh_failures: 0,
    },
  };
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, child]) => [
      key,
      SECRET_FIELD_NAMES.has(key.toLowerCase()) ? '[redacted]' : redactSecrets(child),
    ]),
  );
}
