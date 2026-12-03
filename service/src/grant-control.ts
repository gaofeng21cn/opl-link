import { WebSocket, type RawData } from 'ws';
import type { Gateway } from '../vendor/dsh-remote/apps/server/src/gateway.js';
import { createControlFrame, decodeControlFrame, MAX_CONTROL_FRAME_BYTES } from '../vendor/dsh-remote/packages/protocol/src/index.js';
import { peerHeartbeatExpired } from './role-heartbeat.js';

/**
 * Compose the pinned Gateway's public peer registry with its public WebSocket
 * message boundary. The original listener retains protocol, lifecycle, timing
 * and transport ownership; only new client-to-host connections add OPL grants.
 */
export function requireHostGrant(gateway: Gateway, allowed: (clientId: string, hostId: string) => boolean): void {
  const register = gateway.peers.set.bind(gateway.peers);
  gateway.peers.set = (deviceId, peer) => {
    const listeners = peer.ws.listeners('message');
    // The pinned upstream installs one message listener before registering a
    // peer. Refuse drift instead of exposing an ungated connection path.
    if (listeners.length !== 1) throw new Error('Unsupported Gateway message boundary.');
    const upstream = listeners[0]! as (this: WebSocket, raw: RawData, binary: boolean) => Promise<unknown> | void;
    peer.ws.removeListener('message', upstream);
    peer.ws.on('message', function (raw: RawData, binary: boolean) {
      // A replaced peer cannot disconnect the new peer by sending a late frame.
      if (gateway.peers.get(deviceId) !== peer || peer.ws.readyState !== WebSocket.OPEN) return;
      const reject = (code: 'MEMBERSHIP_REQUIRED' | 'CONNECTION_FAILED'): void => {
        if (gateway.peers.get(deviceId) !== peer) return;
        if (peer.ws.readyState === WebSocket.OPEN) {
          try { peer.ws.send(JSON.stringify(createControlFrame('error', { code, message: code, retryable: false }))); } catch { /* still disconnect the denied peer */ }
        }
        gateway.disconnect(deviceId, code);
      };
      try {
        const frameBytes = Array.isArray(raw) ? raw.reduce((total, chunk) => total + chunk.byteLength, 0) : raw.byteLength;
        if (!binary && frameBytes <= MAX_CONTROL_FRAME_BYTES) {
          let frame;
          try { frame = decodeControlFrame(raw.toString()); } catch { /* upstream owns malformed messages */ }
          if (frame?.type === 'connect.request' && peer.role === 'client') {
            const hostId = (frame.payload as { hostDeviceId: string }).hostDeviceId;
            // Unknown/offline hosts retain the upstream HOST_OFFLINE response.
            const host = gateway.peers.get(hostId);
            if (host?.role === 'host' && peerHeartbeatExpired(host, Date.now())) gateway.disconnect(hostId, 'CONNECTION_FAILED');
            if (gateway.peers.has(hostId) && !allowed(deviceId, hostId)) {
              reject('MEMBERSHIP_REQUIRED');
              return;
            }
          }
        }
        const result = upstream.call(this, raw, binary);
        if (result && typeof result.then === 'function') void Promise.resolve(result).catch(() => reject('CONNECTION_FAILED'));
      } catch {
        reject('CONNECTION_FAILED');
      }
    });
    return register(deviceId, peer);
  };
}
