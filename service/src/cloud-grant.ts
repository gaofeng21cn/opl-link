import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface CloudGrantConfig {
  issuer?: string;
  audience?: string;
  service?: string;
  allowedScopes?: readonly string[];
  publicKeyRaw?: string;
  publicKeyFile?: string;
  jwksUrl?: string;
  scopeOrigin?: string;
  allowGatewayFallback?: boolean;
  fetch?: typeof fetch;
  cacheTtlMs?: number;
  refreshCooldownMs?: number;
  allowInsecureLoopbackForTests?: boolean;
}

export interface VerifiedCloudGrant {
  actorId: string;
  email: string;
  role: 'owner' | 'admin' | 'user';
  scope: string;
  relayDataEnabled: boolean;
  turnEnabled: boolean;
}

interface JwkEntry {
  kty?: unknown;
  crv?: unknown;
  alg?: unknown;
  use?: unknown;
  kid?: unknown;
  x?: unknown;
}

const B64URL = /^[A-Za-z0-9_-]+$/;
const NUMERIC_ACTOR = /^[1-9][0-9]{0,19}$/;
const DEFAULT_SCOPES = ['device:enroll', 'console:login'] as const;
const MAX_TOKEN_LENGTH = 4096;
const MAX_JWKS_BYTES = 256 * 1024;
const MAX_GRANT_LIFETIME_SEC = 600;
const CLOCK_SKEW_SEC = 30;

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost';
}

function normalizeOrigin(raw: string | undefined, errCode: string, allowLoopback = false): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error(errCode);
  const parsed = new URL(trimmed);
  const localHttp = allowLoopback && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (
    (parsed.protocol !== 'https:' && !localHttp) ||
    parsed.username ||
    parsed.password ||
    parsed.origin !== trimmed
  ) {
    throw new Error(errCode);
  }
  return trimmed;
}

function normalizeJwksUrl(raw: string | undefined, allowLoopback = false): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return undefined;
  const parsed = new URL(trimmed);
  const localHttp = allowLoopback && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !localHttp) || parsed.username || parsed.password) {
    throw new Error('grant_jwks_url_invalid');
  }
  return trimmed;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function keyObjectFromJwk(entry: JwkEntry): { kid?: string; key: KeyObject } | null {
  if (
    entry.kty !== 'OKP' ||
    entry.crv !== 'Ed25519' ||
    (entry.alg !== undefined && entry.alg !== 'EdDSA') ||
    (entry.use !== undefined && entry.use !== 'sig') ||
    typeof entry.x !== 'string' ||
    !entry.x
  ) {
    return null;
  }
  try {
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: entry.x },
      format: 'jwk',
    });
    if (key.asymmetricKeyType !== 'ed25519') return null;
    const kid = typeof entry.kid === 'string' && entry.kid.trim() ? entry.kid.trim() : undefined;
    return { ...(kid ? { kid } : {}), key };
  } catch {
    return null;
  }
}

function parseStaticKeyMaterial(raw: string): { byKid: Map<string, KeyObject>; unkeyed: KeyObject[] } {
  const byKid = new Map<string, KeyObject>();
  const unkeyed: KeyObject[] = [];
  const trimmed = raw.trim();
  if (!trimmed) return { byKid, unkeyed };

  if (trimmed.includes('-----BEGIN PUBLIC KEY-----')) {
    const key = createPublicKey(trimmed);
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error('grant_public_key_not_ed25519');
    }
    unkeyed.push(key);
    return { byKid, unkeyed };
  }

  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as { keys?: unknown } & JwkEntry;
    const items = Array.isArray(parsed.keys) ? (parsed.keys as JwkEntry[]) : [parsed as JwkEntry];
    for (const item of items) {
      const converted = keyObjectFromJwk(item);
      if (!converted) throw new Error('grant_public_jwk_invalid');
      if (converted.kid) byKid.set(converted.kid, converted.key);
      else unkeyed.push(converted.key);
    }
    return { byKid, unkeyed };
  }

  for (const encoding of ['base64url', 'base64'] as const) {
    try {
      const decoded = Buffer.from(trimmed, encoding);
      if (decoded.length === 32) {
        const key = createPublicKey({
          key: { kty: 'OKP', crv: 'Ed25519', x: decoded.toString('base64url') },
          format: 'jwk',
        });
        unkeyed.push(key);
        return { byKid, unkeyed };
      }
    } catch {
      // Try next encoding.
    }
  }

  throw new Error('grant_public_key_invalid');
}

async function readBoundedJwksJson(response: Response): Promise<{ keys?: unknown } | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_JWKS_BYTES) return null;
      chunks.push(next.value);
    }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as { keys?: unknown })
      : null;
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export class CloudGrantVerifier {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly service: string;
  private readonly allowedScopes: Set<string>;
  private readonly jwksUrl?: string;
  private readonly request: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly refreshCooldownMs: number;
  private readonly staticByKid = new Map<string, KeyObject>();
  private readonly staticUnkeyed: KeyObject[] = [];
  private remoteByKid = new Map<string, KeyObject>();
  private lastFetchAt = 0;
  private lastAttemptAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(options: CloudGrantConfig) {
    const allowLoopback = options.allowInsecureLoopbackForTests ?? false;
    this.issuer = normalizeOrigin(options.issuer, 'grant_issuer_required', allowLoopback);
    this.audience = options.audience?.trim() || 'opl-link-relay';
    this.service = options.service?.trim() || 'link_relay';
    const scopes = (options.allowedScopes ?? DEFAULT_SCOPES).map(s => s.trim()).filter(Boolean);
    this.allowedScopes = new Set(scopes.length > 0 ? scopes : DEFAULT_SCOPES);
    this.jwksUrl = normalizeJwksUrl(options.jwksUrl, allowLoopback);
    this.request = options.fetch ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? 300_000;
    this.refreshCooldownMs = options.refreshCooldownMs ?? 15_000;

    const material =
      options.publicKeyRaw?.trim() ||
      (options.publicKeyFile ? readFileSync(options.publicKeyFile, 'utf8').trim() : '');
    if (material) {
      const parsed = parseStaticKeyMaterial(material);
      for (const [kid, key] of parsed.byKid) this.staticByKid.set(kid, key);
      this.staticUnkeyed.push(...parsed.unkeyed);
    }
    if (!this.staticByKid.size && !this.staticUnkeyed.length && !this.jwksUrl) {
      throw new Error('grant_verifier_key_or_jwks_required');
    }
  }

  private async ensureRemoteKeys(forceOnUnknownKid: boolean): Promise<void> {
    if (!this.jwksUrl) return;
    const now = Date.now();
    const expired = this.lastFetchAt === 0 || now - this.lastFetchAt >= this.cacheTtlMs;
    const canForce = forceOnUnknownKid && now - this.lastAttemptAt >= this.refreshCooldownMs;
    if (!expired && !canForce) return;
    if (this.inflight) return this.inflight;

    this.lastAttemptAt = now;
    this.inflight = (async () => {
      try {
        const res = await this.request(this.jwksUrl!, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
          redirect: 'error',
        });
        if (!res.ok) return;
        const body = await readBoundedJwksJson(res);
        if (!Array.isArray(body?.keys)) return;
        const next = new Map<string, KeyObject>();
        for (const item of body.keys) {
          if (!item || typeof item !== 'object') continue;
          const converted = keyObjectFromJwk(item as JwkEntry);
          if (converted?.kid) next.set(converted.kid, converted.key);
        }
        if (next.size > 0) {
          this.remoteByKid = next;
          this.lastFetchAt = Date.now();
        }
      } catch {
        // Keep stale keys if refresh fails transiently; unknown kids still fail closed.
      }
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async candidateKeys(kid: string | undefined, forceRefresh = false): Promise<KeyObject[]> {
    const candidates: KeyObject[] = [];
    if (kid) {
      const staticHit = this.staticByKid.get(kid);
      if (staticHit) candidates.push(staticHit);
      if (this.jwksUrl) {
        const cacheExpired = this.lastFetchAt === 0 || Date.now() - this.lastFetchAt >= this.cacheTtlMs;
        if (forceRefresh || cacheExpired || (!this.remoteByKid.get(kid) && !staticHit)) {
          await this.ensureRemoteKeys(forceRefresh || !this.remoteByKid.get(kid));
        }
      }
      const remoteHit = this.remoteByKid.get(kid);
      if (remoteHit) candidates.push(remoteHit);
    } else if (!this.staticUnkeyed.length && this.jwksUrl) {
      await this.ensureRemoteKeys(forceRefresh);
    }
    candidates.push(...this.staticUnkeyed);
    return candidates;
  }

  private matchesAnyKey(keys: KeyObject[], signingInput: Buffer, signature: Buffer): boolean {
    return keys.some(key => {
      try {
        return verify(null, signingInput, key, signature);
      } catch {
        return false;
      }
    });
  }

  async verify(token: string, nowSec = Math.floor(Date.now() / 1000)): Promise<VerifiedCloudGrant | null> {
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return null;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every(part => part.length > 0 && B64URL.test(part))) {
      return null;
    }

    const header = decodeBase64UrlJson(parts[0]!);
    if (
      !header ||
      header.alg !== 'EdDSA' ||
      (header.typ !== undefined && header.typ !== 'JWT') ||
      (header.kid !== undefined && (typeof header.kid !== 'string' || !header.kid || header.kid.length > 128))
    ) {
      return null;
    }

    const kid = typeof header.kid === 'string' ? header.kid : undefined;
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');
    const signature = Buffer.from(parts[2]!, 'base64url');
    if (signature.length !== 64) return null;

    let keys = await this.candidateKeys(kid);
    let verified = keys.length > 0 && this.matchesAnyKey(keys, signingInput, signature);
    if (!verified && this.jwksUrl) {
      // Retry once after a cooldown-gated forced JWKS refresh (handles same-kid rotation).
      const prevFetch = this.lastFetchAt;
      const refreshedKeys = await this.candidateKeys(kid, true);
      if (this.lastFetchAt !== prevFetch || refreshedKeys.length !== keys.length) {
        keys = refreshedKeys;
        verified = keys.length > 0 && this.matchesAnyKey(keys, signingInput, signature);
      }
    }
    if (!verified) return null;

    const claims = decodeBase64UrlJson(parts[1]!);
    if (!claims) return null;
    const iss = typeof claims.iss === 'string' ? claims.iss.trim().replace(/\/+$/, '') : '';
    const scope = typeof claims.scope === 'string' ? claims.scope.trim() : '';
    if (
      iss !== this.issuer ||
      claims.aud !== this.audience ||
      claims.service !== this.service ||
      !this.allowedScopes.has(scope) ||
      typeof claims.sub !== 'string' ||
      !NUMERIC_ACTOR.test(claims.sub) ||
      typeof claims.email !== 'string' ||
      typeof claims.jti !== 'string' ||
      !claims.jti ||
      claims.jti.length > 128 ||
      (claims.role !== 'owner' && claims.role !== 'admin' && claims.role !== 'user') ||
      typeof claims.iat !== 'number' ||
      !Number.isSafeInteger(claims.iat) ||
      typeof claims.exp !== 'number' ||
      !Number.isSafeInteger(claims.exp)
    ) {
      return null;
    }
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isSafeInteger(claims.nbf) || claims.nbf > nowSec + CLOCK_SKEW_SEC)) {
      return null;
    }
    const email = claims.email.trim().toLowerCase();
    if (!email || email.length > 254) return null;
    if (
      claims.exp <= claims.iat ||
      claims.exp - claims.iat > MAX_GRANT_LIFETIME_SEC ||
      nowSec > claims.exp + CLOCK_SKEW_SEC ||
      claims.iat > nowSec + CLOCK_SKEW_SEC
    ) {
      return null;
    }

    let relayDataEnabled = true;
    let turnEnabled = true;
    if (claims.limits !== undefined) {
      if (claims.limits === null || typeof claims.limits !== 'object' || Array.isArray(claims.limits)) {
        return null;
      }
      const limits = claims.limits as Record<string, unknown>;
      if (limits.relay_data_enabled !== undefined) {
        if (typeof limits.relay_data_enabled !== 'boolean') return null;
        relayDataEnabled = limits.relay_data_enabled;
      }
      if (limits.turn_enabled !== undefined) {
        if (typeof limits.turn_enabled !== 'boolean') return null;
        turnEnabled = limits.turn_enabled;
      }
    }

    return { actorId: claims.sub, email, role: claims.role, scope, relayDataEnabled, turnEnabled };
  }
}
