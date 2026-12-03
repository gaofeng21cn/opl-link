const HOST_HEARTBEAT_DISCONNECT_MS = 75_000;
export const CLIENT_OWNER_QUIET_MS = 300_000;

type HeartbeatPeer = { id: string; role: 'host' | 'client'; lastPong: number };

export function peerHeartbeatExpired(peer: HeartbeatPeer, now: number): boolean {
  const timeout = peer.role === 'host' ? HOST_HEARTBEAT_DISCONNECT_MS : CLIENT_OWNER_QUIET_MS;
  return now - peer.lastPong > timeout;
}

/** Restore strict Host expiry when Gateway is configured with the longer Client timeout. */
export function disconnectExpiredPeers(gateway: {
  peers: ReadonlyMap<string, HeartbeatPeer>;
  disconnect(id: string, code: string): void;
}, now: number): void {
  for (const peer of gateway.peers.values()) {
    if (peerHeartbeatExpired(peer, now)) gateway.disconnect(peer.id, 'CONNECTION_FAILED');
  }
}
