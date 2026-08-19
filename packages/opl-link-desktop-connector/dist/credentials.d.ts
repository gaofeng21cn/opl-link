import type { ActiveCredentialRecord, CredentialDocument, PendingRevocationRecord, PendingOperationRecord, ProtectedOpaqueBlobPort, RequestReceiptRecord, RuntimeContentConfig, TransportCredential, X25519KeyMaterial } from './types.js';
export declare const ACTIVE_CREDENTIAL_BLOB_KEY = "opl-link-desktop-connector.active-credential.v1";
export declare const MAX_REQUEST_RECEIPTS = 256;
export declare class CredentialStoreError extends Error {
    constructor(message: string);
}
export declare class ProtectedCredentialStore {
    private readonly blob;
    private readonly runtimeLock;
    constructor(blob: ProtectedOpaqueBlobPort, runtimeLock: RuntimeContentConfig);
    load(): Promise<CredentialDocument>;
    save(document: CredentialDocument): Promise<void>;
    saveState(input: {
        active: ActiveCredentialRecord | null;
        pendingRevocation: PendingRevocationRecord | null;
        pendingOperations: readonly PendingOperationRecord[];
        requestReceipts: readonly RequestReceiptRecord[];
    }): Promise<void>;
    setActive(active: ActiveCredentialRecord | null): Promise<void>;
    clear(): Promise<void>;
    private empty;
}
export declare function createActiveCredential(input: {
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
}): ActiveCredentialRecord;
export declare function needsCredentialRefresh(active: ActiveCredentialRecord, now?: number): boolean;
export declare function updateCredentialTransport(active: ActiveCredentialRecord, transport: TransportCredential, now?: Date): ActiveCredentialRecord;
export declare function redactSecrets(value: unknown): unknown;
