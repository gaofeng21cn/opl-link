import * as Ably from 'ably';
import type { ProviderNeutralTransport, TransportCredential, TransportMessage } from './types.js';

export type AblyRealtimeFactory = (options: Ably.ClientOptions) => Ably.Realtime;

export type AblyTransportOptions = {
  realtimeFactory?: AblyRealtimeFactory;
  connectTimeoutMs?: number;
};

const GENERIC_REFRESH_PUSH_EXTRAS = {
  push: {
    data: {
      opl_link: 'refresh',
    },
    apns: {
      aps: {
        'content-available': 1,
      },
      'apns-headers': {
        'apns-push-type': 'background',
        'apns-priority': '5',
      },
    },
  },
} as const;

/** The only module allowed to import the Ably SDK. */
export class AblyTransport implements ProviderNeutralTransport {
  readonly provider = 'ably' as const;

  private readonly realtimeFactory: AblyRealtimeFactory;
  private readonly connectTimeoutMs: number;
  private realtime: Ably.Realtime | null = null;
  private inboundChannel: Ably.RealtimeChannel | null = null;
  private outboundChannel: Ably.RealtimeChannel | null = null;
  private readonly statusListeners = new Set<(status: 'connected' | 'disconnected' | 'attention') => void>();
  private connectionListener: ((change: Ably.ConnectionStateChange) => void) | null = null;

  constructor(options: AblyTransportOptions = {}) {
    this.realtimeFactory = options.realtimeFactory ?? ((clientOptions) => new Ably.Realtime(clientOptions));
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
  }

  async connect(credential: TransportCredential): Promise<void> {
    await this.disconnect();
    const realtime = this.realtimeFactory({
      token: credential.capability_token,
      clientId: credential.transport_client_id,
      autoConnect: false,
      echoMessages: false,
      queueMessages: false,
      logLevel: 0,
    });
    this.realtime = realtime;
    this.connectionListener = (change) => {
      if (change.current === 'connected') this.notifyStatus('connected');
      else if (change.current === 'disconnected' || change.current === 'suspended') this.notifyStatus('disconnected');
      else if (change.current === 'failed' || change.current === 'closed') this.notifyStatus('attention');
    };
    realtime.connection.on(this.connectionListener);
    realtime.connect();
    await this.waitForConnected(realtime);
    this.inboundChannel = realtime.channels.get(credential.subscribe_channel);
    this.outboundChannel = realtime.channels.get(credential.publish_channel);
  }

  async disconnect(): Promise<void> {
    const realtime = this.realtime;
    if (!realtime) return;
    if (this.inboundChannel) this.inboundChannel.unsubscribe();
    if (this.outboundChannel && this.outboundChannel !== this.inboundChannel) this.outboundChannel.unsubscribe();
    if (this.connectionListener) realtime.connection.off(this.connectionListener);
    realtime.close();
    this.inboundChannel = null;
    this.outboundChannel = null;
    this.connectionListener = null;
    this.realtime = null;
    this.notifyStatus('disconnected');
  }

  async publish(body: string): Promise<void> {
    if (!this.outboundChannel) throw new Error('Ably transport is not connected.');
    await this.outboundChannel.publish({
      name: 'opl-remote-transport.v1',
      data: body,
      extras: GENERIC_REFRESH_PUSH_EXTRAS,
    });
  }

  subscribe(listener: (message: TransportMessage) => void | Promise<void>): () => void {
    const channel = this.inboundChannel;
    if (!channel) throw new Error('Ably transport is not connected.');
    const messageListener = (message: Ably.InboundMessage) => {
      const data = typeof message.data === 'string' ? message.data : JSON.stringify(message.data);
      void listener({ name: message.name ?? '', body: data ?? '' });
    };
    const subscription = channel.subscribe(messageListener);
    void subscription.catch(() => this.notifyStatus('attention'));
    return () => channel.unsubscribe(messageListener);
  }

  onStatus(listener: (status: 'connected' | 'disconnected' | 'attention') => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private async waitForConnected(realtime: Ably.Realtime): Promise<void> {
    if (realtime.connection.state === 'connected') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        realtime.connection.whenState('connected'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Ably connection timed out.')), this.connectTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private notifyStatus(status: 'connected' | 'disconnected' | 'attention'): void {
    for (const listener of this.statusListeners) listener(status);
  }
}

export function createAblyTransport(options?: AblyTransportOptions): ProviderNeutralTransport {
  return new AblyTransport(options);
}
