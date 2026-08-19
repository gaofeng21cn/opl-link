import type { ContentLock, RuntimeContentConfig } from './types.js';
export declare class ContentLockError extends Error {
    readonly code: 'invalid' | 'mismatch';
    constructor(code: ContentLockError['code'], message: string);
}
export declare function computeConfigDigest(config: Omit<RuntimeContentConfig, 'config_digest'>): `sha256:${string}`;
export declare function normalizeServiceOrigin(value: unknown): string;
/** Normalize the Framework-provided release cohort. */
export declare function readContentLock(value: unknown): ContentLock;
export declare function validateContentLock(lockValue: unknown, runtimeValue: unknown): ContentLock;
export declare function readPackagedContentLock(): ContentLock;
export declare const IMPLEMENTATION_CONTENT_LOCK: RuntimeContentConfig;
