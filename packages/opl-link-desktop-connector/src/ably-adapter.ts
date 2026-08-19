import * as Ably from 'ably';
import { PAIR_REVOCATION_REQUESTED_MESSAGE } from './constants.js';
import type {
  ProviderNeutralTransport,
  TransportConnectOptions,
  TransportCredential,
  TransportMessage,
  TransportPublishOptions,
} from './types.js';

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

type AblyCredentialPayload = {
  transport_client_id: string;
  publish_channel: string;
  subscribe_channel: string;
  capability_token: string;
};

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function decodeAblyInboundData(data: unknown, messageName: string): string {
  if (data === null || data === undefined) {
    if (messageName === PAIR_REVOCATION_REQUESTED_MESSAGE) return '';
    throw new Error('Ably inbound message data type is unsupported.');
  }
  let decoded: string;
  if (typeof data === 'string') {
    decoded = data;
  } else if (data instanceof Uint8Array) {
    try {
      decoded = UTF8_DECODER.decode(data);
    } catch {
      throw new Error('Ably inbound message data is not valid UTF-8.');
    }
  } else if (data instanceof ArrayBuffer) {
    try {
      decoded = UTF8_DECODER.decode(new Uint8Array(data));
    } catch {
      throw new Error('Ably inbound message data is not valid UTF-8.');
    }
  } else {
    throw new Error('Ably inbound message data type is unsupported.');
  }

  try {
    JSON.parse(decoded);
  } catch {
    throw new Error('Ably inbound message data is not valid JSON.');
  }
  return decoded;
}

function parseAblyCredentialPayload(credential: TransportCredential): AblyCredentialPayload {
  if (credential.provider !== 'ably') throw new Error(`Unsupported transport provider: ${credential.provider}.`);
  let value: unknown;
  try {
    value = JSON.parse(credential.opaque_payload);
  } catch {
    throw new Error('Ably transport credential payload is not valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Ably transport credential payload is invalid.');
  }
  const object = value as Record<string, unknown>;
  const fields = ['transport_client_id', 'publish_channel', 'subscribe_channel', 'capability_token'] as const;
  const allowed = new Set<string>(fields);
  if (Object.keys(object).some((key) => !allowed.has(key)) || fields.some((field) => typeof object[field] !== 'string' || !object[field])) {
    throw new Error('Ably transport credential payload is invalid.');
  }
  return {
    transport_client_id: object.transport_client_id as string,
    publish_channel: object.publish_channel as string,
    subscribe_channel: object.subscribe_channel as string,
    capability_token: object.capability_token as string,
  };
}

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

  async connect(credential: TransportCredential, options: TransportConnectOptions = {}): Promise<void> {
    const refreshCredential = options.refreshCredential;
    if (!refreshCredential) throw new Error('Ably transport requires a Worker-backed credential refresh callback.');
    const initial = parseAblyCredentialPayload(credential);
    await this.disconnect();
    const realtime = this.realtimeFactory({
      token: initial.capability_token,
      authCallback: (_params, callback) => {
        void refreshCredential()
          .then((refreshed) => callback(null, parseAblyCredentialPayload(refreshed).capability_token))
          .catch((error: unknown) => callback(error instanceof Error ? error.message : String(error), null));
      },
      clientId: initial.transport_client_id,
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
    this.inboundChannel = realtime.channels.get(initial.subscribe_channel);
    this.outboundChannel = realtime.channels.get(initial.publish_channel);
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

  async publish(body: string, options: TransportPublishOptions = {}): Promise<void> {
    if (!this.outboundChannel) throw new Error('Ably transport is not connected.');
    const message: Ably.Message = {
      name: 'opl-remote-transport.v1',
      data: body,
    };
    if (options.push !== false) message.extras = GENERIC_REFRESH_PUSH_EXTRAS;
    await this.outboundChannel.publish(message);
  }

  subscribe(listener: (message: TransportMessage) => void | Promise<void>): () => void {
    const channel = this.inboundChannel;
    if (!channel) throw new Error('Ably transport is not connected.');
    const messageListener = (message: Ably.InboundMessage) => {
      const name = message.name ?? '';
      const data = decodeAblyInboundData(message.data, name);
      const extras = message.extras && typeof message.extras === 'object' && !Array.isArray(message.extras)
        ? message.extras as Record<string, unknown>
        : undefined;
      void listener({ name, body: data, extras: extras as TransportMessage['extras'] });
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
