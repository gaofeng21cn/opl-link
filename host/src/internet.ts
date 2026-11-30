import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { stopProcess } from "./adapters/process.js";
import type { LinkInternet } from "./companion.js";
import { LinkLoopback, type LinkHandler, type PeerContext } from "./loopback.js";
import { errorCode, findBinary, privateDirectory, readPrivateJson, writePrivateJson } from "./runtime.js";
import { LinkError, fields, string, type Fields } from "./types.js";
import { remoteHost, remoteRtc, type RemoteIdentity } from "./vendor.js";

export const LINK_SERVICE_ORIGIN = "https://link.medopl.com";
export const CREDENTIAL_FILE = "link-host-credentials.json";
const BINDING_FILE = "link-host-relay.json";
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const accountErrors = new Set(["link_account_required", "AUTH_REQUIRED", "AUTH_INVALID", "TOKEN_EXPIRED", "DEVICE_REVOKED", "MEMBERSHIP_REQUIRED"]);
type HostRuntime = Awaited<ReturnType<typeof remoteHost>>;

export function relayOrigin(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new LinkError("invalid_link_relay", "Choose a trusted HTTPS Relay origin"); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new LinkError("invalid_link_relay", "Choose a trusted HTTPS Relay origin");
  }
  return url.origin;
}

/** The Framework CLI writes secrets to an exclusive 0600 file. Stdout is discarded. */
export async function authorizeLinkHost(identity: RemoteIdentity, env: NodeJS.ProcessEnv = process.env) {
  const binary = await findBinary(env.OPL_LINK_OPL_BIN || "opl", env);
  if (!binary) throw new LinkError("link_account_required", "Sign in with OPL or provide private Relay credentials", 401);
  const directory = await mkdtemp(join(tmpdir(), "opl-link-authorize-"));
  const output = join(directory, "credentials.json");
  try {
    const child = spawn(binary, ["connect", "gateway", "authorize-companion", "--request-stdin", "--credential-file", output, "--json"],
      { env, stdio: "pipe", windowsHide: true });
    const completion = new Promise<number | null>(resolve => {
      child.once("error", () => resolve(null));
      child.once("close", code => resolve(code));
    });
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ service: "opl_link", device: { deviceId: identity.deviceId, name: identity.name,
      role: "host", platform: process.platform, identityKey: identity.publicKey, clientVersion: "0.1.0" } }));
    const timeout = setTimeout(() => { void stopProcess(child); }, 60_000);
    try {
      if (await completion !== 0) throw new LinkError("link_account_required", "OPL Gateway could not authorize this Host", 401);
    } finally { clearTimeout(timeout); }
    return await readPrivateJson(output, 16 * 1024);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

function accountScope(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value); }
function checkBinding(value: Fields, origin: string, identity: RemoteIdentity) {
  return value.serverUrl === origin && value.deviceId === identity.deviceId && value.identityKey === identity.publicKey && accountScope(value.accountScope);
}
function readEnrollment(raw: unknown, origin: string, identity: RemoteIdentity) {
  const value = fields(raw);
  const { accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt } = value;
  if (value.schema !== "opl_link_remote_credentials.v1" || value.role !== "host" || !checkBinding(value, origin, identity) ||
      typeof accessToken !== "string" || accessToken.length < 16 || typeof refreshToken !== "string" || refreshToken.length < 16 ||
      typeof accessTokenExpiresAt !== "number" || !Number.isSafeInteger(accessTokenExpiresAt) ||
      typeof refreshTokenExpiresAt !== "number" || !Number.isSafeInteger(refreshTokenExpiresAt) ||
      refreshTokenExpiresAt <= Date.now() || refreshTokenExpiresAt <= accessTokenExpiresAt) {
    throw new LinkError("link_credentials_invalid", "Relay credentials did not match the Host identity or origin", 503);
  }
  return { scope: value.accountScope as string,
    credentials: { serverUrl: origin, deviceId: identity.deviceId, authorizationMethod: "account" as const,
      accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt } };
}

export async function createLinkInternet({ dataDir, handle, origin = LINK_SERVICE_ORIGIN, env = process.env,
  hostName = hostname(), fetchImplementation = fetch, rtcFactoryProvider, authorize = authorizeLinkHost }: {
  dataDir: string; handle: LinkHandler; origin?: string; env?: NodeJS.ProcessEnv; hostName?: string;
  fetchImplementation?: typeof fetch; rtcFactoryProvider?: () => Promise<unknown>;
  authorize?: (identity: RemoteIdentity, env: NodeJS.ProcessEnv) => Promise<unknown>;
}): Promise<LinkInternet & { start(): Promise<void>; close(): Promise<void> }> {
  const service = relayOrigin(origin);
  await privateDirectory(dataDir);
  const directory = join(dataDir, "remote");
  await privateDirectory(directory);
  const upstream = await remoteHost();
  const identities = new upstream.IdentityStore({ directory, role: "host" });
  const credentials = new upstream.ServerCredentialStore(directory);
  const identity = await identities.loadOrCreate(hostName);
  const bindingPath = join(dataDir, BINDING_FILE);
  const enrollmentPath = join(dataDir, CREDENTIAL_FILE);
  let scope: string | undefined;
  let api: InstanceType<HostRuntime["HostServerApi"]> | undefined;
  let controller: InstanceType<HostRuntime["ConnectionController"]> | undefined;
  let connection: InstanceType<HostRuntime["HostServerConnection"]> | undefined;
  let published = false;
  let closed = false;
  let reasonCode: string | undefined;
  let publication: Promise<void> | undefined;
  let starting: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;

  const available = () => !closed && scope !== undefined && connection?.isOnline() === true;
  function status() {
    const reason = reasonCode ?? connection?.lastError();
    return { status: closed ? "disabled" : reason && accountErrors.has(reason) ? "account_required" :
      reason ? "error" : available() ? "ready" : connection?.isReconnecting() ? "reconnecting" : "connecting",
    ...(reason ? { reasonCode: reason } : {}) };
  }
  async function readOptional(path: string) {
    return await readPrivateJson(path, 16 * 1024).catch(error => { if (errorCode(error) === "ENOENT") return undefined; throw error; });
  }
  async function enroll() {
    const binding = fields(await readOptional(bindingPath));
    const saved = await credentials.load(service, identity.deviceId);
    if (checkBinding(binding, service, identity) && saved && saved.refreshTokenExpiresAt > Date.now()) {
      return binding.accountScope as string;
    }
    const persisted = await readOptional(enrollmentPath);
    // Framework sends the Gateway credential only to its compiled-in OPL service.
    const initial = persisted ?? (service === LINK_SERVICE_ORIGIN ? await authorize(identity, env) : undefined);
    if (initial === undefined) throw new LinkError("link_account_required", "Provide credentials bound to this Relay origin", 401);
    const enrollment = readEnrollment(initial, service, identity);
    await credentials.save(enrollment.credentials);
    await writePrivateJson(bindingPath, { serverUrl: service, deviceId: identity.deviceId, identityKey: identity.publicKey, accountScope: enrollment.scope });
    return enrollment.scope;
  }

  function scopedFetch(input: Parameters<typeof fetch>[0], init: RequestInit = {}) {
    const url = new URL(input instanceof URL ? input.href : typeof input === "string" ? input : input.url);
    if (!scope || url.origin !== service || !url.pathname.startsWith("/api/v1/")) throw new LinkError("link_service_origin_rejected", "Untrusted Relay origin", 403);
    const headers = new Headers(init.headers);
    headers.set("X-OPL-Account", scope);
    return fetchImplementation(input, { ...init, headers, redirect: "error" });
  }
  async function request(path: string, method = "GET", body?: Fields) {
    if (!api) throw new LinkError("link_account_required", "Relay is unavailable", 503);
    const token = (await api.authenticate(identity)).accessToken;
    const response = await scopedFetch(service + path, { method, signal: AbortSignal.timeout(8000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new LinkError("link_device_unauthorized", "Relay denied this device or grant", 403);
      }
      throw new LinkError("link_service_unavailable", "Relay request failed", 503);
    }
    if (response.status === 204) return {};
    return fields(await response.json());
  }

  function publish() {
    if (closed || !available() || published || publication) return;
    publication = request("/api/v1/link/account/host", "PUT", { enabled: true })
      .then(() => { if (!closed) { published = true; reasonCode = undefined; } })
      .catch(() => {})
      .finally(() => { publication = undefined; });
  }
  async function begin() {
    try {
      scope = await enroll();
      if (closed) return;
      const classes = upstream;
      api = new classes.HostServerApi(service, credentials, scopedFetch, "host", []);
      api.bindIdentity(identity);
      class LinkRouter extends classes.RpcRouter {
        handle(message: Parameters<InstanceType<HostRuntime["RpcRouter"]>["handle"]>[0]) {
          if (message.type !== "rpc.request" || message.payload?.method !== "loopback.call") {
            return super.handle({ ...message, payload: { ...message.payload, method: "opl.link.unavailable", params: {} } });
          }
          return super.handle(message);
        }
      }
      controller = new classes.ConnectionController(identities,
        context => new LinkRouter(32, logger, undefined, undefined, () => [], undefined, undefined, new LinkLoopback({ context, handle })), logger);
      const config = classes.resolveConfig({ enabled: true, role: "host", serverUrl: service, httpServerAllowlist: [],
        forceRelay: false, rotatePinnedPeerKey: false, reconnect: true, terminal: { enabled: false },
        remoteTools: { enabled: false }, hostControl: { enabled: false }, loopback: { ports: [] }, codex: { enabled: false }, cursor: { enabled: false } });
      const expected = "wss://" + new URL(service).host;
      const socket = (target: string) => {
        if (new URL(target).origin !== expected) throw new LinkError("link_service_origin_rejected", "Untrusted Relay origin", 403);
        return new WebSocket(target, { headers: { "X-OPL-Account": scope! }, perMessageDeflate: false, followRedirects: false });
      };
      const rtc = rtcFactoryProvider ?? (async () => (await remoteRtc()).loadNodeRtcFactory({ routeTargets: [service] }));
      connection = new classes.HostServerConnection(config, identity, identities, api, controller, logger, socket, rtc, () => []);
      reasonCode = undefined;
      connection.start();
      timer = setInterval(publish, 1000);
      timer.unref();
    } catch (error) {
      reasonCode = errorCode(error) ?? "link_connection_failed";
      api?.close();
      api = undefined;
    }
  }
  function start() { return starting ??= begin(); }

  async function verifyAccountGrant(peer: PeerContext) {
    if (!available() || !published) throw new LinkError("link_device_unauthorized", "Account discovery is unavailable", 403);
    const result = await request("/api/v1/link/account/grants/" + encodeURIComponent(peer.peerDeviceId));
    if (!available() || result.authorized !== true || result.identityKey !== peer.peerIdentityKey) {
      throw new LinkError("link_device_unauthorized", "Relay did not grant this phone access", 403);
    }
  }

  async function createInvitation() {
    if (!scope || !available()) throw new LinkError("link_host_connecting", "Relay is unavailable. Check Host status.", 409);
    const result = await request("/api/v1/link/invitations", "POST", { ttlSeconds: 120 });
    const expiresAt = result.expiresAt;
    const enrollmentToken = string(result.enrollmentToken);
    if (!enrollmentToken || typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
      throw new LinkError("link_invitation_invalid", "Relay did not return a fresh invitation", 502);
    }
    return { serverUrl: service, accountScope: scope, hostDeviceId: identity.deviceId, hostIdentityKey: identity.publicKey, enrollmentToken, expiresAt };
  }
  async function revoke(id: string) {
    await controller?.revoke(id);
    await request("/api/v1/link/devices/" + encodeURIComponent(id), "DELETE");
  }
  async function close() {
    closed = true;
    clearInterval(timer);
    // Stop in parallel with enrollment so shutdown is not held by the Gateway CLI.
    await connection?.stop();
    await controller?.close();
    await publication;
    api?.close();
  }
  return { start, close, status, isRemoteAccessEnabled: available, verifyAccountGrant, createInvitation, revoke };
}

