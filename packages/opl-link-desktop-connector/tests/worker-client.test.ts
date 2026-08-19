import { strict as assert } from 'node:assert';
import test from 'node:test';
import { RemoteCompanionWorkerClient, WorkerError } from '../dist/index.js';

test('sends strict snake_case requests with bearer and idempotency headers', async () => {
  const calls: any[] = [];
  const client = new RemoteCompanionWorkerClient({
    origin: 'https://worker.example',
    requestId: () => 'idempotency-1',
    fetchImpl: async (input, init) => {
      calls.push({ input: String(input), init });
      return new Response(JSON.stringify({
        protocol_version: 'opl_remote_transport.v1',
        pairing_id: 'pair-1',
        desktop_pair_token: 'desktop-token',
        claim_secret: 'claim-secret',
        manual_code: 'ABCD2345EFGH',
        expires_at: '2099-01-01T00:00:00.000Z',
        service_url: 'https://worker.example',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const response = await client.createPairing({
    invitationCode: 'invite-secret',
    desktopDeviceId: 'desktop-1',
    desktopDeviceLabel: 'Desktop',
    desktopPublicKey: 'public-key',
  });
  assert.equal(response.pairing_id, 'pair-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers['idempotency-key'], 'idempotency-1');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    protocol_version: 'opl_remote_transport.v1',
    invitation_code: 'invite-secret',
    desktop_device_id: 'desktop-1',
    desktop_device_label: 'Desktop',
    desktop_public_key: 'public-key',
  });
});

test('redacts worker error bodies and rejects expired provider credentials', async () => {
  const secret = 'capability-secret-that-must-not-escape';
  const errorClient = new RemoteCompanionWorkerClient({
    origin: 'https://worker.example',
    fetchImpl: async () => new Response(JSON.stringify({
      protocol_version: 'opl_remote_transport.v1',
      error_code: 'credential_invalid',
      retryable: false,
      request_id: 'req-1',
      detail: secret,
    }), { status: 401 }),
  });
  await assert.rejects(
    () => errorClient.readPairing('pair-1', secret),
    (error: unknown) => {
      assert.ok(error instanceof WorkerError);
      assert.equal(String(error).includes(secret), false);
      assert.equal((error as WorkerError).errorCode, 'credential_invalid');
      return true;
    },
  );

  const expiredClient = new RemoteCompanionWorkerClient({
    origin: 'https://worker.example',
    fetchImpl: async () => new Response(JSON.stringify({
      protocol_version: 'opl_remote_transport.v1',
      transport_provider: 'ably',
      transport_client_id: 'client',
      publish_channel: 'out',
      subscribe_channel: 'in',
      channel_epoch: 1,
      capability_token: secret,
      capability_expires_at: '2000-01-01T00:00:00.000Z',
      push_recipient_id: null,
    }), { status: 200 }),
  });
  await assert.rejects(() => expiredClient.refreshCredentials('pair-1', 'device-token', 'desktop-1'), /invalid_credential_ttl/);
});
