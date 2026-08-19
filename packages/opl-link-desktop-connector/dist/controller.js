import { HEARTBEAT_INTERVAL_MS, PAIR_REVOCATION_REQUESTED_MESSAGE, PROTOCOL_VERSION, SAFE_ACCESS_ACTIONS, } from './constants.js';
import { AblyTransport } from './ably-adapter.js';
import { DeltaBatcher } from './batching.js';
import { ProtectedCredentialStore, createActiveCredential, needsCredentialRefresh, redactSecrets, updateCredentialTransport, } from './credentials.js';
import { readPackagedContentLock, validateContentLock } from './content-lock.js';
import { AccessProjectionStore } from './projection.js';
import { ProtocolError, buildPairingQrPayload, decodeEncryptedPayload, decryptEnvelope, deriveDirectionalKey, deriveSharedSecret, encryptEnvelope, generateX25519KeyMaterial, randomRequestId, } from './protocol.js';
import { RemoteCompanionWorkerClient } from './worker-client.js';
const CALLBACK_API_VERSION = '1.0.0';
const ACCESS_REF_PREFIX = 'remote_companion_access#';
const ACCESS_DATA_REF = `${ACCESS_REF_PREFIX}state`;
const ACTION_REFS = Object.freeze(SAFE_ACCESS_ACTIONS.map((action) => `${ACCESS_REF_PREFIX}${action}`));
function objectValue(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return {};
    return value;
}
function requiredString(input, field) {
    const value = input[field];
    if (typeof value !== 'string' || !value.trim())
        throw new Error(`${field} is required.`);
    return value.trim();
}
function assertExactInput(input, fields, action) {
    const expected = new Set(fields);
    const actual = Object.keys(input);
    const unexpected = actual.filter((field) => !expected.has(field));
    const missing = fields.filter((field) => input[field] === undefined);
    if (unexpected.length > 0 || missing.length > 0) {
        throw new Error(`${action} input fields are invalid (missing: ${missing.join(',') || 'none'}; extra: ${unexpected.join(',') || 'none'}).`);
    }
}
function optionalString(input, field, fallback) {
    const value = input[field];
    if (value === undefined || value === null)
        return fallback;
    if (typeof value !== 'string' || !value.trim())
        throw new Error(`${field} is invalid.`);
    return value.trim();
}
function safeReason(error) {
    if (error instanceof ProtocolError)
        return error.code;
    const candidate = error;
    const value = candidate && (candidate.errorCode ?? candidate.code);
    return typeof value === 'string' && /^[a-z0-9_:-]+$/u.test(value) ? value : 'operation_failed';
}
function errorCode(error) {
    return safeReason(error);
}
function makeAccepted(actionId) {
    return {
        kind: 'event',
        event_id: randomRequestId(),
        request_id: null,
        event_type: 'action.accepted',
        canonical_revision: null,
        payload: { action_id: actionId },
    };
}
function makeRejected(actionId, error, refreshRequired = false) {
    return {
        kind: 'event',
        event_id: randomRequestId(),
        request_id: null,
        event_type: 'action.rejected',
        canonical_revision: null,
        payload: {
            action_id: actionId,
            error_code: errorCode(error),
            refresh_required: refreshRequired,
        },
    };
}
function jsonResult(value) {
    return objectValue(value);
}
function actionFromRef(actionRef) {
    if (!actionRef.startsWith(ACCESS_REF_PREFIX))
        throw new Error(`Unsupported remote companion action ref: ${actionRef}.`);
    const action = actionRef.slice(ACCESS_REF_PREFIX.length);
    if (!SAFE_ACCESS_ACTIONS.includes(action)) {
        throw new Error(`Unsupported remote companion action: ${action}.`);
    }
    return action;
}
function callbackHasMethods(callback) {
    for (const method of [
        'listDirectory',
        'readHistory',
        'startConversation',
        'openConversation',
        'sendMessage',
        'subscribeEvents',
        'stopTurn',
        'respondApproval',
        'refresh',
    ]) {
        if (typeof callback[method] !== 'function')
            throw new Error(`Remote companion callback requires ${method}().`);
    }
}
function eventFromCallback(value) {
    const object = objectValue(value);
    const eventType = object.event_type;
    const payload = object.payload;
    if (typeof eventType !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload))
        return null;
    return {
        event_type: eventType,
        request_id: typeof object.request_id === 'string' ? object.request_id : null,
        canonical_revision: typeof object.canonical_revision === 'string' ? object.canonical_revision : null,
        payload: payload,
    };
}
export class RemoteCompanionConnector {
    remote_companion_access;
    options;
    projection = new AccessProjectionStore();
    projectionListeners = new Set();
    requestResponses = new Map();
    now;
    randomId;
    lock = null;
    worker = null;
    transport = null;
    credentialStore = null;
    callback = null;
    pending = null;
    pendingRevocation = null;
    active = null;
    desktopDeviceId = null;
    started = false;
    closed = false;
    transportStatusDetach = null;
    transportDetachInbound = null;
    bridgeDetach = null;
    heartbeatTimer = null;
    deltaBatcher;
    constructor(options = {}) {
        this.options = options;
        this.now = options.now ?? (() => new Date());
        this.randomId = options.randomId ?? randomRequestId;
        this.deltaBatcher = new DeltaBatcher((event) => this.publishCanonicalEvent(event));
        this.remote_companion_access = Object.freeze({
            data_ref: ACCESS_DATA_REF,
            action_refs: ACTION_REFS,
            read: async (input) => {
                if (Object.keys(input).length > 0)
                    throw new Error('remote_companion_access read input must be empty.');
                return this.projection.read();
            },
            execute: async ({ action_ref, input }) => this.executeRemoteCompanionAccessAction(actionFromRef(action_ref), input),
        });
    }
    async start(input) {
        this.ensureNotClosed();
        if (this.started)
            throw new Error('Remote companion connector is already started.');
        if (input.callback_api_version !== CALLBACK_API_VERSION) {
            throw new Error(`Unsupported remote companion callback API: ${input.callback_api_version}.`);
        }
        callbackHasMethods(input.callback);
        this.started = true;
        this.callback = input.callback;
        try {
            const activation = objectValue(input.activation_context);
            this.lock = validateContentLock(readPackagedContentLock(), activation);
            const desktopDeviceId = activation.desktop_device_id;
            if (typeof desktopDeviceId !== 'string' || !desktopDeviceId.trim()) {
                throw new Error('Framework activation context desktop_device_id is required.');
            }
            this.desktopDeviceId = desktopDeviceId.trim();
            this.worker = this.options.workerClient ?? new RemoteCompanionWorkerClient({
                origin: this.lock.service_origin,
                fetchImpl: this.options.fetchImpl,
                requestId: this.randomId,
            });
            this.transport = this.options.transport ?? new AblyTransport();
            this.credentialStore = new ProtectedCredentialStore(input.protected_blob, this.lock);
            this.transportStatusDetach = this.transport.onStatus?.((status) => {
                if (this.closed || !this.started || !this.active)
                    return;
                if (status === 'attention')
                    void this.updateProjection({ status: 'attention', stale: true, reason: 'transport_attention' });
                if (status === 'disconnected')
                    void this.updateProjection({ status: 'attention', stale: true, reason: 'transport_disconnected' });
                if (status === 'connected')
                    void this.updateProjection(this.activeProjection('active', false, null));
            }) ?? null;
            const eventSubscription = input.callback.subscribeEvents({
                onEvent: (event) => {
                    const canonical = eventFromCallback(event);
                    if (canonical)
                        this.deltaBatcher.enqueue(canonical);
                },
            });
            this.bridgeDetach = () => { void eventSubscription.dispose(); };
            await this.ready();
        }
        catch (error) {
            await this.updateProjection({ status: 'unavailable', stale: true, reason: safeReason(error) });
            await this.close();
            throw error;
        }
        return {
            dispose: async () => this.close(),
        };
    }
    onProjectionChanged(listener) {
        this.projectionListeners.add(listener);
        return () => this.projectionListeners.delete(listener);
    }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        if (this.heartbeatTimer)
            clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        this.bridgeDetach?.();
        this.bridgeDetach = null;
        this.transportDetachInbound?.();
        this.transportDetachInbound = null;
        this.transportStatusDetach?.();
        this.transportStatusDetach = null;
        this.deltaBatcher.close();
        if (this.transport)
            await this.transport.disconnect();
    }
    async ready() {
        const store = this.requireStore();
        let document;
        try {
            document = await store.load();
        }
        catch (error) {
            await this.updateProjection({ status: 'unavailable', reason: 'credential_blob_invalid', stale: true });
            throw error;
        }
        for (const receipt of document.request_receipts) {
            this.requestResponses.set(this.requestCacheKey(receipt.pair_id, receipt.key_epoch, receipt.request_id), receipt);
        }
        this.pendingRevocation = document.pending_revocation;
        if (this.pendingRevocation) {
            this.active = null;
            this.requestResponses.clear();
            await this.updateProjection({
                status: 'revoking',
                pairId: this.pendingRevocation.pair_id,
                deviceId: this.pendingRevocation.desktop_device_id,
                displayName: this.pendingRevocation.display_name,
                stale: true,
                reason: 'revocation_pending',
            });
            await this.reconcileRevocation();
            return;
        }
        if (!document.active) {
            await this.updateProjection({ status: 'unpaired', stale: false, reason: null });
            return;
        }
        this.active = document.active;
        try {
            await this.connectActiveTransport();
            await this.updateProjection(this.activeProjection('active', false, null));
        }
        catch (error) {
            await this.updateProjection(this.activeProjection('attention', true, safeReason(error)));
        }
    }
    async executeRemoteCompanionAccessAction(action, input) {
        this.ensureRuntime();
        try {
            switch (action) {
                case 'pair.start':
                    assertExactInput(input, ['invitation_code', 'display_name'], action);
                    return await this.startPairing(input);
                case 'pair.refresh':
                    assertExactInput(input, ['pairing_id'], action);
                    return await this.refreshPairingOrCredential(requiredString(input, 'pairing_id'));
                case 'pair.confirm':
                    assertExactInput(input, ['pairing_id', 'authentication_digits'], action);
                    return await this.confirmPairing(input);
                case 'pair.cancel':
                    assertExactInput(input, ['pairing_id'], action);
                    return await this.cancelPairing(requiredString(input, 'pairing_id'));
                case 'device.rename':
                    assertExactInput(input, ['device_id', 'display_name'], action);
                    return await this.renameDevice(input);
                case 'pair.revoke':
                    assertExactInput(input, ['pairing_id'], action);
                    return await this.revokeActive(requiredString(input, 'pairing_id'));
                default:
                    throw new Error(`Unsupported remote companion action: ${action}.`);
            }
        }
        catch (error) {
            await this.markOperationFailure(error);
            throw error;
        }
    }
    async startPairing(input) {
        if (this.active || this.pending || this.pendingRevocation)
            throw new Error('A pairing is already present.');
        const invitationCode = requiredString(input, 'invitation_code');
        const displayName = requiredString(input, 'display_name');
        if (displayName.length > 256)
            throw new Error('display_name is too long.');
        if (!this.desktopDeviceId)
            throw new Error('Framework activation context desktop_device_id is required.');
        await this.updateProjection({ status: 'reserving', stale: false, reason: null, displayName });
        const keyMaterial = generateX25519KeyMaterial();
        const response = await this.requireWorker().createPairing({
            invitationCode,
            desktopDeviceId: this.desktopDeviceId,
            desktopDeviceLabel: displayName,
            desktopPublicKey: keyMaterial.public_key,
        });
        const qrPayload = buildPairingQrPayload({
            serviceUrl: response.service_url,
            pairingId: response.pairing_id,
            claimSecret: response.claim_secret,
            desktopPublicKey: keyMaterial.public_key,
            expiresAt: response.expires_at,
        });
        if (qrPayload.length > 8192)
            throw new Error('qr_payload is too long.');
        this.pending = {
            invitation_code: invitationCode,
            display_name: displayName,
            pair_id: response.pairing_id,
            desktop_device_id: this.desktopDeviceId,
            key_material: keyMaterial,
            desktop_pair_token: response.desktop_pair_token,
            claim_secret: response.claim_secret,
            manual_code: response.manual_code,
            service_url: response.service_url,
            expires_at: response.expires_at,
            authentication_string: null,
            state: 'reserved',
        };
        await this.updateProjection({ status: 'qr_ready', pairId: response.pairing_id, deviceId: this.desktopDeviceId, displayName, stale: false, reason: null });
        return {
            projection: this.projection.read(),
            interaction: {
                pair_id: response.pairing_id,
                qr_payload: qrPayload,
                manual_code: response.manual_code,
                expires_at: response.expires_at,
                authentication_string: null,
            },
        };
    }
    async refreshPairingOrCredential(pairingId) {
        if (this.pendingRevocation) {
            this.assertPairingId(pairingId, this.pendingRevocation.pair_id);
            await this.reconcileRevocation();
            return { projection: this.projection.read() };
        }
        if (this.pending) {
            this.assertPairingId(pairingId, this.pending.pair_id);
            return this.pollPairing();
        }
        if (this.active) {
            this.assertPairingId(pairingId, this.active.pair_id);
            await this.refreshCredentialIfNeeded(true);
            await this.updateProjection(this.activeProjection('active', false, null));
            return { projection: this.projection.read() };
        }
        throw new Error('No pairing is present.');
    }
    async pollPairing() {
        if (!this.pending)
            throw new Error('No pending pairing.');
        const pending = this.pending;
        const response = await this.requireWorker().readPairing(pending.pair_id, pending.desktop_pair_token);
        this.assertPairingId(response.pairing_id, pending.pair_id);
        pending.state = response.state;
        pending.authentication_string = response.authentication_string;
        if (response.state === 'active') {
            await this.activatePending(response.device_activation);
        }
        else if (response.state === 'awaiting_desktop_confirmation' || response.authentication_string) {
            await this.updateProjection({
                status: 'awaiting_confirmation',
                pairId: pending.pair_id,
                deviceId: pending.desktop_device_id,
                displayName: pending.display_name,
                stale: false,
                reason: null,
            });
        }
        else if (response.state === 'expired' || response.state === 'revoked') {
            this.pending = null;
            await this.updateProjection({ status: 'unpaired', stale: false, reason: response.state });
        }
        return {
            projection: this.projection.read(),
            interaction: this.pending ? this.pendingInteraction() : undefined,
        };
    }
    async confirmPairing(input) {
        if (!this.pending)
            throw new Error('No pending pairing.');
        const pending = this.pending;
        this.assertPairingId(requiredString(input, 'pairing_id'), pending.pair_id);
        const digits = requiredString(input, 'authentication_digits');
        if (!/^\d{6}$/u.test(digits))
            throw new Error('authentication_digits is invalid.');
        const response = await this.requireWorker().confirmPairing(pending.pair_id, pending.desktop_pair_token, `${digits.slice(0, 3)} ${digits.slice(3)}`);
        this.assertPairingId(response.pairing_id, pending.pair_id);
        pending.state = response.state;
        if (response.state === 'active') {
            const read = await this.requireWorker().readPairing(pending.pair_id, pending.desktop_pair_token);
            this.assertPairingId(read.pairing_id, pending.pair_id);
            await this.activatePending(read.device_activation);
        }
        else {
            await this.updateProjection({
                status: 'awaiting_confirmation',
                pairId: pending.pair_id,
                deviceId: pending.desktop_device_id,
                displayName: pending.display_name,
                stale: false,
                reason: null,
            });
        }
        return { projection: this.projection.read() };
    }
    async cancelPairing(pairingId) {
        if (this.pendingRevocation) {
            this.assertPairingId(pairingId, this.pendingRevocation.pair_id);
            await this.reconcileRevocation();
            return { projection: this.projection.read() };
        }
        if (!this.pending)
            throw new Error('No pending pairing.');
        this.assertPairingId(pairingId, this.pending.pair_id);
        const pending = this.pending;
        await this.beginRevocation(pending.pair_id, pending.desktop_pair_token, pending.desktop_device_id, pending.display_name);
        this.pending = null;
        return { projection: this.projection.read() };
    }
    async activatePending(deviceActivation) {
        const pending = this.pending;
        if (!pending)
            throw new Error('Pending pairing disappeared.');
        if (!deviceActivation || typeof deviceActivation !== 'object')
            throw new Error('Pairing activation is not ready.');
        const activation = deviceActivation;
        const deviceId = activation.device_id;
        const peerDeviceId = activation.peer_device_id;
        const peerPublicKey = activation.peer_public_key;
        if (!deviceId || deviceId !== pending.desktop_device_id || !peerDeviceId || !peerPublicKey) {
            throw new Error('Pairing activation is missing or mismatches device identity.');
        }
        let transport;
        if (activation.transport_provider === 'ably'
            && activation.transport_client_id
            && activation.publish_channel
            && activation.subscribe_channel
            && Number.isSafeInteger(activation.channel_epoch)
            && activation.capability_token
            && activation.capability_expires_at) {
            transport = {
                provider: 'ably',
                transport_client_id: activation.transport_client_id,
                publish_channel: activation.publish_channel,
                subscribe_channel: activation.subscribe_channel,
                channel_epoch: activation.channel_epoch,
                capability_token: activation.capability_token,
                capability_expires_at: activation.capability_expires_at,
                push_recipient_id: activation.push_recipient_id ?? null,
            };
        }
        else {
            const credentials = await this.requireWorker().refreshCredentials(pending.pair_id, pending.desktop_pair_token, deviceId);
            transport = {
                provider: 'ably',
                transport_client_id: credentials.transport_client_id,
                publish_channel: credentials.publish_channel,
                subscribe_channel: credentials.subscribe_channel,
                channel_epoch: credentials.channel_epoch,
                capability_token: credentials.capability_token,
                capability_expires_at: credentials.capability_expires_at,
                push_recipient_id: credentials.push_recipient_id,
            };
        }
        const active = createActiveCredential({
            pairId: pending.pair_id,
            deviceId,
            peerDeviceId,
            displayName: pending.display_name,
            peerDisplayName: activation.peer_device_label ?? null,
            keyMaterial: pending.key_material,
            peerPublicKey,
            deviceCredential: pending.desktop_pair_token,
            keyEpoch: transport.channel_epoch,
            transport,
            now: this.now(),
        });
        this.active = active;
        this.pending = null;
        this.requestResponses.clear();
        await this.persistState();
        await this.connectActiveTransport();
        await this.updateProjection(this.activeProjection('active', false, null));
    }
    async renameDevice(input) {
        const deviceId = requiredString(input, 'device_id');
        const displayName = requiredString(input, 'display_name');
        if (displayName.length > 256)
            throw new Error('display_name is too long.');
        if (this.pending) {
            this.assertPairingId(this.pending.desktop_device_id, deviceId);
            const pending = this.pending;
            const response = await this.requireWorker().renameDevice(pending.pair_id, pending.desktop_pair_token, deviceId, displayName);
            this.assertRenameResponse(response, pending.pair_id, deviceId, displayName);
            pending.display_name = displayName;
            await this.updateProjection({
                status: pending.authentication_string ? 'awaiting_confirmation' : 'qr_ready',
                pairId: pending.pair_id,
                deviceId,
                displayName,
                stale: false,
                reason: null,
            });
        }
        else if (this.active) {
            const active = this.active;
            this.assertPairingId(active.device_id, deviceId);
            const response = await this.requireWorker().renameDevice(active.pair_id, active.device_credential, deviceId, displayName);
            this.assertRenameResponse(response, active.pair_id, deviceId, displayName);
            this.active = { ...active, display_name: displayName };
            await this.persistState();
            await this.updateProjection(this.activeProjection('active', false, null));
        }
        else {
            throw new Error('OPL Link is not paired.');
        }
        return { projection: this.projection.read() };
    }
    async revokeActive(pairingId) {
        if (this.pendingRevocation) {
            this.assertPairingId(pairingId, this.pendingRevocation.pair_id);
            await this.reconcileRevocation();
            return { projection: this.projection.read() };
        }
        if (!this.active)
            throw new Error('OPL Link is not paired.');
        this.assertPairingId(pairingId, this.active.pair_id);
        await this.beginRevocation(this.active.pair_id, this.active.device_credential, this.active.device_id, this.active.display_name);
        return { projection: this.projection.read() };
    }
    async beginRevocation(pairId, desktopCredential, desktopDeviceId, displayName) {
        await this.updateProjection({
            status: 'revoking',
            pairId,
            deviceId: desktopDeviceId,
            displayName,
            stale: true,
            reason: null,
        });
        const response = await this.requireWorker().revokePairing(pairId, desktopCredential);
        this.assertPairingId(response.pairing_id, pairId);
        this.pendingRevocation = {
            pair_id: pairId,
            receipt_id: response.revocation_receipt_id,
            receipt_token: response.revocation_receipt_token,
            desktop_device_id: desktopDeviceId,
            desktop_credential: desktopCredential,
            display_name: displayName,
        };
        this.active = null;
        this.requestResponses.clear();
        // Persist the old revoked desktop credential before disconnecting or deleting pair keys.
        await this.persistState();
        await this.disconnectTransport();
        await this.reconcileRevocation();
    }
    async reconcileRevocation() {
        const pending = this.pendingRevocation;
        if (!pending)
            return;
        await this.updateProjection({
            status: 'revoking',
            pairId: pending.pair_id,
            deviceId: pending.desktop_device_id,
            displayName: pending.display_name,
            stale: true,
            reason: 'revocation_pending',
        });
        let lastError = null;
        try {
            const detached = await this.requireWorker().detachDesktopConnector(pending.receipt_id, pending.desktop_credential);
            this.assertPairingId(detached.pairing_id, pending.pair_id);
        }
        catch (error) {
            lastError = error;
        }
        let status = null;
        try {
            status = await this.requireWorker().readRevocation(pending.receipt_id, pending.receipt_token);
            this.assertPairingId(status.pairing_id, pending.pair_id);
        }
        catch (error) {
            lastError = error;
        }
        if (status && this.isTerminalRevocation(status)) {
            try {
                await this.requireStore().clear();
            }
            catch (error) {
                await this.updateProjection({
                    status: 'revoking',
                    pairId: pending.pair_id,
                    deviceId: pending.desktop_device_id,
                    displayName: pending.display_name,
                    stale: true,
                    reason: safeReason(error),
                });
                return;
            }
            this.pendingRevocation = null;
            await this.updateProjection({ status: 'unpaired', stale: false, reason: null });
            return;
        }
        await this.updateProjection({
            status: 'revoking',
            pairId: pending.pair_id,
            deviceId: pending.desktop_device_id,
            displayName: pending.display_name,
            stale: true,
            reason: lastError ? safeReason(lastError) : 'revocation_pending',
        });
    }
    async executeCanonicalAction(action, payload, requestId) {
        const callback = this.requireCallback();
        const input = payload;
        switch (action) {
            case 'canonical_task.list': return jsonResult(await callback.listDirectory(input));
            case 'canonical_task.read': return jsonResult(await callback.readHistory(input));
            case 'canonical_task.refresh': return jsonResult(await callback.refresh(input));
            case 'canonical_task.start': return jsonResult(await callback.startConversation(input));
            case 'canonical_task.send_text': return jsonResult(await callback.sendMessage(input));
            case 'canonical_turn.stop': return jsonResult(await callback.stopTurn(input));
            case 'canonical_approval.respond': return jsonResult(await callback.respondApproval(input));
            case 'pair.revoke':
                throw new Error('pair.revoke is handled by the desktop revocation owner.');
            default:
                // Keep request_id in the call boundary even though callback methods carry it in payload.
                void requestId;
                throw new ProtocolError('unsupported_action', `Unsupported canonical action: ${action}.`);
        }
    }
    async connectActiveTransport() {
        if (!this.active || !this.transport)
            throw new Error('No active credential.');
        await this.refreshCredentialIfNeeded(false);
        await this.transport.connect(this.active.transport);
        this.transportDetachInbound?.();
        this.transportDetachInbound = this.transport.subscribe((message) => this.handleInbound(message));
        if (this.heartbeatTimer)
            clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
            void this.publishCanonicalEvent({
                event_type: 'desktop.heartbeat',
                request_id: null,
                canonical_revision: null,
                payload: { sent_at: this.now().toISOString() },
            });
        }, HEARTBEAT_INTERVAL_MS);
    }
    async refreshCredentialIfNeeded(force) {
        if (!this.active)
            throw new Error('OPL Link is not paired.');
        if (!force && !needsCredentialRefresh(this.active, this.now().getTime()))
            return;
        try {
            const response = await this.requireWorker().refreshCredentials(this.active.pair_id, this.active.device_credential, this.active.device_id);
            const transport = {
                provider: 'ably',
                transport_client_id: response.transport_client_id,
                publish_channel: response.publish_channel,
                subscribe_channel: response.subscribe_channel,
                channel_epoch: response.channel_epoch,
                capability_token: response.capability_token,
                capability_expires_at: response.capability_expires_at,
                push_recipient_id: response.push_recipient_id,
            };
            this.active = updateCredentialTransport(this.active, transport, this.now());
            await this.persistState();
        }
        catch (error) {
            await this.disconnectTransport();
            await this.updateProjection(this.activeProjection('attention', true, safeReason(error)));
            throw error;
        }
    }
    async handleInbound(message) {
        if (message.name === PAIR_REVOCATION_REQUESTED_MESSAGE && !message.body.trim()) {
            if (this.pendingRevocation)
                await this.reconcileRevocation();
            else if (this.active) {
                await this.beginRevocation(this.active.pair_id, this.active.device_credential, this.active.device_id, this.active.display_name);
            }
            return;
        }
        if (!this.active || this.closed)
            return;
        const active = this.active;
        try {
            const envelope = JSON.parse(message.body);
            const object = objectValue(envelope);
            const sequenceValue = object.sender_sequence;
            const nonce = object.nonce;
            if (!Number.isSafeInteger(sequenceValue) || typeof nonce !== 'string')
                throw new ProtocolError('invalid_envelope', 'Inbound envelope sequence or nonce is invalid.');
            const sequence = sequenceValue;
            const shared = deriveSharedSecret(active.private_key, active.peer_public_key);
            const key = deriveDirectionalKey(shared, active.pair_id, active.key_epoch, 'ios_to_desktop');
            const payload = decodeEncryptedPayload(decryptEnvelope({
                envelope,
                key,
                expectedPairId: active.pair_id,
                expectedSenderDeviceId: active.peer_device_id,
                expectedRecipientDeviceId: active.device_id,
                expectedKeyEpoch: active.key_epoch,
                direction: 'ios_to_desktop',
            }));
            const last = active.last_inbound_sequence;
            if (sequence <= last || active.recent_inbound_nonces.includes(nonce))
                return;
            if (sequence > last + 1) {
                await this.updateProjection(this.activeProjection('attention', true, 'sequence_gap'));
                await this.refreshCanonicalState();
            }
            this.active = {
                ...active,
                last_inbound_sequence: sequence,
                recent_inbound_nonces: [...active.recent_inbound_nonces, nonce].slice(-128),
            };
            await this.persistState();
            if (payload.kind === 'command')
                await this.handleCommand(payload);
        }
        catch (error) {
            if (!(error instanceof ProtocolError))
                return;
            await this.updateProjection(this.activeProjection('attention', true, error.code));
        }
    }
    async handleCommand(command) {
        if (!this.active)
            return;
        const activeAtReceipt = this.active;
        const requestCacheKey = this.requestCacheKey(activeAtReceipt.pair_id, activeAtReceipt.key_epoch, command.request_id);
        const existing = this.requestResponses.get(requestCacheKey);
        if (existing) {
            await this.publishEvent(existing.response);
            return;
        }
        let response;
        let revokeAfter = false;
        try {
            if (command.action_id === 'pair.revoke') {
                response = makeAccepted(command.action_id);
                revokeAfter = true;
            }
            else {
                const bridgePayload = { ...command.payload };
                if (command.canonical_thread_id !== undefined)
                    bridgePayload.canonical_thread_id = command.canonical_thread_id;
                await this.executeCanonicalAction(command.action_id, bridgePayload, command.request_id);
                response = makeAccepted(command.action_id);
            }
        }
        catch (error) {
            if (errorCode(error) === 'unknown_send_result') {
                await this.refreshCanonicalState();
                response = makeRejected(command.action_id, error, true);
            }
            else {
                response = makeRejected(command.action_id, error, false);
            }
        }
        response = { ...response, request_id: command.request_id };
        this.requestResponses.set(requestCacheKey, {
            pair_id: activeAtReceipt.pair_id,
            key_epoch: activeAtReceipt.key_epoch,
            request_id: command.request_id,
            response,
        });
        while (this.requestResponses.size > 256)
            this.requestResponses.delete(this.requestResponses.keys().next().value);
        await this.persistState();
        await this.publishEvent(response);
        if (revokeAfter && this.active) {
            await this.beginRevocation(this.active.pair_id, this.active.device_credential, this.active.device_id, this.active.display_name);
        }
    }
    async refreshCanonicalState() {
        try {
            await this.requireCallback().refresh({});
        }
        catch {
            // The rejected response still carries refresh_required; a failed refresh is retried by the next read.
        }
    }
    async publishCanonicalEvent(event) {
        if (!this.active || this.closed)
            return;
        await this.publishEvent({
            kind: 'event',
            event_id: this.randomId(),
            request_id: event.request_id ?? null,
            event_type: event.event_type,
            canonical_revision: event.canonical_revision ?? null,
            payload: event.payload,
        });
    }
    async publishEvent(event) {
        if (!this.active || this.closed || !this.transport)
            return;
        const active = this.active;
        const shared = deriveSharedSecret(active.private_key, active.peer_public_key);
        const key = deriveDirectionalKey(shared, active.pair_id, active.key_epoch, 'desktop_to_ios');
        const sequence = active.next_outbound_sequence;
        const envelope = encryptEnvelope({
            pairId: active.pair_id,
            senderDeviceId: active.device_id,
            recipientDeviceId: active.peer_device_id,
            keyEpoch: active.key_epoch,
            senderSequence: sequence,
            direction: 'desktop_to_ios',
            key,
            payload: event,
        });
        this.active = { ...active, next_outbound_sequence: sequence + 1 };
        await this.persistState();
        await this.transport.publish(JSON.stringify(envelope));
    }
    async updateProjection(input) {
        const projection = await this.projection.update(input);
        for (const listener of this.projectionListeners)
            listener(projection);
    }
    activeProjection(status, stale, reason) {
        return {
            status,
            pairId: this.active?.pair_id ?? null,
            deviceId: this.active?.device_id ?? null,
            displayName: this.active?.display_name ?? null,
            stale,
            reason,
        };
    }
    pendingInteraction() {
        if (!this.pending)
            return undefined;
        return {
            pair_id: this.pending.pair_id,
            qr_payload: buildPairingQrPayload({
                serviceUrl: this.pending.service_url,
                pairingId: this.pending.pair_id,
                claimSecret: this.pending.claim_secret,
                desktopPublicKey: this.pending.key_material.public_key,
                expiresAt: this.pending.expires_at,
            }),
            manual_code: this.pending.manual_code,
            expires_at: this.pending.expires_at,
            authentication_string: this.pending.authentication_string,
        };
    }
    async persistState() {
        await this.requireStore().saveState({
            active: this.active,
            pendingRevocation: this.pendingRevocation,
            requestReceipts: [...this.requestResponses.values()],
        });
    }
    requestCacheKey(pairId, keyEpoch, requestId) {
        return `${pairId}:${keyEpoch}:${requestId}`;
    }
    isTerminalRevocation(response) {
        return response.state === 'revoked'
            && response.device_authorization_revoked
            && response.token_renewal_denied
            && response.desktop_connector_detached
            && response.pair_admission_released;
    }
    assertPairingId(actual, expected) {
        if (actual !== expected)
            throw new Error('pairing_id does not match the active pairing.');
    }
    assertRenameResponse(response, pairId, deviceId, displayName) {
        if (response.pairing_id !== pairId || response.device_id !== deviceId || response.display_name !== displayName) {
            throw new Error('Worker rename response does not match the requested device.');
        }
    }
    async disconnectTransport() {
        if (this.heartbeatTimer)
            clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        this.transportDetachInbound?.();
        this.transportDetachInbound = null;
        if (this.transport)
            await this.transport.disconnect();
    }
    markOperationFailure(error) {
        if (!this.started || this.closed)
            return Promise.resolve();
        const active = this.active;
        const pending = this.pending;
        const revocation = this.pendingRevocation;
        return this.updateProjection({
            status: revocation ? 'revoking' : active ? 'attention' : pending ? (pending.authentication_string ? 'awaiting_confirmation' : 'qr_ready') : 'unpaired',
            pairId: revocation?.pair_id ?? active?.pair_id ?? pending?.pair_id ?? null,
            deviceId: revocation?.desktop_device_id ?? active?.device_id ?? pending?.desktop_device_id ?? null,
            displayName: revocation?.display_name ?? active?.display_name ?? pending?.display_name ?? null,
            stale: Boolean(active || revocation),
            reason: safeReason(error),
        });
    }
    requireWorker() {
        if (!this.worker)
            throw new Error('Remote companion connector has not started.');
        return this.worker;
    }
    requireStore() {
        if (!this.credentialStore)
            throw new Error('Remote companion connector has not started.');
        return this.credentialStore;
    }
    requireCallback() {
        if (!this.callback)
            throw new Error('Remote companion connector has not started.');
        return this.callback;
    }
    ensureRuntime() {
        this.ensureNotClosed();
        if (!this.started || !this.worker || !this.credentialStore || !this.transport || !this.callback) {
            throw new Error('Remote companion connector has not started.');
        }
    }
    ensureNotClosed() {
        if (this.closed)
            throw new Error('Connector is closed.');
    }
}
/** Framework entrypoint: zero-argument factory with no second lifecycle ABI. */
export function createRemoteCompanionConnector() {
    const implementation = new RemoteCompanionConnector();
    return Object.freeze({
        remote_companion_access: implementation.remote_companion_access,
        start: (input) => implementation.start(input),
    });
}
export { redactSecrets };
