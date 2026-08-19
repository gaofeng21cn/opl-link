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

test('versions every desktop mutation, including DELETE revoke and detach ACK', async () => {
  const calls: any[] = [];
  const keys = ['confirm-key', 'credentials-key', 'rename-key', 'revoke-key', 'detach-key'];
  const client = new RemoteCompanionWorkerClient({
    origin: 'https://worker.example',
    requestId: () => keys.shift()!,
    fetchImpl: async (input, init) => {
      calls.push({ input: String(input), init });
      const path = new URL(String(input)).pathname;
      const body = path.endsWith('/confirm')
        ? { protocol_version: 'opl_remote_transport.v1', pairing_id: 'pair-1', state: 'active' }
        : path.endsWith('/credentials')
          ? {
            protocol_version: 'opl_remote_transport.v1',
            transport_provider: 'ably',
            transport_client_id: 'client',
            publish_channel: 'out',
            subscribe_channel: 'in',
            channel_epoch: 1,
            capability_token: 'capability',
            capability_expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
            push_recipient_id: null,
          }
          : path.includes('/devices/')
            ? { protocol_version: 'opl_remote_transport.v1', pairing_id: 'pair-1', device_id: 'desktop-1', display_name: 'Renamed' }
            : path.endsWith('/desktop-detach')
              ? {
                protocol_version: 'opl_remote_transport.v1',
                pairing_id: 'pair-1',
                state: 'revoked',
                device_authorization_revoked: true,
                token_renewal_denied: true,
                desktop_connector_detached: true,
                pair_admission_released: true,
                detachment_basis: 'desktop_ack',
              }
              : {
                protocol_version: 'opl_remote_transport.v1',
                pairing_id: 'pair-1',
                state: 'revoking',
                revocation_receipt_id: 'receipt-1',
                revocation_receipt_token: 'receipt-token',
              };
      return new Response(JSON.stringify(body), { status: path.endsWith('/pairings/pair-1') && init?.method === 'DELETE' ? 202 : 200 });
    },
  });

  await client.confirmPairing('pair-1', 'desktop-token', '123 456');
  await client.refreshCredentials('pair-1', 'desktop-token', 'desktop-1');
  await client.renameDevice('pair-1', 'desktop-token', 'desktop-1', 'Renamed');
  await client.revokePairing('pair-1', 'desktop-token');
  await client.detachDesktopConnector('receipt-1', 'desktop-token');

  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.ok(call.init.headers['idempotency-key']);
    assert.equal(JSON.parse(call.init.body).protocol_version, 'opl_remote_transport.v1');
  }
  assert.equal(calls[3].init.method, 'DELETE');
  assert.deepEqual(JSON.parse(calls[3].init.body), { protocol_version: 'opl_remote_transport.v1' });
  assert.equal(calls[4].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[4].init.body), {
    protocol_version: 'opl_remote_transport.v1',
    detachment_basis: 'desktop_ack',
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
