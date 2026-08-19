export { createRemoteCompanionConnector, RemoteCompanionConnector, redactSecrets } from './controller.js';
export { AblyTransport, createAblyTransport } from './ably-adapter.js';
export { DeltaBatcher } from './batching.js';
export {
  ACTIVE_CREDENTIAL_BLOB_KEY,
  MAX_REQUEST_RECEIPTS,
  CredentialStoreError,
  ProtectedCredentialStore,
  createActiveCredential,
  needsCredentialRefresh,
  updateCredentialTransport,
} from './credentials.js';
export {
  ContentLockError,
  IMPLEMENTATION_CONTENT_LOCK,
  computeConfigDigest,
  normalizeServiceOrigin,
  readPackagedContentLock,
  readContentLock,
  validateContentLock,
} from './content-lock.js';
export { AccessProjectionStore } from './projection.js';
export {
  ProtocolError,
  buildPairingQrPayload,
  computePairingAuthenticationString,
  decodeBase64Url,
  decodeEncryptedPayload,
  decryptEnvelope,
  decryptEnvelopeBytes,
  deriveDirectionalKey,
  deriveSharedSecret,
  encodeBase64Url,
  encryptEnvelope,
  encryptEnvelopeBytes,
  generateX25519KeyMaterial,
  productActionToWire,
  randomRequestId,
  serializeAssociatedData,
  serializeLengthPrefixedFields,
} from './protocol.js';
export { RemoteCompanionWorkerClient, WorkerError } from './worker-client.js';
export type { ConnectorOptions } from './controller.js';
export type { WorkerFetch } from './worker-client.js';
export type * from './types.js';
