import type { CanonicalConversationEvent } from './types.js';
export declare class DeltaBatcher {
    private readonly emit;
    private pending;
    private minTimer;
    private maxTimer;
    constructor(emit: (event: CanonicalConversationEvent) => void | Promise<void>);
    enqueue(event: CanonicalConversationEvent): void;
    flush(): void;
    close(): void;
    private startTimers;
    private clearTimers;
    private flushIfOversized;
    private cloneEvent;
    private emitNow;
}
