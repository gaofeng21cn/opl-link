import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify, type JsonWebKey } from "node:crypto";
import { OIDC_TX_TTL_MS, SESSION_TTL_MS, type OidcTransaction, type Session } from "./session-cookie.js";

export const LEGACY_RELAY_ORIGIN = "https://link.medopl.com";
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;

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

export function sanitizeReturnTo(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  return trimmed;
}

function safeEqualString(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export interface AccountSummaryPayload {
  account: {
    actorId: string;
    email: string;
    emailVerified?: boolean;
    name?: string;
    preferredUsername?: string;
    role?: string;
    notificationEmail?: string;
    notificationEmailVerified?: boolean;
  };
  oplLimits: Record<string, unknown>;
  origins: {
    cloud: string;
    gateway: string;
    link: string;
    status: string;
  };
  entitlements: {
    linkRemote: { available: boolean; enabled?: boolean; role?: string; origin?: string };
    linkRelay: { available: boolean; enabled?: boolean; turnEnabled?: boolean };
  };
  gateway: {
    available: boolean;
    reasonCode?: string;
  };
  cloudWorkspaces: {
    available: boolean;
    reasonCode?: string;
    items: Array<{ id?: string; name?: string; status?: string; url?: string }>;
  };
  relayOrigin: string;
}

export interface DeskHostRecord {
  deviceId: string;
  protocol: string;
  alias: string;
  groupName?: string;
  fleetNodeId?: string;
  site?: string;
  wolTarget?: string;
  wolRelayId?: string;
  wolConfigured: boolean;
  hardwareSummary?: string;
  availabilityPolicy?: string;
  managedSource?: string;
  hostname?: string;
  linkHostId?: string;
  rustdeskId?: string;
  online: boolean;
  controlled?: boolean;
}

export interface DeskWakeResult {
  ok: true;
  deviceId?: string;
  fleetNodeId?: string;
  wolTarget?: string;
  wolRelayId?: string;
  relay?: Record<string, unknown>;
}

const DESK_HOST_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

interface Upstreams {
  cloudOrigin: string;
  relayOrigin: string;
  deskOrigin?: string;
  oidcClientId: string;
  oidcClientSecret: string;
}

interface CachedJwks {
  fetchedAt: number;
  keysByKid: Map<string, ReturnType<typeof createPublicKey>>;
}

export class GatewayClient {
  private jwksCache: CachedJwks | null = null;

  constructor(private readonly origins: Upstreams, private readonly fetcher: typeof fetch = fetch) {}

  startOidcLogin(redirectUri: string, rawReturnTo?: string | null): { authorizeUrl: string; tx: OidcTransaction } {
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
    const returnTo = sanitizeReturnTo(rawReturnTo);
    const expiresAt = Date.now() + OIDC_TX_TTL_MS;

    const url = new URL("/oauth2/authorize", this.origins.cloudOrigin);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.origins.oidcClientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", "openid profile email offline_access");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    return {
      authorizeUrl: url.toString(),
      tx: { state, nonce, codeVerifier, redirectUri, returnTo, expiresAt },
    };
  }

  async completeOidcCallback(params: { code: string; state: string; tx: OidcTransaction }): Promise<Session> {
    const { code, state, tx } = params;
    if (!code || !state || tx.expiresAt <= Date.now() || !safeEqualString(state, tx.state)) {
      throw new HTTPError(400, "oidc_state_invalid");
    }

    const tokenData = await this.postForm("/oauth2/token", new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: tx.redirectUri,
      client_id: this.origins.oidcClientId,
      client_secret: this.origins.oidcClientSecret,
      code_verifier: tx.codeVerifier,
    }));

    if (!tokenData.ok) {
      throw new HTTPError(401, "link_auth_invalid");
    }
    const accessToken = tokenData.data.access_token;
    const idToken = tokenData.data.id_token;
    const refreshToken = typeof tokenData.data.refresh_token === "string" && bearer(tokenData.data.refresh_token)
      ? tokenData.data.refresh_token
      : undefined;
    const expiresInSec = typeof tokenData.data.expires_in === "number" && Number.isFinite(tokenData.data.expires_in) && tokenData.data.expires_in > 0
      ? Math.floor(tokenData.data.expires_in)
      : 900;

    if (!bearer(accessToken) || typeof idToken !== "string" || !idToken) {
      throw new HTTPError(401, "link_auth_invalid");
    }

    const claims = await this.verifyIdToken(idToken, tx.nonce);
    const actorId = typeof claims.sub === "string" ? claims.sub.trim() : "";
    let email = typeof claims.email === "string" ? claims.email.trim() : "";
    if (!actorId) throw new HTTPError(401, "link_account_required");

    if (!email) {
      const userinfo = await this.call(this.origins.cloudOrigin, "/oauth2/userinfo", "GET", undefined, accessToken);
      if (!userinfo.ok) throw new HTTPError(401, "link_account_required");
      const sub = typeof userinfo.data.sub === "string" ? userinfo.data.sub.trim() : "";
      email = typeof userinfo.data.email === "string" ? userinfo.data.email.trim() : "";
      if (sub !== actorId || !email) throw new HTTPError(401, "link_account_required");
    }

    const issuedAt = Date.now();
    const expiresAt = issuedAt + SESSION_TTL_MS;
    const accessTokenExpiresAt = Math.min(expiresAt, issuedAt + expiresInSec * 1000);
    const grant = await this.grant(actorId, accessToken);

    return {
      actorId,
      email,
      accessToken,
      accessTokenExpiresAt,
      ...(refreshToken ? { refreshToken } : {}),
      ...grant,
      relayOrigin: this.origins.relayOrigin,
      issuedAt,
      expiresAt,
    };
  }

  async refreshGrant(session: Session): Promise<Session> {
    if (session.grantExpiresAt - Date.now() > 30_000) return session;

    let current = session;
    let refreshedAccess = false;
    if (current.accessTokenExpiresAt - Date.now() <= 60_000) {
      current = await this.refreshOidcTokens(current);
      refreshedAccess = true;
    }

    try {
      const grant = await this.grant(current.actorId, current.accessToken);
      return { ...current, ...grant };
    } catch (error) {
      if (!refreshedAccess && error instanceof HTTPError && error.status === 401 && current.refreshToken) {
        current = await this.refreshOidcTokens(current);
        const grant = await this.grant(current.actorId, current.accessToken);
        return { ...current, ...grant };
      }
      throw error;
    }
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

  private async refreshOidcTokens(session: Session): Promise<Session> {
    if (!session.refreshToken) throw new HTTPError(401, "session_expired");
    const tokenData = await this.postForm("/oauth2/token", new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
      client_id: this.origins.oidcClientId,
      client_secret: this.origins.oidcClientSecret,
    }));
    if (!tokenData.ok) {
      if (tokenData.status === 400 || tokenData.status === 401) {
        throw new HTTPError(401, "session_expired");
      }
      throw new HTTPError(502, "upstream_unavailable");
    }
    const accessToken = tokenData.data.access_token;
    if (!bearer(accessToken)) throw new HTTPError(401, "session_expired");
    const refreshToken = typeof tokenData.data.refresh_token === "string" && bearer(tokenData.data.refresh_token)
      ? tokenData.data.refresh_token
      : session.refreshToken;
    const expiresInSec = typeof tokenData.data.expires_in === "number" && Number.isFinite(tokenData.data.expires_in) && tokenData.data.expires_in > 0
      ? Math.floor(tokenData.data.expires_in)
      : 900;
    const accessTokenExpiresAt = Math.min(session.expiresAt, Date.now() + expiresInSec * 1000);
    return { ...session, accessToken, accessTokenExpiresAt, refreshToken };
  }

  private async verifyIdToken(idToken: string, expectedNonce: string): Promise<Record<string, unknown>> {
    const segments = idToken.split(".");
    if (segments.length !== 3) throw new HTTPError(401, "link_auth_invalid");
    const [rawHeader, rawPayload, rawSig] = segments;
    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    let signature: Buffer;
    try {
      header = fields(JSON.parse(Buffer.from(rawHeader, "base64url").toString("utf8")));
      payload = fields(JSON.parse(Buffer.from(rawPayload, "base64url").toString("utf8")));
      signature = Buffer.from(rawSig, "base64url");
    } catch {
      throw new HTTPError(401, "link_auth_invalid");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
      throw new HTTPError(401, "link_auth_invalid");
    }
    const pubKey = await this.resolveSigningKey(header.kid);
    const verified = cryptoVerify("RSA-SHA256", Buffer.from(`${rawHeader}.${rawPayload}`, "ascii"), pubKey, signature);
    if (!verified) throw new HTTPError(401, "link_auth_invalid");

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.iss !== this.origins.cloudOrigin) throw new HTTPError(401, "link_auth_invalid");
    const aud = payload.aud;
    const audMatches = typeof aud === "string"
      ? aud === this.origins.oidcClientId
      : Array.isArray(aud) && aud.includes(this.origins.oidcClientId);
    if (!audMatches) throw new HTTPError(401, "link_auth_invalid");
    if (typeof payload.exp !== "number" || payload.exp <= nowSec - 30) {
      throw new HTTPError(401, "link_auth_invalid");
    }
    if (typeof payload.iat === "number" && payload.iat > nowSec + 60) {
      throw new HTTPError(401, "link_auth_invalid");
    }
    if (typeof payload.nonce !== "string" || !safeEqualString(payload.nonce, expectedNonce)) {
      throw new HTTPError(401, "link_auth_invalid");
    }
    return payload;
  }

  private async resolveSigningKey(kid: string) {
    const now = Date.now();
    if (this.jwksCache && now - this.jwksCache.fetchedAt < JWKS_CACHE_TTL_MS) {
      const hit = this.jwksCache.keysByKid.get(kid);
      if (hit) return hit;
    }
    const res = await this.call(this.origins.cloudOrigin, "/.well-known/jwks.json", "GET");
    if (!res.ok || !Array.isArray(res.data.keys)) throw new HTTPError(502, "upstream_unavailable");
    const keysByKid = new Map<string, ReturnType<typeof createPublicKey>>();
    for (const rawKey of res.data.keys) {
      const item = fields(rawKey);
      if (item.kty === "RSA" && typeof item.kid === "string" && item.kid && typeof item.n === "string" && typeof item.e === "string") {
        try {
          keysByKid.set(item.kid, createPublicKey({ key: item as unknown as JsonWebKey, format: "jwk" }));
        } catch { /* ignore malformed JWK */ }
      }
    }
    this.jwksCache = { fetchedAt: now, keysByKid };
    const found = keysByKid.get(kid);
    if (!found) throw new HTTPError(401, "link_auth_invalid");
    return found;
  }

  async fetchAccountSummary(session: Session): Promise<{ summary: AccountSummaryPayload; session: Session }> {
    let current = session;
    if (current.accessTokenExpiresAt - Date.now() <= 60_000 && current.refreshToken) {
      try {
        current = await this.refreshOidcTokens(current);
      } catch {
        // Fail open below with cached identity + canonical origins.
      }
    }

    const requestSummary = async (token: string) => {
      try {
        return await this.call(this.origins.cloudOrigin, "/api/v2/client/account-summary", "GET", undefined, token);
      } catch {
        return null;
      }
    };

    let response = await requestSummary(current.accessToken);
    if (response && response.status === 401 && current.refreshToken) {
      try {
        current = await this.refreshOidcTokens(current);
        response = await requestSummary(current.accessToken);
      } catch {
        response = null;
      }
    }

    const fallbackOrigins = this.defaultEcosystemOrigins();
    if (!response || !response.ok) {
      return {
        session: current,
        summary: {
          account: { actorId: current.actorId, email: current.email },
          oplLimits: {},
          origins: fallbackOrigins,
          entitlements: {
            linkRemote: { available: false },
            linkRelay: { available: false },
          },
          gateway: { available: false, reasonCode: "upstream_unavailable" },
          cloudWorkspaces: { available: false, reasonCode: "upstream_unavailable", items: [] },
          relayOrigin: this.origins.relayOrigin,
        },
      };
    }

    const data = response.data;
    const rawAccount = fields(data.account);
    const rawOrigins = fields(data.origins);
    const rawEntitlements = fields(data.entitlements);
    const rawLinkRemote = fields(rawEntitlements.linkRemote);
    const rawLinkRelay = fields(rawEntitlements.linkRelay);
    const rawGateway = fields(data.gateway);
    const rawWorkspaces = fields(data.cloudWorkspaces);
    const rawItems = Array.isArray(rawWorkspaces.items) ? rawWorkspaces.items : [];

    return {
      session: current,
      summary: {
        account: {
          actorId: typeof rawAccount.actorId === "string" && rawAccount.actorId ? rawAccount.actorId : current.actorId,
          email: typeof rawAccount.email === "string" && rawAccount.email ? rawAccount.email : current.email,
          ...(typeof rawAccount.emailVerified === "boolean" ? { emailVerified: rawAccount.emailVerified } : {}),
          ...(typeof rawAccount.name === "string" && rawAccount.name ? { name: rawAccount.name } : {}),
          ...(typeof rawAccount.preferredUsername === "string" && rawAccount.preferredUsername ? { preferredUsername: rawAccount.preferredUsername } : {}),
          ...(typeof rawAccount.role === "string" && rawAccount.role ? { role: rawAccount.role } : {}),
          ...(typeof rawAccount.notificationEmail === "string" && rawAccount.notificationEmail ? { notificationEmail: rawAccount.notificationEmail } : {}),
          ...(typeof rawAccount.notificationEmailVerified === "boolean" ? { notificationEmailVerified: rawAccount.notificationEmailVerified } : {}),
        },
        oplLimits: fields(data.oplLimits),
        origins: {
          cloud: typeof rawOrigins.cloud === "string" && rawOrigins.cloud ? rawOrigins.cloud : fallbackOrigins.cloud,
          gateway: typeof rawOrigins.gateway === "string" && rawOrigins.gateway ? rawOrigins.gateway : fallbackOrigins.gateway,
          link: typeof rawOrigins.link === "string" && rawOrigins.link ? rawOrigins.link : fallbackOrigins.link,
          status: typeof rawOrigins.status === "string" && rawOrigins.status ? rawOrigins.status : fallbackOrigins.status,
        },
        entitlements: {
          linkRemote: {
            available: rawLinkRemote.available === true,
            ...(typeof rawLinkRemote.enabled === "boolean" ? { enabled: rawLinkRemote.enabled } : {}),
            ...(typeof rawLinkRemote.role === "string" && rawLinkRemote.role ? { role: rawLinkRemote.role } : {}),
            ...(typeof rawLinkRemote.origin === "string" && rawLinkRemote.origin ? { origin: rawLinkRemote.origin } : {}),
          },
          linkRelay: {
            available: rawLinkRelay.available === true,
            ...(typeof rawLinkRelay.enabled === "boolean" ? { enabled: rawLinkRelay.enabled } : {}),
            ...(typeof rawLinkRelay.turnEnabled === "boolean" ? { turnEnabled: rawLinkRelay.turnEnabled } : {}),
          },
        },
        gateway: {
          available: rawGateway.available === true,
          ...(typeof rawGateway.reasonCode === "string" && rawGateway.reasonCode ? { reasonCode: rawGateway.reasonCode } : {}),
        },
        cloudWorkspaces: {
          available: rawWorkspaces.available === true,
          ...(typeof rawWorkspaces.reasonCode === "string" && rawWorkspaces.reasonCode ? { reasonCode: rawWorkspaces.reasonCode } : {}),
          items: rawItems
            .map(item => fields(item))
            .map(item => ({
              ...(typeof item.id === "string" ? { id: item.id } : {}),
              ...(typeof item.name === "string" ? { name: item.name } : {}),
              ...(typeof item.status === "string" ? { status: item.status } : {}),
              ...(typeof item.url === "string" ? { url: item.url } : {}),
            })),
        },
        relayOrigin: this.origins.relayOrigin,
      },
    };
  }

  async fetchDeskDirectory(session: Session): Promise<{ hosts: DeskHostRecord[]; session: Session }> {
    if (!this.origins.deskOrigin) return { hosts: [], session };
    let current = session;
    try {
      const granted = await this.requestDeskGrant(current, false);
      current = granted.session;
      if (!granted.grantToken) return { hosts: [], session: current };
      const response = await this.call(
        this.origins.deskOrigin,
        "/api/directory/hosts",
        "GET",
        undefined,
        granted.grantToken,
        undefined,
        AbortSignal.timeout(4000),
      );
      if (!response.ok || !Array.isArray(response.data.hosts)) {
        return { hosts: [], session: current };
      }
      const hosts: DeskHostRecord[] = [];
      for (const raw of response.data.hosts) {
        const item = fields(raw);
        const deviceId = typeof item.device_id === "string" ? item.device_id.trim() : "";
        if (!deviceId) continue;
        const optStr = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
        hosts.push({
          deviceId,
          protocol: optStr(item.protocol) ?? "crossdesk",
          alias: optStr(item.alias) ?? deviceId,
          ...(optStr(item.group_name) ? { groupName: optStr(item.group_name) } : {}),
          ...(optStr(item.fleet_node_id) ? { fleetNodeId: optStr(item.fleet_node_id) } : {}),
          ...(optStr(item.site) ? { site: optStr(item.site) } : {}),
          ...(optStr(item.wol_target) ? { wolTarget: optStr(item.wol_target) } : {}),
          ...(optStr(item.wol_relay_id) ? { wolRelayId: optStr(item.wol_relay_id) } : {}),
          wolConfigured: item.wol_configured === true,
          ...(optStr(item.hardware_summary) ? { hardwareSummary: optStr(item.hardware_summary) } : {}),
          ...(optStr(item.availability_policy) ? { availabilityPolicy: optStr(item.availability_policy) } : {}),
          ...(optStr(item.managed_source) ? { managedSource: optStr(item.managed_source) } : {}),
          ...(optStr(item.hostname) ? { hostname: optStr(item.hostname) } : {}),
          ...(optStr(item.link_host_id) ? { linkHostId: optStr(item.link_host_id) } : {}),
          ...(optStr(item.rustdesk_id) ? { rustdeskId: optStr(item.rustdesk_id) } : {}),
          online: item.online === true,
          ...(typeof item.controlled === "boolean" ? { controlled: item.controlled } : {}),
        });
      }
      return { hosts, session: current };
    } catch {
      return { hosts: [], session: current };
    }
  }

  async wakeDeskHost(session: Session, rawHostKey: string): Promise<{ result: DeskWakeResult; session: Session }> {
    if (!this.origins.deskOrigin) throw new HTTPError(503, "desk_unavailable");
    const hostKey = rawHostKey.trim();
    if (!DESK_HOST_KEY.test(hostKey)) throw new HTTPError(400, "invalid_host_key");
    const granted = await this.requestDeskGrant(session, true);
    const current = granted.session;
    if (!granted.grantToken) throw new HTTPError(403, "desk_service_not_entitled");
    const response = await this.call(
      this.origins.deskOrigin,
      "/api/directory/hosts/" + encodeURIComponent(hostKey) + "/wake",
      "POST",
      undefined,
      granted.grantToken,
      undefined,
      AbortSignal.timeout(10000),
    );
    if (!response.ok) {
      if (response.status === 401) throw new HTTPError(401, "desk_wake_unauthorized");
      if (response.status === 403) throw new HTTPError(403, "desk_wake_forbidden");
      if (response.status === 404) throw new HTTPError(404, "desk_host_not_found");
      if (response.status === 409) throw new HTTPError(409, "desk_wol_not_configured");
      throw new HTTPError(502, "desk_wake_failed");
    }
    const optStr = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const relayObj = fields(response.data.relay);
    return {
      session: current,
      result: {
        ok: true,
        ...(optStr(response.data.device_id) ? { deviceId: optStr(response.data.device_id) } : {}),
        ...(optStr(response.data.fleet_node_id) ? { fleetNodeId: optStr(response.data.fleet_node_id) } : {}),
        ...(optStr(response.data.wol_target) ? { wolTarget: optStr(response.data.wol_target) } : {}),
        ...(optStr(response.data.wol_relay_id) ? { wolRelayId: optStr(response.data.wol_relay_id) } : {}),
        ...(Object.keys(relayObj).length > 0 ? { relay: relayObj } : {}),
      },
    };
  }

  private async requestDeskGrant(session: Session, throwOnError: boolean): Promise<{ grantToken: string | null; session: Session }> {
    let current = session;
    if (current.accessTokenExpiresAt - Date.now() <= 60_000 && current.refreshToken) {
      try {
        current = await this.refreshOidcTokens(current);
      } catch (error) {
        if (throwOnError) throw error;
      }
    }
    const issueGrant = (token: string) => this.call(
      this.origins.cloudOrigin,
      "/api/v2/client/service-grant",
      "POST",
      { service: "opl_desk", scope: "device:sync" },
      token,
    );
    let response = await issueGrant(current.accessToken);
    if (response.status === 401 && current.refreshToken) {
      try {
        current = await this.refreshOidcTokens(current);
        response = await issueGrant(current.accessToken);
      } catch (error) {
        if (throwOnError) throw error;
        return { grantToken: null, session: current };
      }
    }
    if (response.status === 401) {
      if (throwOnError) throw new HTTPError(401, "link_auth_invalid");
      return { grantToken: null, session: current };
    }
    if (response.status >= 500) {
      if (throwOnError) throw new HTTPError(502, "upstream_unavailable");
      return { grantToken: null, session: current };
    }
    const value = response.data;
    const actorOk = typeof value.actor_id !== "string" || value.actor_id === current.actorId;
    if (!response.ok || value.service !== "opl_desk" || value.enabled !== true || !actorOk || !bearer(value.grant_token)) {
      if (throwOnError) throw new HTTPError(403, "desk_service_not_entitled");
      return { grantToken: null, session: current };
    }
    return { grantToken: value.grant_token, session: current };
  }

  private defaultEcosystemOrigins(): AccountSummaryPayload["origins"] {
    try {
      const host = new URL(this.origins.cloudOrigin).hostname.toLowerCase();
      if (host && host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]" && !host.endsWith(".localhost")) {
        const root = host.startsWith("cloud.") ? host.slice("cloud.".length) : host.split(".").slice(-2).join(".");
        if (root) {
          return {
            cloud: `https://cloud.${root}`,
            gateway: `https://gateway.${root}`,
            link: `https://link.${root}`,
            status: `https://status.${root}`,
          };
        }
      }
    } catch { /* fall back to canonical medopl.com origins */ }
    return {
      cloud: this.origins.cloudOrigin.startsWith("https://") ? this.origins.cloudOrigin : "https://cloud.medopl.com",
      gateway: "https://gateway.medopl.com",
      link: this.origins.relayOrigin.startsWith("https://") ? this.origins.relayOrigin : "https://link.medopl.com",
      status: "https://status.medopl.com",
    };
  }

  private async grant(actorId: string, token: string) {
    const response = await this.call(this.origins.cloudOrigin, "/api/v2/client/service-grant", "POST",
      { service: "link_relay", scope: "device:enroll" }, token);
    if (response.status === 401) throw new HTTPError(401, "link_auth_invalid");
    if (response.status >= 500) throw new HTTPError(502, "upstream_unavailable");
    const value = response.data;
    const grantExpiresAt = typeof value.expires_at === "string" ? Date.parse(value.expires_at) : NaN;
    if (!response.ok || value.service !== "link_relay" || value.enabled !== true || value.actor_id !== actorId ||
        value.origin !== this.origins.relayOrigin || !bearer(value.grant_token) ||
        !Number.isSafeInteger(grantExpiresAt) || grantExpiresAt <= Date.now()) {
      throw new HTTPError(403, "link_service_not_entitled");
    }
    const limits = fields(value.limits);
    if (limits.relay_data_enabled === false) throw new HTTPError(403, "link_relay_not_entitled");
    return { grantToken: value.grant_token, grantExpiresAt };
  }

  private async postForm(path: string, form: URLSearchParams) {
    try {
      const url = this.origins.cloudOrigin + path;
      const response = await this.fetcher(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      });
      return await this.readJsonResponse(response, url);
    } catch (error) {
      if (error instanceof HTTPError) throw error;
      throw new HTTPError(502, "upstream_unavailable");
    }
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
      return await this.readJsonResponse(response, url);
    } catch (error) {
      if (error instanceof HTTPError) throw error;
      throw new HTTPError(502, "upstream_unavailable");
    }
  }

  private async readJsonResponse(response: Response, expectedUrl: string) {
    if (response.redirected || (response.url && response.url !== expectedUrl) || (response.status >= 300 && response.status < 400)) {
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
  }
}
