import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLIENT_OWNER_QUIET_MS,
  disconnectExpiredPeers,
  peerHeartbeatExpired,
} from '../src/role-heartbeat.js';

test('Host heartbeat remains strict while authenticated Clients receive bounded mobile quiet time', () => {
  const host = { id: 'host', role: 'host' as const, lastPong: 10_000 };
  const client = { id: 'client', role: 'client' as const, lastPong: 10_000 };
  assert.equal(peerHeartbeatExpired(host, 85_000), false);
  assert.equal(peerHeartbeatExpired(host, 85_001), true);
  assert.equal(peerHeartbeatExpired(client, 85_001), false);
  assert.equal(peerHeartbeatExpired(client, client.lastPong + CLIENT_OWNER_QUIET_MS), false);
  assert.equal(peerHeartbeatExpired(client, client.lastPong + CLIENT_OWNER_QUIET_MS + 1), true);
});

test('role-aware sweep disconnects a quiet Host without evicting a temporarily quiet Client', () => {
  const host = { id: 'host', role: 'host' as const, lastPong: 10_000 };
  const client = { id: 'client', role: 'client' as const, lastPong: 10_000 };
  const peers = new Map<string, typeof host | typeof client>([[host.id, host], [client.id, client]]);
  const disconnected: string[] = [];
  const gateway = {
    peers,
    disconnect(id: string) { disconnected.push(id); peers.delete(id); },
  };
  disconnectExpiredPeers(gateway, 100_001);
  assert.deepEqual(disconnected, ['host']);
  assert.equal(peers.has('client'), true);
  disconnectExpiredPeers(gateway, 310_001);
  assert.deepEqual(disconnected, ['host', 'client']);
});
