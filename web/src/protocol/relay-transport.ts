import { BrowserRtcClient, type BrowserRtcClientOptions } from "./browser-rtc.ts";
import { base64, base64url, unbase64, unbase64url, utf8 } from "./encoding.ts";
import { MAX_MESSAGE_BYTES, SecureMessageCodec } from "./framing.ts";
import { NoiseInitiator, noisePrologue } from "./noise.ts";
import { envelope, integer, readEnvelope, string } from "./wire.ts";

export type TransportMode = "lan" | "p2p" | "turn" | "relay";
export type TransportEpoch = number;
export interface TransportStats {
  mode: TransportMode;
  state: "idle" | "connecting" | "connected";
  connectedAt: number | null;
  connectionSentBytes: number;
  connectionReceivedBytes: number;
  connectionRelayBytes: number;
  sessionSentBytes: number;
  sessionReceivedBytes: number;
  sessionRelayBytes: number;
}
export type SocketFactory = (url: string, protocols: string[]) =>
  Pick<WebSocket, "addEventListener" | "send" | "close" | "readyState" | "bufferedAmount">;

export interface RelayPeer {
  relayOrigin: string;
  accountScope: string;
  hostDeviceId: string;
  hostIdentityKey: string;
}
export interface RelayIdentity {
  deviceId: string;
  privateKey: Uint8Array;
  accessToken: string;
  accessTokenExpiresAt?: number;
}

export interface RelayTransportOptions {
  peer: RelayPeer;
  identity: RelayIdentity;
  socketFactory?: SocketFactory;
  allowLoopbackHTTP?: boolean;
  allowWebRTC?: boolean;
  fetchImplementation?: typeof fetch;
  peerFactory?: BrowserRtcClientOptions["peerFactory"];
  refreshAccessToken?: () => Promise<{ accessToken: string; accessTokenExpiresAt: number }>;
  onStatsChange?: (stats: TransportStats) => void;
  directNegotiateTimeoutMs?: number;
}

export interface LoopbackRequest {
  id: string;
  path: string;
  method: "GET" | "POST" | "PUT" | "DELETE" | "HEAD" | "OPTIONS" | "PATCH";
  headers?: Record<string, string>;
  body?: Uint8Array;
}
export interface LoopbackHead { status: number; headers: Record<string, string> }
export interface LoopbackChunk { data: Uint8Array; done: boolean }

export class RelayError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RelayError";
    this.code = code;
  }
}

const CONTROL_MAX = 64 * 1024;
const RELAY_MAX = 1024 * 1024;
const KEEPALIVE_MS = 25_000;
const WATCHDOG_MS = 75_000;
const MAX_EARLY_CIPHERTEXTS = 8;
const MAX_EARLY_CIPHERTEXT_BYTES = 512 * 1024;
const AUTH_REFRESH_CODES = new Set(["TOKEN_EXPIRED", "AUTH_INVALID", "UNAUTHORIZED", "AUTH_REQUIRED"]);
const disconnected = () => new RelayError("TRANSPORT_CLOSED", "Relay connection closed");

class FallbackToRelayError extends Error {
  constructor() {
    super("Falling back to WebSocket Relay");
    this.name = "FallbackToRelayError";
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}
type Strategy = "rtc" | "turn" | "relay";
const LINK_FAILURE_CODES = new Set([
  "TRANSPORT_CLOSED", "RELAY_TIMEOUT", "CONNECTION_FAILED", "CONNECTION_NOT_FOUND",
  "CONNECTION_REPLACED", "ICE_FAILED", "NEGOTIATION_FAILED", "CAPABILITY_NOT_SUPPORTED",
]);
const canFallback = (error: unknown) => error instanceof FallbackToRelayError ||
  (error instanceof RelayError && LINK_FAILURE_CODES.has(error.code));

interface Connection {
  epoch: TransportEpoch;
  strategy: Strategy;
  transport?: TransportMode;
  socket: ReturnType<SocketFactory>;
  phase: "opening" | "hello" | "connecting" | "rtc" | "handshake" | "ready";
  abort: AbortController;
  handshakeTimer: ReturnType<typeof setTimeout>;
  watchdog: ReturnType<typeof setInterval>;
  lastReceived: number;
  lastSent: number;
  ready: Promise<TransportEpoch>;
  resolve: (epoch: TransportEpoch) => void;
  reject: (reason: unknown) => void;
  connectionId?: string;
  noise?: NoiseInitiator;
  codec: SecureMessageCodec;
  pending: Map<string, Pending>;
  controlMax: number;
  relayMax: number;
  negotiateTimeoutMs: number;
  incoming: number;
  outgoing: number;
  connectedAt: number | null;
  sentBytes: number;
  receivedBytes: number;
  relaySentBytes: number;
  relayReceivedBytes: number;
  rtc?: BrowserRtcClient;
  earlyCiphertexts: Uint8Array[];
  earlyCiphertextBytes: number;
  sendChain: Promise<void>;
  supersededConnectionIds: Set<string>;
}

export class RelayTransport {
  private readonly peer: RelayPeer;
  private readonly identity: RelayIdentity;
  private readonly factory: SocketFactory;
  private readonly httpBaseUrl: string;
  private readonly url: string;
  private readonly protocols: string[];
  private readonly allowWebRTC: boolean;
  private readonly fetcher?: typeof fetch;
  private readonly peerFactory?: BrowserRtcClientOptions["peerFactory"];
  private readonly refreshAccessToken?: RelayTransportOptions["refreshAccessToken"];
  private readonly onStatsChange?: (stats: TransportStats) => void;
  private readonly directNegotiateTimeoutMs: number;
  private current?: Connection;
  private connectPromise?: Promise<TransportEpoch>;
  private tokenRefreshPromise?: Promise<void>;
  private needsTokenRefresh = false;
  private lastMode: TransportMode = "relay";
  private generation = 0;
  private closed = false;
  private sessionSentBytes = 0;
  private sessionReceivedBytes = 0;
  private sessionRelayBytes = 0;

  constructor(options: RelayTransportOptions) {
    this.peer = { ...options.peer };
    if (unbase64url(this.peer.accountScope).length !== 32 || unbase64url(this.peer.hostIdentityKey).length !== 32) {
      throw new Error("Invalid Relay peer");
    }
    const url = new URL(this.peer.relayOrigin);
    const local = options.allowLoopbackHTTP && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !local) || url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
      throw new Error("Invalid Relay origin");
    }
    this.httpBaseUrl = url.origin;
    url.protocol = local ? "ws:" : "wss:";
    url.pathname = "/ws/v1/connect";
    this.url = url.href;
    this.protocols = ["opl-link.v1", "opl-account." + this.peer.accountScope];
    this.factory = options.socketFactory ?? ((url, protocols) => new WebSocket(url, protocols));
    this.identity = { ...options.identity, privateKey: options.identity.privateKey.slice() };
    this.fetcher = options.fetchImplementation ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
    this.peerFactory = options.peerFactory;
    this.refreshAccessToken = options.refreshAccessToken;
    this.onStatsChange = options.onStatsChange;
    const directTimeout = options.directNegotiateTimeoutMs ?? 2500;
    this.directNegotiateTimeoutMs = Number.isFinite(directTimeout) ? Math.max(0, directTimeout) : 2500;
    const hasRtc = Boolean(options.peerFactory || typeof globalThis.RTCPeerConnection === "function");
    this.allowWebRTC = options.allowWebRTC ?? (hasRtc && !options.socketFactory);
  }

  get transportMode(): TransportMode {
    return this.current?.transport ?? this.lastMode;
  }

  async connect(): Promise<TransportEpoch> {
    if (this.closed) throw disconnected();
    if (this.connectPromise) return this.connectPromise;
    if (this.current) return this.current.ready;
    this.connectPromise = this.connectWithFallback().finally(() => {
      this.connectPromise = undefined;
    });
    return this.connectPromise;
  }

  private async ensureFreshToken(force = false) {
    if (!this.refreshAccessToken || this.closed) return;
    const exp = this.identity.accessTokenExpiresAt;
    const nearExpiry = exp !== undefined && exp <= Date.now() + 60_000;
    if (!force && !this.needsTokenRefresh && !nearExpiry) return;
    this.tokenRefreshPromise ??= (async () => {
      const fresh = await this.refreshAccessToken!();
      if (this.closed) return;
      this.identity.accessToken = fresh.accessToken;
      this.identity.accessTokenExpiresAt = fresh.accessTokenExpiresAt;
      this.needsTokenRefresh = false;
    })().finally(() => {
      this.tokenRefreshPromise = undefined;
    });
    await this.tokenRefreshPromise;
  }

  private async connectWithFallback(): Promise<TransportEpoch> {
    let retriedAuth = false;
    while (true) {
      await this.ensureFreshToken(false);
      if (this.closed) throw disconnected();
      const canRtc = this.allowWebRTC && Boolean(this.peerFactory || typeof globalThis.RTCPeerConnection === "function");
      const negotiation = { turnAdvertised: false };
      try {
        if (!canRtc) return await this.openAttempt("relay", negotiation);
        try {
          return await this.openAttempt("rtc", negotiation);
        } catch (error) {
          if (this.closed || this.needsTokenRefresh || !canFallback(error)) throw error;
        }
        try {
          return await this.openAttempt("relay", negotiation);
        } catch (error) {
          if (this.closed || this.needsTokenRefresh || !negotiation.turnAdvertised || !canFallback(error)) throw error;
        }
        return await this.openAttempt("turn", negotiation);
      } catch (err) {
        if (!retriedAuth && this.refreshAccessToken && this.needsTokenRefresh && !this.closed) {
          retriedAuth = true;
          await this.ensureFreshToken(true);
          continue;
        }
        throw err;
      }
    }
  }

  private openAttempt(strategy: Strategy, negotiation: { turnAdvertised: boolean }): Promise<TransportEpoch> {
    if (this.closed) return Promise.reject(disconnected());
    if (this.current) return this.current.ready;
    const socket = this.factory(this.url, [...this.protocols]);
    const epoch = ++this.generation;
    let resolve!: Connection["resolve"];
    let reject!: Connection["reject"];
    const promise = new Promise<TransportEpoch>((ok, fail) => { resolve = ok; reject = fail; });
    const now = performance.now();
    const connection: Connection = {
      epoch, strategy, socket, phase: "opening", abort: new AbortController(),
      ready: promise, resolve, reject, codec: new SecureMessageCodec(),
      pending: new Map(), lastReceived: now, lastSent: now, controlMax: CONTROL_MAX, relayMax: RELAY_MAX,
      negotiateTimeoutMs: strategy === "rtc" ? this.directNegotiateTimeoutMs : 8_000, incoming: 0, outgoing: 0,
      connectedAt: null, sentBytes: 0, receivedBytes: 0, relaySentBytes: 0, relayReceivedBytes: 0,
      earlyCiphertexts: [], earlyCiphertextBytes: 0, sendChain: Promise.resolve(),
      supersededConnectionIds: new Set(),
      handshakeTimer: setTimeout(() => this.fail(connection, new RelayError("RELAY_TIMEOUT", "Relay handshake timed out")), 15_000),
      watchdog: setInterval(() => this.guard(connection, () => {
        const current = performance.now();
        if (current - connection.lastReceived >= WATCHDOG_MS) throw disconnected();
        if (connection.phase === "ready" && current - Math.max(connection.lastReceived, connection.lastSent) >= KEEPALIVE_MS) {
          this.send(connection, "ping", { nonce: crypto.randomUUID() });
        }
        connection.codec.checkTimeout();
      }), 1000),
    };
    this.current = connection;
    socket.addEventListener("open", () => this.guard(connection, () => {
      connection.phase = "hello";
      this.send(connection, "hello", {
        role: "client", deviceId: this.identity.deviceId, accessToken: this.identity.accessToken,
        protocols: [1],
        capabilities: strategy === "rtc" ? ["transport.lan", "transport.p2p", "transport.turn", "transport.relay"]
          : strategy === "turn" ? ["transport.turn", "transport.relay"] : ["transport.relay"],
      });
    }));
    socket.addEventListener("message", event => this.guard(connection, () => this.receive(connection, (event as MessageEvent).data, negotiation)));
    socket.addEventListener("error", () => this.fail(connection, disconnected()));
    socket.addEventListener("close", ev => {
      if (this.current !== connection) return;
      const closeCode = (ev as CloseEvent).code;
      if (closeCode === 4001 || closeCode === 4002 || closeCode === 4004) this.needsTokenRefresh = true;
      this.fail(connection, disconnected());
    });
    return promise;
  }

  get epoch(): TransportEpoch | undefined {
    return this.current?.phase === "ready" ? this.current.epoch : undefined;
  }

  private relayStatsTimer: ReturnType<typeof setTimeout> | null = null;
  private relayStatsDirty = false;

  stats(): TransportStats {
    const connection = this.current;
    const connected = connection?.phase === "ready";
    return {
      mode: connection?.transport ?? this.lastMode,
      state: connection ? (connected ? "connected" : "connecting") : "idle",
      connectedAt: connected ? connection.connectedAt : null,
      connectionSentBytes: connection?.sentBytes ?? 0,
      connectionReceivedBytes: connection?.receivedBytes ?? 0,
      connectionRelayBytes: connection ? connection.relaySentBytes + connection.relayReceivedBytes : 0,
      sessionSentBytes: this.sessionSentBytes,
      sessionReceivedBytes: this.sessionReceivedBytes,
      sessionRelayBytes: this.sessionRelayBytes,
    };
  }

  close() {
    this.closed = true;
    this.identity.privateKey.fill(0);
    this.identity.accessToken = "";
    this.identity.accessTokenExpiresAt = undefined;
    if (this.current) this.fail(this.current, disconnected());
    else this.emitStats();
  }

  private emitStats() {
    this.relayStatsDirty = false;
    if (this.relayStatsTimer !== null) {
      clearTimeout(this.relayStatsTimer);
      this.relayStatsTimer = null;
    }
    try {
      this.onStatsChange?.(this.stats());
    } catch { /* ignore listener errors */ }
  }

  private scheduleRelayStatsEmit() {
    this.relayStatsDirty = true;
    if (this.relayStatsTimer !== null || this.closed) return;
    this.relayStatsTimer = setTimeout(() => {
      this.relayStatsTimer = null;
      if (!this.relayStatsDirty) return;
      this.relayStatsDirty = false;
      this.emitStats();
    }, 1000);
  }

  async rpc<T = unknown>(method: string, params: unknown, timeoutMs = 30_000, expectedEpoch?: TransportEpoch, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const epoch = expectedEpoch ?? await this.connect();
    signal?.throwIfAborted();
    const connection = this.current;
    if (!connection || this.epoch !== epoch) throw disconnected();
    const id = crypto.randomUUID();
    const request = utf8(envelope("rpc.request", { method, params }, id));
    if (request.length > MAX_MESSAGE_BYTES) throw new Error("RPC request exceeds wire limit");
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        connection.pending.delete(id);
      };
      const failure = (error: unknown) => { cleanup(); reject(error); };
      const abort = () => failure(signal?.reason);
      const timer = setTimeout(() => failure(new RelayError("RPC_TIMEOUT", "RPC response timed out")), timeoutMs);
      connection.pending.set(id, { resolve: value => { cleanup(); resolve(value as T); }, reject: failure });
      signal?.addEventListener("abort", abort, { once: true });
      this.guard(connection, () => {
        if (performance.now() - connection.lastReceived >= WATCHDOG_MS) throw disconnected();
        const frames = connection.codec.encode(request);
        if (connection.rtc && connection.transport !== "relay") {
          const encryptedFrames = frames.map(frame => connection.noise!.encrypt(frame));
          connection.sendChain = connection.sendChain.then(async () => {
            for (const encrypted of encryptedFrames) {
              if (this.current !== connection || connection.phase !== "ready" || !connection.rtc) throw disconnected();
              await connection.rtc.send(encrypted);
              connection.lastSent = performance.now();
              connection.sentBytes += encrypted.length;
              this.sessionSentBytes += encrypted.length;
            }
          }).catch(err => {
            this.fail(connection, err);
          });
          return;
        }
        // No await between encryption and send. All frames of a request enter the
        // WebSocket queue in nonce order within the same JavaScript turn.
        for (const frame of frames) {
          if (connection.outgoing >= Number.MAX_SAFE_INTEGER) throw disconnected();
          const ciphertext = base64url(connection.noise!.encrypt(frame));
          this.send(connection, "relay", { ...this.target(connection), counter: connection.outgoing++, ciphertext });
        }
      });
    });
  }

  loopbackCall<T = unknown>(params: unknown, timeoutMs?: number, epoch?: TransportEpoch, signal?: AbortSignal) {
    return this.rpc<T>("loopback.call", params, timeoutMs, epoch, signal);
  }

  async httpOpen(request: LoopbackRequest, epoch: TransportEpoch, signal?: AbortSignal): Promise<LoopbackHead> {
    const { id, path, method, body } = request;
    const headers = { accept: "application/json", ...request.headers };
    const head = await this.loopbackCall<LoopbackHead & { headers: unknown }>(
      { op: "http.open", id, port: 43177, path, method, headers: Object.entries(headers),
        ...(body === undefined ? {} : { body: base64(body) }) }, 30_000, epoch, signal);
    const status = integer(head.status, 100, 599);
    if (status >= 300 && status < 400 || !Array.isArray(head.headers)) throw new Error("Invalid loopback response");
    const result: Record<string, string> = Object.create(null);
    for (const pair of head.headers) {
      if (!Array.isArray(pair) || pair.length !== 2) throw new Error("Invalid loopback header");
      const name = string(pair[0]).toLowerCase();
      const value = string(pair[1]);
      if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || Object.hasOwn(result, name) || /[\r\n]/.test(value)) {
        throw new Error("Invalid loopback header");
      }
      result[name] = value;
    }
    return { status, headers: result };
  }

  async httpRead(id: string, epoch: TransportEpoch, signal?: AbortSignal): Promise<LoopbackChunk> {
    const read = await this.loopbackCall<{ data: unknown; done: unknown }>({ op: "http.read", id }, 25_000, epoch, signal);
    const data = unbase64(string(read.data));
    if (typeof read.done !== "boolean" || data.length > RELAY_MAX) throw new Error("Invalid loopback chunk");
    return { data, done: read.done };
  }

  async httpClose(id: string, epoch: TransportEpoch): Promise<void> {
    await this.loopbackCall({ op: "close", id }, 5000, epoch);
  }

  private guard(connection: Connection, operation: () => void) {
    if (this.current !== connection) return;
    try { operation(); }
    catch (error) { this.fail(connection, error); }
  }

  private armHandshake(connection: Connection, delayMs: number, onTimeout: () => void) {
    clearTimeout(connection.handshakeTimer);
    connection.handshakeTimer = setTimeout(() => this.guard(connection, onTimeout), delayMs);
  }

  private fallbackToRelay(connection: Connection, reason: unknown) {
    if (this.current !== connection || connection.strategy !== "rtc") return;
    if (this.closed || connection.phase === "ready" || connection.socket.readyState !== 1) {
      this.fail(connection, reason);
      return;
    }
    const oldId = connection.connectionId;
    if (oldId) {
      const superseded = connection.supersededConnectionIds;
      superseded.add(oldId);
      if (superseded.size > 16) superseded.delete(superseded.values().next().value!);
    }
    const rtc = connection.rtc;
    connection.strategy = "relay";
    connection.phase = "connecting";
    connection.rtc = undefined;
    connection.abort.abort();
    connection.abort = new AbortController();
    rtc?.close();
    connection.noise?.destroy();
    connection.noise = undefined;
    connection.connectionId = undefined;
    connection.transport = undefined;
    connection.codec.clear();
    connection.incoming = 0;
    connection.outgoing = 0;
    connection.earlyCiphertexts.length = 0;
    connection.earlyCiphertextBytes = 0;
    this.armHandshake(connection, 15_000, () => {
      this.fail(connection, new RelayError("RELAY_TIMEOUT", "Relay handshake timed out"));
    });
    this.guard(connection, () => this.requestLink(connection, ["relay"]));
  }

  private requestLink(connection: Connection, preferredTransports: string[]) {
    connection.phase = "connecting";
    this.send(connection, "connect.request", { hostDeviceId: this.peer.hostDeviceId, preferredTransports });
  }

  private fail(connection: Connection, reason: unknown) {
    if (this.current !== connection) return;
    this.current = undefined;
    connection.abort.abort();
    clearTimeout(connection.handshakeTimer);
    clearInterval(connection.watchdog);
    connection.rtc?.close();
    connection.rtc = undefined;
    connection.earlyCiphertexts.length = 0;
    connection.earlyCiphertextBytes = 0;
    connection.noise?.destroy();
    connection.codec.clear();
    connection.reject(reason);
    for (const request of connection.pending.values()) request.reject(reason);
    connection.socket.close();
    this.emitStats();
  }

  private target(connection: Connection) {
    return { connectionId: connection.connectionId, targetDeviceId: this.peer.hostDeviceId };
  }

  private send(connection: Connection, type: string, payload: unknown) {
    const text = envelope(type, payload);
    const length = utf8(text).length;
    if (connection.socket.readyState !== 1) throw disconnected();
    if (length > (type === "relay" ? connection.relayMax : connection.controlMax) ||
        connection.socket.bufferedAmount + length > 8 * 1024 * 1024) {
      throw new Error("Relay send limit exceeded");
    }
    connection.lastSent = performance.now();
    connection.sentBytes += length;
    this.sessionSentBytes += length;
    if (type === "relay") {
      connection.relaySentBytes += length;
      this.sessionRelayBytes += length;
      this.scheduleRelayStatsEmit();
    }
    try { connection.socket.send(text); }
    catch { throw disconnected(); }
  }

  private startNoiseHandshake(connection: Connection, transport: TransportMode) {
    if (this.current !== connection) return;
    connection.transport = transport;
    connection.noise = new NoiseInitiator({
      privateKey: this.identity.privateKey,
      remoteKey: unbase64url(this.peer.hostIdentityKey),
      prologue: noisePrologue(connection.connectionId!, this.peer.hostDeviceId, this.identity.deviceId),
    });
    connection.phase = "handshake";
    this.armHandshake(connection, 15_000, () => {
      const error = new RelayError("RELAY_TIMEOUT", "Noise handshake timed out");
      if (connection.strategy === "rtc") this.fallbackToRelay(connection, error);
      else this.fail(connection, error);
    });
    this.send(connection, "transport.selected", { ...this.target(connection), transport });
    this.send(connection, "secure.handshake", { ...this.target(connection), step: 1, data: base64url(connection.noise.writeHandshake()) });
  }

  private async fetchIceServers(connection: Connection, turn: boolean): Promise<RTCIceServer[]> {
    if (!this.fetcher || !connection.connectionId) return [];
    const url = new URL("/api/v1/turn/credentials", this.httpBaseUrl);
    url.searchParams.set("connection_id", connection.connectionId);
    const timeout = AbortSignal.timeout(3_500);
    const signal = AbortSignal.any([connection.abort.signal, timeout]);
    const res = await this.fetcher(url.href, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: "Bearer " + this.identity.accessToken,
        "x-opl-account": this.peer.accountScope,
      },
      signal,
    }).catch(() => undefined);
    if (!res?.ok) return [];
    const data = await res.json().catch(() => undefined) as { iceServers?: unknown } | undefined;
    if (!Array.isArray(data?.iceServers)) return [];
    const servers: RTCIceServer[] = [];
    for (const entry of data.iceServers) {
      if (!entry || typeof entry !== "object") continue;
      const rawUrls = (entry as { urls?: unknown }).urls;
      const list = typeof rawUrls === "string" ? [rawUrls] : Array.isArray(rawUrls) ? rawUrls.filter((u): u is string => typeof u === "string") : [];
      const urls = turn
        ? list.filter(url => url.startsWith("turn:") || url.startsWith("turns:"))
        : list.filter(url => url.startsWith("stun:") || url.startsWith("stuns:"));
      if (!urls.length) continue;
      if (!turn) {
        servers.push({ urls });
      } else {
        const { username, credential } = entry as { username?: unknown; credential?: unknown };
        if (typeof username === "string" && username && typeof credential === "string" && credential) {
          servers.push({ urls, username, credential });
        }
      }
    }
    return servers;
  }

  private async negotiateRtc(connection: Connection, signal: AbortSignal) {
    const turn = connection.strategy === "turn";
    const isCurrent = () => this.current === connection && !signal.aborted;
    const iceServers = await this.fetchIceServers(connection, turn);
    if (!isCurrent()) return;
    if (turn && !iceServers.length) throw new RelayError("TURN_UNAVAILABLE", "TURN credentials are unavailable");
    const rtc = new BrowserRtcClient({
      iceServers,
      turnOnly: turn,
      negotiateTimeoutMs: connection.negotiateTimeoutMs,
      peerFactory: this.peerFactory,
      onSignal: sig => {
        if (!isCurrent()) return;
        this.guard(connection, () => {
          if (sig.type === "offer") {
            this.send(connection, "signal.offer", { ...this.target(connection), sdp: sig.sdp });
          } else {
            this.send(connection, "signal.ice", { ...this.target(connection), candidate: sig.candidate });
          }
        });
      },
      onMessage: bytes => {
        if (!isCurrent()) return;
        this.guard(connection, () => {
          connection.lastReceived = performance.now();
          if (connection.phase === "ready") {
            this.handleEncryptedBytes(connection, bytes, false);
          } else if (connection.phase === "handshake"
              && connection.earlyCiphertexts.length < MAX_EARLY_CIPHERTEXTS
              && connection.earlyCiphertextBytes + bytes.length <= MAX_EARLY_CIPHERTEXT_BYTES) {
            connection.earlyCiphertexts.push(bytes);
            connection.earlyCiphertextBytes += bytes.length;
          }
        });
      },
      onClose: () => {
        if (isCurrent()) this.rtcFailed(connection, disconnected());
      },
    });
    connection.rtc = rtc;
    const selected = await rtc.connect(signal);
    if (!isCurrent()) return;
    if (turn ? selected !== "turn" : selected !== "lan" && selected !== "p2p") throw new FallbackToRelayError();
    this.startNoiseHandshake(connection, selected);
  }

  private rtcFailed(connection: Connection, reason: unknown) {
    if (connection.strategy === "rtc" && connection.phase !== "ready") {
      this.fallbackToRelay(connection, new FallbackToRelayError());
    } else {
      this.fail(connection, reason);
    }
  }

  private handleEncryptedBytes(connection: Connection, ciphertext: Uint8Array, isRelay: boolean) {
    const message = connection.codec.decode(connection.noise!.decrypt(ciphertext));
    connection.receivedBytes += ciphertext.length;
    this.sessionReceivedBytes += ciphertext.length;
    if (isRelay) {
      connection.relayReceivedBytes += ciphertext.length;
      this.sessionRelayBytes += ciphertext.length;
      this.scheduleRelayStatsEmit();
    }
    if (message) this.receiveRPC(connection, message);
  }

  private receive(connection: Connection, data: unknown, negotiation: { turnAdvertised: boolean }) {
    if (typeof data !== "string" || data.length > connection.relayMax) throw new Error("Invalid Relay frame");
    const bytes = utf8(data);
    if (bytes.length > connection.relayMax) throw new Error("Relay frame too large");
    const { type, payload } = readEnvelope(bytes);
    if (type !== "relay" && bytes.length > connection.controlMax) throw new Error("Control frame too large");
    const staleId = typeof payload.connectionId === "string" ? payload.connectionId : undefined;
    if (staleId && staleId !== connection.connectionId && connection.supersededConnectionIds.has(staleId) &&
        ["signal.offer", "signal.answer", "signal.ice", "connect.rejected", "error", "transport.selected", "secure.handshake"].includes(type)) return;
    connection.lastReceived = performance.now();
    switch (type) {
      case "hello.ack": {
        const capabilities = Array.isArray(payload.capabilities) ? payload.capabilities.map(String) : [];
        if (connection.phase !== "hello" || payload.protocol !== 1 || !capabilities.includes("transport.relay")) {
          throw new Error("Relay capability missing");
        }
        connection.controlMax = integer(payload.maxControlFrameBytes, 1, CONTROL_MAX);
        connection.relayMax = integer(payload.maxRelayFrameBytes, 1, RELAY_MAX);
        const turnAvailable = capabilities.includes("transport.turn") && payload.webrtcEnabled !== false;
        negotiation.turnAdvertised ||= turnAvailable;
        if (connection.strategy === "rtc") {
          const rtcTransports = ["lan", "p2p"].filter(t => capabilities.includes("transport." + t));
          if (payload.webrtcEnabled === false || rtcTransports.length === 0) {
            this.fallbackToRelay(connection, new FallbackToRelayError());
          } else {
            this.requestLink(connection, [...rtcTransports, "relay"]);
          }
        } else if (connection.strategy === "turn") {
          if (!turnAvailable) throw new RelayError("TURN_UNAVAILABLE", "TURN is unavailable");
          const advertised = payload.webrtcFallbackTimeoutMs;
          if (typeof advertised === "number" && Number.isSafeInteger(advertised) && advertised > 0) {
            connection.negotiateTimeoutMs = Math.min(10_000, Math.max(4_000, advertised));
          }
          this.requestLink(connection, ["turn", "relay"]);
        } else {
          this.requestLink(connection, ["relay"]);
        }
        break;
      }
      case "connect.accepted":
        if (connection.phase !== "connecting" || payload.relayEndpoint != null) throw new Error("Unexpected Relay connection");
        connection.connectionId = string(payload.connectionId);
        if (connection.strategy !== "relay") {
          connection.phase = "rtc";
          const signal = connection.abort.signal;
          this.armHandshake(connection, connection.negotiateTimeoutMs, () => {
            if (!signal.aborted) this.rtcFailed(connection, new RelayError("RELAY_TIMEOUT", "ICE negotiation timed out"));
          });
          void this.negotiateRtc(connection, signal).catch(error => {
            if (!signal.aborted) this.rtcFailed(connection, error);
          });
        } else {
          this.startNoiseHandshake(connection, "relay");
        }
        break;
      case "signal.answer":
        this.validateTarget(connection, payload);
        if (connection.rtc && typeof payload.sdp === "string") {
          const rtc = connection.rtc;
          void rtc.handleAnswer(payload.sdp).catch(error => {
            if (this.current === connection && connection.rtc === rtc) this.rtcFailed(connection, error);
          });
        }
        break;
      case "signal.ice":
        this.validateTarget(connection, payload);
        if (connection.rtc && payload.candidate && typeof payload.candidate === "object") {
          void connection.rtc.handleIce(payload.candidate as RTCIceCandidateInit).catch(() => {});
        }
        break;
      case "secure.handshake": {
        this.validateTarget(connection, payload);
        if (connection.phase !== "handshake" || payload.step !== 2) throw new Error("Unexpected Noise handshake");
        connection.noise!.readHandshake(unbase64url(string(payload.data)));
        connection.phase = "ready";
        connection.connectedAt = Date.now();
        this.lastMode = connection.transport ?? "relay";
        clearTimeout(connection.handshakeTimer);
        const buffered = connection.earlyCiphertexts.splice(0, connection.earlyCiphertexts.length);
        connection.earlyCiphertextBytes = 0;
        for (const pkt of buffered) this.handleEncryptedBytes(connection, pkt, false);
        this.emitStats();
        connection.resolve(connection.epoch);
        break;
      }
      case "relay": {
        this.validateTarget(connection, payload);
        if (connection.transport !== "relay" || connection.phase !== "ready" || integer(payload.counter, 0, Number.MAX_SAFE_INTEGER - 1) !== connection.incoming) {
          throw new Error("Unexpected Relay counter");
        }
        const message = connection.codec.decode(connection.noise!.decrypt(unbase64url(string(payload.ciphertext))));
        connection.incoming++;
        connection.relayReceivedBytes += bytes.length;
        connection.receivedBytes += bytes.length;
        this.sessionReceivedBytes += bytes.length;
        this.sessionRelayBytes += bytes.length;
        this.scheduleRelayStatsEmit();
        if (message) this.receiveRPC(connection, message);
        break;
      }
      case "ping":
        if (!string(payload.nonce)) throw new Error("Invalid Relay ping");
        this.send(connection, "pong", payload);
        break;
      case "pong": break;
      case "transport.selected":
        this.validateTarget(connection, payload);
        if (!["lan", "p2p", "turn", "relay"].includes(string(payload.transport))) throw new Error("Unexpected transport mode");
        break;
      case "connect.rejected":
      case "error": {
        const err = relayError(payload);
        if (AUTH_REFRESH_CODES.has(err.code)) this.needsTokenRefresh = true;
        if (connection.strategy === "rtc" && connection.phase !== "ready" && canFallback(err) &&
            (!staleId || staleId === connection.connectionId)) {
          this.fallbackToRelay(connection, err);
          return;
        }
        throw err;
      }
      default: throw new Error("Unexpected Relay envelope");
    }
  }

  private validateTarget(connection: Connection, payload: Record<string, unknown>) {
    if (!connection.connectionId || payload.connectionId !== connection.connectionId ||
        payload.targetDeviceId !== this.identity.deviceId) throw new Error("Unexpected Relay peer");
  }

  private receiveRPC(connection: Connection, message: Uint8Array) {
    const { type, payload } = readEnvelope(message);
    if (type === "event") return;
    if (type !== "rpc.response" && type !== "rpc.error") throw new Error("Unexpected RPC envelope");
    const request = connection.pending.get(string(payload.requestId));
    if (type === "rpc.response") request?.resolve(payload.result);
    else request?.reject(relayError(payload));
  }
}

function relayError(payload: Record<string, unknown>) {
  return new RelayError(typeof payload.code === "string" ? payload.code : "RELAY_ERROR",
    typeof payload.message === "string" ? payload.message : "Relay rejected the request");
}
