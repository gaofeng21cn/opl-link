import { HEARTBEAT_INTERVAL_MS, PACKAGE_ID, PROTOCOL_VERSION, SAFE_ACCESS_ACTIONS, } from './constants.js';
import { IMPLEMENTATION_CONTENT_LOCK, validateContentLock } from './content-lock.js';
import { AblyTransport } from './ably-adapter.js';
import { DeltaBatcher } from './batching.js';
import { ProtectedCredentialStore, createActiveCredential, needsCredentialRefresh, redactSecrets, updateCredentialTransport, } from './credentials.js';
import { AccessProjectionStore } from './projection.js';
import { ProtocolError, buildPairingQrPayload, decodeEncryptedPayload, decryptEnvelope, deriveDirectionalKey, deriveSharedSecret, encryptEnvelope, generateX25519KeyMaterial, productActionToWire, randomRequestId, } from './protocol.js';
import { RemoteCompanionWorkerClient } from './worker-client.js';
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
export class RemoteCompanionConnector {
    package_id = PACKAGE_ID;
    framework_abi = 'opl.link.remote-companion.framework.v1';
    context;
    lock;
    worker;
    transport;
    credentialStore;
    projection;
    now;
    randomId;
    projectionListeners = new Set();
    requestResponses = new Map();
    pending = null;
    pendingRevocation = null;
    active = null;
    readyState = false;
    closed = false;
    actionDetach = null;
    bridgeDetach = null;
    transportDetach = null;
    heartbeatTimer = null;
    transportDetachInbound = null;
    deltaBatcher;
    constructor(context, options = {}) {
        this.context = context;
        this.lock = validateContentLock(IMPLEMENTATION_CONTENT_LOCK, context.content_lock);
        if (context.abi !== undefined && context.abi !== this.framework_abi) {
            throw new Error(`Framework ABI mismatch: ${context.abi}`);
        }
        if (context.package_id !== undefined && context.package_id !== PACKAGE_ID) {
            throw new Error(`Framework package mismatch: ${context.package_id}`);
        }
        this.worker = options.workerClient ?? new RemoteCompanionWorkerClient({
            origin: this.lock.service_origin,
            fetchImpl: options.fetchImpl,
            requestId: options.randomId,
        });
        this.transport = options.transport ?? new AblyTransport();
        this.credentialStore = new ProtectedCredentialStore(context.protected_opaque_blob, this.lock);
        this.projection = new AccessProjectionStore(context.remote_companion_access);
        this.now = options.now ?? (() => new Date());
        this.randomId = options.randomId ?? randomRequestId;
        this.deltaBatcher = new DeltaBatcher((event) => this.publishCanonicalEvent(event));
        this.transportDetach = this.transport.onStatus?.((status) => {
            if (this.closed || !this.readyState || !this.active)
                return;
            if (status === 'attention')
                void this.updateProjection({ status: 'attention', stale: true, reason: 'transport_attention' });
            if (status === 'disconnected')
                void this.updateProjection({ status: 'attention', stale: true, reason: 'transport_disconnected' });
            if (status === 'connected')
                void this.updateProjection({ status: 'active', stale: false, reason: null });
        }) ?? null;
    }
    async ready() {
        this.ensureOpen();
        if (this.readyState)
            return;
        let document;
        try {
            document = await this.credentialStore.load();
        }
        catch (error) {
            await this.updateProjection({ status: 'unavailable', reason: 'credential_blob_invalid', stale: true });
            throw error;
        }
        this.readyState = true;
        this.actionDetach = this.context.remote_companion_access.onAction?.((action, input) => this.executeChannelAccessAction(action, input));
        this.bridgeDetach = this.context.canonical_conversation_bridge.subscribe?.((event) => this.deltaBatcher.enqueue(event)) ?? null;
        if (document.active && document.active.pending_revocation === null) {
            this.active = document.active;
            try {
                await this.connectActiveTransport();
                await this.updateProjection({
                    status: 'active',
                    pairId: this.active.pair_id,
                    deviceId: this.active.device_id,
                    displayName: this.active.display_name,
                    stale: false,
                    reason: null,
                });
            }
            catch (error) {
                await this.updateProjection({
                    status: 'attention',
                    pairId: this.active.pair_id,
                    deviceId: this.active.device_id,
                    displayName: this.active.display_name,
                    stale: true,
                    reason: safeReason(error),
                });
            }
        }
        else {
            await this.updateProjection({ status: 'unpaired', reason: null, stale: false });
        }
    }
    async readChannelAccess() {
        if (!this.readyState)
            await this.ready();
        return this.projection.read();
    }
    async executeChannelAccessAction(action, input) {
        this.ensureOpen();
        if (!this.readyState)
            await this.ready();
        if (!SAFE_ACCESS_ACTIONS.includes(action)) {
            throw new Error(`Unsupported channel access action: ${action}.`);
        }
        try {
            switch (action) {
                case 'pair.start': return await this.startPairing(input);
                case 'pair.poll': return await this.pollPairing();
                case 'pair.confirm': return await this.confirmPairing(input);
                case 'pair.cancel': return await this.cancelPairing();
                case 'pair.revoke': return await this.revokeActive();
                case 'pair.refresh': return await this.refreshActiveCredential();
                case 'device.rename': return await this.renameDevice(input);
                default: return await this.executeConversationAction(action, input);
            }
        }
        catch (error) {
            await this.markOperationFailure(error);
            throw error;
        }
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
        this.actionDetach?.();
        this.bridgeDetach?.();
        this.transportDetach?.();
        this.transportDetachInbound?.();
        this.deltaBatcher.close();
        await this.transport.disconnect();
    }
    async startPairing(input) {
        if (this.active || this.pending || this.pendingRevocation)
            throw new Error('A pairing is already present.');
        const invitationCode = requiredString(input, 'invitation_code');
        const displayName = optionalString(input, 'display_name', 'OPL Link Desktop');
        const deviceId = optionalString(input, 'desktop_device_id', this.context.desktop_device_id ?? `desktop-${this.randomId()}`);
        await this.updateProjection({ status: 'reserving', stale: false, reason: null, displayName });
        const keyMaterial = generateX25519KeyMaterial();
        const response = await this.worker.createPairing({
            invitationCode,
            desktopDeviceId: deviceId,
            desktopDeviceLabel: displayName,
            desktopPublicKey: keyMaterial.public_key,
        });
        this.pending = {
            invitation_code: invitationCode,
            display_name: displayName,
            pair_id: response.pairing_id,
            desktop_device_id: deviceId,
            key_material: keyMaterial,
            desktop_pair_token: response.desktop_pair_token,
            claim_secret: response.claim_secret,
            manual_code: response.manual_code,
            service_url: response.service_url,
            expires_at: response.expires_at,
            authentication_string: null,
            state: 'reserved',
        };
        await this.updateProjection({ status: 'qr_ready', pairId: response.pairing_id, deviceId, displayName, stale: false, reason: null });
        return {
            projection: this.projection.read(),
            interaction: {
                pair_id: response.pairing_id,
                qr_payload: buildPairingQrPayload({
                    serviceUrl: response.service_url,
                    pairingId: response.pairing_id,
                    claimSecret: response.claim_secret,
                    desktopPublicKey: keyMaterial.public_key,
                    expiresAt: response.expires_at,
                }),
                manual_code: response.manual_code,
                expires_at: response.expires_at,
                authentication_string: null,
            },
        };
    }
    async pollPairing() {
        if (this.pendingRevocation)
            return this.pollRevocation();
        if (this.active) {
            return { projection: this.projection.read() };
        }
        if (!this.pending)
            throw new Error('No pending pairing.');
        const response = await this.worker.readPairing(this.pending.pair_id, this.pending.desktop_pair_token);
        this.pending.state = response.state;
        this.pending.authentication_string = response.authentication_string;
        if (response.state === 'active') {
            await this.activatePending(response.device_activation);
        }
        else if (response.state === 'awaiting_desktop_confirmation' || response.authentication_string) {
            await this.updateProjection({
                status: 'awaiting_confirmation',
                pairId: this.pending.pair_id,
                deviceId: this.pending.desktop_device_id,
                displayName: this.pending.display_name,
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
            interaction: this.pending
                ? {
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
                }
                : undefined,
        };
    }
    async confirmPairing(input) {
        if (!this.pending)
            throw new Error('No pending pairing.');
        const authenticationString = requiredString(input, 'authentication_string');
        const response = await this.worker.confirmPairing(this.pending.pair_id, this.pending.desktop_pair_token, authenticationString);
        this.pending.state = response.state;
        if (response.state === 'active') {
            const read = await this.worker.readPairing(this.pending.pair_id, this.pending.desktop_pair_token);
            await this.activatePending(read.device_activation);
        }
        else {
            await this.updateProjection({
                status: 'awaiting_confirmation',
                pairId: this.pending.pair_id,
                deviceId: this.pending.desktop_device_id,
                displayName: this.pending.display_name,
                stale: false,
                reason: null,
            });
        }
        return { projection: this.projection.read() };
    }
    async cancelPairing() {
        if (this.pending) {
            const response = await this.worker.revokePairing(this.pending.pair_id, this.pending.desktop_pair_token);
            if (response.state === 'revoking') {
                this.pendingRevocation = {
                    pairId: response.pairing_id,
                    receiptId: response.revocation_receipt_id,
                    receiptToken: response.revocation_receipt_token,
                };
            }
            this.pending = null;
        }
        await this.updateProjection(this.pendingRevocation
            ? { status: 'revoking', pairId: this.pendingRevocation.pairId, stale: true, reason: 'revocation_pending' }
            : { status: 'unpaired', stale: false, reason: null });
        return { projection: this.projection.read() };
    }
    async activatePending(deviceActivation) {
        if (!this.pending)
            throw new Error('Pending pairing disappeared.');
        if (!deviceActivation || typeof deviceActivation !== 'object')
            throw new Error('Pairing activation is not ready.');
        const activation = deviceActivation;
        const deviceId = activation.device_id;
        const peerDeviceId = activation.peer_device_id;
        const peerPublicKey = activation.peer_public_key;
        if (!deviceId || deviceId !== this.pending.desktop_device_id || !peerDeviceId || !peerPublicKey)
            throw new Error('Pairing activation is missing or mismatches device identity.');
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
            const credentials = await this.worker.refreshCredentials(this.pending.pair_id, this.pending.desktop_pair_token, deviceId);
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
            pairId: this.pending.pair_id,
            deviceId,
            peerDeviceId,
            displayName: this.pending.display_name,
            peerDisplayName: activation.peer_device_label ?? null,
            keyMaterial: this.pending.key_material,
            peerPublicKey,
            deviceCredential: this.pending.desktop_pair_token,
            keyEpoch: transport.channel_epoch,
            transport,
            now: this.now(),
        });
        await this.credentialStore.setActive(active);
        this.active = active;
        this.requestResponses.clear();
        this.pending = null;
        await this.connectActiveTransport();
        await this.updateProjection({ status: 'active', pairId: active.pair_id, deviceId: active.device_id, displayName: active.display_name, stale: false, reason: null });
    }
    async revokeActive() {
        if (this.pending)
            return this.cancelPairing();
        if (this.pendingRevocation)
            return this.pollRevocation();
        if (!this.active) {
            await this.updateProjection({ status: 'unpaired', stale: false, reason: null });
            return { projection: this.projection.read() };
        }
        const active = this.active;
        await this.updateProjection({ status: 'revoking', pairId: active.pair_id, deviceId: active.device_id, displayName: active.display_name, stale: true, reason: null });
        const response = await this.worker.revokePairing(active.pair_id, active.device_credential);
        this.pendingRevocation = {
            pairId: active.pair_id,
            receiptId: response.revocation_receipt_id,
            receiptToken: response.revocation_receipt_token,
        };
        await this.transport.disconnect();
        this.transportDetachInbound?.();
        this.transportDetachInbound = null;
        this.active = null;
        this.requestResponses.clear();
        await this.credentialStore.clear();
        if (response.state === 'revoked') {
            this.pendingRevocation = null;
            await this.updateProjection({ status: 'unpaired', stale: false, reason: null });
        }
        return { projection: this.projection.read() };
    }
    async pollRevocation() {
        if (!this.pendingRevocation)
            return { projection: this.projection.read() };
        const pending = this.pendingRevocation;
        const response = await this.worker.readRevocation(pending.receiptId, pending.receiptToken);
        if (response.state === 'revoked' && response.pair_admission_released && response.device_authorization_revoked && response.token_renewal_denied && response.desktop_connector_detached) {
            this.pendingRevocation = null;
            await this.updateProjection({ status: 'unpaired', stale: false, reason: null });
        }
        else {
            await this.updateProjection({ status: 'revoking', pairId: pending.pairId, stale: true, reason: 'revocation_pending' });
        }
        return { projection: this.projection.read() };
    }
    async refreshActiveCredential() {
        if (this.pendingRevocation)
            return this.pollRevocation();
        if (!this.active)
            return this.pollPairing();
        await this.refreshCredentialIfNeeded(true);
        await this.updateProjection({ status: 'active', pairId: this.active.pair_id, deviceId: this.active.device_id, displayName: this.active.display_name, stale: false, reason: null });
        return { projection: this.projection.read() };
    }
    async renameDevice(input) {
        const displayName = requiredString(input, 'display_name');
        if (displayName.length > 120)
            throw new Error('display_name is too long.');
        if (this.pending) {
            this.pending.display_name = displayName;
            await this.updateProjection({ status: 'qr_ready', pairId: this.pending.pair_id, deviceId: this.pending.desktop_device_id, displayName, stale: false, reason: null });
        }
        else if (this.active) {
            this.active = { ...this.active, display_name: displayName };
            await this.credentialStore.setActive(this.active);
            await this.updateProjection({ status: 'active', pairId: this.active.pair_id, deviceId: this.active.device_id, displayName, stale: false, reason: null });
        }
        return { projection: this.projection.read() };
    }
    async executeConversationAction(action, input) {
        if (!this.active)
            throw new Error('OPL Link is not paired.');
        await this.refreshCredentialIfNeeded(false);
        const requestId = typeof input.request_id === 'string' && input.request_id ? input.request_id : this.randomId();
        const payload = { ...input };
        delete payload.request_id;
        const wireAction = productActionToWire(action);
        const result = await this.context.canonical_conversation_bridge.execute(wireAction, payload, requestId);
        return { projection: this.projection.read(), result };
    }
    async connectActiveTransport() {
        if (!this.active)
            throw new Error('No active credential.');
        await this.refreshCredentialIfNeeded(false);
        await this.transport.connect(this.active.transport);
        this.transportDetachInbound?.();
        this.transportDetachInbound = this.transport.subscribe((message) => this.handleInbound(message.body));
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
            const response = await this.worker.refreshCredentials(this.active.pair_id, this.active.device_credential, this.active.device_id);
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
            await this.credentialStore.setActive(this.active);
        }
        catch (error) {
            this.active = null;
            await this.transport.disconnect();
            await this.credentialStore.clear();
            await this.updateProjection({ status: 'attention', stale: true, reason: safeReason(error) });
            throw error;
        }
    }
    async handleInbound(body) {
        if (!this.active || this.closed)
            return;
        let envelope;
        try {
            envelope = JSON.parse(body);
            const object = objectValue(envelope);
            const sequenceValue = object.sender_sequence;
            const nonce = object.nonce;
            if (!Number.isSafeInteger(sequenceValue) || typeof nonce !== 'string')
                throw new ProtocolError('invalid_envelope', 'Inbound envelope sequence or nonce is invalid.');
            const sequence = sequenceValue;
            const shared = deriveSharedSecret(this.active.private_key, this.active.peer_public_key);
            const key = deriveDirectionalKey(shared, this.active.pair_id, this.active.key_epoch, 'ios_to_desktop');
            const payload = decodeEncryptedPayload(decryptEnvelope({
                envelope,
                key,
                expectedPairId: this.active.pair_id,
                expectedSenderDeviceId: this.active.peer_device_id,
                expectedRecipientDeviceId: this.active.device_id,
                expectedKeyEpoch: this.active.key_epoch,
                direction: 'ios_to_desktop',
            }));
            const last = this.active.last_inbound_sequence;
            if (sequence <= last || this.active.recent_inbound_nonces.includes(nonce))
                return;
            if (sequence > last + 1) {
                await this.updateProjection({ status: 'attention', pairId: this.active.pair_id, deviceId: this.active.device_id, displayName: this.active.display_name, stale: true, reason: 'sequence_gap' });
                if (!this.context.canonical_conversation_bridge.refresh)
                    return;
                await this.context.canonical_conversation_bridge.refresh();
                await this.updateProjection({ status: 'active', pairId: this.active.pair_id, deviceId: this.active.device_id, displayName: this.active.display_name, stale: false, reason: null });
            }
            this.active = {
                ...this.active,
                last_inbound_sequence: sequence,
                recent_inbound_nonces: [...this.active.recent_inbound_nonces, nonce].slice(-128),
            };
            await this.credentialStore.setActive(this.active);
            if (payload.kind !== 'command')
                return;
            await this.handleCommand(payload);
        }
        catch (error) {
            if (!(error instanceof ProtocolError))
                return;
            // Authentication and routing failures are intentionally not reflected in the projection.
            await this.updateProjection({ status: this.active ? 'attention' : 'unpaired', stale: true, reason: error.code });
        }
    }
    async handleCommand(command) {
        if (!this.active)
            return;
        const requestCacheKey = `${this.active.pair_id}:${this.active.key_epoch}:${command.request_id}`;
        const existing = this.requestResponses.get(requestCacheKey);
        if (existing) {
            await this.publishEvent(existing);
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
                await this.context.canonical_conversation_bridge.execute(command.action_id, bridgePayload, command.request_id);
                response = makeAccepted(command.action_id);
            }
        }
        catch (error) {
            response = makeRejected(command.action_id, error, errorCode(error) === 'sequence_gap');
        }
        response = { ...response, request_id: command.request_id };
        this.requestResponses.set(requestCacheKey, response);
        while (this.requestResponses.size > 256)
            this.requestResponses.delete(this.requestResponses.keys().next().value);
        await this.publishEvent(response);
        if (revokeAfter)
            await this.revokeActive();
    }
    async publishCanonicalEvent(event) {
        if (!this.active || this.closed)
            return;
        const wireEvent = {
            kind: 'event',
            event_id: this.randomId(),
            request_id: event.request_id ?? null,
            event_type: event.event_type,
            canonical_revision: event.canonical_revision ?? null,
            payload: event.payload,
        };
        await this.publishEvent(wireEvent);
    }
    async publishEvent(event) {
        if (!this.active || this.closed)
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
        await this.credentialStore.setActive(this.active);
        await this.transport.publish(JSON.stringify(envelope));
    }
    async updateProjection(input) {
        const projection = await this.projection.update(input);
        for (const listener of this.projectionListeners)
            listener(projection);
    }
    async markOperationFailure(error) {
        if (!this.readyState || this.closed)
            return;
        const active = this.active;
        await this.updateProjection({
            status: active ? 'attention' : this.pending ? 'qr_ready' : 'unpaired',
            pairId: active?.pair_id ?? this.pending?.pair_id ?? null,
            deviceId: active?.device_id ?? this.pending?.desktop_device_id ?? null,
            displayName: active?.display_name ?? this.pending?.display_name ?? null,
            stale: Boolean(active),
            reason: safeReason(error),
        });
    }
    ensureOpen() {
        if (this.closed)
            throw new Error('Connector is closed.');
    }
}
export function createInstalledRemoteCompanionConnector(context, options) {
    return new RemoteCompanionConnector(context, options);
}
export { redactSecrets };
