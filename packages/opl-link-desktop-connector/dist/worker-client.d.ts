import type { CredentialRefreshResponse, PairingConfirmResponse, PairingReadResponse, PairingStartResponse, RevocationReadResponse, RevokeResponse } from './types.js';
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
    }): Promise<PairingStartResponse>;
    readPairing(pairingId: string, bearer: string): Promise<PairingReadResponse>;
    confirmPairing(pairingId: string, bearer: string, authenticationString: string): Promise<PairingConfirmResponse>;
    refreshCredentials(pairingId: string, bearer: string, deviceId: string): Promise<CredentialRefreshResponse>;
    revokePairing(pairingId: string, bearer: string): Promise<RevokeResponse>;
    readRevocation(receiptId: string, receiptToken: string): Promise<RevocationReadResponse>;
    private request;
}
export {};
