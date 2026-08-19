import type { CredentialRefreshResponse, PairingConfirmResponse, PairingReadResponse, PairingStartResponse, RenameDeviceResponse, RevocationReadResponse, RevokeResponse } from './types.js';
export type WorkerFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
export declare class WorkerError extends Error {
    readonly status: number;
    readonly errorCode: string | null;
    readonly retryable: boolean;
    readonly requestId: string | null;
    constructor(input: {
        status: number;
        errorCode?: string | null;
        retryable?: boolean;
        requestId?: string | null;
    });
}
type WorkerClientOptions = {
    origin: string;
    fetchImpl?: WorkerFetch;
    requestId?: () => string;
};
export declare class RemoteCompanionWorkerClient {
    private readonly origin;
    private readonly fetchImpl;
    private readonly requestId;
    constructor(options: WorkerClientOptions);
    createPairing(input: {
        invitationCode: string;
        desktopDeviceId: string;
        desktopDeviceLabel: string;
        desktopPublicKey: string;
    }, idempotencyKey?: string): Promise<PairingStartResponse>;
    readPairing(pairingId: string, bearer: string): Promise<PairingReadResponse>;
    confirmPairing(pairingId: string, bearer: string, authenticationString: string, idempotencyKey?: string): Promise<PairingConfirmResponse>;
    refreshCredentials(pairingId: string, bearer: string, deviceId: string): Promise<CredentialRefreshResponse>;
    renameDevice(pairingId: string, bearer: string, deviceId: string, displayName: string): Promise<RenameDeviceResponse>;
    revokePairing(pairingId: string, bearer: string, idempotencyKey?: string): Promise<RevokeResponse>;
    readRevocation(receiptId: string, receiptToken: string): Promise<RevocationReadResponse>;
    detachDesktopConnector(receiptId: string, bearer: string, idempotencyKey?: string): Promise<RevocationReadResponse>;
    private request;
}
export {};
