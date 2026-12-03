import { concatBytes } from "./encoding.ts";

export const RTC_DATA_CHANNEL_LABEL = "dsh";

/** IPv6 link-local candidates can stall Apple/LAN ICE for several seconds. */
export function isIgnoredIceCandidate(sdp: string): boolean {
  // ICE candidate grammar puts the connection address after priority.
  const fields = sdp.trim().split(/\s+/);
  return fields.length >= 8 && fields[4]!.toLowerCase().startsWith("fe80:");
}
const RTC_CHUNK_MAGIC = Uint8Array.of(82, 84, 67, 72); // "RTCH"
const RTC_CHUNK_HEADER_BYTES = 12;
const RTC_CHUNK_PAYLOAD_BYTES = 8 * 1024;
const RTC_CHUNK_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const RTC_CHUNK_MAX_TOTAL = Math.ceil(RTC_CHUNK_MAX_MESSAGE_BYTES / RTC_CHUNK_PAYLOAD_BYTES);
const MAX_IN_FLIGHT_MESSAGES = 8;
const MAX_ASSEMBLY_AGE_MS = 30_000;

interface ChunkAssembly {
  total: number;
  receivedBytes: number;
  chunks: Uint8Array[];
  updatedAt: number;
}

/** Replicates DSH Remote `RTCH` 8 KiB DataChannel chunking for ordered binary channels. */
export class RtcChunkCodec {
  private nextMessageId = 1;
  private readonly assemblies = new Map<number, ChunkAssembly>();
  private readonly now: () => number;

  constructor(now = () => Date.now()) {
    this.now = now;
  }

  encode(data: Uint8Array): Uint8Array[] {
    if (data.byteLength <= RTC_CHUNK_PAYLOAD_BYTES) return [data];
    if (data.byteLength > RTC_CHUNK_MAX_MESSAGE_BYTES) {
      throw new Error("WebRTC message exceeds chunk reassembly limit");
    }
    const id = this.nextMessageId;
    this.nextMessageId = id === 0xffffffff ? 1 : id + 1;
    const total = Math.ceil(data.byteLength / RTC_CHUNK_PAYLOAD_BYTES);
    const frames: Uint8Array[] = [];
    for (let index = 0; index < total; index++) {
      const start = index * RTC_CHUNK_PAYLOAD_BYTES;
      const chunk = data.subarray(start, Math.min(data.byteLength, start + RTC_CHUNK_PAYLOAD_BYTES));
      const frame = new Uint8Array(RTC_CHUNK_HEADER_BYTES + chunk.byteLength);
      frame.set(RTC_CHUNK_MAGIC);
      const view = new DataView(frame.buffer);
      view.setUint32(4, id);
      view.setUint16(8, index);
      view.setUint16(10, total);
      frame.set(chunk, RTC_CHUNK_HEADER_BYTES);
      frames.push(frame);
    }
    return frames;
  }

  decode(frame: Uint8Array): Uint8Array | undefined {
    if (!isRtcChunk(frame)) {
      if (frame.byteLength > RTC_CHUNK_MAX_MESSAGE_BYTES) {
        throw new Error("WebRTC message exceeds chunk reassembly limit");
      }
      return frame;
    }
    if (frame.byteLength < RTC_CHUNK_HEADER_BYTES) {
      throw new Error("Invalid WebRTC chunk header");
    }
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const messageId = view.getUint32(4);
    const index = view.getUint16(8);
    const total = view.getUint16(10);
    if (messageId === 0 || total < 2 || total > RTC_CHUNK_MAX_TOTAL || index >= total) {
      throw new Error("Invalid WebRTC chunk metadata");
    }
    const chunk = frame.subarray(RTC_CHUNK_HEADER_BYTES);
    const expectedTail = index === total - 1 ? chunk.byteLength > 0 : chunk.byteLength === RTC_CHUNK_PAYLOAD_BYTES;
    if (chunk.byteLength > RTC_CHUNK_PAYLOAD_BYTES || !expectedTail) {
      throw new Error("Invalid WebRTC chunk length");
    }
    this.pruneStale();
    let assembly = this.assemblies.get(messageId);
    if (!assembly) {
      if (index !== 0 || this.assemblies.size >= MAX_IN_FLIGHT_MESSAGES) {
        throw new Error("Invalid WebRTC chunk sequence");
      }
      assembly = { total, receivedBytes: 0, chunks: [], updatedAt: this.now() };
      this.assemblies.set(messageId, assembly);
    }
    if (assembly.total !== total || index !== assembly.chunks.length) {
      this.assemblies.delete(messageId);
      throw new Error("Invalid WebRTC chunk sequence");
    }
    const nextBytes = assembly.receivedBytes + chunk.byteLength;
    if (nextBytes > RTC_CHUNK_MAX_MESSAGE_BYTES) {
      this.assemblies.delete(messageId);
      throw new Error("WebRTC message exceeds reassembly limit");
    }
    assembly.chunks.push(chunk.slice());
    assembly.receivedBytes = nextBytes;
    assembly.updatedAt = this.now();
    if (assembly.chunks.length < total) return undefined;
    this.assemblies.delete(messageId);
    return concatBytes(...assembly.chunks);
  }

  clear() {
    this.assemblies.clear();
  }

  private pruneStale() {
    const cutoff = this.now() - MAX_ASSEMBLY_AGE_MS;
    for (const [id, entry] of this.assemblies) {
      if (entry.updatedAt < cutoff) this.assemblies.delete(id);
    }
  }
}

function isRtcChunk(frame: Uint8Array): boolean {
  if (frame.byteLength < RTC_CHUNK_MAGIC.byteLength) return false;
  return RTC_CHUNK_MAGIC.every((byte, idx) => frame[idx] === byte);
}

type AddressScope = "private" | "link-local" | "loopback" | "public" | "cgnat" | "reserved" | "unknown";

function addressScope(raw: unknown): AddressScope {
  if (typeof raw !== "string" || !raw) return "unknown";
  const value = raw.trim().toLowerCase();
  if (value.endsWith(".local")) return "unknown";
  const ipv4 = value.split(".").map(part => (/^\d+$/.test(part) ? Number(part) : NaN));
  if (ipv4.length === 4 && ipv4.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    if (ipv4[0] === 0 || ipv4[0] >= 224) return "reserved";
    if (ipv4[0] === 127) return "loopback";
    if (ipv4[0] === 169 && ipv4[1] === 254) return "link-local";
    if (ipv4[0] === 100 && ipv4[1] >= 64 && ipv4[1] <= 127) return "cgnat";
    if (ipv4[0] === 10 || (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31) || (ipv4[0] === 192 && ipv4[1] === 168)) {
      return "private";
    }
    return "public";
  }
  if (value === "::1") return "loopback";
  if (value.startsWith("fe80:")) return "link-local";
  if (value.startsWith("fd7a:115c:a1e0:")) return "cgnat";
  if (value.startsWith("fc") || value.startsWith("fd")) return "private";
  if (value.startsWith("ff")) return "reserved";
  return value.includes(":") ? "public" : "unknown";
}

function isLanPair(localType: string, remoteType: string, localScope: AddressScope, remoteScope: AddressScope): boolean {
  const nonLan = new Set<AddressScope>(["public", "cgnat", "reserved"]);
  const localScopes = new Set<AddressScope>(["private", "link-local", "loopback"]);
  if (localType === "host" && remoteType === "host") {
    return !nonLan.has(localScope) && !nonLan.has(remoteScope);
  }
  if (!["host", "prflx"].includes(localType) || !["host", "prflx"].includes(remoteType)) return false;
  if (localScopes.has(localScope) && localScopes.has(remoteScope)) return true;
  return (localType === "host" && localScopes.has(localScope) && remoteType === "prflx" && remoteScope === "unknown")
    || (remoteType === "host" && localScopes.has(remoteScope) && localType === "prflx" && localScope === "unknown");
}

export async function inspectSelectedRtcPath(peer: RTCPeerConnection): Promise<"lan" | "p2p" | "turn" | undefined> {
  const stats = await Promise.race([
    peer.getStats().catch(() => undefined),
    new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 250)),
  ]);
  if (!stats) return undefined;
  const candidates = new Map<string, Record<string, unknown>>();
  const pairs = new Map<string, Record<string, unknown>>();
  const selectedIds = new Set<string>();
  const nominated: Record<string, unknown>[] = [];
  for (const [id, entry] of stats.entries()) {
    const rec = entry as unknown as Record<string, unknown>;
    if (rec.type === "local-candidate" || rec.type === "remote-candidate") {
      candidates.set(String(rec.id ?? id), rec);
    } else if (rec.type === "candidate-pair") {
      pairs.set(String(rec.id ?? id), rec);
      if (rec.selected === true || rec.nominated === true) nominated.push(rec);
    } else if (rec.type === "transport" && typeof rec.selectedCandidatePairId === "string") {
      selectedIds.add(rec.selectedCandidatePairId);
    }
  }
  const ordered = [
    ...[...selectedIds].map(id => pairs.get(id)).filter((p): p is Record<string, unknown> => p !== undefined),
    ...nominated,
  ];
  for (const pair of ordered) {
    if (pair.state !== undefined && pair.state !== "succeeded") continue;
    const local = candidates.get(String(pair.localCandidateId));
    const remote = candidates.get(String(pair.remoteCandidateId));
    const lt = typeof local?.candidateType === "string" ? local.candidateType : "";
    const rt = typeof remote?.candidateType === "string" ? remote.candidateType : "";
    if (!lt && !rt) continue;
    if (lt === "relay" || rt === "relay") return "turn";
    const ls = addressScope(local?.address ?? local?.ip);
    const rs = addressScope(remote?.address ?? remote?.ip);
    return isLanPair(lt, rt, ls, rs) ? "lan" : "p2p";
  }
  return undefined;
}

export interface BrowserRtcClientOptions {
  iceServers: RTCIceServer[];
  negotiateTimeoutMs: number;
  turnOnly?: boolean;
  onSignal: (signal: { type: "offer"; sdp: string } | { type: "ice"; candidate: RTCIceCandidateInit }) => void;
  onMessage: (bytes: Uint8Array) => void;
  onClose: () => void;
  peerFactory?: (config: RTCConfiguration) => RTCPeerConnection;
}

export class BrowserRtcClient {
  private readonly pc: RTCPeerConnection;
  private readonly channel: RTCDataChannel;
  private readonly incoming = new RtcChunkCodec();
  private readonly outgoing = new RtcChunkCodec();
  private readonly remoteCandidates: RTCIceCandidateInit[] = [];
  private readonly pendingWaiters = new Set<() => void>();
  private remoteDescriptionSet = false;
  private opened = false;
  private closed = false;
  private selected?: "lan" | "p2p" | "turn";
  private openResolve?: (mode: "lan" | "p2p" | "turn") => void;
  private openReject?: (error: Error) => void;
  private negotiateTimer?: ReturnType<typeof setTimeout>;
  private readonly readyPromise: Promise<"lan" | "p2p" | "turn">;
  private readonly options: BrowserRtcClientOptions;

  constructor(options: BrowserRtcClientOptions) {
    this.options = options;
    const config: RTCConfiguration = {
      iceServers: options.iceServers,
      iceTransportPolicy: options.turnOnly ? "relay" : "all",
    };
    this.pc = options.peerFactory ? options.peerFactory(config) : new RTCPeerConnection(config);
    this.channel = this.pc.createDataChannel(RTC_DATA_CHANNEL_LABEL, { ordered: true });
    this.channel.binaryType = "arraybuffer";
    this.channel.bufferedAmountLowThreshold = 64 * 1024;
    this.readyPromise = new Promise((resolve, reject) => {
      this.openResolve = resolve;
      this.openReject = reject;
    });
    void this.readyPromise.catch(() => {}); // connect() still observes this rejection after SDP setup.
    this.wireEvents();
  }

  private wireEvents() {
    this.pc.onicecandidate = event => {
      if (this.closed || !event.candidate) return;
      const c = event.candidate;
      if (isIgnoredIceCandidate(c.candidate)) return;
      this.options.onSignal({
        type: "ice",
        candidate: typeof c.toJSON === "function" ? c.toJSON() : {
          candidate: c.candidate,
          sdpMid: c.sdpMid ?? undefined,
          sdpMLineIndex: c.sdpMLineIndex ?? undefined,
        },
      });
    };
    this.pc.onconnectionstatechange = () => this.checkConnectionFailure();
    this.pc.oniceconnectionstatechange = () => this.checkConnectionFailure();
    this.channel.onopen = () => {
      if (this.closed || this.opened) return;
      this.opened = true;
      clearTimeout(this.negotiateTimer);
      this.negotiateTimer = undefined;
      void this.resolveSelectedMode().then(mode => {
        if (this.closed) return;
        this.selected = mode;
        const resolve = this.openResolve;
        this.openResolve = undefined;
        this.openReject = undefined;
        resolve?.(mode);
      });
    };
    this.channel.onmessage = event => {
      if (this.closed || !this.opened) return;
      const raw = event.data;
      const bytes = raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : ArrayBuffer.isView(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : new TextEncoder().encode(String(raw));
      try {
        const message = this.incoming.decode(bytes);
        if (message) this.options.onMessage(message);
      } catch {
        this.close();
      }
    };
    this.channel.onbufferedamountlow = () => {
      for (const wake of this.pendingWaiters) wake();
    };
    this.channel.onclose = () => {
      if (this.closed) return;
      this.failBeforeOpen(new Error("WebRTC DataChannel closed"));
      if (this.opened) this.close();
    };
    this.channel.onerror = () => {
      if (this.closed) return;
      this.failBeforeOpen(new Error("WebRTC DataChannel error"));
      if (this.opened) this.close();
    };
  }

  private async resolveSelectedMode(): Promise<"lan" | "p2p" | "turn"> {
    const immediate = await inspectSelectedRtcPath(this.pc);
    if (immediate) return immediate;
    for (let attempt = 0; attempt < 3 && !this.closed; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 30));
      const next = await inspectSelectedRtcPath(this.pc);
      if (next) return next;
    }
    return "p2p";
  }

  private checkConnectionFailure() {
    if (this.closed || this.opened) return;
    if (["failed", "closed"].includes(this.pc.connectionState) || ["failed", "closed"].includes(this.pc.iceConnectionState)) {
      this.failBeforeOpen(new Error("WebRTC peer connection failed"));
    }
  }

  private failBeforeOpen(error: Error) {
    if (this.closed || this.opened || !this.openReject) return;
    clearTimeout(this.negotiateTimer);
    this.negotiateTimer = undefined;
    const reject = this.openReject;
    this.openResolve = undefined;
    this.openReject = undefined;
    reject(error);
    this.close();
  }

  async connect(signal?: AbortSignal): Promise<"lan" | "p2p" | "turn"> {
    if (this.closed) throw new Error("WebRTC client closed");
    if (signal?.aborted) throw new Error("WebRTC connection aborted");
    const onAbort = () => this.failBeforeOpen(new Error("WebRTC connection aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    this.negotiateTimer = setTimeout(() => {
      this.failBeforeOpen(new Error("WebRTC negotiation timed out"));
    }, this.options.negotiateTimeoutMs);
    try {
      const offer = await this.pc.createOffer();
      if (this.closed) throw new Error("WebRTC client closed");
      await this.pc.setLocalDescription(offer);
      if (this.closed || !offer.sdp) throw new Error("WebRTC local offer failed");
      this.options.onSignal({ type: "offer", sdp: offer.sdp });
      return await this.readyPromise;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async handleAnswer(sdp: string) {
    if (this.closed || this.remoteDescriptionSet) return;
    await this.pc.setRemoteDescription({ type: "answer", sdp });
    this.remoteDescriptionSet = true;
    const queued = this.remoteCandidates.splice(0, this.remoteCandidates.length);
    for (const candidate of queued) {
      await this.pc.addIceCandidate(candidate).catch(() => {});
    }
  }

  async handleIce(candidate: RTCIceCandidateInit) {
    if (this.closed) return;
    if (typeof candidate.candidate === "string" && isIgnoredIceCandidate(candidate.candidate)) return;
    if (!this.remoteDescriptionSet) {
      if (this.remoteCandidates.length < 256) this.remoteCandidates.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(candidate).catch(() => {});
  }

  async send(data: Uint8Array) {
    if (this.closed || !this.opened || this.channel.readyState !== "open") {
      throw new Error("WebRTC DataChannel is not open");
    }
    for (const frame of this.outgoing.encode(data)) {
      await this.waitBufferedBelow(256 * 1024);
      if (this.closed || this.channel.readyState !== "open") {
        throw new Error("WebRTC DataChannel is not open");
      }
      const view = frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength
        ? (frame.buffer as ArrayBuffer)
        : frame.slice().buffer;
      this.channel.send(view);
    }
  }

  private async waitBufferedBelow(limit: number) {
    const deadline = Date.now() + 15_000;
    while (!this.closed && this.channel.readyState === "open" && this.channel.bufferedAmount > limit) {
      if (Date.now() > deadline) throw new Error("WebRTC DataChannel send stalled");
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer);
          this.pendingWaiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, 20);
        this.pendingWaiters.add(wake);
      });
    }
  }

  close() {
    if (this.closed) return;
    const wasOpened = this.opened;
    this.closed = true;
    this.opened = false;
    clearTimeout(this.negotiateTimer);
    this.negotiateTimer = undefined;
    for (const wake of this.pendingWaiters) wake();
    this.pendingWaiters.clear();
    const reject = this.openReject;
    this.openResolve = undefined;
    this.openReject = undefined;
    reject?.(new Error("WebRTC closed"));
    this.incoming.clear();
    this.outgoing.clear();
    this.remoteCandidates.length = 0;
    try { this.channel.close(); } catch { /* ignore */ }
    try { this.pc.close(); } catch { /* ignore */ }
    if (wasOpened || this.selected) this.options.onClose();
  }
}
