import type { AccessActionId, AccessStatus, ChannelDirection, PairingWireState, WireActionId, WireEventType } from './constants.js';
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = {
    [key: string]: JsonValue;
};
export type ContentLock = {
    schema: 'opl_link_desktop_connector_content_lock.v1';
    environment: string;
    cohort: string;
    protocol: 'opl_remote_transport.v1';
    provider: 'ably';
    service_origin: string;
    config_digest: `sha256:${string}`;
};
export type RuntimeContentConfig = Pick<ContentLock, 'environment' | 'cohort' | 'protocol' | 'provider' | 'service_origin' | 'config_digest'>;
export type X25519KeyMaterial = {
    private_key: string;
    public_key: string;
};
export type TransportCredential = {
    provider: 'ably';
    transport_client_id: string;
    publish_channel: string;
    subscribe_channel: string;
    channel_epoch: number;
    capability_token: string;
    capability_expires_at: string;
    push_recipient_id: string | null;
};
export type ActiveCredentialRecord = {
    schema: 'opl_link_desktop_connector_active_credential.v1';
    pair_id: string;
    device_id: string;
    peer_device_id: string;
    display_name: string;
    peer_display_name: string | null;
    private_key: string;
    peer_public_key: string;
    device_credential: string;
    key_epoch: number;
    next_outbound_sequence: number;
    last_inbound_sequence: number;
    recent_inbound_nonces: string[];
    transport: TransportCredential;
    jwt_refresh: {
        expires_at: string;
        refresh_after: string;
        last_refreshed_at: string;
        refresh_failures: number;
    };
    pending_revocation: {
        receipt_id: string;
        receipt_token: string;
    } | null;
};
export type CredentialDocument = {
    schema: 'opl_link_desktop_connector_credentials.v1';
    lock: RuntimeContentConfig;
    active: ActiveCredentialRecord | null;
};
export type ProtectedOpaqueBlobPort = {
    read(key: string): Promise<Uint8Array | null>;
    write(key: string, value: Uint8Array): Promise<void>;
    delete(key: string): Promise<void>;
};
export type CanonicalConversationEvent = {
    event_type: WireEventType;
    request_id?: string | null;
    canonical_revision?: string | null;
    payload: JsonObject;
};
export type CanonicalConversationBridge = {
    execute(action: WireActionId, payload: JsonObject, requestId: string): Promise<JsonObject>;
    subscribe?(listener: (event: CanonicalConversationEvent) => void | Promise<void>): () => void;
    refresh?(): Promise<JsonObject>;
};
export type AccessProjection = {
    schema: 'opl_remote_companion_access.v1';
    package_id: 'opl-link-desktop-connector';
    provider: 'ably';
    status: AccessStatus;
    pair_id: string | null;
    device_id: string | null;
    display_name: string | null;
    reason: string | null;
    stale: boolean;
    action_refs: readonly AccessActionId[];
    updated_at: string;
};
export type RemoteCompanionAccessController = {
    publish(projection: AccessProjection): void | Promise<void>;
    onAction?(handler: (action: AccessActionId, input: JsonObject) => Promise<unknown>): void | (() => void);
    acknowledgeDetach?(input: {
        pair_id: string;
    }): void | Promise<void>;
};
export type FrameworkRemoteCompanionContext = {
    abi?: string;
    package_id?: string;
    content_lock: RuntimeContentConfig;
    canonical_conversation_bridge: CanonicalConversationBridge;
    protected_opaque_blob: ProtectedOpaqueBlobPort;
    remote_companion_access: RemoteCompanionAccessController;
    desktop_device_id?: string;
};
export type TransportMessage = {
    body: string;
};
export type ProviderNeutralTransport = {
    readonly provider: 'ably';
    connect(credential: TransportCredential): Promise<void>;
    disconnect(): Promise<void>;
    publish(body: string): Promise<void>;
    subscribe(listener: (message: TransportMessage) => void | Promise<void>): () => void;
    onStatus?(listener: (status: 'connected' | 'disconnected' | 'attention') => void): () => void;
};
export type PairingStartResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    desktop_pair_token: string;
    claim_secret: string;
    manual_code: string;
    expires_at: string;
    service_url: string;
};
export type PairingReadResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: PairingWireState;
    authentication_string: string | null;
    expires_at: string;
    device_activation: DeviceActivation | null;
};
export type DeviceActivation = {
    device_id: string;
    device_label?: string | null;
    peer_device_id?: string | null;
    peer_device_label?: string | null;
    peer_public_key?: string | null;
    transport_provider?: 'ably';
    transport_client_id?: string;
    publish_channel?: string;
    subscribe_channel?: string;
    channel_epoch?: number;
    capability_token?: string;
    capability_expires_at?: string;
    push_recipient_id?: string | null;
};
export type PairingConfirmResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: PairingWireState;
};
export type CredentialRefreshResponse = {
    protocol_version: 'opl_remote_transport.v1';
    transport_provider: 'ably';
    transport_client_id: string;
    publish_channel: string;
    subscribe_channel: string;
    channel_epoch: number;
    capability_token: string;
    capability_expires_at: string;
    push_recipient_id: string | null;
};
export type RevokeResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: 'revoking' | 'revoked';
    revocation_receipt_id: string;
    revocation_receipt_token: string;
};
export type RevocationReadResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: 'revoking' | 'revoked';
    device_authorization_revoked: boolean;
    token_renewal_denied: boolean;
    desktop_connector_detached: boolean;
    pair_admission_released: boolean;
};
export type EncryptedEnvelope = {
    protocol_version: 'opl_remote_transport.v1';
    pair_id: string;
    sender_device_id: string;
    recipient_device_id: string;
    key_epoch: number;
    sender_sequence: number;
    nonce: string;
    ciphertext: string;
};
export type EncryptedCommand = {
    kind: 'command';
    request_id: string;
    action_id: WireActionId;
    canonical_thread_id?: string | null;
    payload: JsonObject;
};
export type EncryptedEvent = {
    kind: 'event';
    event_id: string;
    request_id?: string | null;
    event_type: WireEventType;
    canonical_revision?: string | null;
    payload: JsonObject;
};
export type TransientPairingInteraction = {
    pair_id: string;
    qr_payload: string;
    manual_code: string;
    expires_at: string;
    authentication_string: string | null;
};
export type ConnectorActionResult = {
    projection: AccessProjection;
    interaction?: TransientPairingInteraction;
    result?: JsonObject;
};
export type FrameworkConnector = {
    readonly package_id: 'opl-link-desktop-connector';
    readonly framework_abi: string;
    ready(): Promise<void>;
    readChannelAccess(): Promise<AccessProjection>;
    executeChannelAccessAction(action: AccessActionId, input: JsonObject): Promise<ConnectorActionResult>;
    onProjectionChanged(listener: (projection: AccessProjection) => void): () => void;
    close(): Promise<void>;
};
export type PairingPending = {
    invitation_code: string;
    display_name: string;
    pair_id: string;
    desktop_device_id: string;
    key_material: X25519KeyMaterial;
    desktop_pair_token: string;
    claim_secret: string;
    manual_code: string;
    service_url: string;
    expires_at: string;
    authentication_string: string | null;
    state: PairingWireState;
};
export type UnknownSendResult = {
    kind: 'unknown_send_result';
    request_id: string;
    refresh_attempted: boolean;
};
export type ChannelDirectionKeyPair = Record<ChannelDirection, Buffer>;
