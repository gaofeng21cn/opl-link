import { WebSocket, type RawData } from 'ws';
import type { Gateway } from '../vendor/dsh-remote/apps/server/src/gateway.js';
import { createControlFrame, decodeControlFrame, MAX_CONTROL_FRAME_BYTES, MAX_RELAY_FRAME_BYTES } from '../vendor/dsh-remote/packages/protocol/src/index.js';
import { peerHeartbeatExpired } from './role-heartbeat.js';

export interface TransportPolicy {
  relayDataEnabled: boolean;
  turnEnabled: boolean;
}

const DEFAULT_TRANSPORT_POLICY: TransportPolicy = { relayDataEnabled: true, turnEnabled: true };

/**
 * Compose the pinned Gateway's public peer registry with its public WebSocket
 * message boundary. The original listener retains protocol, lifecycle, timing
 * and transport ownership; only new client-to-host connections and metered
 * relay/TURN data-plane actions add OPL authorization gates.
 */
export function requireHostGrant(
  gateway: Gateway,
  allowed: (clientId: string, hostId: string) => boolean,
  policy?: (deviceId: string) => TransportPolicy,
): void {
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
      const rejectRelayNotEntitled = (connectionId?: string): void => {
        if (gateway.peers.get(deviceId) !== peer) return;
        if (peer.ws.readyState === WebSocket.OPEN) {
          try {
            peer.ws.send(JSON.stringify(createControlFrame('error', {
              code: 'RELAY_NOT_ENTITLED',
              message: 'Cloud relay forwarding is not enabled for this account.',
              retryable: false,
              ...(connectionId ? { connectionId } : {}),
            })));
          } catch { /* keep Host and peer control sockets intact on error delivery failure */ }
        }
      };
      try {
        const frameBytes = Array.isArray(raw) ? raw.reduce((total, chunk) => total + chunk.byteLength, 0) : raw.byteLength;
        const transportPolicy = policy ? policy(deviceId) : DEFAULT_TRANSPORT_POLICY;
        if (!binary && frameBytes <= MAX_RELAY_FRAME_BYTES) {
          let frame;
          try { frame = decodeControlFrame(raw.toString()); } catch { /* upstream owns malformed messages */ }
          if (frame) {
            const payloadRecord = frame.payload as Record<string, unknown> | undefined;
            const targetDeviceId = typeof payloadRecord?.targetDeviceId === 'string' ? payloadRecord.targetDeviceId : undefined;
            if (targetDeviceId !== undefined) {
              if (peer.role === 'client' && !allowed(deviceId, targetDeviceId)) {
                reject('MEMBERSHIP_REQUIRED');
                return;
              }
              if (peer.role === 'host' && !allowed(targetDeviceId, deviceId)) {
                // Revoke only the unauthorized client without tearing down the Host's other sessions.
                gateway.disconnect(targetDeviceId, 'AUTH_INVALID');
                return;
              }
            }
          }
          if (frame?.type === 'connect.request' && peer.role === 'client') {
            const payload = frame.payload as { hostDeviceId: string; preferredTransports: string[] };
            const hostId = payload.hostDeviceId;
            // Unknown/offline hosts retain the upstream HOST_OFFLINE response.
            const host = gateway.peers.get(hostId);
            if (host?.role === 'host' && peerHeartbeatExpired(host, Date.now())) gateway.disconnect(hostId, 'CONNECTION_FAILED');
            if (gateway.peers.has(hostId) && !allowed(deviceId, hostId)) {
              reject('MEMBERSHIP_REQUIRED');
              return;
            }
            if (!transportPolicy.relayDataEnabled && payload.preferredTransports.length > 0 && payload.preferredTransports.every(t => t === 'relay')) {
              rejectRelayNotEntitled();
              return;
            }
          } else if (frame?.type === 'transport.selected' && peer.role === 'client') {
            const payload = frame.payload as { connectionId: string; transport: string };
            if (
              (payload.transport === 'relay' && !transportPolicy.relayDataEnabled) ||
              (payload.transport === 'turn' && !transportPolicy.turnEnabled)
            ) {
              rejectRelayNotEntitled(payload.connectionId);
              return;
            }
          } else if (frame?.type === 'relay' && !transportPolicy.relayDataEnabled) {
            const payload = frame.payload as { connectionId: string };
            rejectRelayNotEntitled(payload.connectionId);
            return;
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
