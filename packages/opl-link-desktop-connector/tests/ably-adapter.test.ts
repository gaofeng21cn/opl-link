import { strict as assert } from 'node:assert';
import test from 'node:test';
import { AblyTransport } from '../dist/index.js';

const CREDENTIAL = {
  provider: 'ably',
  transport_client_id: 'desktop-client',
  publish_channel: 'desktop-channel',
  subscribe_channel: 'ios-channel',
  channel_epoch: 1,
  capability_token: 'token',
  capability_expires_at: '2099-01-01T00:00:00.000Z',
  push_recipient_id: 'ios-push-recipient',
} as const;

class FakeChannel {
  readonly published: unknown[] = [];

  async publish(message: unknown): Promise<void> {
    this.published.push(message);
  }

  subscribe(): Promise<void> {
    return Promise.resolve();
  }

  unsubscribe(): void {}
}

class FakeRealtime {
  readonly connection = {
    state: 'connected' as const,
    on: (_listener: unknown): void => {},
    off: (_listener: unknown): void => {},
    whenState: async (_state: string): Promise<void> => {},
  };

  readonly channels = {
    get: (_name: string): FakeChannel => channel,
  };

  connect(): void {}

  close(): void {}
}

const channel = new FakeChannel();

test('publishes encrypted body with generic background refresh push extras', async () => {
  channel.published.length = 0;
  const transport = new AblyTransport({
    realtimeFactory: (_options) => new FakeRealtime() as never,
  });
  await transport.connect(CREDENTIAL);

  const encryptedBody = JSON.stringify({ ciphertext: 'opaque-encrypted-body' });
  await transport.publish(encryptedBody);

  assert.deepEqual(channel.published, [{
    name: 'opl-remote-transport.v1',
    data: encryptedBody,
    extras: {
      push: {
        data: { opl_link: 'refresh' },
        apns: {
          aps: { 'content-available': 1 },
          'apns-headers': {
            'apns-push-type': 'background',
            'apns-priority': '5',
          },
        },
      },
    },
  }]);
  const published = channel.published[0] as { data: unknown; extras: Record<string, unknown> };
  assert.equal(published.data, encryptedBody);
  assert.deepEqual(published.extras, {
    push: {
      data: { opl_link: 'refresh' },
      apns: {
        aps: { 'content-available': 1 },
        'apns-headers': {
          'apns-push-type': 'background',
          'apns-priority': '5',
        },
      },
    },
  });
  await transport.disconnect();
});
