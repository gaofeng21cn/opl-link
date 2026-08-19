import { base64Encode, base64UrlEncode, hmacSha256, utf8 } from './crypto';
import type { Env, PairRow } from './types';

export interface ScopedJwt {
  token: string;
  expiresAt: string;
  clientId: string;
  publishChannel: string;
  subscribeChannel: string;
  channelEpoch: number;
}

export function channels(pairingId: string, role: 'desktop' | 'ios', epoch: number): { publish: string; subscribe: string } {
  const desktopToIos = `opl-link:${pairingId}:desktop_to_ios:${epoch}`;
  const iosToDesktop = `opl-link:${pairingId}:ios_to_desktop:${epoch}`;
  return role === 'desktop'
    ? { publish: desktopToIos, subscribe: iosToDesktop }
    : { publish: iosToDesktop, subscribe: desktopToIos };
}

export async function issueScopedJwt(env: Env, pair: PairRow, role: 'desktop' | 'ios', deviceId: string, now: Date, ttlSeconds: number): Promise<ScopedJwt> {
  const apiKey = env.ABLY_API_KEY?.trim() ?? '';
  const separator = apiKey.indexOf(':');
  if (separator <= 0 || separator === apiKey.length - 1) throw new Error('ably_not_configured');
  const keyName = apiKey.slice(0, separator);
  const secret = apiKey.slice(separator + 1);
  const issuedAt = Math.floor(now.getTime() / 1000);
  const expiresAtUnix = issuedAt + Math.min(Math.max(ttlSeconds, 1), 60 * 60);
  const channel = channels(pair.id, role, pair.channel_epoch);
  const clientId = `opl-link:${pair.id}:${deviceId}`;
  const capability: Record<string, string[]> = {
    [channel.publish]: ['publish'],
    [channel.subscribe]: ['subscribe', 'push-subscribe'],
  };
  const header = { typ: 'JWT', alg: 'HS256', kid: keyName };
  const payload = {
    iat: issuedAt,
    exp: expiresAtUnix,
    'x-ably-clientId': clientId,
    'x-ably-capability': JSON.stringify(capability),
  };
  const encodedHeader = base64UrlEncode(utf8(JSON.stringify(header)));
  const encodedPayload = base64UrlEncode(utf8(JSON.stringify(payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = base64UrlEncode(await hmacSha256(secret, signingInput));
  return {
    token: `${signingInput}.${signature}`,
    expiresAt: new Date(expiresAtUnix * 1000).toISOString(),
    clientId,
    publishChannel: channel.publish,
    subscribeChannel: channel.subscribe,
    channelEpoch: pair.channel_epoch,
  };
}

export async function publishRevocation(env: Env, pair: PairRow): Promise<void> {
  const apiKey = env.ABLY_API_KEY?.trim() ?? '';
  if (!apiKey) return;
  const auth = base64Encode(utf8(apiKey));
  const event = JSON.stringify([{ name: 'pair.revocation_requested' }]);
  await Promise.all([
    channels(pair.id, 'desktop', pair.channel_epoch).subscribe,
    channels(pair.id, 'ios', pair.channel_epoch).subscribe,
  ].map(async (channel) => {
    const endpoint = `https://rest.ably.io/channels/${encodeURIComponent(channel)}/messages`;
    try {
      await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        // The event has no conversation or credential body; the name is the only signal.
        body: event,
      });
    } catch {
      // D1 remains the revocation authority; the next reconcile/readback retries through the client.
    }
  }));
}
