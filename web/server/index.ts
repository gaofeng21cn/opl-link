import { createHash, createPublicKey, diffieHellman, generateKeyPairSync } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bearer, checkedOrigin, fields, GatewayClient, HTTPError, LEGACY_RELAY_ORIGIN, type DeskHostRecord } from "./gateway-client.js";
import { securityHeaders } from "./security-headers.js";
import { SessionCookies, sessionSecret } from "./session-cookie.js";

const BODY_LIMIT = 16 * 1024;
const STATIC_ROOT = fileURLToPath(new URL("../client/", import.meta.url));
const WEB_PACKAGE_VERSION = (() => {
  for (const rel of ["../../package.json", "../package.json"]) {
    try {
      const raw = JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8")) as { version?: unknown };
      if (typeof raw.version === "string" && raw.version.trim()) return raw.version.trim();
    } catch {
      // Try next relative candidate (dist/server vs server)
    }
  }
  return "0.0.0";
})();
const DEVICE_ID = /^[0-9A-Za-z-]{1,36}$/;
const { privateKey: x25519CheckKey } = generateKeyPairSync("x25519");
const X25519_SPKI = Buffer.from("302a300506032b656e032100", "hex");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".avif": "image/avif", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

function checkedRedirectUri(value: string, allowLoopback = false) {
  const url = new URL(value);
  if ((url.protocol !== "https:" && !(allowLoopback && url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid OPL_OIDC_REDIRECT_URI");
  }
  return url.toString();
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === "production";
  const allowLoopback = env.OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS === "1";
  if (production && allowLoopback) throw new Error("Loopback upstreams are reserved for tests");
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid PORT");
  const oidcClientId = (env.OPL_OIDC_CLIENT_ID ?? "opl-link-web").trim();
  if (!oidcClientId) throw new Error("Invalid OPL_OIDC_CLIENT_ID");
  const secretFile = env.OPL_OIDC_CLIENT_SECRET_FILE?.trim();
  const rawOidcSecret = env.OPL_OIDC_CLIENT_SECRET?.trim() || (secretFile ? readFileSync(secretFile, "utf8").trim() : "");
  if (production && !rawOidcSecret) {
    throw new Error("OPL_OIDC_CLIENT_SECRET or OPL_OIDC_CLIENT_SECRET_FILE is required in production");
  }
  const publicOrigin = env.OPL_WEB_PUBLIC_ORIGIN ? checkedOrigin(env.OPL_WEB_PUBLIC_ORIGIN) : undefined;
  const oidcRedirectUri = env.OPL_OIDC_REDIRECT_URI?.trim()
    ? checkedRedirectUri(env.OPL_OIDC_REDIRECT_URI.trim(), allowLoopback)
    : publicOrigin
      ? publicOrigin + "/api/auth/oidc/callback"
      : undefined;
  const version = env.OPL_APP_VERSION?.trim() || WEB_PACKAGE_VERSION;
  const buildId = env.OPL_BUILD_ID?.trim() || version;
  return {
    port,
    production,
    listenHost: env.OPL_WEB_LISTEN_HOST ?? "0.0.0.0",
    relayOrigin: checkedOrigin(env.OPL_LINK_RELAY_ORIGIN ?? LEGACY_RELAY_ORIGIN, allowLoopback),
    cloudOrigin: checkedOrigin(env.OPL_CLOUD_ORIGIN ?? "https://cloud.medopl.com", allowLoopback),
    deskOrigin: env.OPL_LINK_DESK_ORIGIN?.trim() ? checkedOrigin(env.OPL_LINK_DESK_ORIGIN.trim(), allowLoopback) : undefined,
    publicOrigin,
    oidcClientId,
    oidcClientSecret: rawOidcSecret || "test-oidc-client-secret",
    oidcRedirectUri,
    version,
    buildId,
    secret: sessionSecret(env.OPL_WEB_SESSION_SECRET, production),
  };
}

export function createWebServer(config = readConfig(), options: { staticRoot?: string; fetchImplementation?: typeof fetch } = {}) {
  const gateway = new GatewayClient(config, options.fetchImplementation);
  const cookies = new SessionCookies(config.secret);
  const root = resolve(options.staticRoot ?? STATIC_ROOT);
  const inlineScriptCsp = extractInlineScriptCsp(resolve(root, "index.html"));
  const publicHost = config.publicOrigin ? new URL(config.publicOrigin).host : undefined;

  async function route(req: IncomingMessage, res: ServerResponse) {
    const raw = req.url ?? "/";
    const apiPrefix = /^\/api(?:[/?]|%2f|%5c|$)/i.test(raw);
    securityHeaders(res, config.relayOrigin, apiPrefix, apiPrefix ? undefined : inlineScriptCsp);
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) throw new HTTPError(400, "invalid_path");
    const url = new URL(raw, "http://local.invalid");
    let path: string;
    try { path = decodeURIComponent(url.pathname); }
    catch { throw new HTTPError(400, "invalid_path"); }
    const api = apiPrefix || path.startsWith("/api/") || path === "/api";
    if (api && !apiPrefix) securityHeaders(res, config.relayOrigin, true);
    if (api) {
      for (const name of ["host", "origin", "sec-fetch-site", "x-forwarded-proto", "x-forwarded-host"]) {
        if ((req.headersDistinct[name]?.length ?? 0) > 1) throw new HTTPError(400, "duplicate_request_header");
      }
      const isOidcNav = req.method === "GET" && (path === "/api/auth/oidc/login" || path === "/api/auth/oidc/callback");
      const isOidcCallbackTopNav = req.method === "GET" && path === "/api/auth/oidc/callback" &&
        (!req.headers["sec-fetch-mode"] || req.headers["sec-fetch-mode"].trim().toLowerCase() === "navigate") &&
        (!req.headers["sec-fetch-dest"] || req.headers["sec-fetch-dest"].trim().toLowerCase() === "document");
      if (!isOidcCallbackTopNav && req.headers["sec-fetch-site"]?.split(",").some(value => value.trim().toLowerCase() === "cross-site")) {
        throw new HTTPError(403, "cross_site_request");
      }
      if (req.method !== "GET" && publicHost) {
        const rawForwarded = req.headers["x-forwarded-host"];
        const forwardedHost = typeof rawForwarded === "string" ? rawForwarded.toLowerCase() : undefined;
        const effectiveHost = forwardedHost || req.headers.host?.toLowerCase();
        if (effectiveHost !== publicHost || req.headers.origin !== config.publicOrigin) {
          throw new HTTPError(403, "request_origin_rejected");
        }
      }
      if ((url.search && !isOidcNav) || path !== url.pathname) throw new HTTPError(404, "not_found");
      const secure = config.production || req.headers["x-forwarded-proto"] === "https" ||
        ("encrypted" in req.socket && req.socket.encrypted === true);
      await handleAPI(req, res, path, url, secure);
      return;
    }
    if ((req.method === "GET" || req.method === "HEAD") && (path === "/readyz" || path === "/healthz")) {
      const payload = Buffer.from(JSON.stringify({ status: "ok" }));
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": payload.length,
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : payload);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw new HTTPError(404, "not_found");
    await serveAsset(req, res, root, path);
  }

  async function handleAPI(req: IncomingMessage, res: ServerResponse, path: string, url: URL, secure: boolean) {
    switch (req.method + " " + path) {
      case "GET /api/version": {
        res.setHeader("Cache-Control", "no-store");
        return json(res, 200, { version: config.version, buildId: config.buildId });
      }
      case "GET /api/auth/oidc/login": {
        const redirectUri = config.oidcRedirectUri ?? resolveCallbackUri(req, config.publicOrigin, secure);
        const { authorizeUrl, tx } = gateway.startOidcLogin(redirectUri, url.searchParams.get("return_to"));
        cookies.writeOidcTx(res, secure, tx);
        return redirect(res, authorizeUrl);
      }
      case "GET /api/auth/oidc/callback": {
        if (url.searchParams.get("error")) {
          res.setHeader("Set-Cookie", cookies.clearOidcTxCookies(secure));
          return redirect(res, "/?auth_error=oidc_denied");
        }
        const tx = cookies.readOidcTx(req, secure);
        const code = url.searchParams.get("code")?.trim() ?? "";
        const state = url.searchParams.get("state")?.trim() ?? "";
        if (!tx || !code || !state) {
          res.setHeader("Set-Cookie", cookies.clearOidcTxCookies(secure));
          return redirect(res, "/?auth_error=oidc_state_invalid");
        }
        try {
          const session = await gateway.completeOidcCallback({ code, state, tx });
          cookies.write(res, secure, session, cookies.clearOidcTxCookies(secure));
          return redirect(res, tx.returnTo);
        } catch (error) {
          cookies.clear(res, secure);
          const codeName = error instanceof HTTPError ? error.code : "auth_failed";
          return redirect(res, "/?auth_error=" + encodeURIComponent(codeName));
        }
      }
      case "POST /api/auth/login":
      case "POST /api/auth/login/2fa": {
        await readBody(req, { optional: true });
        throw new HTTPError(410, "password_login_disabled");
      }
      case "POST /api/auth/logout": {
        const body = await readBody(req, { optional: true, allowText: true });
        const grant = revocation(body);
        if (grant) await revoke(grant, AbortSignal.timeout(2000)).catch(() => {});
        cookies.clear(res, secure);
        res.setHeader("Clear-Site-Data", '"cookies", "storage", "cache"');
        return json(res, 200, { signedIn: false });
      }
      case "POST /api/session/revoke": {
        const grant = revocation(await readBody(req, { allowText: true }));
        if (!grant) throw new HTTPError(400, "invalid_revocation");
        return json(res, 200, await revoke(grant));
      }
      case "GET /api/auth/me":
      case "GET /api/account/summary":
      case "GET /api/hosts":
      case "POST /api/hosts/wake":
      case "POST /api/enroll": {
        const session = cookies.read(req, secure);
        if (!session || session.relayOrigin !== config.relayOrigin) throw new HTTPError(401, "session_required");
        if (path === "/api/auth/me") {
          return json(res, 200, { signedIn: true, email: session.email, relayOrigin: session.relayOrigin });
        }
        if (path === "/api/account/summary") {
          const { summary, session: updated } = await gateway.fetchAccountSummary(session);
          if (updated !== session) cookies.write(res, secure, updated);
          return json(res, 200, summary);
        }
        if (path === "/api/hosts/wake") {
          const body = await readBody(req);
          const hostKey = typeof body.hostKey === "string" ? body.hostKey.trim() : "";
          if (!hostKey) throw new HTTPError(400, "invalid_host_key");
          const wakeRes = await gateway.wakeDeskHost(session, hostKey);
          if (wakeRes.session !== session) cookies.write(res, secure, wakeRes.session);
          return json(res, 200, wakeRes.result);
        }
        const request = path === "/api/enroll" ? enrollment(await readBody(req)) : undefined;
        let active: typeof session;
        try {
          active = await gateway.refreshGrant(session);
        } catch (error) {
          if (error instanceof HTTPError && error.status === 401) cookies.clear(res, secure);
          throw error;
        }
        if (active !== session) cookies.write(res, secure, active);
        if (request) {
          const data = await gateway.relay("/api/v1/link/account/enroll", "POST", active.grantToken, request, active.accountScope);
          const { serverUrl, accountScope, hostDeviceId, accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt } = data;
          if (serverUrl !== config.relayOrigin || hostDeviceId !== request.hostDeviceId || !keyBytes(accountScope) ||
              (active.accountScope && accountScope !== active.accountScope) ||
              !bearer(accessToken, 16) || !bearer(refreshToken, 16) ||
              typeof accessTokenExpiresAt !== "number" || typeof refreshTokenExpiresAt !== "number" ||
              !Number.isSafeInteger(accessTokenExpiresAt) || !Number.isSafeInteger(refreshTokenExpiresAt) ||
              accessTokenExpiresAt <= Date.now() || refreshTokenExpiresAt <= accessTokenExpiresAt ||
              (data.deviceId !== undefined && data.deviceId !== request.device.deviceId)) {
            throw new HTTPError(502, "invalid_relay_enrollment");
          }
          return json(res, 200, { deviceId: request.device.deviceId, hostDeviceId, serverUrl, accountScope,
            accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt });
        }
        const [data, deskResult] = await Promise.all([
          gateway.relay("/api/v1/link/account/hosts", "GET", active.grantToken, undefined, active.accountScope),
          config.deskOrigin ? gateway.fetchDeskDirectory(active) : Promise.resolve(undefined),
        ]);
        if (deskResult && deskResult.session !== active) cookies.write(res, secure, deskResult.session);
        if (!keyBytes(data.accountScope) || (active.accountScope && data.accountScope !== active.accountScope) || !Array.isArray(data.items)) {
          throw new HTTPError(502, "invalid_relay_directory");
        }
        const rawItems = data.items.map(value => {
          const { deviceId, name, platform, identityKey, lastSeenAt, online } = fields(value);
          if (!validId(deviceId) || typeof name !== "string" || typeof online !== "boolean" ||
              !keyBytes(identityKey) || (lastSeenAt != null && !Number.isSafeInteger(lastSeenAt)) ||
              (platform !== undefined && platform !== null && typeof platform !== "string")) {
            throw new HTTPError(502, "invalid_relay_host");
          }
          return {
            deviceId,
            name,
            ...(typeof platform === "string" && platform.trim() ? { platform: platform.trim() } : {}),
            identityKey,
            lastSeenAt: lastSeenAt ?? null,
            online,
          };
        });
        if (!config.deskOrigin || !deskResult) {
          return json(res, 200, { accountScope: data.accountScope, relayOrigin: config.relayOrigin, items: rawItems });
        }
        const { items, deskHosts } = mergeRelayAndDeskHosts(rawItems, deskResult.hosts);
        return json(res, 200, {
          accountScope: data.accountScope,
          relayOrigin: config.relayOrigin,
          deskOrigin: config.deskOrigin,
          items,
          deskHosts,
        });
      }
      default: throw new HTTPError(404, "not_found");
    }
  }

  function revoke(grant: NonNullable<ReturnType<typeof revocation>>, signal?: AbortSignal) {
    return gateway.relay("/api/v1/link/account/session/" + grant.clientDeviceId, "DELETE", grant.accessToken,
      undefined, grant.accountScope, signal);
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 }, (req, res) => {
    void route(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return; }
      req.resume();
      const failure = error instanceof HTTPError ? error : new HTTPError(500, "request_failed");
      json(res, failure.status, { error: failure.code });
    });
  });
  return server;
}

function mergeRelayAndDeskHosts<T extends { deviceId: string; name: string }>(
  relayItems: T[],
  deskEntries: DeskHostRecord[],
): { items: Array<T & { desk?: DeskHostRecord }>; deskHosts: DeskHostRecord[] } {
  const matchedDeskIndices = new Set<number>();
  const deskByLinkId = new Map<string, number>();
  deskEntries.forEach((entry, idx) => {
    if (entry.linkHostId) deskByLinkId.set(entry.linkHostId, idx);
  });

  const norm = (value: string | undefined) => (value ?? "").trim().toLowerCase();
  const findByNameFallback = (hostName: string): number | undefined => {
    const key = norm(hostName);
    if (!key) return undefined;
    const candidates: number[] = [];
    deskEntries.forEach((entry, idx) => {
      if (matchedDeskIndices.has(idx)) return;
      const names = [entry.hostname, entry.fleetNodeId, entry.alias].map(norm).filter(Boolean);
      if (names.includes(key)) candidates.push(idx);
    });
    return candidates.length === 1 ? candidates[0] : undefined;
  };

  const items = relayItems.map(item => {
    let deskIdx = deskByLinkId.get(item.deviceId);
    if (deskIdx === undefined) {
      deskIdx = findByNameFallback(item.name);
    }
    if (deskIdx === undefined) return item;
    matchedDeskIndices.add(deskIdx);
    return { ...item, desk: deskEntries[deskIdx] };
  });

  const deskHosts = deskEntries.filter((_, idx) => !matchedDeskIndices.has(idx));
  return { items, deskHosts };
}

function resolveCallbackUri(req: IncomingMessage, publicOrigin: string | undefined, secure: boolean) {
  if (publicOrigin) return publicOrigin + "/api/auth/oidc/callback";
  const host = req.headers.host?.trim();
  if (!host || !/^[A-Za-z0-9._:\-[\]]+$/.test(host)) throw new HTTPError(400, "invalid_host");
  return (secure ? "https://" : "http://") + host + "/api/auth/oidc/callback";
}

function redirect(res: ServerResponse, location: string) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
  res.end();
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

async function readBody(req: IncomingMessage, { optional = false, allowText = false } = {}) {
  const type = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (!(optional && !type) && type !== "application/json" && !(allowText && type === "text/plain")) {
    throw new HTTPError(415, "unsupported_media_type");
  }
  if (Number(req.headers["content-length"]) > BODY_LIMIT) throw new HTTPError(413, "request_too_large");
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > BODY_LIMIT) throw new HTTPError(413, "request_too_large");
    parts.push(chunk);
  }
  if (length === 0 && optional) return {};
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
    if (value && typeof value === "object" && !Array.isArray(value)) return fields(value);
  } catch { /* Invalid JSON or UTF-8. */ }
  throw new HTTPError(400, "invalid_json");
}

function validId(value: unknown): value is string { return typeof value === "string" && DEVICE_ID.test(value); }

function keyBytes(value: unknown): Buffer | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length === 32 && bytes.toString("base64url") === value) return bytes;
}

function validPublicKey(value: unknown): value is string {
  const bytes = keyBytes(value);
  if (!bytes) return false;
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([X25519_SPKI, bytes]), format: "der", type: "spki" });
    diffieHellman({ publicKey, privateKey: x25519CheckKey }).fill(0);
    return true;
  } catch { return false; }
}

function enrollment(body: Record<string, unknown>) {
  const { deviceId, name, role, platform, identityKey, clientVersion } = fields(body.device);
  if (!validId(body.hostDeviceId) || !validId(deviceId) || role !== "client" ||
      typeof name !== "string" || !name.trim() || Buffer.byteLength(name) > 128 ||
      typeof platform !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(platform) ||
      typeof clientVersion !== "string" || !clientVersion || Buffer.byteLength(clientVersion) > 64 ||
      !validPublicKey(identityKey)) throw new HTTPError(400, "invalid_enrollment");
  return { hostDeviceId: body.hostDeviceId, device: { deviceId, name, role, platform, identityKey, clientVersion } };
}

function revocation(body: Record<string, unknown>) {
  const { clientDeviceId, accountScope, accessToken } = body;
  if (!validId(clientDeviceId) || typeof accountScope !== "string" || !keyBytes(accountScope) || !bearer(accessToken, 16)) return;
  return { clientDeviceId, accountScope, accessToken };
}

function extractInlineScriptCsp(indexPath: string): string | undefined {
  try {
    const html = readFileSync(indexPath, "utf8");
    const hashes: string[] = [];
    for (const m of html.matchAll(/<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (m[1]) {
        hashes.push(`'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
      }
    }
    return hashes.length > 0 ? hashes.join(" ") : undefined;
  } catch {
    return undefined;
  }
}

async function serveAsset(req: IncomingMessage, res: ServerResponse, root: string, path: string) {
  if (path.includes("\\") || path.includes("\0") || path.split("/").some(segment => segment.startsWith("."))) {
    throw new HTTPError(404, "not_found");
  }
  const asset = path === "/assets" || path.startsWith("/assets/") || extname(path) !== "";
  let file = resolve(root, "." + path);
  if (file !== root && !file.startsWith(root + sep)) throw new HTTPError(404, "not_found");
  let info = await stat(file).catch(() => undefined);
  const indexHtmlPath = resolve(root, "index.html");
  if (!info?.isFile()) {
    if (asset || (req.method !== "GET" && req.method !== "HEAD") || req.headers["sec-fetch-dest"] && req.headers["sec-fetch-dest"] !== "document" ||
        req.headers.accept && !/\btext\/html\b|\*\/\*/i.test(req.headers.accept)) throw new HTTPError(404, "not_found");
    file = indexHtmlPath;
    info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) throw new HTTPError(404, "not_found");
  }
  const isImmutable = path.startsWith("/assets/");
  const isBrandAsset = file !== indexHtmlPath && /\.(?:webp|png|svg|ico|webmanifest|woff2)$/i.test(file);
  const cacheControl = isImmutable
    ? "public, max-age=31536000, immutable"
    : isBrandAsset
      ? "public, max-age=86400, stale-while-revalidate=604800"
      : "no-cache";
  const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const ifNoneMatch = req.headers["if-none-match"];
  if (ifNoneMatch && (ifNoneMatch.trim() === "*" || ifNoneMatch.split(",").some(v => v.trim() === etag))) {
    res.writeHead(304, { ETag: etag, "Cache-Control": cacheControl });
    res.end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": cacheControl,
    ETag: etag,
  });
  if (req.method === "HEAD") res.end();
  else await pipeline(createReadStream(file), res);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = readConfig();
  createWebServer(config).listen(config.port, config.listenHost);
}
