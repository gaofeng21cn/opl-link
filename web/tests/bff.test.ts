import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { request as httpRequest } from "node:http";
import test, { type TestContext } from "node:test";
import { x25519 } from "@noble/curves/ed25519";
import { createWebServer, readConfig } from "../dist/server/index.js";
import { listen, mockUpstream, respond } from "./helpers.ts";

const scope = randomBytes(32).toString("base64url");
const hostId = randomUUID();
const device = { deviceId: randomUUID(), role: "client", platform: "web", name: "Test browser", clientVersion: "0.1.0",
  identityKey: Buffer.from(x25519.getPublicKey(randomBytes(32))).toString("base64url") };
const relayAccess = "fixture-relay-access-token";
const verification = "fixture-temporary-token";
const publicOrigin = "https://web.example.test";

async function fixture(t: TestContext, { secure = false, grantSoon = false, legacy = false as boolean | number, relayDataEnabled = undefined as boolean | undefined } = {}) {
  const calls: { url: string; authorization?: string; scope?: string }[] = [];
  let grants = 0;
  const relayOrigin = await listen(t, mockUpstream((req, res, body) => {
    calls.push({ url: req.url!, authorization: req.headers.authorization, scope: req.headers["x-opl-account"] as string });
    if (req.url === "/api/v1/link/account/hosts") {
      return respond(res, 200, { accountScope: scope, items: [{ deviceId: hostId, name: "Fixture", identityKey: device.identityKey, online: true }] });
    }
    if (req.url === "/api/v1/link/account/enroll") {
      assert.deepEqual(body, { hostDeviceId: hostId, device });
      return respond(res, 200, { hostDeviceId: hostId, serverUrl: relayOrigin, accountScope: scope,
        accessToken: relayAccess, refreshToken: "fixture-refresh-token", accessTokenExpiresAt: Date.now() + 60_000,
        refreshTokenExpiresAt: Date.now() + 120_000 });
    }
    if (req.url === "/api/v1/link/account/session/" + device.deviceId && req.method === "DELETE") {
      return respond(res, 200, { status: "disconnected" });
    }
    respond(res, 404, {});
  }));
  const gatewayOrigin = await listen(t, mockUpstream((req, res, body) => {
    if (req.url === "/api/v1/auth/me") {
      assert.equal(req.headers.authorization, "Bearer fixture-gateway-access");
      return respond(res, 200, { code: 0, data: { id: 42, status: "active", email: "fixture@example.test" } });
    }
    if (req.url === "/api/v1/auth/login/2fa") assert.deepEqual(body, { temp_token: verification, totp_code: "012345" });
    else {
      assert.equal(req.url, "/api/v1/auth/login");
      assert.equal(body.password, "fixture-password");
      if (body.email === "2fa@example.test") return respond(res, 200, { code: 0, data: { requires_2fa: true, temp_token: verification } });
    }
    respond(res, 200, { code: 0, data: { access_token: "fixture-gateway-access" } });
  }));
  const cloudOrigin = await listen(t, mockUpstream((req, res, body) => {
    assert.equal(req.headers.authorization, "Bearer fixture-gateway-access");
    assert.deepEqual(body, { service: "link_relay", scope: "device:enroll" });
    if (legacy) return respond(res, typeof legacy === "number" ? legacy : 404, { error: legacy === 503 ? "unavailable" : "unknown_service" });
    grants++;
    respond(res, 200, { service: "link_relay", enabled: true, actor_id: "42", origin: relayOrigin, grant_token: "fixture-grant-" + grants,
      ...(relayDataEnabled !== undefined ? { limits: { relay_data_enabled: relayDataEnabled, turn_enabled: relayDataEnabled } } : {}),
      expires_at: new Date(Date.now() + (grantSoon && grants === 1 ? 15_000 : 60_000)).toISOString() });
  }));
  const staticRoot = await mkdtemp(join(tmpdir(), "opl-web-static-"));
  t.after(() => rm(staticRoot, { recursive: true, force: true }));
  await mkdir(join(staticRoot, "assets"));
  await writeFile(join(staticRoot, "index.html"), "<!doctype html><title>Fixture</title>");
  await writeFile(join(staticRoot, "assets", "fixture.js"), "export {};");
  await writeFile(join(staticRoot, "manifest.webmanifest"), JSON.stringify({ display: "standalone", start_url: "/" }));
  await writeFile(join(staticRoot, "icon-192.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const config = readConfig({ NODE_ENV: "test", OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS: "1",
    OPL_GATEWAY_ORIGIN: gatewayOrigin, OPL_CLOUD_ORIGIN: cloudOrigin, OPL_LINK_RELAY_ORIGIN: relayOrigin,
    OPL_WEB_SESSION_SECRET: randomBytes(32).toString("hex"), ...(secure ? { OPL_WEB_PUBLIC_ORIGIN: publicOrigin } : {}) });
  const options = { staticRoot };
  const base = await listen(t, createWebServer(config, options));
  function request(path: string, body?: unknown, headers: Record<string, string> = {}, origin = base, method?: string) {
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest(origin + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          ...(secure ? { host: new URL(publicOrigin).host, origin: publicOrigin, "x-forwarded-proto": "https" } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers,
        },
      }, async res => {
        try {
          const parts: Buffer[] = [];
          for await (const part of res) parts.push(part);
          const responseHeaders = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          resolve(new Response(Buffer.concat(parts), { status: res.statusCode, headers: responseHeaders }));
        } catch (error) { reject(error); }
      });
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  return { request, calls, relayOrigin, config, options };
}

const loginBody = { email: "fixture@example.test", password: "fixture-password" };
const cookie = (response: Response) => response.headers.getSetCookie()[0].split(";")[0];

test("BFF signs in, refreshes the Cloud grant and shares an encrypted cookie across replicas", async t => {
  const { request, calls, relayOrigin, config, options } = await fixture(t, { secure: true, grantSoon: true });
  assert.equal((await request("/api/auth/me")).status, 401);
  const login = await request("/api/auth/login", loginBody);
  assert.deepEqual(await login.json(), { status: "signed_in", email: loginBody.email, relayOrigin });
  const raw = login.headers.getSetCookie()[0];
  assert.match(raw, /^__Host-opl_link_session=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.ok(raw.length < 4096);
  assert.ok(!raw.includes("fixture-gateway-access"));
  const replica = await listen(t, createWebServer(config, options));
  const auth = { cookie: cookie(login) };
  assert.deepEqual(await (await request("/api/auth/me", undefined, auth, replica)).json(), { signedIn: true, email: loginBody.email, relayOrigin });
  const tampered = auth.cookie.replace(/=(.)/, (_, char) => "=" + (char === "A" ? "B" : "A"));
  assert.equal((await request("/api/auth/me", undefined, { cookie: tampered })).status, 401);
  const hosts = await request("/api/hosts", undefined, auth, replica);
  assert.equal((await hosts.json()).accountScope, scope);
  assert.equal(calls[0].authorization, "Bearer fixture-grant-2");
  const enrollment = await request("/api/enroll", { hostDeviceId: hostId, device }, { cookie: cookie(hosts) });
  assert.equal(enrollment.status, 200);
  assert.equal((await enrollment.json()).deviceId, device.deviceId);
  assert.equal(calls[1].authorization, "Bearer fixture-grant-2");
  const invalid = await request("/api/enroll", { hostDeviceId: hostId, device: { ...device, identityKey: Buffer.alloc(32).toString("base64url") } }, auth);
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 2);
});

test("BFF completes Gateway 2FA and uses an HttpOnly local test cookie", async t => {
  const { request } = await fixture(t);
  const login = await request("/api/auth/login", { ...loginBody, email: "2fa@example.test" });
  assert.deepEqual(await login.json(), { status: "verification_required", tempToken: verification });
  assert.deepEqual(login.headers.getSetCookie(), []);
  const verified = await request("/api/auth/login/2fa", { tempToken: verification, totpCode: "012345" });
  assert.match(cookie(verified), /^opl_link_session=/);
  assert.equal((await verified.json()).status, "signed_in");
});

test("BFF accepts cookie-free text beacon and JSON revocations and clears logout state", async t => {
  const { request, calls } = await fixture(t, { secure: true });
  const payload = { accountScope: scope, accessToken: relayAccess, clientDeviceId: device.deviceId };
  for (const type of ["application/json", "text/plain;charset=UTF-8"]) {
    const revoke = await request("/api/session/revoke", payload, { "content-type": type });
    assert.equal(revoke.status, 200);
  }
  const logout = await request("/api/auth/logout", payload);
  assert.equal(logout.headers.get("clear-site-data"), '"cookies", "storage", "cache"');
  assert.ok(logout.headers.getSetCookie().every(value => value.includes("Max-Age=0")));
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.authorization === "Bearer " + relayAccess && call.scope === scope));
});

test("BFF rejects cross-site API requests before auth, validates Origin and Host, and confines SPA fallback", async t => {
  const { request, relayOrigin } = await fixture(t, { secure: true });
  const crossSite = await request("/api/hosts", undefined, { "sec-fetch-site": "cross-site" });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.headers.get("vary"), "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site");
  assert.equal(crossSite.headers.get("cache-control"), "no-store");
  assert.equal((await request("/api/auth/login", loginBody, { origin: "https://other.example.test" })).status, 403);
  assert.equal((await request("/api/auth/login", loginBody, { host: "other.example.test" })).status, 403);
  assert.equal((await request("/api/auth/login", loginBody, { host: "cloudrun.example.test", "x-forwarded-host": "other.example.test" })).status, 403);
  assert.equal((await request("/api/auth/login", loginBody, { host: "cloudrun.example.test", "x-forwarded-host": new URL(publicOrigin).host })).status, 200);
  const html = await request("/hosts/example");
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-cache");
  const csp = html.headers.get("content-security-policy")!;
  assert.ok(csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'") &&
    csp.includes("connect-src 'self' " + relayOrigin + " " + relayOrigin.replace(/^http/, "ws")));
  assert.equal(html.headers.get("x-frame-options"), "DENY");
  assert.equal(html.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await request("/assets/fixture.js")).headers.get("cache-control"), "public, max-age=31536000, immutable");
  for (const path of ["/assets/missing", "/missing.js", "/api/missing"]) assert.equal((await request(path)).status, 404);
  for (const path of ["/healthz", "/readyz"]) assert.deepEqual(await (await request(path)).json(), { status: "ok" });
  for (const path of ["/", "/hosts/example", "/healthz", "/readyz"]) {
    const headRes = await request(path, undefined, {}, undefined, "HEAD");
    assert.equal(headRes.status, 200);
    assert.equal((await headRes.text()).length, 0);
  }
  assert.equal((await request("/missing.js", undefined, {}, undefined, "HEAD")).status, 404);
});

test("BFF serves PWA manifest and PNG icons, and the public manifest references its icons", async t => {
  const { request } = await fixture(t);
  const manifest = await request("/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get("content-type"), "application/manifest+json");
  assert.equal(manifest.headers.get("cache-control"), "no-cache");
  assert.deepEqual(await manifest.json(), { display: "standalone", start_url: "/" });

  const icon = await request("/icon-192.png");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/png");

  const publicRoot = resolve(import.meta.dirname, "../public");
  const publicManifest = JSON.parse(await readFile(join(publicRoot, "manifest.webmanifest"), "utf8")) as {
    display?: string;
    start_url?: string;
    icons?: { src?: string }[];
  };
  assert.equal(publicManifest.display, "standalone");
  assert.equal(publicManifest.start_url, "/");
  assert.ok(Array.isArray(publicManifest.icons) && publicManifest.icons.length > 0);
  for (const entry of publicManifest.icons) {
    assert.ok(typeof entry.src === "string" && entry.src.startsWith("/"));
    assert.equal((await stat(resolve(publicRoot, "." + entry.src))).isFile(), true);
  }
});

test("BFF legacy and 5xx Cloud fallback is limited to the canonical Relay", async t => {
  const { request, config, options } = await fixture(t, { legacy: true });
  assert.equal((await request("/api/auth/login", loginBody)).status, 403);
  const server = createWebServer({ ...config, relayOrigin: "https://link.medopl.com" }, options);
  const canonical = await listen(t, server);
  const response = await request("/api/auth/login", loginBody, {}, canonical);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).relayOrigin, "https://link.medopl.com");

  const unavailable = await fixture(t, { legacy: 503 });
  assert.equal((await unavailable.request("/api/auth/login", loginBody)).status, 403);
  const canonicalUnavailable = await listen(t, createWebServer({ ...unavailable.config, relayOrigin: "https://link.medopl.com" }, unavailable.options));
  const fallback503 = await unavailable.request("/api/auth/login", loginBody, {}, canonicalUnavailable);
  assert.equal(fallback503.status, 200);
});

test("BFF refuses Web sign-in when grant limits disable relay forwarding", async t => {
  const { request } = await fixture(t, { relayDataEnabled: false });
  const denied = await request("/api/auth/login", loginBody);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "link_relay_not_entitled" });
});
