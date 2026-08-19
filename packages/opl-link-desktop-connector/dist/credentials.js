import { Buffer } from 'node:buffer';
import { SECRET_FIELD_NAMES } from './constants.js';
import { validateContentLock } from './content-lock.js';
export const ACTIVE_CREDENTIAL_BLOB_KEY = 'opl-link-desktop-connector.active-credential.v1';
export const MAX_REQUEST_RECEIPTS = 256;
const REFRESH_LEAD_MS = 5 * 60 * 1000;
export class CredentialStoreError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CredentialStoreError';
    }
}
function objectValue(value, field) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new CredentialStoreError(`${field} must be an object.`);
    }
    return value;
}
function stringValue(value, field) {
    if (typeof value !== 'string' || !value)
        throw new CredentialStoreError(`${field} is invalid.`);
    return value;
}
function nullableString(value, field) {
    if (value === null || value === undefined)
        return null;
    return stringValue(value, field);
}
function integerValue(value, field) {
    if (!Number.isSafeInteger(value) || value < 0)
        throw new CredentialStoreError(`${field} is invalid.`);
    return value;
}
function dateValue(value, field) {
    const text = stringValue(value, field);
    if (!Number.isFinite(Date.parse(text)))
        throw new CredentialStoreError(`${field} is invalid.`);
    return text;
}
function parseTransport(value) {
    const object = objectValue(value, 'transport');
    if (object.provider !== 'ably')
        throw new CredentialStoreError('transport provider is invalid.');
    return {
        provider: 'ably',
        transport_client_id: stringValue(object.transport_client_id, 'transport_client_id'),
        publish_channel: stringValue(object.publish_channel, 'publish_channel'),
        subscribe_channel: stringValue(object.subscribe_channel, 'subscribe_channel'),
        channel_epoch: integerValue(object.channel_epoch, 'channel_epoch'),
        capability_token: stringValue(object.capability_token, 'capability_token'),
        capability_expires_at: dateValue(object.capability_expires_at, 'capability_expires_at'),
        push_recipient_id: nullableString(object.push_recipient_id, 'push_recipient_id'),
    };
}
function parseActive(value) {
    if (value === null)
        return null;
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
        recent_inbound_nonces: recent,
        transport: parseTransport(object.transport),
        jwt_refresh: {
            expires_at: dateValue(refresh.expires_at, 'jwt_refresh.expires_at'),
            refresh_after: dateValue(refresh.refresh_after, 'jwt_refresh.refresh_after'),
            last_refreshed_at: dateValue(refresh.last_refreshed_at, 'jwt_refresh.last_refreshed_at'),
            refresh_failures: integerValue(refresh.refresh_failures, 'jwt_refresh.refresh_failures'),
        },
    };
}
function parsePendingRevocation(value) {
    if (value === null || value === undefined)
        return null;
    const object = objectValue(value, 'pending_revocation');
    return {
        pair_id: stringValue(object.pair_id, 'pending_revocation.pair_id'),
        receipt_id: stringValue(object.receipt_id, 'pending_revocation.receipt_id'),
        receipt_token: stringValue(object.receipt_token, 'pending_revocation.receipt_token'),
        desktop_device_id: stringValue(object.desktop_device_id, 'pending_revocation.desktop_device_id'),
        desktop_credential: stringValue(object.desktop_credential, 'pending_revocation.desktop_credential'),
        display_name: nullableString(object.display_name, 'pending_revocation.display_name'),
    };
}
function parseEvent(value) {
    const object = objectValue(value, 'request_receipt.response');
    const payload = objectValue(object.payload, 'request_receipt.response.payload');
    const eventType = stringValue(object.event_type, 'request_receipt.response.event_type');
    return {
        kind: 'event',
        event_id: stringValue(object.event_id, 'request_receipt.response.event_id'),
        request_id: nullableString(object.request_id, 'request_receipt.response.request_id'),
        event_type: eventType,
        canonical_revision: nullableString(object.canonical_revision, 'request_receipt.response.canonical_revision'),
        payload,
    };
}
function parseRequestReceipts(value) {
    if (value === undefined || value === null)
        return [];
    if (!Array.isArray(value) || value.length > MAX_REQUEST_RECEIPTS) {
        throw new CredentialStoreError('request_receipts is invalid.');
    }
    const seen = new Set();
    return value.map((entry, index) => {
        const object = objectValue(entry, `request_receipts[${index}]`);
        const record = {
            pair_id: stringValue(object.pair_id, `request_receipts[${index}].pair_id`),
            key_epoch: integerValue(object.key_epoch, `request_receipts[${index}].key_epoch`),
            request_id: stringValue(object.request_id, `request_receipts[${index}].request_id`),
            response: parseEvent(object.response),
        };
        const key = `${record.pair_id}:${record.key_epoch}:${record.request_id}`;
        if (seen.has(key))
            throw new CredentialStoreError('request_receipts contains a duplicate scope.');
        seen.add(key);
        return record;
    });
}
function parseDocument(value, runtimeLock) {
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
        request_receipts: parseRequestReceipts(object.request_receipts),
    };
}
export class ProtectedCredentialStore {
    blob;
    runtimeLock;
    constructor(blob, runtimeLock) {
        this.blob = blob;
        this.runtimeLock = runtimeLock;
    }
    async load() {
        const bytes = await this.blob.read(ACTIVE_CREDENTIAL_BLOB_KEY);
        if (!bytes)
            return this.empty();
        try {
            return parseDocument(JSON.parse(Buffer.from(bytes).toString('utf8')), this.runtimeLock);
        }
        catch (error) {
            if (error instanceof CredentialStoreError)
                throw error;
            throw new CredentialStoreError('protected credential blob is unreadable.');
        }
    }
    async save(document) {
        validateContentLock(document.lock, this.runtimeLock);
        if (document.request_receipts.length > MAX_REQUEST_RECEIPTS) {
            throw new CredentialStoreError('request_receipts exceeds the bounded limit.');
        }
        const encoded = Buffer.from(JSON.stringify(document), 'utf8');
        await this.blob.write(ACTIVE_CREDENTIAL_BLOB_KEY, encoded);
    }
    async saveState(input) {
        await this.save({
            schema: 'opl_link_desktop_connector_credentials.v1',
            lock: this.runtimeLock,
            active: input.active,
            pending_revocation: input.pendingRevocation,
            request_receipts: [...input.requestReceipts],
        });
    }
    async setActive(active) {
        const current = await this.load();
        await this.save({ ...current, active });
    }
    async clear() {
        await this.blob.delete(ACTIVE_CREDENTIAL_BLOB_KEY);
    }
    empty() {
        return {
            schema: 'opl_link_desktop_connector_credentials.v1',
            lock: this.runtimeLock,
            active: null,
            pending_revocation: null,
            request_receipts: [],
        };
    }
}
export function createActiveCredential(input) {
    const now = input.now ?? new Date();
    const expiresAt = Date.parse(input.transport.capability_expires_at);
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
            expires_at: input.transport.capability_expires_at,
            refresh_after: refreshAfter,
            last_refreshed_at: now.toISOString(),
            refresh_failures: 0,
        },
    };
}
export function needsCredentialRefresh(active, now = Date.now()) {
    return Date.parse(active.jwt_refresh.refresh_after) <= now || Date.parse(active.jwt_refresh.expires_at) <= now + REFRESH_LEAD_MS;
}
export function updateCredentialTransport(active, transport, now = new Date()) {
    const expiresAt = Date.parse(transport.capability_expires_at);
    const ttl = expiresAt - now.getTime();
    if (!Number.isFinite(expiresAt) || ttl <= 0 || ttl > 60 * 60 * 1000) {
        throw new CredentialStoreError('transport credential TTL is outside the one-hour contract.');
    }
    return {
        ...active,
        transport,
        jwt_refresh: {
            expires_at: transport.capability_expires_at,
            refresh_after: new Date(Math.max(now.getTime() + 1_000, expiresAt - REFRESH_LEAD_MS)).toISOString(),
            last_refreshed_at: now.toISOString(),
            refresh_failures: 0,
        },
    };
}
export function redactSecrets(value) {
    if (Array.isArray(value))
        return value.map(redactSecrets);
    if (!value || typeof value !== 'object')
        return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
        key,
        SECRET_FIELD_NAMES.has(key.toLowerCase()) ? '[redacted]' : redactSecrets(child),
    ]));
}
