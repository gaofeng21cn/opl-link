import { base64, base64url, unbase64, unbase64url, utf8 } from "./encoding.ts";
import { MAX_MESSAGE_BYTES, SecureMessageCodec } from "./framing.ts";
import { NoiseInitiator, noisePrologue } from "./noise.ts";
import { envelope, integer, readEnvelope, string } from "./wire.ts";

export type TransportMode = "relay";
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
}

export interface RelayTransportOptions {
  peer: RelayPeer;
  identity: RelayIdentity;
  socketFactory?: SocketFactory;
  allowLoopbackHTTP?: boolean;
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
const disconnected = () => new RelayError("TRANSPORT_CLOSED", "Relay connection closed");

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}
interface Connection {
  epoch: TransportEpoch;
  socket: ReturnType<SocketFactory>;
  phase: "opening" | "hello" | "connecting" | "handshake" | "ready";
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
  incoming: number;
  outgoing: number;
  connectedAt: number | null;
  sentBytes: number;
  receivedBytes: number;
  relaySentBytes: number;
  relayReceivedBytes: number;
}

export class RelayTransport {
  readonly transportMode: TransportMode = "relay";
  private readonly peer: RelayPeer;
  private readonly identity: RelayIdentity;
  private readonly factory: SocketFactory;
  private readonly url: string;
  private readonly protocols: string[];
  private current?: Connection;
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
    url.protocol = local ? "ws:" : "wss:";
    url.pathname = "/ws/v1/connect";
    this.url = url.href;
    this.protocols = ["opl-link.v1", "opl-account." + this.peer.accountScope];
    this.factory = options.socketFactory ?? ((url, protocols) => new WebSocket(url, protocols));
    this.identity = { ...options.identity, privateKey: options.identity.privateKey.slice() };
  }

  async connect(): Promise<TransportEpoch> {
    if (this.closed) throw disconnected();
    if (this.current) return this.current.ready;
    const socket = this.factory(this.url, [...this.protocols]);
    const epoch = ++this.generation;
    let resolve!: Connection["resolve"];
    let reject!: Connection["reject"];
    const promise = new Promise<TransportEpoch>((ok, fail) => { resolve = ok; reject = fail; });
    const now = performance.now();
    const connection: Connection = {
      epoch, socket, phase: "opening", ready: promise, resolve, reject, codec: new SecureMessageCodec(),
      pending: new Map(), lastReceived: now, lastSent: now, controlMax: CONTROL_MAX, relayMax: RELAY_MAX,
      incoming: 0, outgoing: 0,
      connectedAt: null, sentBytes: 0, receivedBytes: 0, relaySentBytes: 0, relayReceivedBytes: 0,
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
        protocols: [1], capabilities: ["transport.relay"],
      });
    }));
    socket.addEventListener("message", event => this.guard(connection, () => this.receive(connection, (event as MessageEvent).data)));
    socket.addEventListener("error", () => this.fail(connection, disconnected()));
    socket.addEventListener("close", () => this.fail(connection, disconnected()));
    return promise;
  }

  get epoch(): TransportEpoch | undefined {
    return this.current?.phase === "ready" ? this.current.epoch : undefined;
  }

  stats(): TransportStats {
    const connection = this.current;
    const connected = connection?.phase === "ready";
    return {
      mode: this.transportMode,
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
    if (this.current) this.fail(this.current, disconnected());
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
      // No await between encryption and send. All frames of a request enter the
      // WebSocket queue in nonce order within the same JavaScript turn.
      this.guard(connection, () => {
        if (performance.now() - connection.lastReceived >= WATCHDOG_MS) throw disconnected();
        for (const frame of connection.codec.encode(request)) {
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

  private fail(connection: Connection, reason: unknown) {
    if (this.current !== connection) return;
    this.current = undefined;
    clearTimeout(connection.handshakeTimer);
    clearInterval(connection.watchdog);
    connection.noise?.destroy();
    connection.codec.clear();
    connection.reject(reason);
    for (const request of connection.pending.values()) request.reject(reason);
    connection.socket.close();
  }

  private target(connection: Connection) {
    return { connectionId: connection.connectionId, targetDeviceId: this.peer.hostDeviceId };
  }

  private send(connection: Connection, type: string, payload: unknown) {
    const text = envelope(type, payload);
    const length = utf8(text).length;
    if (length > (type === "relay" ? connection.relayMax : connection.controlMax) ||
        connection.socket.readyState !== 1 || connection.socket.bufferedAmount + length > 8 * 1024 * 1024) {
      throw new Error("Relay send limit exceeded");
    }
    connection.lastSent = performance.now();
    connection.sentBytes += length;
    this.sessionSentBytes += length;
    if (type === "relay") {
      connection.relaySentBytes += length;
      this.sessionRelayBytes += length;
    }
    connection.socket.send(text);
  }

  private receive(connection: Connection, data: unknown) {
    if (typeof data !== "string" || data.length > connection.relayMax) throw new Error("Invalid Relay frame");
    const bytes = utf8(data);
    if (bytes.length > connection.relayMax) throw new Error("Relay frame too large");
    const { type, payload } = readEnvelope(bytes);
    if (type !== "relay" && bytes.length > connection.controlMax) throw new Error("Control frame too large");
    connection.lastReceived = performance.now();
    switch (type) {
      case "hello.ack":
        if (connection.phase !== "hello" || payload.protocol !== 1 || !Array.isArray(payload.capabilities) ||
            !payload.capabilities.includes("transport.relay")) throw new Error("Relay capability missing");
        connection.controlMax = integer(payload.maxControlFrameBytes, 1, CONTROL_MAX);
        connection.relayMax = integer(payload.maxRelayFrameBytes, 1, RELAY_MAX);
        connection.phase = "connecting";
        this.send(connection, "connect.request", { hostDeviceId: this.peer.hostDeviceId, preferredTransports: ["relay"] });
        break;
      case "connect.accepted":
        if (connection.phase !== "connecting" || payload.relayEndpoint != null) throw new Error("Unexpected Relay connection");
        connection.connectionId = string(payload.connectionId);
        connection.noise = new NoiseInitiator({
          privateKey: this.identity.privateKey, remoteKey: unbase64url(this.peer.hostIdentityKey),
          prologue: noisePrologue(connection.connectionId, this.peer.hostDeviceId, this.identity.deviceId),
        });
        connection.phase = "handshake";
        this.send(connection, "transport.selected", { ...this.target(connection), transport: "relay" });
        this.send(connection, "secure.handshake", { ...this.target(connection), step: 1, data: base64url(connection.noise.writeHandshake()) });
        break;
      case "secure.handshake":
        this.validateTarget(connection, payload);
        if (connection.phase !== "handshake" || payload.step !== 2) throw new Error("Unexpected Noise handshake");
        connection.noise!.readHandshake(unbase64url(string(payload.data)));
        connection.phase = "ready";
        connection.connectedAt = Date.now();
        clearTimeout(connection.handshakeTimer);
        connection.resolve(connection.epoch);
        break;
      case "relay": {
        this.validateTarget(connection, payload);
        if (connection.phase !== "ready" || integer(payload.counter, 0, Number.MAX_SAFE_INTEGER - 1) !== connection.incoming) {
          throw new Error("Unexpected Relay counter");
        }
        const message = connection.codec.decode(connection.noise!.decrypt(unbase64url(string(payload.ciphertext))));
        connection.incoming++;
        connection.relayReceivedBytes += bytes.length;
        connection.receivedBytes += bytes.length;
        this.sessionReceivedBytes += bytes.length;
        this.sessionRelayBytes += bytes.length;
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
        if (payload.transport !== "relay") throw new Error("Unexpected transport mode");
        break;
      case "connect.rejected":
      case "error": throw relayError(payload);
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
