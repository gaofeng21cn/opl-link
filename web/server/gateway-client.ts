import { SESSION_TTL_MS, type Session } from "./session-cookie.js";

export const LEGACY_RELAY_ORIGIN = "https://link.medopl.com";
export class HTTPError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function bearer(value: unknown, minimum = 1): value is string {
  return typeof value === "string" && value.length >= minimum && value.length <= 8192 && /^[A-Za-z0-9._~+/-]+=*$/.test(value);
}

export function checkedOrigin(value: string, allowLoopback = false) {
  const url = new URL(value);
  if ((url.protocol !== "https:" && !(allowLoopback && url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid configured origin");
  return url.origin;
}

interface Upstreams { gatewayOrigin: string; cloudOrigin: string; relayOrigin: string }
type AuthInput = { email: string; password: string } | { temp_token: string; totp_code: string };

export class GatewayClient {
  constructor(private readonly origins: Upstreams, private readonly fetcher: typeof fetch = fetch) {}

  async login(input: AuthInput) {
    const secondFactor = "temp_token" in input;
    const result = await this.call(this.origins.gatewayOrigin, "/api/v1/auth/login" + (secondFactor ? "/2fa" : ""), "POST", input);
    if (!result.ok || result.data.code !== 0) throw new HTTPError(401, "link_auth_invalid");
    const data = fields(result.data.data);
    if (!secondFactor && data.requires_2fa === true) {
      if (!bearer(data.temp_token)) throw new HTTPError(401, "link_auth_invalid");
      // Gateway owns verification validity and the attempt limit.
      return { status: "verification_required" as const, tempToken: data.temp_token };
    }
    if (!bearer(data.access_token)) throw new HTTPError(401, "link_auth_invalid");
    const gatewayAccessToken = data.access_token;
    const me = await this.call(this.origins.gatewayOrigin, "/api/v1/auth/me", "GET", undefined, gatewayAccessToken);
    const profile = fields(me.data.data);
    const actorId = typeof profile.id === "number" && Number.isSafeInteger(profile.id) && profile.id > 0
      ? String(profile.id) : typeof profile.id === "string" ? profile.id.trim() : "";
    const email = typeof profile.email === "string" ? profile.email.trim() : "";
    if (!me.ok || me.data.code !== 0 || profile.status !== "active" || !actorId || !email) throw new HTTPError(401, "link_account_required");
    const issuedAt = Date.now();
    const expiresAt = issuedAt + SESSION_TTL_MS;
    const grant = await this.grant(actorId, gatewayAccessToken, expiresAt);
    const session: Session = { actorId, email, gatewayAccessToken, ...grant, relayOrigin: this.origins.relayOrigin, issuedAt, expiresAt };
    return { status: "signed_in" as const, session };
  }

  async refreshGrant(session: Session): Promise<Session> {
    if (session.grantExpiresAt - Date.now() > 30_000) return session;
    return { ...session, ...await this.grant(session.actorId, session.gatewayAccessToken, session.expiresAt) };
  }

  async relay(path: string, method: "GET" | "POST" | "DELETE", token: string, body?: unknown, scope?: string, signal?: AbortSignal) {
    const response = await this.call(this.origins.relayOrigin, path, method, body, token, scope, signal);
    if (!response.ok) {
      const code = typeof response.data.error === "string" && /^[A-Za-z0-9_]{1,64}$/.test(response.data.error)
        ? response.data.error : "relay_request_failed";
      throw new HTTPError(response.status >= 400 && response.status < 500 ? response.status : 502, code);
    }
    return response.data;
  }

  private async grant(actorId: string, token: string, fallbackExpiresAt: number) {
    const allowLegacyFallback = this.origins.relayOrigin === LEGACY_RELAY_ORIGIN;
    let response;
    try {
      response = await this.call(this.origins.cloudOrigin, "/api/v2/client/service-grant", "POST",
        { service: "link_relay", scope: "device:enroll" }, token);
    } catch (error) {
      if (allowLegacyFallback) return { grantToken: token, grantExpiresAt: fallbackExpiresAt };
      throw error;
    }
    if ((response.status === 404 || response.status >= 500) && allowLegacyFallback) {
      return { grantToken: token, grantExpiresAt: fallbackExpiresAt };
    }
    if (response.status === 401) throw new HTTPError(401, "link_auth_invalid");
    const value = response.data;
    const grantExpiresAt = typeof value.expires_at === "string" ? Date.parse(value.expires_at) : NaN;
    if (!response.ok || value.service !== "link_relay" || value.enabled !== true || value.actor_id !== actorId ||
        value.origin !== this.origins.relayOrigin || !bearer(value.grant_token) ||
        !Number.isSafeInteger(grantExpiresAt) || grantExpiresAt <= Date.now()) throw new HTTPError(403, "link_service_not_entitled");
    const limits = fields(value.limits);
    if (limits.relay_data_enabled === false) throw new HTTPError(403, "link_relay_not_entitled");
    return { grantToken: value.grant_token, grantExpiresAt };
  }

  private async call(origin: string, path: string, method: string, body?: unknown, token?: string, scope?: string, signal?: AbortSignal) {
    try {
      const url = origin + path;
      const response = await this.fetcher(url, {
        method, redirect: "error", signal: signal ?? AbortSignal.timeout(8000),
        headers: {
          accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(token ? { authorization: "Bearer " + token } : {}), ...(scope ? { "x-opl-account": scope } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.redirected || (response.url && response.url !== url) || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel();
        throw new Error("Upstream redirect");
      }
      const parts: Uint8Array[] = [];
      let size = 0;
      if (response.body) {
        const reader = response.body.getReader();
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.length;
            if (size > 1024 * 1024) throw new Error("Upstream response exceeds limit");
            parts.push(chunk.value);
          }
        } finally { await reader.cancel().catch(() => {}); }
      }
      let data = {};
      if (size) {
        try { data = fields(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)))); }
        catch { if (response.ok) throw new Error("Invalid upstream JSON"); }
      }
      return { ok: response.ok, status: response.status, data: fields(data) };
    } catch { throw new HTTPError(502, "upstream_unavailable"); }
  }
}
