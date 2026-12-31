import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import WebSocket from "ws";
import { createWebServer, readConfig } from "../dist/server/index.js";
import { BrowserSession, type SocketFactory, type OwnerEvent } from "../src/protocol/index.ts";
import { eventually, listen, listenMockOidcCloud, mockUpstream, respond } from "./helpers.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const email = "interop@example.test";
const accountToken = "fixture-interop-account-token";

test("browser falls back to Relay on one socket and uses the real Host after link replacement", { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "opl-link-web-interop-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, "dist", "interop.mjs");
  await mkdir(join(directory, "dist"), { recursive: true });
  const vendorOut = join(directory, "vendor/dsh-remote");
  const vendorSrc = fileURLToPath(new URL("./fixtures/vendor/dsh-remote", import.meta.url));
  await mkdir(vendorOut, { recursive: true });
  for (const entry of await readdir(vendorSrc)) {
    if (entry.endsWith(".gz")) {
      await writeFile(join(vendorOut, entry.slice(0, -3)), gunzipSync(await readFile(join(vendorSrc, entry))));
    } else {
      await cp(join(vendorSrc, entry), join(vendorOut, entry), { recursive: true });
    }
  }
  await cp(fileURLToPath(new URL("./fixtures/host-interop.bundle.mjs", import.meta.url)), output);
  await symlink(join(repo, "web/node_modules"), join(directory, "node_modules"), "dir");
  const { createLinkCompanion, createLinkInternet, MultiHarnessRouter, createRelayService } =
    await import(pathToFileURL(output).href);

  const keyFile = join(directory, "key.pem");
  const certFile = join(directory, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyFile, "-out", certFile],
  { stdio: "ignore" });
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile, "utf8")]);
  const priorCAs = getCACertificates("default");
  setDefaultCACertificates([...priorCAs, cert]);
  t.after(() => setDefaultCACertificates(priorCAs));
  const relayListener = createServer({ key, cert });
  const relayOrigin = await listen(t, relayListener, "https");
  const gatewayOrigin = await listen(t, mockUpstream((req, res) => {
    if (req.url === "/api/v1/auth/login") {
      return respond(res, 200, { code: 0, data: { access_token: accountToken } });
    }
    assert.equal(req.url, "/api/v1/auth/me");
    assert.equal(req.headers.authorization, "Bearer " + accountToken);
    respond(res, 200, { code: 0, data: { id: 42, email, status: "active", role: "user" } });
  }));
  const relay = createRelayService({
    publicOrigin: relayOrigin, gatewayOrigin, allowInsecureLoopbackForTests: true,
    dataDir: join(directory, "relay"), serverSecret: randomBytes(32), logLevel: "silent",
  });
  t.after(() => relay.close());
  relayListener.on("request", (...args) => relay.server.emit("request", ...args));
  relayListener.on("upgrade", (...args) => relay.server.emit("upgrade", ...args));

  const threadId = "fixture-thread";
  const turnId = "fixture-turn";
  const outputText = randomBytes(90_000).toString("base64");
  const thread = {
    id: threadId, name: "Host interop", preview: "Fixture", cwd: directory, workspace: directory,
    createdAt: 1, updatedAt: 2, archived: false, status: { type: "idle" },
    turns: [{ id: turnId, status: "completed", items: [{ id: "fixture-item", type: "commandExecution", command: "fixture", aggregatedOutput: outputText }] }],
  };
  let starts = 0;
  const adapter = Object.assign(new EventEmitter(), {
    descriptor: () => ({ id: "codex", kind: "codex", name: "Fixture Codex", mode: "readwrite", online: true, capabilities: [] }),
    start: async () => {}, stop: async () => {},
    listThreads: async () => ({ data: [thread] }),
    readThread: async (id: string) => { assert.equal(id, threadId); return thread; },
    startTurn: async (input: unknown) => {
      assert.deepEqual(input, { threadId, prompt: "继续", cwd: undefined, model: undefined, reasoningEffort: undefined, inputs: undefined });
      starts++;
      return { threadId, turnId: "new-turn", accepted: true };
    },
  });
  const router = new MultiHarnessRouter([adapter], directory);
  let companion: Awaited<ReturnType<typeof createLinkCompanion>>;
  const hostData = join(directory, "host");
  const internet = await createLinkInternet({
    dataDir: hostData, origin: relayOrigin, hostName: "Interop Host",
    rtcFactoryProvider: async () => undefined,
    handle: (...args: unknown[]) => companion.handle(...args),
  });
  t.after(() => internet.close());
  companion = await createLinkCompanion({ hostCore: router, dataDir: hostData, internet, hostName: "  Verified Interop Host  ", heartbeatMs: 100 });
  t.after(() => companion.close());
  // Custom origins consume the Host's normal credential-file entry point.
  const identity = JSON.parse(await readFile(join(hostData, "remote", "device.json"), "utf8"));
  const persisted = await (async () => {
    const registration = await fetch(relayOrigin + "/api/v1/devices/register", {
      method: "POST", headers: { authorization: "Bearer " + accountToken, "content-type": "application/json" },
      body: JSON.stringify({ v: 1, device: { deviceId: identity.deviceId, name: "Interop Host", identityKey: identity.publicKey,
        role: "host", platform: process.platform, clientVersion: "0.1.0" } }),
    });
    assert.equal(registration.status, 200, await registration.clone().text());
    return { ...await registration.json(), schema: "opl_link_remote_credentials.v1", role: "host",
      deviceId: identity.deviceId, identityKey: identity.publicKey };
  })();
  await writeFile(join(hostData, "link-host-credentials.json"), JSON.stringify(persisted), { mode: 0o600 });
  await internet.start();

  const oidc = await listenMockOidcCloud(t, {
    relayOrigin,
    email,
    grantTokenOverride: accountToken,
  });
  const bff = await listen(t, createWebServer(readConfig({
    NODE_ENV: "test",
    OPL_WEB_ALLOW_LOOPBACK_UPSTREAMS: "1",
    OPL_LINK_RELAY_ORIGIN: relayOrigin,
    OPL_CLOUD_ORIGIN: oidc.cloudOrigin,
  })));
  let cookie = "";
  let wireCount = 0;
  let socketCount = 0;
  let helloCount = 0;
  let rtcClosed = false;
  const acceptedIds: string[] = [];
  const replacedIds: string[] = [];
  const socketFactory: SocketFactory = (url, protocols) => {
    assert.deepEqual(protocols, ["opl-link.v1", "opl-account." + persisted.accountScope]);
    const socket = new WebSocket(url, { headers: { "X-OPL-Account": persisted.accountScope }, perMessageDeflate: false });
    socketCount++;
    socket.on("message", bytes => {
      const frame = JSON.parse(bytes.toString());
      if (frame.type === "hello.ack") helloCount++;
      if (frame.type === "connect.accepted") acceptedIds.push(frame.payload.connectionId);
      if (frame.type === "error" && frame.payload.code === "CONNECTION_REPLACED") replacedIds.push(frame.payload.connectionId);
      if (frame.type === "relay") wireCount++;
    });
    return socket as unknown as ReturnType<SocketFactory>;
  };
  const session = new BrowserSession({
    fetchImplementation: async (path, init) => {
      const headers = new Headers(init?.headers);
      if (cookie) headers.set("cookie", cookie);
      const response = await fetch(bff + path, { ...init, headers });
      const issued = response.headers.getSetCookie().find(c => c.includes("opl_link_session=") && !c.includes("Max-Age=0"));
      if (issued) cookie = issued.split(";")[0];
      return response;
    },
    socketFactory,
    allowWebRTC: true,
    directNegotiateTimeoutMs: 150,
    peerFactory: () => ({
      createDataChannel: () => ({ readyState: "connecting", close() {} }),
      createOffer: async () => ({ type: "offer", sdp: "v=0\r\n" }),
      setLocalDescription: async () => {},
      close() { rtcClosed = true; },
    }) as unknown as RTCPeerConnection,
  });
  const liveModes: string[] = [];
  const offStats = session.subscribeTransportStats(() => {
    const cur = session.transportStats();
    liveModes.push(`${cur.state}:${cur.mode}`);
  });
  t.after(() => offStats());
  t.after(() => session.logout().catch(() => {}));

  const startRes = await fetch(bff + session.oidcLoginUrl(), { redirect: "manual" });
  assert.equal(startRes.status, 302);
  const txCookie = startRes.headers.getSetCookie()[0].split(";")[0];
  const { code, state } = oidc.issueAuthCode(startRes.headers.get("location") ?? "");
  const cbRes = await fetch(`${bff}/api/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    headers: { cookie: txCookie },
  });
  assert.equal(cbRes.status, 302);
  const sessionCookie = cbRes.headers.getSetCookie().find(c => c.includes("opl_link_session=") && !c.includes("Max-Age=0"));
  assert.ok(sessionCookie);
  cookie = sessionCookie.split(";")[0];
  assert.deepEqual(await session.checkSession(), { signedIn: true, email, relayOrigin });

  const host = await eventually(async () => (await session.fetchHosts()).items.find(item => item.online));
  assert.equal(host.deviceId, identity.deviceId);
  assert.equal(host.name, "Interop Host");
  assert.equal(session.getVerifiedHostName(host.deviceId), undefined);
  const credentials = await session.enrollHost(host.deviceId);
  const api = await session.connectHost(host.deviceId);
  assert.equal(socketCount, 1);
  assert.equal(helloCount, 1);
  assert.equal(rtcClosed, true);
  assert.equal(acceptedIds.length, 2);
  assert.notEqual(acceptedIds[0], acceptedIds[1]);
  assert.deepEqual(replacedIds, [acceptedIds[0]]);
  assert.ok(liveModes.includes("connected:relay"));
  assert.equal(session.transportStats(host.deviceId).state, "connected");
  assert.equal(session.transportStats(host.deviceId).mode, "relay");
  t.after(() => api.close());
  const bootstrap = await api.bootstrap();
  assert.equal(bootstrap.schema, "opl_link_studio_wire.v2");
  assert.equal(bootstrap.host.id, identity.deviceId);
  assert.equal(bootstrap.host.name, "Verified Interop Host");
  assert.equal(session.getVerifiedHostName(host.deviceId), "Verified Interop Host");
  const polled = (await session.fetchHosts()).items.find(item => item.deviceId === host.deviceId);
  assert.equal(polled?.name, "Verified Interop Host");
  assert.equal((await api.listThreads({ limit: 2 })).data[0].id, threadId);
  const snapshot = await api.readThread(threadId, { slim: true });
  assert.ok(!snapshot.unchanged);
  assert.ok(String(snapshot.turns[0].items[0].aggregatedOutput).length < outputText.length);
  assert.deepEqual(await api.readThread(threadId, { ifRevision: snapshot.revision }), {
    id: threadId, threadId, revision: snapshot.revision, unchanged: true, totalTurns: 1,
  });
  const item = await api.readThreadItem(threadId, "fixture-item");
  assert.equal(item.item.aggregatedOutput, outputText);
  assert.deepEqual(await api.startTurn(threadId, { prompt: "继续" }), { threadId, turnId: "new-turn", accepted: true });
  assert.equal(starts, 1);

  const abort = new AbortController();
  const events = new EventEmitter();
  const stream = api.openEvents(event => events.emit(event.method, event), error => events.emit("error", error), abort.signal);
  try {
    await once(events, "host/ready", { signal: AbortSignal.timeout(3000) });
    const next = once(events, "turn/started", { signal: AbortSignal.timeout(3000) });
    adapter.emit("event", { method: "turn/started", params: { threadId } });
    const [event] = await next as [OwnerEvent];
    assert.deepEqual(event, { method: "turn/started", params: { threadId, harnessId: "codex" }, seq: 1 });
  } finally { abort.abort(); await stream; }
  assert.ok(wireCount > 10);
  assert.equal(socketCount, 1);
  assert.equal(replacedIds.length, 1);
  const stats = api.transportStats();
  assert.equal(stats.mode, "relay");
  assert.ok(stats.sessionRelayBytes > 0);
  assert.ok(stats.connectionRelayBytes > 0);
  const sessionRelayBytesBeforeRevoke = session.transportStats().sessionRelayBytes;
  await session.revokeClientSession(host.deviceId);
  assert.equal(session.transportStats().sessionRelayBytes, sessionRelayBytesBeforeRevoke);
  const revoked = await fetch(relayOrigin + "/api/v1/me", {
    headers: { authorization: "Bearer " + credentials.accessToken, "x-opl-account": credentials.accountScope },
  });
  assert.equal(revoked.status, 401);
  await revoked.body?.cancel();
  await assert.rejects(() => api.bootstrap(), { code: "TRANSPORT_CLOSED" });
});
