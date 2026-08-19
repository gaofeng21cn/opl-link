import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  MAX_ENVELOPE_BYTES,
  PRODUCT_ACTION_TO_WIRE,
  PROTOCOL_VERSION,
  WIRE_ACTIONS,
  WIRE_EVENT_TYPES,
  type ChannelDirection,
  type WireActionId,
  type WireEventType,
} from './constants.js';
import type {
  EncryptedCommand,
  EncryptedEnvelope,
  EncryptedEvent,
  JsonObject,
  JsonValue,
  X25519KeyMaterial,
} from './types.js';

const X25519_PRIVATE_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X25519_PUBLIC_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const NONCE_BYTES = 12;
const GCM_TAG_BYTES = 16;

export class ProtocolError extends Error {
  readonly code:
    | 'invalid_envelope'
    | 'unsupported_protocol'
    | 'unsupported_action'
    | 'unsupported_event'
    | 'authentication_failed'
    | 'invalid_payload'
    | 'invalid_key';

  constructor(code: ProtocolError['code'], message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

export function encodeBase64Url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64url');
}

export function decodeBase64Url(value: unknown, field: string): Buffer {
  if (typeof value !== 'string' || !value || value.includes('=') || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new ProtocolError('invalid_envelope', `${field} must be unpadded base64url.`);
  }
  const decoded = Buffer.from(value, 'base64url');
  if (!decoded.length || encodeBase64Url(decoded) !== value) {
    throw new ProtocolError('invalid_envelope', `${field} is not canonical base64url.`);
  }
  return decoded;
}

function assertRawKey(value: Uint8Array, field: string): Buffer {
  const bytes = Buffer.from(value);
  if (bytes.length !== 32) {
    throw new ProtocolError('invalid_key', `${field} must contain 32 raw bytes.`);
  }
  return bytes;
}

function privateKeyFromRaw(raw: Uint8Array) {
  const bytes = assertRawKey(raw, 'private_key');
  return createPrivateKey({
    key: Buffer.concat([X25519_PRIVATE_PREFIX, bytes]),
    format: 'der',
    type: 'pkcs8',
  });
}

function publicKeyFromRaw(raw: Uint8Array) {
  const bytes = assertRawKey(raw, 'public_key');
  return createPublicKey({
    key: Buffer.concat([X25519_PUBLIC_PREFIX, bytes]),
    format: 'der',
    type: 'spki',
  });
}

export function generateX25519KeyMaterial(): X25519KeyMaterial {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const privateDer = Buffer.from(privateKey.export({ format: 'der', type: 'pkcs8' }));
  const publicDer = Buffer.from(publicKey.export({ format: 'der', type: 'spki' }));
  return {
    private_key: encodeBase64Url(privateDer.subarray(-32)),
    public_key: encodeBase64Url(publicDer.subarray(-32)),
  };
}

export function deriveSharedSecret(privateKey: string, peerPublicKey: string): Buffer {
  const secret = diffieHellman({
    privateKey: privateKeyFromRaw(decodeBase64Url(privateKey, 'private_key')),
    publicKey: publicKeyFromRaw(decodeBase64Url(peerPublicKey, 'peer_public_key')),
  });
  const zero = Buffer.alloc(secret.length);
  if (timingSafeEqual(secret, zero)) {
    throw new ProtocolError('invalid_key', 'X25519 produced an invalid all-zero shared secret.');
  }
  return secret;
}

export function deriveDirectionalKey(
  sharedSecret: Uint8Array,
  pairId: string,
  keyEpoch: number,
  direction: ChannelDirection,
): Buffer {
  if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 0) {
    throw new ProtocolError('invalid_key', 'key_epoch must be a non-negative safe integer.');
  }
  const info = Buffer.from(
    `${PROTOCOL_VERSION}|key_epoch=${String(keyEpoch)}|direction=${direction}`,
    'utf8',
  );
  return Buffer.from(hkdfSync('sha256', Buffer.from(sharedSecret), Buffer.from(pairId, 'utf8'), info, 32));
}

export function serializeLengthPrefixedFields(
  fields: ReadonlyArray<readonly [string, string | number]>,
): string {
  return fields
    .map(([name, value]) => {
      const text = String(value);
      return `${name}=${Buffer.byteLength(text, 'utf8')}:${text}`;
    })
    .join('|');
}

export function computePairingAuthenticationString(
  pairId: string,
  desktopPublicKey: string,
  iosPublicKey: string,
): string {
  const serialized = serializeLengthPrefixedFields([
    ['pair_id', pairId],
    ['desktop_public_key', desktopPublicKey],
    ['ios_public_key', iosPublicKey],
  ]);
  const digest = createHash('sha256').update(serialized, 'utf8').digest();
  const value = digest.readUInt32BE(0) % 1_000_000;
  const digits = String(value).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export function serializeAssociatedData(input: {
  pairId: string;
  senderDeviceId: string;
  recipientDeviceId: string;
  keyEpoch: number;
  senderSequence: number;
  direction: ChannelDirection;
}): Buffer {
  return Buffer.from(
    serializeLengthPrefixedFields([
      ['protocol_version', PROTOCOL_VERSION],
      ['pair_id', input.pairId],
      ['sender_device_id', input.senderDeviceId],
      ['recipient_device_id', input.recipientDeviceId],
      ['key_epoch', input.keyEpoch],
      ['sender_sequence', input.senderSequence],
      ['channel_direction', input.direction],
    ]),
    'utf8',
  );
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) {
    throw new ProtocolError('invalid_envelope', `${field} must be a non-empty string.`);
  }
  return value;
}

function assertSafeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new ProtocolError('invalid_envelope', `${field} must be a non-negative safe integer.`);
  }
  return value as number;
}

function assertJsonObject(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolError('invalid_payload', `${field} must be an object.`);
  }
  return value as JsonObject;
}

function assertJsonValue(value: unknown, field: string): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => assertJsonValue(item, `${field}[${index}]`));
  }
  return Object.fromEntries(
    Object.entries(assertJsonObject(value, field)).map(([key, child]) => [key, assertJsonValue(child, `${field}.${key}`)]),
  ) as JsonObject;
}

function validateCommand(value: unknown): EncryptedCommand {
  const object = assertJsonObject(value, 'command');
  if (object.kind !== 'command') {
    throw new ProtocolError('invalid_payload', 'Encrypted payload kind must be command.');
  }
  const requestId = assertNonEmptyString(object.request_id, 'request_id');
  const actionId = assertNonEmptyString(object.action_id, 'action_id') as WireActionId;
  if (!(WIRE_ACTIONS as readonly string[]).includes(actionId)) {
    throw new ProtocolError('unsupported_action', `Unsupported wire action: ${actionId}.`);
  }
  const threadId = object.canonical_thread_id;
  if (threadId !== undefined && threadId !== null && typeof threadId !== 'string') {
    throw new ProtocolError('invalid_payload', 'canonical_thread_id must be a string or null.');
  }
  const payload = assertJsonObject(object.payload, 'payload');
  assertJsonValue(payload, 'payload');
  const requiresThread = new Set<WireActionId>([
    'canonical_task.read',
    'canonical_task.send_text',
    'canonical_turn.stop',
    'canonical_approval.respond',
  ]);
  if (requiresThread.has(actionId) && typeof threadId !== 'string') {
    throw new ProtocolError('invalid_payload', `${actionId} requires canonical_thread_id.`);
  }
  if ((actionId === 'canonical_task.start' || actionId === 'canonical_task.send_text') && typeof payload.text !== 'string') {
    throw new ProtocolError('invalid_payload', `${actionId} requires payload.text.`);
  }
  if (actionId === 'canonical_approval.respond') {
    if (typeof payload.approval_id !== 'string' || (payload.decision !== 'approve' && payload.decision !== 'reject')) {
      throw new ProtocolError('invalid_payload', 'canonical_approval.respond requires approval_id and a valid decision.');
    }
  }
  return {
    kind: 'command',
    request_id: requestId,
    action_id: actionId,
    canonical_thread_id: threadId as string | null | undefined,
    payload,
  };
}

function validateEvent(value: unknown): EncryptedEvent {
  const object = assertJsonObject(value, 'event');
  if (object.kind !== 'event') {
    throw new ProtocolError('invalid_payload', 'Encrypted payload kind must be event.');
  }
  const eventId = assertNonEmptyString(object.event_id, 'event_id');
  const eventType = assertNonEmptyString(object.event_type, 'event_type') as WireEventType;
  if (!(WIRE_EVENT_TYPES as readonly string[]).includes(eventType)) {
    throw new ProtocolError('unsupported_event', `Unsupported wire event: ${eventType}.`);
  }
  const requestId = object.request_id;
  if (requestId !== undefined && requestId !== null && typeof requestId !== 'string') {
    throw new ProtocolError('invalid_payload', 'request_id must be a string or null.');
  }
  const revision = object.canonical_revision;
  if (revision !== undefined && revision !== null && typeof revision !== 'string') {
    throw new ProtocolError('invalid_payload', 'canonical_revision must be a string or null.');
  }
  const payload = assertJsonObject(object.payload, 'payload');
  assertJsonValue(payload, 'payload');
  return {
    kind: 'event',
    event_id: eventId,
    request_id: requestId as string | null | undefined,
    event_type: eventType,
    canonical_revision: revision as string | null | undefined,
    payload,
  };
}

export function encryptEnvelope(input: {
  pairId: string;
  senderDeviceId: string;
  recipientDeviceId: string;
  keyEpoch: number;
  senderSequence: number;
  direction: ChannelDirection;
  key: Uint8Array;
  payload: EncryptedCommand | EncryptedEvent;
  nonce?: Uint8Array;
}): EncryptedEnvelope {
  return encryptEnvelopeBytes({
    pairId: input.pairId,
    senderDeviceId: input.senderDeviceId,
    recipientDeviceId: input.recipientDeviceId,
    keyEpoch: input.keyEpoch,
    senderSequence: input.senderSequence,
    direction: input.direction,
    key: input.key,
    plaintext: Buffer.from(JSON.stringify(input.payload), 'utf8'),
    nonce: input.nonce,
  });
}

export function encryptEnvelopeBytes(input: {
  pairId: string;
  senderDeviceId: string;
  recipientDeviceId: string;
  keyEpoch: number;
  senderSequence: number;
  direction: ChannelDirection;
  key: Uint8Array;
  plaintext: Uint8Array;
  nonce?: Uint8Array;
}): EncryptedEnvelope {
  const key = assertRawKey(input.key, 'directional key');
  const sequence = assertSafeInteger(input.senderSequence, 'sender_sequence');
  if (sequence < 1) {
    throw new ProtocolError('invalid_envelope', 'sender_sequence starts at 1.');
  }
  const nonce = input.nonce ? Buffer.from(input.nonce) : randomBytes(NONCE_BYTES);
  if (nonce.length !== NONCE_BYTES) {
    throw new ProtocolError('invalid_envelope', 'nonce must contain 12 bytes.');
  }
  const envelopeWithoutCiphertext = {
    protocol_version: PROTOCOL_VERSION,
    pair_id: input.pairId,
    sender_device_id: input.senderDeviceId,
    recipient_device_id: input.recipientDeviceId,
    key_epoch: input.keyEpoch,
    sender_sequence: sequence,
  };
  const associatedData = serializeAssociatedData({
    pairId: input.pairId,
    senderDeviceId: input.senderDeviceId,
    recipientDeviceId: input.recipientDeviceId,
    keyEpoch: input.keyEpoch,
    senderSequence: sequence,
    direction: input.direction,
  });
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(associatedData);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(input.plaintext)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const envelope: EncryptedEnvelope = {
    ...envelopeWithoutCiphertext,
    nonce: encodeBase64Url(nonce),
    ciphertext: encodeBase64Url(ciphertext),
  };
  if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_ENVELOPE_BYTES) {
    throw new ProtocolError('invalid_payload', 'Encrypted envelope exceeds the wire size limit.');
  }
  return envelope;
}

export function decryptEnvelopeBytes(input: {
  envelope: unknown;
  key: Uint8Array;
  expectedPairId: string;
  expectedSenderDeviceId: string;
  expectedRecipientDeviceId: string;
  expectedKeyEpoch: number;
  direction: ChannelDirection;
}): Buffer {
  const object = assertJsonObject(input.envelope, 'envelope');
  if (object.protocol_version !== PROTOCOL_VERSION) {
    throw new ProtocolError('unsupported_protocol', 'Encrypted envelope protocol is unsupported.');
  }
  const pairId = assertNonEmptyString(object.pair_id, 'pair_id');
  const sender = assertNonEmptyString(object.sender_device_id, 'sender_device_id');
  const recipient = assertNonEmptyString(object.recipient_device_id, 'recipient_device_id');
  const keyEpoch = assertSafeInteger(object.key_epoch, 'key_epoch');
  const sequence = assertSafeInteger(object.sender_sequence, 'sender_sequence');
  if (
    pairId !== input.expectedPairId
    || sender !== input.expectedSenderDeviceId
    || recipient !== input.expectedRecipientDeviceId
    || keyEpoch !== input.expectedKeyEpoch
    || sequence < 1
  ) {
    throw new ProtocolError('invalid_envelope', 'Encrypted envelope route or epoch does not match the active pair.');
  }
  const nonce = decodeBase64Url(object.nonce, 'nonce');
  if (nonce.length !== NONCE_BYTES) throw new ProtocolError('invalid_envelope', 'nonce must contain 12 bytes.');
  const ciphertext = decodeBase64Url(object.ciphertext, 'ciphertext');
  if (ciphertext.length < GCM_TAG_BYTES) throw new ProtocolError('invalid_envelope', 'ciphertext must include a 16-byte GCM tag.');
  const associatedData = serializeAssociatedData({
    pairId,
    senderDeviceId: sender,
    recipientDeviceId: recipient,
    keyEpoch,
    senderSequence: sequence,
    direction: input.direction,
  });
  const key = assertRawKey(input.key, 'directional key');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(associatedData);
    decipher.setAuthTag(ciphertext.subarray(-GCM_TAG_BYTES));
    return Buffer.concat([
      decipher.update(ciphertext.subarray(0, -GCM_TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw new ProtocolError('authentication_failed', 'Encrypted envelope authentication failed.');
  }
}

export function decryptEnvelope(input: {
  envelope: unknown;
  key: Uint8Array;
  expectedPairId: string;
  expectedSenderDeviceId: string;
  expectedRecipientDeviceId: string;
  expectedKeyEpoch: number;
  direction: ChannelDirection;
}): EncryptedCommand | EncryptedEvent {
  const object = assertJsonObject(input.envelope, 'envelope');
  if (object.protocol_version !== PROTOCOL_VERSION) {
    throw new ProtocolError('unsupported_protocol', 'Encrypted envelope protocol is unsupported.');
  }
  const pairId = assertNonEmptyString(object.pair_id, 'pair_id');
  const sender = assertNonEmptyString(object.sender_device_id, 'sender_device_id');
  const recipient = assertNonEmptyString(object.recipient_device_id, 'recipient_device_id');
  const keyEpoch = assertSafeInteger(object.key_epoch, 'key_epoch');
  const sequence = assertSafeInteger(object.sender_sequence, 'sender_sequence');
  if (
    pairId !== input.expectedPairId
    || sender !== input.expectedSenderDeviceId
    || recipient !== input.expectedRecipientDeviceId
    || keyEpoch !== input.expectedKeyEpoch
    || sequence < 1
  ) {
    throw new ProtocolError('invalid_envelope', 'Encrypted envelope route or epoch does not match the active pair.');
  }
  const nonce = decodeBase64Url(object.nonce, 'nonce');
  if (nonce.length !== NONCE_BYTES) {
    throw new ProtocolError('invalid_envelope', 'nonce must contain 12 bytes.');
  }
  const ciphertext = decodeBase64Url(object.ciphertext, 'ciphertext');
  if (ciphertext.length < GCM_TAG_BYTES) {
    throw new ProtocolError('invalid_envelope', 'ciphertext must include a 16-byte GCM tag.');
  }
  const associatedData = serializeAssociatedData({
    pairId,
    senderDeviceId: sender,
    recipientDeviceId: recipient,
    keyEpoch,
    senderSequence: sequence,
    direction: input.direction,
  });
  const key = assertRawKey(input.key, 'directional key');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(associatedData);
    decipher.setAuthTag(ciphertext.subarray(-GCM_TAG_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(ciphertext.subarray(0, -GCM_TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(plaintext) as EncryptedCommand | EncryptedEvent;
  } catch {
    throw new ProtocolError('authentication_failed', 'Encrypted envelope authentication failed.');
  }
}

export function decodeEncryptedPayload(value: unknown): EncryptedCommand | EncryptedEvent {
  const object = assertJsonObject(value, 'encrypted payload');
  if (object.kind === 'command') {
    return validateCommand(object);
  }
  if (object.kind === 'event') {
    return validateEvent(object);
  }
  throw new ProtocolError('invalid_payload', 'Encrypted payload kind is unsupported.');
}

export function productActionToWire(action: string): WireActionId {
  const wire = PRODUCT_ACTION_TO_WIRE[action];
  if (!wire) {
    throw new ProtocolError('unsupported_action', `Unsupported product action: ${action}.`);
  }
  return wire;
}

export function randomRequestId(): string {
  return encodeBase64Url(randomBytes(16));
}

export function buildPairingQrPayload(input: {
  serviceUrl: string;
  pairingId: string;
  claimSecret: string;
  desktopPublicKey: string;
  expiresAt: string;
}): string {
  const query = new URLSearchParams({
    protocol_version: PROTOCOL_VERSION,
    service_url: input.serviceUrl,
    pairing_id: input.pairingId,
    claim_secret: input.claimSecret,
    desktop_public_key: input.desktopPublicKey,
    expires_at: input.expiresAt,
  });
  return `opllink://pair?${query.toString()}`;
}

export function isWireActionId(value: unknown): value is WireActionId {
  return typeof value === 'string' && (WIRE_ACTIONS as readonly string[]).includes(value);
}
