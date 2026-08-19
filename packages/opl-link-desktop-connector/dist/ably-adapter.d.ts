import * as Ably from 'ably';
import type { ProviderNeutralTransport, TransportConnectOptions, TransportCredential, TransportMessage, TransportPublishOptions } from './types.js';
export type AblyRealtimeFactory = (options: Ably.ClientOptions) => Ably.Realtime;
export type AblyTransportOptions = {
    realtimeFactory?: AblyRealtimeFactory;
    connectTimeoutMs?: number;
};
/** The only module allowed to import the Ably SDK. */
export declare class AblyTransport implements ProviderNeutralTransport {
    readonly provider: "ably";
    private readonly realtimeFactory;
    private readonly connectTimeoutMs;
    private realtime;
    private inboundChannel;
    private outboundChannel;
    private readonly statusListeners;
    private connectionListener;
    constructor(options?: AblyTransportOptions);
    connect(credential: TransportCredential, options?: TransportConnectOptions): Promise<void>;
    disconnect(): Promise<void>;
    publish(body: string, options?: TransportPublishOptions): Promise<void>;
    subscribe(listener: (message: TransportMessage) => void | Promise<void>): () => void;
    onStatus(listener: (status: 'connected' | 'disconnected' | 'attention') => void): () => void;
    private waitForConnected;
    private notifyStatus;
}
export declare function createAblyTransport(options?: AblyTransportOptions): ProviderNeutralTransport;
