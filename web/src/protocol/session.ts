import { x25519 } from "@noble/curves/ed25519";
import { OPL_LINK_VERSION } from "../version.ts";
import { base64url, randomBytes, unbase64url, utf8 } from "./encoding.ts";
import { LinkAPI } from "./link-api.ts";
import { RelayTransport, type RelayTransportOptions, type TransportStats } from "./relay-transport.ts";
import type { BrowserRtcClientOptions } from "./browser-rtc.ts";
import type {
  AccountHostSummary, AccountHosts, AccountSummary, ClientDevice, EnrollmentCredentials, SessionRevocation,
  SignedInSession, WakeHostReceipt,
} from "./types.ts";

export class SessionError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "SessionError";
    this.status = status;
    this.code = code;
  }
}

interface HostConnection {
  credentials: EnrollmentCredentials;
  api?: LinkAPI;
}

export interface BrowserSessionOptions {
  fetchImplementation?: typeof fetch;
  relayFetchImplementation?: typeof fetch;
  socketFactory?: RelayTransportOptions["socketFactory"];
  allowLoopbackHTTP?: boolean;
  allowWebRTC?: boolean;
  directNegotiateTimeoutMs?: number;
  peerFactory?: BrowserRtcClientOptions["peerFactory"];
  deviceName?: string;
  platform?: ClientDevice["platform"];
  clientVersion?: string;
  skipPagehideRevocation?: boolean;
}

export class BrowserSession {
  private privateKey = randomBytes(32);
  private deviceId = crypto.randomUUID();
  private directory?: AccountHosts;
  private generation = 0;
  private readonly deviceIds = new Map<string, string>();
  private readonly pinnedKeys = new Map<string, string>();
  private readonly verifiedHostNames = new Map<string, string>();
  private readonly connecting = new Map<string, Promise<LinkAPI>>();
  private readonly revoking = new Map<string, Promise<void>>();
  private readonly connections = new Map<string, HostConnection>();
  private retiredSessionRelayBytes = 0;
  private readonly enrolling = new Map<string, Promise<EnrollmentCredentials>>();
  private readonly transportListeners = new Set<() => void>();
  private readonly fetcher: typeof fetch;

  private readonly options: BrowserSessionOptions;
  private readonly deviceName: string;

  constructor(options: BrowserSessionOptions = {}) {
    this.options = options;
    const name = options.deviceName?.trim() || "OPL Link Web";
    this.deviceName = new TextDecoder().decode(utf8(name).slice(0, 80), { stream: true });
    this.fetcher = options.fetchImplementation ?? globalThis.fetch.bind(globalThis);
  }

  get clientDeviceId() { return this.deviceId; }

  getVerifiedHostName(hostDeviceId: string): string | undefined { return this.verifiedHostNames.get(hostDeviceId); }

  subscribeTransportStats(listener: () => void): () => void {
    this.transportListeners.add(listener);
    return () => {
      this.transportListeners.delete(listener);
    };
  }

  private notifyTransportListeners() {
    for (const listener of this.transportListeners) {
      try { listener(); } catch { /* ignore listener error */ }
    }
  }

  transportStats(hostDeviceId?: string): TransportStats {
    const stats = [...this.connections.values()].map(connection => connection.api?.transportStats()).filter(Boolean) as TransportStats[];
    if (stats.length === 0) {
      return {
        mode: "relay", state: "idle", connectedAt: null,
        connectionSentBytes: 0, connectionReceivedBytes: 0, connectionRelayBytes: 0,
        sessionSentBytes: 0, sessionReceivedBytes: 0, sessionRelayBytes: this.retiredSessionRelayBytes,
      };
    }
    const focused = hostDeviceId ? this.connections.get(hostDeviceId)?.api?.transportStats() : undefined;
    const connected = stats.filter(value => value.state === "connected");
    const primary = focused ?? connected[0] ?? stats[0];
    return {
      mode: primary.mode,
      state: focused ? focused.state : (connected.length ? "connected" : "connecting"),
      connectedAt: focused
        ? focused.connectedAt
        : (connected.map(value => value.connectedAt).filter((value): value is number => value !== null).sort((a, b) => a - b)[0] ?? null),
      connectionSentBytes: stats.reduce((total, value) => total + value.connectionSentBytes, 0),
      connectionReceivedBytes: stats.reduce((total, value) => total + value.connectionReceivedBytes, 0),
      connectionRelayBytes: stats.reduce((total, value) => total + value.connectionRelayBytes, 0),
      sessionSentBytes: stats.reduce((total, value) => total + value.sessionSentBytes, 0),
      sessionReceivedBytes: stats.reduce((total, value) => total + value.sessionReceivedBytes, 0),
      sessionRelayBytes: this.retiredSessionRelayBytes
        + stats.reduce((total, value) => total + value.sessionRelayBytes, 0),
    };
  }

  oidcLoginUrl(returnTo?: string): string {
    const clean = returnTo?.trim();
    if (clean && clean.startsWith("/") && !clean.startsWith("//") && !clean.includes("\\")) {
      return "/api/auth/oidc/login?return_to=" + encodeURIComponent(clean);
    }
    return "/api/auth/oidc/login";
  }

  async checkSession(): Promise<SignedInSession | { signedIn: false }> {
    try { return await this.request<SignedInSession>("/api/auth/me"); }
    catch (error) {
      if (error instanceof SessionError && error.status === 401) return { signedIn: false };
      throw error;
    }
  }

  async fetchAccountSummary(): Promise<AccountSummary | null> {
    try {
      return await this.request<AccountSummary>("/api/account/summary");
    } catch {
      return null;
    }
  }

  async fetchHosts(): Promise<AccountHosts> {
    const generation = this.generation;
    const hosts = await this.request<AccountHosts>("/api/hosts");
    this.assertGeneration(generation);
    const ids = new Set<string>();
    if (unbase64url(hosts.accountScope).length !== 32 || !Array.isArray(hosts.items)) throw new Error("Invalid Host directory");
    const origin = new URL(hosts.relayOrigin);
    if (origin.origin !== hosts.relayOrigin ||
        (origin.protocol !== "https:" && !(this.options.allowLoopbackHTTP && origin.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)))) throw new Error("Invalid Relay origin");
    for (const host of hosts.items) {
      if (!host.deviceId || ids.has(host.deviceId) || typeof host.name !== "string" || typeof host.online !== "boolean" ||
          unbase64url(host.identityKey).length !== 32) throw new Error("Invalid Host identity");
      ids.add(host.deviceId);
    }
    if (this.directory && (this.directory.accountScope !== hosts.accountScope || this.directory.relayOrigin !== hosts.relayOrigin)) {
      throw new Error("Link account changed");
    }
    for (const host of hosts.items) {
      const previous = this.pinnedKeys.get(host.deviceId);
      if (previous && previous !== host.identityKey) throw new Error("Host identity changed");
    }
    for (const host of hosts.items) {
      const verified = this.verifiedHostNames.get(host.deviceId);
      if (verified) host.name = verified;
      this.pinnedKeys.set(host.deviceId, host.identityKey);
    }
    this.directory = structuredClone(hosts);
    return hosts;
  }

  async wakeHost(hostKey: string): Promise<WakeHostReceipt> {
    return this.request<WakeHostReceipt>("/api/hosts/wake", { hostKey });
  }

  enrollHost(hostDeviceId: string, options: { forceRefresh?: boolean } = {}): Promise<EnrollmentCredentials> {
    if (this.revoking.has(hostDeviceId)) return Promise.reject(new Error("Host disconnection in progress"));
    const pending = this.enrolling.get(hostDeviceId);
    if (pending) return pending;
    const operation = this.enroll(hostDeviceId, options.forceRefresh === true).finally(() => {
      if (this.enrolling.get(hostDeviceId) === operation) this.enrolling.delete(hostDeviceId);
    });
    this.enrolling.set(hostDeviceId, operation);
    return operation;
  }

  connectHost(hostDeviceId: string): Promise<LinkAPI> {
    if (this.revoking.has(hostDeviceId)) return Promise.reject(new Error("Host disconnection in progress"));
    const pending = this.connecting.get(hostDeviceId);
    if (pending) return pending;
    const operation = this.connect(hostDeviceId).finally(() => {
      if (this.connecting.get(hostDeviceId) === operation) this.connecting.delete(hostDeviceId);
    });
    this.connecting.set(hostDeviceId, operation);
    return operation;
  }

  private async connect(hostDeviceId: string): Promise<LinkAPI> {
    const generation = this.generation;
    const credentials = await this.enrollHost(hostDeviceId);
    this.assertGeneration(generation);
    if (this.revoking.has(hostDeviceId)) throw new Error("Host disconnection in progress");
    const host = this.requireHost(hostDeviceId);
    const connection = this.connections.get(hostDeviceId)!;
    if (connection.api) return connection.api;
    const api = new LinkAPI(new RelayTransport({
      peer: { relayOrigin: credentials.serverUrl, accountScope: credentials.accountScope,
        hostDeviceId, hostIdentityKey: host.identityKey },
      identity: {
        deviceId: credentials.deviceId,
        privateKey: this.privateKey,
        accessToken: credentials.accessToken,
        accessTokenExpiresAt: credentials.accessTokenExpiresAt,
      },
      socketFactory: this.options.socketFactory,
      allowLoopbackHTTP: this.options.allowLoopbackHTTP,
      allowWebRTC: this.options.allowWebRTC,
      directNegotiateTimeoutMs: this.options.directNegotiateTimeoutMs,
      peerFactory: this.options.peerFactory,
      ...(this.options.relayFetchImplementation ? { fetchImplementation: this.options.relayFetchImplementation } : {}),
      refreshAccessToken: async () => {
        const renewed = await this.enrollHost(hostDeviceId, { forceRefresh: true });
        return { accessToken: renewed.accessToken, accessTokenExpiresAt: renewed.accessTokenExpiresAt };
      },
      onStatsChange: () => this.notifyTransportListeners(),
    }), {
      expectedHostId: hostDeviceId,
      onVerifiedHostName: name => {
        if (generation === this.generation && connection === this.connections.get(hostDeviceId) &&
            (!connection.api || connection.api === api) && !this.revoking.has(hostDeviceId)) {
          this.verifiedHostNames.set(hostDeviceId, name);
        }
      },
    });
    try {
      await api.claimAccount(this.deviceName);
      this.assertGeneration(generation);
      if (connection !== this.connections.get(hostDeviceId) || this.revoking.has(hostDeviceId)) throw new Error("Host connection changed");
      connection.api = api;
      this.notifyTransportListeners();
      return api;
    } catch (error) { api.close(); throw error; }
  }

  async revokeClientSession(hostDeviceId?: string): Promise<void> {
    const hosts = hostDeviceId === undefined
      ? new Set([...this.connections.keys(), ...this.enrolling.keys(), ...this.revoking.keys()])
      : [hostDeviceId];
    const results = await Promise.allSettled([...hosts].map(id => this.revokeHost(id)));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  private revokeHost(hostDeviceId: string): Promise<void> {
    const pending = this.revoking.get(hostDeviceId);
    if (pending) return pending;
    const generation = this.generation;
    const entry = this.connections.get(hostDeviceId);
    this.retiredSessionRelayBytes += entry?.api?.transportStats().sessionRelayBytes ?? 0;
    entry?.api?.close();
    if (entry) entry.api = undefined;
    this.notifyTransportListeners();
    const operation = (async () => {
      await this.enrolling.get(hostDeviceId)?.catch(() => {});
      if (generation !== this.generation) return;
      const current = this.connections.get(hostDeviceId);
      if (!current) return;
      await this.request("/api/session/revoke", revocation(current.credentials), true);
      if (this.connections.get(hostDeviceId) === current) this.connections.delete(hostDeviceId);
    })().finally(() => {
      if (this.revoking.get(hostDeviceId) === operation) this.revoking.delete(hostDeviceId);
    });
    this.revoking.set(hostDeviceId, operation);
    return operation;
  }

  /** Register once for a page. A persisted page is suspended in the back/forward cache. */
  installPagehideRevocation(): () => void {
    if (this.options.skipPagehideRevocation) return () => {};
    const listener = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      for (const { credentials, api } of this.connections.values()) {
        api?.close();
        const body = JSON.stringify(revocation(credentials));
        if (!navigator.sendBeacon("/api/session/revoke", body)) {
          void this.request("/api/session/revoke", revocation(credentials), true).catch(() => {});
        }
      }
      this.reset();
    };
    globalThis.addEventListener("pagehide", listener);
    return () => globalThis.removeEventListener("pagehide", listener);
  }

  async logout(): Promise<void> {
    const credentials = [...this.connections.values()].map(connection => connection.credentials);
    this.reset();
    const [first, ...rest] = credentials;
    await Promise.all([
      this.request("/api/auth/logout", first ? revocation(first) : {}, true),
      ...rest.map(value => this.request("/api/session/revoke", revocation(value), true).catch(() => {})),
    ]);
  }

  private async enroll(hostDeviceId: string, forceRefresh = false): Promise<EnrollmentCredentials> {
    const generation = this.generation;
    if (!this.directory) await this.fetchHosts();
    this.assertGeneration(generation);
    this.requireHost(hostDeviceId);
    const directory = this.directory!;
    const previous = this.connections.get(hostDeviceId);
    if (!forceRefresh && previous && previous.credentials.accessTokenExpiresAt > Date.now() + 30_000) {
      return { ...previous.credentials };
    }
    // Relay enrollments are bound to one Host, so every additional Host gets a distinct ID.
    let deviceId = this.deviceIds.get(hostDeviceId);
    if (!deviceId) {
      deviceId = this.deviceIds.size === 0 ? this.deviceId : crypto.randomUUID();
      this.deviceIds.set(hostDeviceId, deviceId);
    }
    const device: ClientDevice = {
      deviceId,
      name: this.deviceName,
      role: "client",
      platform: this.options.platform ?? "web",
      identityKey: base64url(x25519.getPublicKey(this.privateKey)),
      clientVersion: this.options.clientVersion?.trim() || OPL_LINK_VERSION,
    };
    const credentials = await this.request<EnrollmentCredentials>("/api/enroll", { hostDeviceId, device });
    if (credentials.deviceId !== device.deviceId || credentials.hostDeviceId !== hostDeviceId ||
        credentials.serverUrl !== directory.relayOrigin || credentials.accountScope !== directory.accountScope ||
        typeof credentials.accessToken !== "string" || typeof credentials.refreshToken !== "string" ||
        !Number.isSafeInteger(credentials.accessTokenExpiresAt) || credentials.accessTokenExpiresAt <= Date.now() ||
        !Number.isSafeInteger(credentials.refreshTokenExpiresAt) || credentials.refreshTokenExpiresAt <= credentials.accessTokenExpiresAt) {
      throw new Error("Relay credentials do not match the enrolled Host");
    }
    if (generation !== this.generation) {
      await this.request("/api/session/revoke", revocation(credentials), true).catch(() => {});
      this.assertGeneration(generation);
    }
    if (forceRefresh && previous?.api) {
      previous.credentials = credentials;
    } else {
      this.retiredSessionRelayBytes += previous?.api?.transportStats().sessionRelayBytes ?? 0;
      previous?.api?.close();
      this.connections.set(hostDeviceId, { credentials });
    }
    return { ...credentials };
  }

  private requireHost(hostDeviceId: string): AccountHostSummary {
    const host = this.directory?.items.find(item => item.deviceId === hostDeviceId);
    if (!host) throw new Error("Host is absent from the account directory");
    return host;
  }

  private assertGeneration(generation: number) {
    if (generation !== this.generation) throw new Error("Browser session changed");
  }

  private reset() {
    this.generation++;
    for (const { api } of this.connections.values()) api?.close();
    this.connections.clear();
    this.retiredSessionRelayBytes = 0;
    this.enrolling.clear();
    this.connecting.clear();
    this.revoking.clear();
    this.deviceIds.clear();
    this.pinnedKeys.clear();
    this.verifiedHostNames.clear();
    this.directory = undefined;
    this.privateKey.fill(0);
    this.privateKey = randomBytes(32);
    this.deviceId = crypto.randomUUID();
  }

  private async request<T = unknown>(path: string, body?: unknown, keepalive = false): Promise<T> {
    const response = await this.fetcher(path, {
      method: body === undefined ? "GET" : "POST", cache: "no-store", credentials: "same-origin",
      redirect: "error", keepalive,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    const data = await response.json();
    if (!response.ok) throw new SessionError(response.status, typeof data?.error === "string" ? data.error : "request_failed");
    return data as T;
  }
}

function revocation(credentials: EnrollmentCredentials): SessionRevocation {
  return { accountScope: credentials.accountScope, clientDeviceId: credentials.deviceId, accessToken: credentials.accessToken };
}
