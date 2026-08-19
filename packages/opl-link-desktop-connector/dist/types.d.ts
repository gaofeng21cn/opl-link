import type { AccessActionId, AccessStatus, ChannelDirection, PairingWireState, WireActionId, WireEventType } from './constants.js';
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = {
    [key: string]: JsonValue;
};
export type RuntimeContentConfig = {
    environment: string;
    cohort_id: string;
    protocol_version: 'opl_remote_transport.v1';
    provider: string;
    service_origin: string;
    config_summary: JsonObject;
    config_digest: `sha256:${string}`;
};
/** The packaged release cohort is checked against Framework activation context at start. */
export type ContentLock = RuntimeContentConfig;
export type X25519KeyMaterial = {
    private_key: string;
    public_key: string;
};
export type TransportCredential = {
    /** Provider identity is cohort metadata; the payload remains adapter-owned. */
    provider: string;
    /** Serialized provider credential. Core code must not inspect this value. */
    opaque_payload: string;
    key_epoch: number;
    expires_at: string;
    push_recipient_id: string | null;
};
export type TransportConnectOptions = {
    refreshCredential?: () => Promise<TransportCredential>;
};
export type TransportPublishOptions = {
    push?: boolean;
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
};
export type PendingRevocationRecord = {
    pair_id: string;
    receipt_id: string | null;
    receipt_token: string | null;
    desktop_device_id: string;
    desktop_credential: string;
    display_name: string | null;
    terminal_deadline: string;
};
export type PendingOperationName = 'pair.start' | 'pair.confirm' | 'pair.revoke' | 'pair.detach';
export type PendingOperationRecord = {
    operation: PendingOperationName;
    idempotency_key: string;
    request_digest: string;
    pairing_id: string | null;
    created_at: string;
};
export type RequestReceiptRecord = {
    pair_id: string;
    key_epoch: number;
    request_id: string;
    response: EncryptedEvent;
};
export type CredentialDocument = {
    schema: 'opl_link_desktop_connector_credentials.v1';
    lock: RuntimeContentConfig;
    active: ActiveCredentialRecord | null;
    pending_revocation: PendingRevocationRecord | null;
    pending_operations: PendingOperationRecord[];
    request_receipts: RequestReceiptRecord[];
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
export type AccessProjection = {
    schema: 'opl_remote_companion_access.v1';
    package_id: 'opl-link-desktop-connector';
    provider: string;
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
    data_ref: 'remote_companion_access#state';
    action_refs: readonly string[];
    read(input: JsonObject): Promise<AccessProjection>;
    execute(input: {
        action_ref: string;
        input: JsonObject;
    }): Promise<ConnectorActionResult>;
};
export type RemoteCompanionActivationContext = {
    surface_kind?: 'opl_remote_companion_activation_context.v1';
    package_id?: string;
    environment: string;
    cohort_id: string;
    protocol_version: 'opl_remote_transport.v1';
    provider: string;
    service_origin: string;
    config_summary: JsonObject;
    config_digest: string;
    package_content_digest?: string;
    package_artifact_digest?: string;
    desktop_device_id?: string;
};
export type RemoteCompanionBridgeInput = Readonly<Record<string, unknown>>;
export type RemoteCompanionEventObserver = {
    onEvent(event: unknown): void | Promise<void>;
};
export type RemoteCompanionDisposable = {
    dispose(): void | Promise<void>;
};
export type RemoteCompanionConversationBridge = {
    listDirectory(input?: RemoteCompanionBridgeInput): Promise<unknown>;
    readHistory(input: RemoteCompanionBridgeInput): Promise<unknown>;
    startConversation(input: RemoteCompanionBridgeInput): Promise<unknown>;
    openConversation(input: RemoteCompanionBridgeInput): Promise<unknown>;
    sendMessage(input: RemoteCompanionBridgeInput): Promise<unknown>;
    subscribeEvents(observer: RemoteCompanionEventObserver, input?: RemoteCompanionBridgeInput): RemoteCompanionDisposable;
    stopTurn(input: RemoteCompanionBridgeInput): Promise<unknown>;
    respondApproval(input: RemoteCompanionBridgeInput): Promise<unknown>;
    refresh(input?: RemoteCompanionBridgeInput): Promise<unknown>;
};
export type RemoteCompanionConnectorStartInput = {
    callback_api_version: '1.0.0';
    activation_context: RemoteCompanionActivationContext;
    callback: RemoteCompanionConversationBridge;
    protected_blob: ProtectedOpaqueBlobPort;
};
export type TransportMessage = {
    name: string;
    body: string;
    extras?: JsonObject;
};
export type ProviderNeutralTransport = {
    readonly provider: string;
    connect(credential: TransportCredential, options?: TransportConnectOptions): Promise<void>;
    disconnect(): Promise<void>;
    publish(body: string, options?: TransportPublishOptions): Promise<void>;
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
    transport_provider?: string;
    transport_credential?: string;
    key_epoch?: number;
    credential_expires_at?: string;
    push_recipient_id?: string | null;
};
export type PairingConfirmResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: PairingWireState;
};
export type CredentialRefreshResponse = {
    protocol_version: 'opl_remote_transport.v1';
    transport_provider: string;
    transport_credential: string;
    key_epoch: number;
    credential_expires_at: string;
    push_recipient_id: string | null;
};
export type RevokeResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: 'revoking' | 'revoked';
    revocation_receipt_id: string;
    revocation_receipt_token: string;
    offline_terminal_at?: string | null;
};
export type RenameDeviceResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    device_id: string;
    display_name: string;
};
export type RevocationReadResponse = {
    protocol_version: 'opl_remote_transport.v1';
    pairing_id: string;
    state: 'revoking' | 'revoked';
    device_authorization_revoked: boolean;
    token_renewal_denied: boolean;
    desktop_connector_detached: boolean;
    pair_admission_released: boolean;
    detachment_basis?: string | null;
    offline_terminal_at?: string | null;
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
    readonly remote_companion_access: RemoteCompanionAccessController;
    start(input: RemoteCompanionConnectorStartInput): RemoteCompanionDisposable | Promise<RemoteCompanionDisposable>;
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
