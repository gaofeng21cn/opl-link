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

export interface AblyApiKey {
  keyName: string;
  secret: string;
  value: string;
}

export function parseAblyApiKey(value: unknown): AblyApiKey {
  if (
    typeof value !== 'string' ||
    value !== value.trim() ||
    value.length < 16 ||
    value.length > 1024 ||
    !/^[A-Za-z0-9._-]+:[A-Za-z0-9+/=_-]{8,512}$/.test(value)
  ) {
    throw new Error('ably_not_configured');
  }
  const separator = value.indexOf(':');
  return { keyName: value.slice(0, separator), secret: value.slice(separator + 1), value };
}

export function channels(pairingId: string, role: 'desktop' | 'ios', epoch: number): { publish: string; subscribe: string } {
  const desktopToIos = `opl-link:${pairingId}:desktop_to_ios:${epoch}`;
  const iosToDesktop = `opl-link:${pairingId}:ios_to_desktop:${epoch}`;
  return role === 'desktop'
    ? { publish: desktopToIos, subscribe: iosToDesktop }
    : { publish: iosToDesktop, subscribe: desktopToIos };
}

export async function issueScopedJwt(env: Env, pair: PairRow, role: 'desktop' | 'ios', deviceId: string, now: Date, ttlSeconds: number): Promise<ScopedJwt> {
  const apiKey = parseAblyApiKey(env.ABLY_API_KEY);
  const issuedAt = Math.floor(now.getTime() / 1000);
  const expiresAtUnix = issuedAt + Math.min(Math.max(ttlSeconds, 1), 60 * 60);
  const channel = channels(pair.id, role, pair.channel_epoch);
  const clientId = `opl-link:${pair.id}:${deviceId}`;
  const capability: Record<string, string[]> = {
    [channel.publish]: ['publish'],
    [channel.subscribe]: ['subscribe', 'push-subscribe'],
  };
  const header = { typ: 'JWT', alg: 'HS256', kid: apiKey.keyName };
  const payload = {
    iat: issuedAt,
    exp: expiresAtUnix,
    'x-ably-clientId': clientId,
    'x-ably-capability': JSON.stringify(capability),
  };
  const encodedHeader = base64UrlEncode(utf8(JSON.stringify(header)));
  const encodedPayload = base64UrlEncode(utf8(JSON.stringify(payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = base64UrlEncode(await hmacSha256(apiKey.secret, signingInput));
  return {
    token: `${signingInput}.${signature}`,
    expiresAt: new Date(expiresAtUnix * 1000).toISOString(),
    clientId,
    publishChannel: channel.publish,
    subscribeChannel: channel.subscribe,
    channelEpoch: pair.channel_epoch,
  };
}

export async function probeAbly(env: Env, probeId: string): Promise<boolean> {
  let apiKey: AblyApiKey;
  try {
    apiKey = parseAblyApiKey(env.ABLY_API_KEY);
  } catch {
    return false;
  }
  const channel = `opl-link:validation:probe:${probeId}`;
  try {
    const response = await fetch(`https://rest.ably.io/channels/${encodeURIComponent(channel)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${base64Encode(utf8(apiKey.value))}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([{ name: 'opl.link.probe' }]),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function publishRevocation(env: Env, pair: PairRow, revocationReceiptId: string): Promise<void> {
  let apiKey: AblyApiKey;
  try {
    apiKey = parseAblyApiKey(env.ABLY_API_KEY);
  } catch {
    return;
  }
  const auth = base64Encode(utf8(apiKey.value));
  // The desktop uses this non-secret identifier to call desktop-detach with
  // its already-held bearer. Never put the receipt token or conversation data
  // in a provider control message.
  const event = JSON.stringify([{
    name: 'pair.revocation_requested',
    extras: { revocation_receipt_id: revocationReceiptId },
  }]);
  await Promise.all([
    channels(pair.id, 'desktop', pair.channel_epoch).subscribe,
    channels(pair.id, 'ios', pair.channel_epoch).subscribe,
  ].map(async (channel) => {
    const endpoint = `https://rest.ably.io/channels/${encodeURIComponent(channel)}/messages`;
    try {
      await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        // The event has no data body; only the opaque receipt identifier is
        // carried as provider metadata.
        body: event,
      });
    } catch {
      // D1 remains the revocation authority; the next reconcile/readback retries through the client.
    }
  }));
}
