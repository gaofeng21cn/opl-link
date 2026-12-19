import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { request as httpRequest } from "node:http";
import test, { type TestContext } from "node:test";
import { x25519 } from "@noble/curves/ed25519";
import { createWebServer, readConfig } from "../dist/server/index.js";
import { listen, listenMockOidcCloud, mockUpstream, respond } from "./helpers.ts";

const scope = randomBytes(32).toString("base64url");
const hostId = randomUUID();
const device = {
  deviceId: randomUUID(),
  role: "client",
  platform: "web",
  name: "Test browser",
  clientVersion: "0.1.0",
  identityKey: Buffer.from(x25519.getPublicKey(randomBytes(32))).toString("base64url"),
};
const relayAccess = "fixture-relay-access-token";
const publicOrigin = "https://web.example.test";
const email = "fixture@example.test";

async function fixture(
  t: TestContext,
  {
    secure = false,
    grantSoon = false,
    accessTokenExpiresInSec = 900,
    omitIdTokenEmail = false,
    grantStatus = undefined as number | undefined,
    relayDataEnabled = undefined as boolean | undefined,
    accountSummaryStatus = undefined as number | undefined,
  } = {},
) {
  const calls: { url: string; authorization?: string; scope?: string }[] = [];
  const relayOrigin = await listen(t, mockUpstream((req, res, body) => {
    calls.push({ url: req.url!, authorization: req.headers.authorization, scope: req.headers["x-opl-account"] as string });
    if (req.url === "/api/v1/link/account/hosts") {
      return respond(res, 200, { accountScope: scope, items: [{ deviceId: hostId, name: "Fixture", platform: "darwin", identityKey: device.identityKey, online: true }] });
    }
    if (req.url === "/api/v1/link/account/enroll") {
      assert.deepEqual(body, { hostDeviceId: hostId, device });
      return respond(res, 200, {
        hostDeviceId: hostId,
        serverUrl: relayOrigin,
        accountScope: scope,
        accessToken: relayAccess,
        refreshToken: "fixture-refresh-token",
        accessTokenExpiresAt: Date.now() + 60_000,
        refreshTokenExpiresAt: Date.now() + 120_000,
      });
    }
    if (req.url === "/api/v1/link/account/session/" + device.deviceId && req.method === "DELETE") {
      return respond(res, 200, { status: "disconnected" });
    }
    respond(res, 404, {});
  }));

  const oidc = await listenMockOidcCloud(t, {
    relayOrigin,
    email,
    omitIdTokenEmail,
    accessTokenExpiresInSec,
    grantSoon,
    grantStatus,
    relayDataEnabled,
    accountSummaryStatus,
  });

  const staticRoot = await mkdtemp(join(tmpdir(), "opl-web-static-"));
  t.after(() => rm(staticRoot, { recursive: true, force: true }));
  await mkdir(join(staticRoot, "assets"));
  await writeFile(join(staticRoot, "index.html"), "<!doctype html><title>Fixture</title>");
  await writeFile(join(staticRoot, "assets", "fixture.js"), "export {};");
  await writeFile(join(staticRoot, "manifest.webmanifest"), JSON.stringify({ display: "standalone", start_url: "/" }));
  await writeFile(join(staticRoot, "icon-192.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const config = readConfig({
    NODE_ENV: "test",
    OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS: "1",
    OPL_CLOUD_ORIGIN: oidc.cloudOrigin,
    OPL_LINK_RELAY_ORIGIN: relayOrigin,
    OPL_WEB_SESSION_SECRET: randomBytes(32).toString("hex"),
    ...(secure ? { OPL_WEB_PUBLIC_ORIGIN: publicOrigin } : {}),
  });
  const options = { staticRoot };
  const base = await listen(t, createWebServer(config, options));

  function request(path: string, body?: unknown, headers: Record<string, string> = {}, origin = base, method?: string) {
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest(origin + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          ...(secure ? { host: new URL(publicOrigin).host, origin: publicOrigin, "x-forwarded-proto": "https" } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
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

  async function completeOidcLogin(returnTo?: string, callbackHeaders: Record<string, string> = {}) {
    const startPath = returnTo ? `/api/auth/oidc/login?return_to=${encodeURIComponent(returnTo)}` : "/api/auth/oidc/login";
    const start = await request(startPath);
    assert.equal(start.status, 302);
    const txCookie = start.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    assert.ok(txCookie.includes("opl_link_oidc_tx="));
    const { code, state } = oidc.issueAuthCode(start.headers.get("location") ?? "");
    return request(
      `/api/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      undefined,
      { cookie: txCookie, ...callbackHeaders },
    );
  }

  return { baseUrl: base, request, completeOidcLogin, oidc, calls, relayOrigin, config, options };
}

function findSessionCookie(response: Response): string {
  const match = response.headers.getSetCookie().find(c => c.includes("opl_link_session=") && !c.includes("Max-Age=0"));
  assert.ok(match, "Expected session Set-Cookie header");
  return match;
}

const sessionHeader = (response: Response) => findSessionCookie(response).split(";")[0];

test("BFF signs in via OIDC PKCE, rotates OIDC tokens & Cloud grants, and shares an encrypted __Host- cookie across replicas", async t => {
  const { request, completeOidcLogin, oidc, calls, relayOrigin, config, options } = await fixture(t, {
    secure: true,
    grantSoon: true,
    accessTokenExpiresInSec: 30,
  });
  assert.equal((await request("/api/auth/me")).status, 401);

  const login = await completeOidcLogin("/hosts/work", {
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), "/hosts/work");
  const raw = findSessionCookie(login);
  assert.match(raw, /^__Host-opl_link_session=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.ok(raw.length < 4096);
  assert.ok(!raw.includes("fixture-oidc-access"));

  const replica = await listen(t, createWebServer(config, options));
  const auth = { cookie: sessionHeader(login) };
  assert.deepEqual(await (await request("/api/auth/me", undefined, auth, replica)).json(), {
    signedIn: true,
    email,
    relayOrigin,
  });

  const tampered = auth.cookie.replace(/=(.)/, (_, char) => "=" + (char === "A" ? "B" : "A"));
  assert.equal((await request("/api/auth/me", undefined, { cookie: tampered })).status, 401);

  const hosts = await request("/api/hosts", undefined, auth, replica);
  const hostsBody = await hosts.json();
  assert.equal(hostsBody.accountScope, scope);
  assert.equal(hostsBody.items[0].platform, "darwin");
  assert.equal(calls[0].authorization, "Bearer fixture-grant-2");
  assert.deepEqual(oidc.stats(), { grants: 2, tokenRefreshes: 1 });

  const enrollment = await request("/api/enroll", { hostDeviceId: hostId, device }, { cookie: sessionHeader(hosts) });
  assert.equal(enrollment.status, 200);
  assert.equal((await enrollment.json()).deviceId, device.deviceId);
  assert.equal(calls[1].authorization, "Bearer fixture-grant-2");

  const invalid = await request(
    "/api/enroll",
    { hostDeviceId: hostId, device: { ...device, identityKey: Buffer.alloc(32).toString("base64url") } },
    auth,
  );
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 2);
});

test("BFF falls back to /oauth2/userinfo when ID token omits email, uses local HTTP cookie, and returns 410 on legacy password routes", async t => {
  const { request, completeOidcLogin } = await fixture(t, { omitIdTokenEmail: true });
  const login = await completeOidcLogin("//evil.example.test");
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), "/");
  assert.match(sessionHeader(login), /^opl_link_session=/);
  const me = await request("/api/auth/me", undefined, { cookie: sessionHeader(login) });
  assert.equal((await me.json()).email, email);

  const legacyLogin = await request("/api/auth/login", { email, password: "ignored" });
  assert.equal(legacyLogin.status, 410);
  assert.deepEqual(await legacyLogin.json(), { error: "password_login_disabled" });
  const legacy2fa = await request("/api/auth/login/2fa", { tempToken: "ignored", totpCode: "012345" });
  assert.equal(legacy2fa.status, 410);
  assert.deepEqual(await legacy2fa.json(), { error: "password_login_disabled" });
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
  const crossSiteCorsCallback = await request("/api/auth/oidc/callback?code=a&state=b", undefined, {
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "cors",
  });
  assert.equal(crossSiteCorsCallback.status, 403);
  assert.equal((await request("/api/auth/logout", {}, { origin: "https://other.example.test" })).status, 403);
  assert.equal((await request("/api/auth/logout", {}, { host: "other.example.test" })).status, 403);
  assert.equal((await request("/api/auth/logout", {}, { host: "cloudrun.example.test", "x-forwarded-host": "other.example.test" })).status, 403);
  assert.equal((await request("/api/auth/logout", {}, { host: "cloudrun.example.test", "x-forwarded-host": new URL(publicOrigin).host })).status, 200);
  const html = await request("/hosts/example");
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-cache");
  const csp = html.headers.get("content-security-policy")!;
  assert.ok(csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'") &&
    csp.includes("connect-src 'self' " + relayOrigin + " " + relayOrigin.replace(/^http/, "ws")));
  assert.equal(html.headers.get("x-frame-options"), "DENY");
  assert.equal(html.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await request("/assets/fixture.js")).headers.get("cache-control"), "public, max-age=31536000, immutable");
  for (const path of ["/assets/missing", "/missing.js", "/api/missing", "/api/hosts?extra=1"]) {
    assert.equal((await request(path)).status, 404);
  }
  for (const path of ["/healthz", "/readyz"]) assert.deepEqual(await (await request(path)).json(), { status: "ok" });
  for (const path of ["/", "/hosts/example", "/healthz", "/readyz"]) {
    const headRes = await request(path, undefined, {}, undefined, "HEAD");
    assert.equal(headRes.status, 200);
    assert.equal((await headRes.text()).length, 0);
  }
  assert.equal((await request("/missing.js", undefined, {}, undefined, "HEAD")).status, 404);
});

test("BFF serves PWA manifest and PNG icons, and the public manifest references its icons", async t => {
  const { baseUrl, request } = await fixture(t);
  const manifest = await request("/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get("content-type"), "application/manifest+json");
  assert.equal(manifest.headers.get("cache-control"), "public, max-age=86400, stale-while-revalidate=604800");
  assert.deepEqual(await manifest.json(), { display: "standalone", start_url: "/" });

  const icon = await request("/icon-192.png");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/png");
  assert.equal(icon.headers.get("cache-control"), "public, max-age=86400, stale-while-revalidate=604800");
  const iconEtag = icon.headers.get("etag");
  assert.ok(iconEtag);
  const icon304 = await new Promise<{ status: number; etag: string | undefined }>((resolve, reject) => {
    const req = httpRequest(baseUrl + "/icon-192.png", { method: "GET", headers: { "if-none-match": iconEtag } }, res => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, etag: res.headers.etag as string | undefined }));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(icon304.status, 304);
  assert.equal(icon304.etag, iconEtag);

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

test("BFF fails closed without leaking OIDC tokens when Cloud service-grant returns 403 or 503", async t => {
  const denied403 = await fixture(t, { grantStatus: 403 });
  const res403 = await denied403.completeOidcLogin();
  assert.equal(res403.status, 302);
  assert.equal(res403.headers.get("location"), "/?auth_error=link_service_not_entitled");
  assert.ok(res403.headers.getSetCookie().every(c => c.includes("Max-Age=0")));

  const unavailable503 = await fixture(t, { grantStatus: 503 });
  const res503 = await unavailable503.completeOidcLogin();
  assert.equal(res503.status, 302);
  assert.equal(res503.headers.get("location"), "/?auth_error=upstream_unavailable");
  assert.ok(res503.headers.getSetCookie().every(c => c.includes("Max-Age=0")));
});

test("BFF redirects with specific auth_error on relay_data_enabled=false, state mismatch, or user cancellation", async t => {
  const { request, completeOidcLogin } = await fixture(t, { relayDataEnabled: false });
  const denied = await completeOidcLogin();
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get("location"), "/?auth_error=link_relay_not_entitled");

  const stateMismatch = await request("/api/auth/oidc/callback?code=abc&state=wrong");
  assert.equal(stateMismatch.status, 302);
  assert.equal(stateMismatch.headers.get("location"), "/?auth_error=oidc_state_invalid");

  const cancelled = await request("/api/auth/oidc/callback?error=access_denied");
  assert.equal(cancelled.status, 302);
  assert.equal(cancelled.headers.get("location"), "/?auth_error=oidc_denied");
});

test("BFF serves /api/account/summary, fails open when Cloud summary is unavailable, and supports unified link.medopl.com origin", async t => {
  const full = await fixture(t, { secure: true });
  const loginFull = await full.completeOidcLogin();
  const resFull = await full.request("/api/account/summary", undefined, { cookie: sessionHeader(loginFull) });
  assert.equal(resFull.status, 200);
  const bodyFull = await resFull.json();
  assert.equal(bodyFull.account.email, email);
  assert.equal(bodyFull.origins.link, "https://link.medopl.com");
  assert.equal(bodyFull.entitlements.linkRemote.enabled, true);

  const degraded = await fixture(t, { secure: true, accountSummaryStatus: 503 });
  const loginDegraded = await degraded.completeOidcLogin();
  const resDegraded = await degraded.request("/api/account/summary", undefined, { cookie: sessionHeader(loginDegraded) });
  assert.equal(resDegraded.status, 200);
  const bodyDegraded = await resDegraded.json();
  assert.equal(bodyDegraded.account.email, email);
  assert.equal(bodyDegraded.origins.link, "https://link.medopl.com");
  assert.equal(bodyDegraded.entitlements.linkRemote.available, false);

  const unifiedConfig = readConfig({
    NODE_ENV: "production",
    OPL_WEB_PUBLIC_ORIGIN: "https://link.medopl.com",
    OPL_LINK_RELAY_ORIGIN: "https://link.medopl.com",
    OPL_CLOUD_ORIGIN: "https://cloud.medopl.com",
    OPL_OIDC_CLIENT_SECRET: "prod-secret-fixture",
    OPL_WEB_SESSION_SECRET: randomBytes(32).toString("hex"),
    OPL_APP_VERSION: "2.1.0",
    OPL_BUILD_ID: "2.1.0+testsha12345",
  });
  assert.equal(unifiedConfig.publicOrigin, "https://link.medopl.com");
  assert.equal(unifiedConfig.relayOrigin, "https://link.medopl.com");
  assert.equal(unifiedConfig.oidcRedirectUri, "https://link.medopl.com/api/auth/oidc/callback");
  assert.equal(unifiedConfig.version, "2.1.0");
  assert.equal(unifiedConfig.buildId, "2.1.0+testsha12345");

  const pkgVersion = JSON.parse(await readFile(resolve(import.meta.dirname, "../package.json"), "utf8")).version as string;
  const defaultConfig = readConfig({ OPL_OIDC_CLIENT_SECRET: "test-secret" });
  assert.equal(defaultConfig.version, pkgVersion);

  const versionRes = await full.request("/api/version");
  assert.equal(versionRes.status, 200);
  assert.equal(versionRes.headers.get("cache-control"), "no-store");
  const versionBody = await versionRes.json();
  assert.equal(versionBody.version, pkgVersion);
  assert.equal(typeof versionBody.buildId, "string");
  assert.ok(versionBody.buildId.length > 0);
});

test("BFF correlates OPL Desk directory hosts, fails open when Desk is unavailable, and proxies POST /api/hosts/wake", async t => {
  const wakeRequests: string[] = [];
  let deskDirectoryStatus = 200;
  let deskWakeStatus = 200;
  const deskOrigin = await listen(t, mockUpstream((req, res) => {
    if (req.method === "GET" && req.url === "/api/directory/hosts") {
      if (deskDirectoryStatus !== 200) return respond(res, deskDirectoryStatus, { detail: "unavailable" });
      return respond(res, 200, {
        ok: true,
        hosts: [
          {
            device_id: "504739572",
            protocol: "crossdesk",
            alias: "M5 Pro Mac mini",
            group_name: "家庭主机",
            fleet_node_id: "gaofeng-mini-m5pro",
            site: "home",
            wol_target: "",
            wol_relay_id: "",
            wol_configured: false,
            hardware_summary: "Apple M5 Pro · 64GB · macOS",
            availability_policy: "always_on",
            managed_source: "manual",
            hostname: "gaofeng-mini-m5pro",
            link_host_id: hostId,
            rustdesk_id: "113359853",
            online: true,
            password: "must-never-appear-in-bff-output",
          },
          {
            device_id: "772590003",
            protocol: "crossdesk",
            alias: "4090 工作站",
            group_name: "家庭主机",
            fleet_node_id: "gaofeng-workstation",
            site: "home",
            wol_target: "gaofeng-workstation",
            wol_relay_id: "home",
            wol_configured: true,
            hardware_summary: "RTX 4090 · Windows / WSL2",
            availability_policy: "on_demand",
            managed_source: "fleet_sync",
            hostname: "gaofeng-workstation",
            link_host_id: "",
            rustdesk_id: "",
            online: false,
          },
        ],
      });
    }
    const wakeMatch = req.method === "POST" ? req.url?.match(/^\/api\/directory\/hosts\/([^/]+)\/wake$/) : null;
    if (wakeMatch) {
      const hostKey = decodeURIComponent(wakeMatch[1]);
      wakeRequests.push(hostKey);
      if (deskWakeStatus !== 200) return respond(res, deskWakeStatus, { detail: "not configured" });
      return respond(res, 200, {
        ok: true,
        device_id: "772590003",
        fleet_node_id: hostKey,
        wol_target: "gaofeng-workstation",
        wol_relay_id: "home",
        relay: { ok: true, relay: "opl-fleet-bridge" },
      });
    }
    respond(res, 404, {});
  }));

  const relayOrigin = await listen(t, mockUpstream((req, res) => {
    if (req.url === "/api/v1/link/account/hosts") {
      return respond(res, 200, {
        accountScope: scope,
        items: [{ deviceId: hostId, name: "Fixture", platform: "darwin", identityKey: device.identityKey, online: true }],
      });
    }
    respond(res, 404, {});
  }));

  const oidc = await listenMockOidcCloud(t, { relayOrigin, deskOrigin, email });
  const staticRoot = await mkdtemp(join(tmpdir(), "opl-web-desk-static-"));
  t.after(() => rm(staticRoot, { recursive: true, force: true }));
  await mkdir(join(staticRoot, "assets"));
  await writeFile(join(staticRoot, "index.html"), "<!doctype html><title>Fixture</title>");

  const config = readConfig({
    NODE_ENV: "test",
    OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS: "1",
    OPL_CLOUD_ORIGIN: oidc.cloudOrigin,
    OPL_LINK_RELAY_ORIGIN: relayOrigin,
    OPL_LINK_DESK_ORIGIN: deskOrigin,
    OPL_WEB_PUBLIC_ORIGIN: publicOrigin,
    OPL_WEB_SESSION_SECRET: randomBytes(32).toString("hex"),
  });
  const base = await listen(t, createWebServer(config, { staticRoot }));
  const request = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Promise<Response>((resolve, reject) => {
      const req = httpRequest(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          host: new URL(publicOrigin).host,
          "x-forwarded-proto": "https",
          ...(body === undefined ? {} : { origin: publicOrigin, "content-type": "application/json" }),
          ...headers,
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

  const start = await request("/api/auth/oidc/login");
  const txCookie = start.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { code, state } = oidc.issueAuthCode(start.headers.get("location") ?? "");
  const login = await request(`/api/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, undefined, { cookie: txCookie });
  const cookie = sessionHeader(login);

  const hostsRes = await request("/api/hosts", undefined, { cookie });
  assert.equal(hostsRes.status, 200);
  const hostsBody = await hostsRes.json();
  assert.equal(hostsBody.deskOrigin, deskOrigin);
  assert.equal(hostsBody.items.length, 1);
  assert.equal(hostsBody.items[0].desk.fleetNodeId, "gaofeng-mini-m5pro");
  assert.equal(hostsBody.items[0].desk.site, "home");
  assert.equal(hostsBody.items[0].desk.password, undefined);
  assert.equal(hostsBody.deskHosts.length, 1);
  assert.equal(hostsBody.deskHosts[0].fleetNodeId, "gaofeng-workstation");
  assert.equal(hostsBody.deskHosts[0].wolConfigured, true);

  assert.equal((await request("/api/hosts/wake", { hostKey: "gaofeng-workstation" })).status, 401);
  assert.equal((await request("/api/hosts/wake", { hostKey: "../bad" }, { cookie })).status, 400);

  const wakeOk = await request("/api/hosts/wake", { hostKey: "gaofeng-workstation" }, { cookie });
  assert.equal(wakeOk.status, 200);
  const wakeBody = await wakeOk.json();
  assert.equal(wakeBody.ok, true);
  assert.equal(wakeBody.wolTarget, "gaofeng-workstation");
  assert.deepEqual(wakeRequests, ["gaofeng-workstation"]);

  deskWakeStatus = 409;
  assert.equal((await request("/api/hosts/wake", { hostKey: "gaofeng-workstation" }, { cookie })).status, 409);

  // Desk directory failure must fail open so Relay hosts still load cleanly
  deskDirectoryStatus = 503;
  const degradedHosts = await request("/api/hosts", undefined, { cookie });
  assert.equal(degradedHosts.status, 200);
  const degradedBody = await degradedHosts.json();
  assert.equal(degradedBody.items.length, 1);
  assert.equal(degradedBody.items[0].desk, undefined);
  assert.deepEqual(degradedBody.deskHosts, []);
});

test("BFF computes SHA-256 script-src CSP hash from inline boot script and serves ETag 304 on HTML", async t => {
  const staticRoot = await mkdtemp(join(tmpdir(), "opl-web-inline-"));
  t.after(() => rm(staticRoot, { recursive: true, force: true }));
  const inlineCode = "document.documentElement.dataset.theme='dark';";
  const expectedSha = `'sha256-${createHash("sha256").update(inlineCode, "utf8").digest("base64")}'`;
  await writeFile(join(staticRoot, "index.html"), `<!doctype html><head><script>${inlineCode}</script></head><body></body>`);

  const config = readConfig({
    NODE_ENV: "test",
    OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS: "1",
    OPL_CLOUD_ORIGIN: "http://127.0.0.1:65432",
    OPL_LINK_RELAY_ORIGIN: "http://127.0.0.1:65433",
    OPL_WEB_SESSION_SECRET: randomBytes(32).toString("hex"),
  });
  const base = await listen(t, createWebServer(config, { staticRoot }));
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: Headers; body: string }>((resolve, reject) => {
      const req = httpRequest(base + path, { method: "GET", headers }, async res => {
        try {
          const parts: Buffer[] = [];
          for await (const part of res) parts.push(part);
          const responseHeaders = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          resolve({ status: res.statusCode ?? 0, headers: responseHeaders, body: Buffer.concat(parts).toString("utf8") });
        } catch (error) { reject(error); }
      });
      req.on("error", reject);
      req.end();
    });

  const htmlRes = await get("/");
  assert.equal(htmlRes.status, 200);
  const csp = htmlRes.headers.get("content-security-policy") || "";
  assert.ok(csp.includes(`script-src 'self' ${expectedSha}`), `Expected CSP inline hash ${expectedSha}, got: ${csp}`);
  const etag = htmlRes.headers.get("etag");
  assert.ok(etag);
  const notModified = await get("/", { "if-none-match": etag });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get("etag"), etag);
  assert.equal(notModified.body, "");
});
