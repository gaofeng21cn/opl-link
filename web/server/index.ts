import { createPublicKey, diffieHellman, generateKeyPairSync } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bearer, checkedOrigin, fields, GatewayClient, HTTPError, LEGACY_RELAY_ORIGIN } from "./gateway-client.js";
import { securityHeaders } from "./security-headers.js";
import { SessionCookies, sessionSecret } from "./session-cookie.js";

const BODY_LIMIT = 16 * 1024;
const STATIC_ROOT = fileURLToPath(new URL("../client/", import.meta.url));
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

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === "production";
  const allowLoopback = env.OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS === "1";
  if (production && allowLoopback) throw new Error("Loopback upstreams are reserved for tests");
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid PORT");
  return {
    port, production, listenHost: env.OPL_WEB_LISTEN_HOST ?? "0.0.0.0",
    relayOrigin: checkedOrigin(env.OPL_LINK_RELAY_ORIGIN ?? LEGACY_RELAY_ORIGIN, allowLoopback),
    gatewayOrigin: checkedOrigin(env.OPL_GATEWAY_ORIGIN ?? "https://gateway.medopl.com", allowLoopback),
    cloudOrigin: checkedOrigin(env.OPL_CLOUD_ORIGIN ?? "https://cloud.medopl.com", allowLoopback),
    publicOrigin: env.OPL_WEB_PUBLIC_ORIGIN ? checkedOrigin(env.OPL_WEB_PUBLIC_ORIGIN) : undefined,
    secret: sessionSecret(env.OPL_WEB_SESSION_SECRET, production),
  };
}

export function createWebServer(config = readConfig(), options: { staticRoot?: string; fetchImplementation?: typeof fetch } = {}) {
  const gateway = new GatewayClient(config, options.fetchImplementation);
  const cookies = new SessionCookies(config.secret);
  const root = resolve(options.staticRoot ?? STATIC_ROOT);
  const publicHost = config.publicOrigin ? new URL(config.publicOrigin).host : undefined;

  async function route(req: IncomingMessage, res: ServerResponse) {
    const raw = req.url ?? "/";
    const apiPrefix = /^\/api(?:[/?]|%2f|%5c|$)/i.test(raw);
    securityHeaders(res, config.relayOrigin, apiPrefix);
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) throw new HTTPError(400, "invalid_path");
    const url = new URL(raw, "http://local.invalid");
    let path: string;
    try { path = decodeURIComponent(url.pathname); }
    catch { throw new HTTPError(400, "invalid_path"); }
    const api = apiPrefix || path.startsWith("/api/") || path === "/api";
    if (api && !apiPrefix) securityHeaders(res, config.relayOrigin, true);
    if (api) {
      if (req.headers["sec-fetch-site"]?.split(",").some(value => value.trim().toLowerCase() === "cross-site")) {
        throw new HTTPError(403, "cross_site_request");
      }
      for (const name of ["host", "origin", "sec-fetch-site", "x-forwarded-proto", "x-forwarded-host"]) {
        if ((req.headersDistinct[name]?.length ?? 0) > 1) throw new HTTPError(400, "duplicate_request_header");
      }
      if (req.method !== "GET" && publicHost) {
        const rawForwarded = req.headers["x-forwarded-host"];
        const forwardedHost = typeof rawForwarded === "string" ? rawForwarded.toLowerCase() : undefined;
        const effectiveHost = forwardedHost || req.headers.host?.toLowerCase();
        if (effectiveHost !== publicHost || req.headers.origin !== config.publicOrigin) {
          throw new HTTPError(403, "request_origin_rejected");
        }
      }
      if (url.search || path !== url.pathname) throw new HTTPError(404, "not_found");
      const secure = config.production || req.headers["x-forwarded-proto"] === "https" ||
        ("encrypted" in req.socket && req.socket.encrypted === true);
      await handleAPI(req, res, path, secure);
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

  async function handleAPI(req: IncomingMessage, res: ServerResponse, path: string, secure: boolean) {
    switch (req.method + " " + path) {
      case "POST /api/auth/login":
      case "POST /api/auth/login/2fa": {
        const body = await readBody(req);
        let login;
        if (path.endsWith("/2fa")) {
          const totp = typeof body.totpCode === "string" ? body.totpCode.trim() : "";
          if (!bearer(body.tempToken) || !/^\d{6,8}$/.test(totp)) throw new HTTPError(400, "invalid_verification");
          login = await gateway.login({ temp_token: body.tempToken, totp_code: totp });
        } else {
          const email = typeof body.email === "string" ? body.email.trim() : "";
          if (!email || email.length > 320 || typeof body.password !== "string" || !body.password || body.password.length > 4096) {
            throw new HTTPError(400, "invalid_login");
          }
          login = await gateway.login({ email, password: body.password });
        }
        if (login.status === "verification_required") return json(res, 200, login);
        cookies.write(res, secure, login.session);
        const { email, relayOrigin } = login.session;
        return json(res, 200, { status: "signed_in", email, relayOrigin });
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
      case "GET /api/hosts":
      case "POST /api/enroll": {
        const session = cookies.read(req, secure);
        if (!session || session.relayOrigin !== config.relayOrigin) throw new HTTPError(401, "session_required");
        if (path === "/api/auth/me") {
          return json(res, 200, { signedIn: true, email: session.email, relayOrigin: session.relayOrigin });
        }
        const request = path === "/api/enroll" ? enrollment(await readBody(req)) : undefined;
        const active = await gateway.refreshGrant(session);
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
        const data = await gateway.relay("/api/v1/link/account/hosts", "GET", active.grantToken, undefined, active.accountScope);
        if (!keyBytes(data.accountScope) || (active.accountScope && data.accountScope !== active.accountScope) || !Array.isArray(data.items)) {
          throw new HTTPError(502, "invalid_relay_directory");
        }
        const items = data.items.map(value => {
          const { deviceId, name, identityKey, lastSeenAt, online } = fields(value);
          if (!validId(deviceId) || typeof name !== "string" || typeof online !== "boolean" ||
              !keyBytes(identityKey) || (lastSeenAt != null && !Number.isSafeInteger(lastSeenAt))) {
            throw new HTTPError(502, "invalid_relay_host");
          }
          return { deviceId, name, identityKey, lastSeenAt: lastSeenAt ?? null, online };
        });
        return json(res, 200, { accountScope: data.accountScope, relayOrigin: config.relayOrigin, items });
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

async function serveAsset(req: IncomingMessage, res: ServerResponse, root: string, path: string) {
  if (path.includes("\\") || path.includes("\0") || path.split("/").some(segment => segment.startsWith("."))) {
    throw new HTTPError(404, "not_found");
  }
  const asset = path === "/assets" || path.startsWith("/assets/") || extname(path) !== "";
  let file = resolve(root, "." + path);
  if (file !== root && !file.startsWith(root + sep)) throw new HTTPError(404, "not_found");
  let info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) {
    if (asset || (req.method !== "GET" && req.method !== "HEAD") || req.headers["sec-fetch-dest"] && req.headers["sec-fetch-dest"] !== "document" ||
        req.headers.accept && !/\btext\/html\b|\*\/\*/i.test(req.headers.accept)) throw new HTTPError(404, "not_found");
    file = resolve(root, "index.html");
    info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) throw new HTTPError(404, "not_found");
  }
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (req.method === "HEAD") res.end();
  else await pipeline(createReadStream(file), res);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = readConfig();
  createWebServer(config).listen(config.port, config.listenHost);
}
