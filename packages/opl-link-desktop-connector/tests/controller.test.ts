import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  IMPLEMENTATION_CONTENT_LOCK,
  ProtectedCredentialStore,
  createActiveCredential,
  createInstalledRemoteCompanionConnector,
  deriveDirectionalKey,
  deriveSharedSecret,
  encryptEnvelope,
  generateX25519KeyMaterial,
} from '../dist/index.js';

class MemoryBlob {
  value: Uint8Array | null = null;

  async read(): Promise<Uint8Array | null> {
    return this.value ? new Uint8Array(this.value) : null;
  }

  async write(_key: string, value: Uint8Array): Promise<void> {
    this.value = new Uint8Array(value);
  }

  async delete(): Promise<void> {
    this.value = null;
  }
}

class FakeAccess {
  projections: any[] = [];
  handler: ((action: any, input: any) => Promise<unknown>) | null = null;

  async publish(projection: any): Promise<void> {
    this.projections.push(projection);
  }

  onAction(handler: (action: any, input: any) => Promise<unknown>): () => void {
    this.handler = handler;
    return () => { this.handler = null; };
  }
}

class FakeTransport {
  connectCalls = 0;
  disconnectCalls = 0;
  published: string[] = [];
  inbound: ((message: { body: string }) => void | Promise<void>) | null = null;

  async connect(): Promise<void> {
    this.connectCalls += 1;
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
  }

  async publish(body: string): Promise<void> {
    this.published.push(body);
  }

  subscribe(listener: (message: { body: string }) => void | Promise<void>): () => void {
    this.inbound = listener;
    return () => { this.inbound = null; };
  }

  send(body: string): void {
    void this.inbound?.({ body });
  }
}

class FakeBridge {
  executions: Array<{ action: string; payload: any; requestId: string }> = [];
  refreshCalls = 0;

  async execute(action: string, payload: any, requestId: string): Promise<any> {
    this.executions.push({ action, payload, requestId });
    return { accepted: true };
  }

  async refresh(): Promise<any> {
    this.refreshCalls += 1;
    return { refreshed: true };
  }

  subscribe(): () => void {
    return () => undefined;
  }
}

class FakeWorker {
  refreshCalls = 0;
  revokeCalls = 0;

  async refreshCredentials(): Promise<any> {
    this.refreshCalls += 1;
    return {
      protocol_version: 'opl_remote_transport.v1',
      transport_provider: 'ably',
      transport_client_id: 'ably-client',
      publish_channel: 'desktop-channel',
      subscribe_channel: 'ios-channel',
      channel_epoch: 1,
      capability_token: 'capability-token',
      capability_expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      push_recipient_id: null,
    };
  }

  async revokePairing(): Promise<any> {
    this.revokeCalls += 1;
    return {
      protocol_version: 'opl_remote_transport.v1',
      pairing_id: 'pair-1',
      state: 'revoked',
      revocation_receipt_id: 'receipt-1',
      revocation_receipt_token: 'receipt-token',
    };
  }
}

function context(blob: MemoryBlob, access: FakeAccess, bridge: FakeBridge) {
  return {
    abi: 'opl.link.remote-companion.framework.v1',
    package_id: 'opl-link-desktop-connector',
    content_lock: IMPLEMENTATION_CONTENT_LOCK,
    canonical_conversation_bridge: bridge,
    protected_opaque_blob: blob,
    remote_companion_access: access,
    desktop_device_id: 'desktop-1',
  } as any;
}

async function activeConnector() {
  const blob = new MemoryBlob();
  const access = new FakeAccess();
  const bridge = new FakeBridge();
  const transport = new FakeTransport();
  const worker = new FakeWorker();
  const desktopKeys = generateX25519KeyMaterial();
  const iosKeys = generateX25519KeyMaterial();
  const active = createActiveCredential({
    pairId: 'pair-1',
    deviceId: 'desktop-1',
    peerDeviceId: 'ios-1',
    displayName: 'Desktop',
    peerDisplayName: 'iPhone',
    keyMaterial: desktopKeys,
    peerPublicKey: iosKeys.public_key,
    deviceCredential: 'desktop-token',
    keyEpoch: 1,
    transport: {
      provider: 'ably',
      transport_client_id: 'ably-client',
      publish_channel: 'desktop-channel',
      subscribe_channel: 'ios-channel',
      channel_epoch: 1,
      capability_token: 'capability-token',
      capability_expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      push_recipient_id: null,
    },
  });
  await new ProtectedCredentialStore(blob, IMPLEMENTATION_CONTENT_LOCK).setActive(active);
  const connector = createInstalledRemoteCompanionConnector(context(blob, access, bridge), {
    transport: transport as any,
    workerClient: worker as any,
  });
  await connector.ready();
  return { connector, blob, access, bridge, transport, worker, desktopKeys, iosKeys };
}

function inboundCommand(iosKeys: any, desktopKeys: any, sequence: number, requestId: string, actionId: string, payload: any = {}, threadId: string | null = null): string {
  const shared = deriveSharedSecret(iosKeys.private_key, desktopKeys.public_key);
  const key = deriveDirectionalKey(shared, 'pair-1', 1, 'ios_to_desktop');
  return JSON.stringify(encryptEnvelope({
    pairId: 'pair-1',
    senderDeviceId: 'ios-1',
    recipientDeviceId: 'desktop-1',
    keyEpoch: 1,
    senderSequence: sequence,
    direction: 'ios_to_desktop',
    key,
    payload: {
      kind: 'command',
      request_id: requestId,
      action_id: actionId,
      canonical_thread_id: threadId,
      payload,
    } as any,
  }));
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('does not connect a provider before pairing and projects unpaired state', async () => {
  const blob = new MemoryBlob();
  const access = new FakeAccess();
  const bridge = new FakeBridge();
  const transport = new FakeTransport();
  const worker = new FakeWorker();
  const connector = createInstalledRemoteCompanionConnector(context(blob, access, bridge), { transport: transport as any, workerClient: worker as any });
  await connector.ready();
  assert.equal(transport.connectCalls, 0);
  assert.equal(access.projections.at(-1).status, 'unpaired');
  await connector.close();
});

test('maps local actions, deduplicates requests, refreshes a sequence gap, and rejects tampering', async () => {
  const state = await activeConnector();
  const { connector, bridge, transport, desktopKeys, iosKeys } = state;
  assert.equal(transport.connectCalls, 1);
  await connector.executeChannelAccessAction('conversation.send_text', { canonical_thread_id: 'thread-1', text: 'hello' });
  assert.deepEqual(bridge.executions[0], {
    action: 'canonical_task.send_text',
    payload: { canonical_thread_id: 'thread-1', text: 'hello' },
    requestId: bridge.executions[0].requestId,
  });
  transport.send(inboundCommand(iosKeys, desktopKeys, 1, 'remote-1', 'canonical_task.list'));
  await tick();
  assert.equal(bridge.executions.length, 2);
  transport.send(inboundCommand(iosKeys, desktopKeys, 1, 'remote-1', 'canonical_task.list'));
  await tick();
  assert.equal(bridge.executions.length, 2);
  transport.send(inboundCommand(iosKeys, desktopKeys, 3, 'remote-3', 'canonical_task.read', {}, 'thread-1'));
  await tick();
  assert.equal(bridge.refreshCalls, 1);
  assert.equal(bridge.executions.length, 3);
  const beforeTamper = bridge.executions.length;
  const tampered = inboundCommand(iosKeys, desktopKeys, 4, 'remote-4', 'canonical_task.list').replace(/.$/u, 'A');
  transport.send(tampered);
  await tick();
  assert.equal(bridge.executions.length, beforeTamper);
  await connector.close();
});

test('terminal revoke clears the active credential and old envelopes perform no action', async () => {
  const state = await activeConnector();
  const { connector, bridge, transport, worker, desktopKeys, iosKeys } = state;
  await connector.executeChannelAccessAction('pair.revoke', {});
  assert.equal(worker.revokeCalls, 1);
  assert.equal((await connector.readChannelAccess()).status, 'unpaired');
  const count = bridge.executions.length;
  transport.send(inboundCommand(iosKeys, desktopKeys, 1, 'old-token-request', 'canonical_task.list'));
  await tick();
  assert.equal(bridge.executions.length, count);
  await connector.close();
});

test('refreshes the pair-scoped provider credential through the Worker without changing the provider boundary', async () => {
  const state = await activeConnector();
  const { connector, worker, transport } = state;
  await connector.executeChannelAccessAction('pair.refresh', {});
  assert.equal(worker.refreshCalls, 1);
  assert.equal((await connector.readChannelAccess()).status, 'active');
  assert.equal(transport.connectCalls, 1);
  await connector.close();
});
