import { type AccessStatus } from './constants.js';
import type { AccessProjection, RemoteCompanionAccessController } from './types.js';
type ProjectionInput = {
    status: AccessStatus;
    pairId?: string | null;
    deviceId?: string | null;
    displayName?: string | null;
    reason?: string | null;
    stale?: boolean;
};
export declare class AccessProjectionStore {
    private readonly access;
    private projection;
    private readonly listeners;
    constructor(access: RemoteCompanionAccessController);
    read(): AccessProjection;
    onChange(listener: (projection: AccessProjection) => void): () => void;
    update(input: ProjectionInput): Promise<AccessProjection>;
    private build;
}
export {};
