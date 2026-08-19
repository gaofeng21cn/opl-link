import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import {
  IMPLEMENTATION_CONTENT_LOCK,
  ProtectedCredentialStore,
  RemoteCompanionConnector,
  createActiveCredential,
  createRemoteCompanionConnector,
  deriveDirectionalKey,
  deriveSharedSecret,
  encryptEnvelope,
  generateX25519KeyMaterial,
} from '../dist/index.js';

const ACTION_REF = 'remote_companion_access#';
const NOW = new Date('2026-08-19T00:00:00.000Z');
const EXPIRY = '2026-08-19T00:30:00.000Z';
const PROTOCOL = 'opl_remote_transport.v1';

class MemoryBlob {
  value: Uint8Array | null = null;

  async read(_key: string): Promise<Uint8Array | null> {
    return this.value ? new Uint8Array(this.value) : null;
  }

  async write(_key: string, value: Uint8Array): Promise<void> {
    this.value = new Uint8Array(value);
  }

  async delete(_key: string): Promise<void> {
    this.value = null;
  }
}

class FakeTransport {
  readonly provider = 'ably' as const;
  connectCalls = 0;
  disconnectCalls = 0;
  published: string[] = [];
  publishError: unknown = null;
  credentials: any[] = [];
  inbound: ((message: { name: string; body: string }) => void | Promise<void>) | null = null;

  async connect(credential: any): Promise<void> {
    this.connectCalls += 1;
    this.credentials.push(credential);
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
  }

  async publish(body: string): Promise<void> {
    if (this.publishError) throw this.publishError;
    this.published.push(body);
  }

  subscribe(listener: (message: { name: string; body: string }) => void | Promise<void>): () => void {
    this.inbound = listener;
    return () => { this.inbound = null; };
  }

  send(body: string, name = 'opl-remote-transport.v1', extras?: any): void {
    void this.inbound?.({ name, body, extras });
  }
}

class FakeBridge {
  executions: Array<{ action: string; input: any }> = [];
  refreshCalls = 0;
  sendCalls = 0;
  sendError: unknown = null;
  observer: any = null;
  listDelayMs = 0;
  maxConcurrent = 0;
  private concurrent = 0;

  private record(action: string, input: any): void {
    this.executions.push({ action, input });
  }

  async listDirectory(input: any): Promise<any> {
    this.record('canonical_task.list', input);
    this.concurrent += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.concurrent);
    if (this.listDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.listDelayMs));
    this.concurrent -= 1;
    return { listed: true };
  }

  async readHistory(input: any): Promise<any> {
    this.record('canonical_task.read', input);
    return { read: true };
  }

  async startConversation(input: any): Promise<any> {
    this.record('canonical_task.start', input);
    return { started: true };
  }

  async openConversation(input: any): Promise<any> {
    this.record('canonical_task.open', input);
    return { opened: true };
  }

  async sendMessage(input: any): Promise<any> {
    this.sendCalls += 1;
    this.record('canonical_task.send_text', input);
    if (this.sendError) throw this.sendError;
    return { sent: true };
  }

  subscribeEvents(observer: any): { dispose(): void } {
    this.observer = observer;
    return { dispose: () => { this.observer = null; } };
  }

  async stopTurn(input: any): Promise<any> {
    this.record('canonical_turn.stop', input);
    return { stopped: true };
  }

  async respondApproval(input: any): Promise<any> {
    this.record('canonical_approval.respond', input);
    return { responded: true };
  }

  async refresh(_input: any = {}): Promise<any> {
    this.refreshCalls += 1;
    return { refreshed: true };
  }
}

class FakeWorker {
  createCalls: any[] = [];
  createKeys: string[] = [];
  confirmKeys: string[] = [];
  confirmCalls: any[] = [];
  readCalls: any[] = [];
  refreshCalls = 0;
  renameCalls: any[] = [];
  revokeCalls = 0;
  detachCalls = 0;
  readRevocationCalls = 0;
  detachError: unknown = null;
  revokeErrorOnce: unknown = null;
  detachErrorOnce: unknown = null;
  revokeKeys: string[] = [];
  detachKeys: string[] = [];
  offlineTerminalAt: string | null = null;
  createErrorOnce: unknown = null;
  confirmErrorOnce: unknown = null;
  pairingReadResponse: any = {
    protocol_version: PROTOCOL,
    pairing_id: 'pair-1',
    state: 'awaiting_desktop_confirmation',
    authentication_string: '123 456',
    expires_at: '2099-01-01T00:00:00.000Z',
    device_activation: null,
  };
  confirmResponse: any = {
    protocol_version: PROTOCOL,
    pairing_id: 'pair-1',
    state: 'active',
  };
  revocationReadResponse: any = {
    protocol_version: PROTOCOL,
    pairing_id: 'pair-1',
    state: 'revoked',
    device_authorization_revoked: true,
    token_renewal_denied: true,
    desktop_connector_detached: true,
    pair_admission_released: true,
    detachment_basis: 'desktop_ack',
  };

  async createPairing(input: any, idempotencyKey?: string): Promise<any> {
    this.createCalls.push(input);
    if (idempotencyKey) this.createKeys.push(idempotencyKey);
    if (this.createErrorOnce) {
      const error = this.createErrorOnce;
      this.createErrorOnce = null;
      throw error;
    }
    return {
      protocol_version: PROTOCOL,
      pairing_id: 'pair-1',
      desktop_pair_token: 'desktop-token',
      claim_secret: 'claim-secret',
      manual_code: 'ABCD2345EFGH',
      expires_at: '2099-01-01T00:00:00.000Z',
      service_url: IMPLEMENTATION_CONTENT_LOCK.service_origin,
    };
  }

  async readPairing(pairingId: string, bearer: string): Promise<any> {
    this.readCalls.push({ pairingId, bearer });
    return this.pairingReadResponse;
  }

  async confirmPairing(pairingId: string, bearer: string, authenticationString: string, idempotencyKey?: string): Promise<any> {
    this.confirmCalls.push({ pairingId, bearer, authenticationString });
    if (idempotencyKey) this.confirmKeys.push(idempotencyKey);
    if (this.confirmErrorOnce) {
      const error = this.confirmErrorOnce;
      this.confirmErrorOnce = null;
      throw error;
    }
    return this.confirmResponse;
  }

  async refreshCredentials(): Promise<any> {
    this.refreshCalls += 1;
    return {
      protocol_version: PROTOCOL,
      transport_provider: 'ably',
      transport_credential: JSON.stringify({
        transport_client_id: 'ably-client',
        publish_channel: 'desktop-channel',
        subscribe_channel: 'ios-channel',
        capability_token: 'capability-token',
      }),
      key_epoch: 1,
      credential_expires_at: EXPIRY,
      push_recipient_id: null,
    };
  }

  async renameDevice(pairingId: string, bearer: string, deviceId: string, displayName: string): Promise<any> {
    this.renameCalls.push({ pairingId, bearer, deviceId, displayName });
    return {
      protocol_version: PROTOCOL,
      pairing_id: pairingId,
      device_id: deviceId,
      display_name: displayName,
    };
  }

  async revokePairing(_pairingId: string, _bearer: string, idempotencyKey?: string): Promise<any> {
    this.revokeCalls += 1;
    if (idempotencyKey) this.revokeKeys.push(idempotencyKey);
    if (this.revokeErrorOnce) {
      const error = this.revokeErrorOnce;
      this.revokeErrorOnce = null;
      throw error;
    }
    return {
      protocol_version: PROTOCOL,
      pairing_id: 'pair-1',
      state: 'revoking',
      revocation_receipt_id: 'receipt-1',
      revocation_receipt_token: 'receipt-token',
      ...(this.offlineTerminalAt ? { offline_terminal_at: this.offlineTerminalAt } : {}),
    };
  }

  async readRevocation(): Promise<any> {
    this.readRevocationCalls += 1;
    return this.revocationReadResponse;
  }

  async detachDesktopConnector(_receiptId: string, _bearer: string, idempotencyKey?: string): Promise<any> {
    this.detachCalls += 1;
    if (idempotencyKey) this.detachKeys.push(idempotencyKey);
    if (this.detachErrorOnce) {
      const error = this.detachErrorOnce;
      this.detachErrorOnce = null;
      throw error;
    }
    if (this.detachError) throw this.detachError;
    return this.revocationReadResponse;
  }
}

function activationContext(desktopDeviceId = 'desktop-1'): any {
  return { ...IMPLEMENTATION_CONTENT_LOCK, desktop_device_id: desktopDeviceId };
}

function startInput(blob: MemoryBlob, bridge: FakeBridge, desktopDeviceId = 'desktop-1'): any {
  return {
    callback_api_version: '1.0.0',
    activation_context: activationContext(desktopDeviceId),
    callback: bridge,
    protected_blob: blob,
  };
}

async function startConnector(input: {
  blob?: MemoryBlob;
  worker?: FakeWorker;
  transport?: FakeTransport;
  bridge?: FakeBridge;
  desktopDeviceId?: string;
} = {}): Promise<any> {
  const blob = input.blob ?? new MemoryBlob();
  const worker = input.worker ?? new FakeWorker();
  const transport = input.transport ?? new FakeTransport();
  const bridge = input.bridge ?? new FakeBridge();
  const connector = new RemoteCompanionConnector({
    workerClient: worker as any,
    transport: transport as any,
    now: () => NOW,
    randomId: () => 'client-request-id',
  });
  const disposable = await connector.start(startInput(blob, bridge, input.desktopDeviceId));
  return { connector, disposable, blob, worker, transport, bridge };
}

async function activeConnector(input: {
  blob?: MemoryBlob;
  worker?: FakeWorker;
  transport?: FakeTransport;
  bridge?: FakeBridge;
} = {}): Promise<any> {
  const blob = input.blob ?? new MemoryBlob();
  const worker = input.worker ?? new FakeWorker();
  const transport = input.transport ?? new FakeTransport();
  const bridge = input.bridge ?? new FakeBridge();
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
      opaque_payload: JSON.stringify({
        transport_client_id: 'ably-client',
        publish_channel: 'desktop-channel',
        subscribe_channel: 'ios-channel',
        capability_token: 'capability-token',
      }),
      key_epoch: 1,
      expires_at: EXPIRY,
      push_recipient_id: null,
    },
    now: NOW,
  });
  await new ProtectedCredentialStore(blob, IMPLEMENTATION_CONTENT_LOCK).setActive(active);
  const started = await startConnector({ blob, worker, transport, bridge });
  return { ...started, desktopKeys, iosKeys };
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
      ...(threadId === null ? {} : { canonical_thread_id: threadId }),
      payload,
    } as any,
  }));
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

test('exposes only the zero-argument Framework factory shape', async () => {
  const factory = createRemoteCompanionConnector();
  assert.deepEqual(Object.keys(factory).sort(), ['remote_companion_access', 'start']);
  assert.equal('channel_access' in factory, false);
  assert.equal(factory.remote_companion_access.data_ref, 'remote_companion_access#state');
  const initial = await factory.remote_companion_access.read({});
  assert.equal(initial.status, 'unavailable');
  assert.deepEqual(initial.action_refs, []);
  const blob = new MemoryBlob();
  const bridge = new FakeBridge();
  const disposable = await factory.start(startInput(blob, bridge));
  assert.equal((await factory.remote_companion_access.read({})).status, 'unpaired');
  await disposable.dispose();
});

test('does not connect Ably while the connector is unpaired', async () => {
  const state = await startConnector();
  try {
    assert.equal((await state.connector.remote_companion_access.read({})).status, 'unpaired');
    assert.equal(state.transport.connectCalls, 0);
  } finally {
    await state.connector.close();
  }
});

test('rejects a mismatched activation lock before any Worker or transport use', async () => {
  const blob = new MemoryBlob();
  const bridge = new FakeBridge();
  const worker = new FakeWorker();
  const transport = new FakeTransport();
  const connector = new RemoteCompanionConnector({ workerClient: worker as any, transport: transport as any });
  await assert.rejects(
    () => connector.start({
      ...startInput(blob, bridge),
      activation_context: {
        ...activationContext(),
        config_summary: { ...IMPLEMENTATION_CONTENT_LOCK.config_summary, warning_threshold: 14 },
      },
    }),
    /config digest does not match/,
  );
  assert.equal(worker.createCalls.length, 0);
  assert.equal(transport.connectCalls, 0);
});

test('uses the Framework desktop identity and rejects extra pair.start fields', async () => {
  const state = await startConnector();
  const { connector, worker } = state;
  const access = connector.remote_companion_access;
  await assert.rejects(
    () => access.execute({
      action_ref: `${ACTION_REF}pair.start`,
      input: { invitation_code: 'invite', display_name: 'Desktop', unexpected: true },
    }),
    /extra: unexpected/,
  );
  assert.equal(worker.createCalls.length, 0);
  const result = await access.execute({
    action_ref: `${ACTION_REF}pair.start`,
    input: { invitation_code: 'invite', display_name: 'Desktop' },
  });
  assert.equal(result.projection.status, 'qr_ready');
  assert.equal(worker.createCalls[0].desktopDeviceId, 'desktop-1');
  await connector.close();
});

test('persists the Worker-confirmed rename after a PATCH response', async () => {
  const state = await activeConnector();
  const { connector, worker, blob } = state;
  const result = await connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}device.rename`,
    input: { device_id: 'desktop-1', display_name: 'Renamed desktop' },
  });
  assert.equal(result.projection.display_name, 'Renamed desktop');
  assert.deepEqual(worker.renameCalls[0], {
    pairingId: 'pair-1',
    bearer: 'desktop-token',
    deviceId: 'desktop-1',
    displayName: 'Renamed desktop',
  });
  const saved = JSON.parse(Buffer.from(blob.value!).toString('utf8'));
  assert.equal(saved.active.display_name, 'Renamed desktop');
  await connector.close();
});

test('terminal revoke uses detach ACK and clears the old credential', async () => {
  const state = await activeConnector();
  const { connector, worker, transport, blob, bridge } = state;
  const result = await connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.revoke`,
    input: { pairing_id: 'pair-1' },
  });
  assert.equal(result.projection.status, 'unpaired');
  assert.equal(worker.revokeCalls, 1);
  assert.equal(worker.detachCalls, 1);
  assert.equal(worker.readRevocationCalls, 1);
  assert.equal(blob.value, null);
  const count = bridge.executions.length;
  transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 1, 'old-request', 'canonical_task.list'));
  await flush();
  assert.equal(bridge.executions.length, count);
  await connector.close();
});

test('restart resumes a pending revocation with the persisted revoked credential', async () => {
  const firstWorker = new FakeWorker();
  firstWorker.detachError = new Error('network_error');
  firstWorker.revocationReadResponse = {
    ...firstWorker.revocationReadResponse,
    state: 'revoking',
    desktop_connector_detached: false,
    pair_admission_released: false,
    detachment_basis: null,
  };
  const first = await activeConnector({ worker: firstWorker });
  const firstResult = await first.connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.revoke`,
    input: { pairing_id: 'pair-1' },
  });
  assert.equal(firstResult.projection.status, 'revoking');
  assert.ok(first.blob.value);
  const pending = JSON.parse(Buffer.from(first.blob.value!).toString('utf8')).pending_revocation;
  assert.equal(pending.receipt_id, 'receipt-1');
  assert.equal(pending.desktop_credential, 'desktop-token');
  const detachKey = JSON.parse(Buffer.from(first.blob.value!).toString('utf8')).pending_operations
    .find((operation: any) => operation.operation === 'pair.detach').idempotency_key;
  await first.connector.close();

  const secondWorker = new FakeWorker();
  const second = await startConnector({ blob: first.blob, worker: secondWorker });
  assert.equal((await second.connector.remote_companion_access.read({})).status, 'unpaired');
  assert.equal(secondWorker.detachCalls, 1);
  assert.equal(secondWorker.readRevocationCalls, 1);
  assert.equal(secondWorker.detachKeys[0], detachKey);
  assert.equal(first.blob.value, null);
  await second.connector.close();
});

test('handles an empty provider revocation control message by blocking locally until authorization expiry', async () => {
  const state = await activeConnector();
  state.transport.send('', 'pair.revocation_requested');
  await flush();
  assert.equal(state.worker.revokeCalls, 0);
  assert.equal(state.worker.detachCalls, 0);
  assert.equal((await state.connector.remote_companion_access.read({})).status, 'revoking');
  const saved = JSON.parse(Buffer.from(state.blob.value!).toString('utf8'));
  assert.equal(saved.pending_revocation.receipt_id, null);
  assert.equal(saved.pending_revocation.receipt_token, null);
  await state.connector.close();
});

test('uses only non-secret receipt metadata for a provider revocation detach ACK', async () => {
  const state = await activeConnector();
  state.transport.send('', 'pair.revocation_requested', { revocation_receipt_id: 'receipt-1' });
  await flush();
  assert.equal(state.worker.revokeCalls, 0);
  assert.equal(state.worker.detachCalls, 1);
  assert.equal((await state.connector.remote_companion_access.read({})).status, 'unpaired');
  assert.equal(state.blob.value, null);
  await state.connector.close();
});

test('rejects revocation control metadata carrying conversation or secret fields', async () => {
  const state = await activeConnector();
  state.transport.send('', 'pair.revocation_requested', { revocation_receipt_id: 'receipt-1', body: 'conversation' });
  await flush();
  assert.equal(state.worker.revokeCalls, 0);
  assert.equal(state.worker.detachCalls, 0);
  const projection = await state.connector.remote_companion_access.read({});
  assert.equal(projection.status, 'attention');
  await state.connector.close();
});

test('uses the locked 30-second skew for authorization and revocation deadlines', async () => {
  const activeWorker = new FakeWorker();
  activeWorker.detachError = new Error('network_error');
  activeWorker.revocationReadResponse = {
    ...activeWorker.revocationReadResponse,
    state: 'revoking',
    desktop_connector_detached: false,
    pair_admission_released: false,
    detachment_basis: null,
  };
  const activeState = await activeConnector({ worker: activeWorker });
  const activeResult = await activeState.connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.revoke`,
    input: { pairing_id: 'pair-1' },
  });
  assert.equal(activeResult.projection.status, 'revoking');
  const activeSaved = JSON.parse(Buffer.from(activeState.blob.value!).toString('utf8'));
  assert.equal(activeSaved.pending_revocation.terminal_deadline, '2026-08-19T00:30:30.000Z');
  await activeState.connector.close();

  const pendingWorker = new FakeWorker();
  pendingWorker.detachError = new Error('network_error');
  pendingWorker.revocationReadResponse = {
    ...pendingWorker.revocationReadResponse,
    state: 'revoking',
    desktop_connector_detached: false,
    pair_admission_released: false,
    detachment_basis: null,
  };
  const pendingState = await startConnector({ worker: pendingWorker });
  await pendingState.connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.start`,
    input: { invitation_code: 'invite', display_name: 'Desktop' },
  });
  const cancelResult = await pendingState.connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.cancel`,
    input: { pairing_id: 'pair-1' },
  });
  assert.equal(cancelResult.projection.status, 'revoking');
  const pendingSaved = JSON.parse(Buffer.from(pendingState.blob.value!).toString('utf8'));
  assert.equal(pendingSaved.pending_revocation.terminal_deadline, '2099-01-01T00:00:30.000Z');
  await pendingState.connector.close();
});

test('fails closed when the activation lock omits clock_skew_seconds', async () => {
  const blob = new MemoryBlob();
  const bridge = new FakeBridge();
  const worker = new FakeWorker();
  const transport = new FakeTransport();
  const connector = new RemoteCompanionConnector({ workerClient: worker as any, transport: transport as any });
  const configSummary = { ...IMPLEMENTATION_CONTENT_LOCK.config_summary };
  delete configSummary.clock_skew_seconds;

  await assert.rejects(
    () => connector.start({
      ...startInput(blob, bridge),
      activation_context: {
        ...activationContext(),
        config_summary: configSummary,
      },
    }),
    /config digest|config_summary|clock_skew_seconds/,
  );
  assert.equal(worker.createCalls.length, 0);
  assert.equal(transport.connectCalls, 0);
});

test('deduplicates a colon-containing request id across restart', async () => {
  const first = await activeConnector();
  const requestId = 'request:with:colon';
  first.transport.send(inboundCommand(first.iosKeys, first.desktopKeys, 1, requestId, 'canonical_task.list'));
  await flush();
  assert.equal(first.bridge.executions.length, 1);
  const saved = JSON.parse(Buffer.from(first.blob.value!).toString('utf8'));
  assert.equal(saved.request_receipts[0].request_id, requestId);
  await first.connector.close();

  const secondBridge = new FakeBridge();
  const secondTransport = new FakeTransport();
  const second = await activeConnector({ blob: first.blob, bridge: secondBridge, transport: secondTransport });
  second.transport.send(inboundCommand(second.iosKeys, second.desktopKeys, 2, requestId, 'canonical_task.list'));
  await flush();
  assert.equal(secondBridge.executions.length, 0);
  assert.equal(secondTransport.published.length, 1);
  await second.connector.close();
});

test('does not resend a command after an unknown send result', async () => {
  const bridge = new FakeBridge();
  bridge.sendError = Object.assign(new Error('unknown send result'), { errorCode: 'unknown_send_result' });
  const state = await activeConnector({ bridge });
  try {
    const requestId = 'send:once';
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 1, requestId, 'canonical_task.send_text', { text: 'hello' }, 'thread-1'));
    await flush();
    assert.equal(bridge.sendCalls, 1);
    assert.equal(bridge.refreshCalls, 1);
    bridge.sendError = null;
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 2, requestId, 'canonical_task.send_text', { text: 'hello' }, 'thread-1'));
    await flush();
    assert.equal(bridge.sendCalls, 1);
    assert.equal(bridge.refreshCalls, 1);
  } finally {
    await state.connector.close();
  }
});

test('refreshes the pair-scoped provider credential through the Worker', async () => {
  const state = await activeConnector();
  await state.connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.refresh`,
    input: { pairing_id: 'pair-1' },
  });
  assert.equal(state.worker.refreshCalls, 1);
  assert.equal((await state.connector.remote_companion_access.read({})).status, 'active');
  assert.equal(state.transport.connectCalls, 1);
  await state.connector.close();
});

test('rejects tampered inbound envelopes before canonical dispatch', async () => {
  const state = await activeConnector();
  const before = state.bridge.executions.length;
  const tampered = inboundCommand(state.iosKeys, state.desktopKeys, 1, 'tampered', 'canonical_task.list').replace(/.$/u, 'A');
  state.transport.send(tampered);
  await flush();
  assert.equal(state.bridge.executions.length, before);
  await state.connector.close();
});

test('serializes inbound commands and outbound sequence persistence', async () => {
  const bridge = new FakeBridge();
  bridge.listDelayMs = 30;
  const state = await activeConnector({ bridge });
  try {
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 1, 'serial-1', 'canonical_task.list'));
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 2, 'serial-2', 'canonical_task.list'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(bridge.executions.length, 2);
    assert.equal(bridge.maxConcurrent, 1);
    assert.deepEqual(state.transport.published.map((body) => JSON.parse(body).sender_sequence), [1, 2]);
  } finally {
    await state.connector.close();
  }
});

test('drops an out-of-order duplicate without executing it twice', async () => {
  const state = await activeConnector();
  try {
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 2, 'gap-2', 'canonical_task.list'));
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 1, 'gap-1', 'canonical_task.list'));
    await flush();
    assert.equal(state.bridge.executions.length, 1);
    assert.equal(state.bridge.refreshCalls, 1);
  } finally {
    await state.connector.close();
  }
});

test('reuses a current-process pair.start idempotency key after a lost response without persisting secrets', async () => {
  const worker = new FakeWorker();
  worker.createErrorOnce = new Error('network_error');
  const state = await startConnector({ worker });
  try {
    await assert.rejects(() => state.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.start`,
      input: { invitation_code: 'invite', display_name: 'Desktop' },
    }));
    await state.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.start`,
      input: { invitation_code: 'invite', display_name: 'Desktop' },
    });
    assert.equal(worker.createKeys.length, 2);
    assert.equal(worker.createKeys[0], worker.createKeys[1]);
    const saved = JSON.parse(Buffer.from(state.blob.value!).toString('utf8'));
    assert.equal('pending_pairing' in saved, false);
    assert.equal('pending_operations' in saved, true);
    assert.deepEqual(saved.pending_operations, []);
    assert.equal('claim_secret' in saved, false);
    assert.equal('invitation_code' in saved, false);
  } finally {
    await state.connector.close();
  }
});

test('reuses a current-process pair.confirm idempotency key without persisting authentication digits', async () => {
  const worker = new FakeWorker();
  worker.confirmErrorOnce = new Error('network_error');
  worker.confirmResponse = {
    protocol_version: PROTOCOL,
    pairing_id: 'pair-1',
    state: 'awaiting_desktop_confirmation',
  };
  const state = await startConnector({ worker });
  try {
    await state.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.start`,
      input: { invitation_code: 'invite', display_name: 'Desktop' },
    });
    await assert.rejects(() => state.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.confirm`,
      input: { pairing_id: 'pair-1', authentication_digits: '123456' },
    }));
    await state.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.confirm`,
      input: { pairing_id: 'pair-1', authentication_digits: '123456' },
    });
    assert.equal(worker.confirmKeys.length, 2);
    assert.equal(worker.confirmKeys[0], worker.confirmKeys[1]);
    const saved = JSON.parse(Buffer.from(state.blob.value!).toString('utf8'));
    assert.deepEqual(saved.pending_operations, []);
    assert.equal('authentication_digits' in saved, false);
  } finally {
    await state.connector.close();
  }
});

test('persists only revoke and detach idempotency operations across restart', async () => {
  const firstWorker = new FakeWorker();
  firstWorker.revokeErrorOnce = new Error('network_error');
  const first = await activeConnector({ worker: firstWorker });
  await assert.rejects(() => first.connector.remote_companion_access.execute({
    action_ref: `${ACTION_REF}pair.revoke`,
    input: { pairing_id: 'pair-1' },
  }));
  const saved = JSON.parse(Buffer.from(first.blob.value!).toString('utf8'));
  assert.equal(saved.pending_operations.length, 1);
  assert.equal(saved.pending_operations[0].operation, 'pair.revoke');
  const firstKey = saved.pending_operations[0].idempotency_key;
  await first.connector.close();

  const secondWorker = new FakeWorker();
  const second = await activeConnector({ blob: first.blob, worker: secondWorker });
  try {
    await second.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.revoke`,
      input: { pairing_id: 'pair-1' },
    });
    assert.equal(secondWorker.revokeKeys[0], firstKey);
  } finally {
    await second.connector.close();
  }
});

test('refreshes canonical state when a stream delta publish fails', async () => {
  const state = await activeConnector();
  state.transport.publishError = new Error('publish_failed');
  try {
    state.bridge.observer.onEvent({
      event_type: 'turn.delta',
      request_id: 'stream-1',
      canonical_revision: '1',
      payload: { thread_id: 'thread-1', turn_id: 'turn-1', delta: 'hello' },
    });
    await new Promise((resolve) => setTimeout(resolve, 140));
    assert.equal(state.bridge.refreshCalls, 1);
    const projection = await state.connector.remote_companion_access.read({});
    assert.equal(projection.status, 'attention');
    assert.equal(projection.stale, true);
  } finally {
    await state.connector.close();
  }
});

test('does not re-execute a command after its response publish fails', async () => {
  const state = await activeConnector();
  try {
    state.transport.publishError = new Error('publish_failed');
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 1, 'publish-once', 'canonical_task.list'));
    await flush();
    assert.equal(state.bridge.executions.length, 1);
    state.transport.publishError = null;
    state.transport.send(inboundCommand(state.iosKeys, state.desktopKeys, 2, 'publish-once', 'canonical_task.list'));
    await flush();
    assert.equal(state.bridge.executions.length, 1);
    assert.equal(state.transport.published.length, 1);
  } finally {
    await state.connector.close();
  }
});

test('converges locally when the revocation receipt is already past its offline deadline', async () => {
  const worker = new FakeWorker();
  worker.offlineTerminalAt = '2000-01-01T00:00:00.000Z';
  const state = await activeConnector({ worker });
  try {
    const result = await state.connector.remote_companion_access.execute({
      action_ref: `${ACTION_REF}pair.revoke`,
      input: { pairing_id: 'pair-1' },
    });
    assert.equal(result.projection.status, 'unpaired');
    assert.equal(worker.detachCalls, 0);
    assert.equal(state.blob.value, null);
  } finally {
    await state.connector.close();
  }
});
