import { base64, concatBytes, utf8 } from "./encoding.ts";
import { RelayError, type LoopbackRequest, type RelayTransport, type TransportEpoch, type TransportStats } from "./relay-transport.ts";
import type {
  BootstrapResponse, DesktopConfigureResult, DesktopInfo, DownloadedWorkspaceFile, Fields, GitSummary, HandoffReceipt, OwnerEvent, PendingServerRequest,
  ReadThreadOptions, ReleaseThreadReceipt, SteerParams, ThreadItemResult, ThreadQuery, ThreadSnapshot, ThreadSummary,
  TurnParams, TurnReceipt, UnchangedThread, UploadReceipt, UploadedAttachment, WorkspaceFile, WorkspaceListing,
} from "./types.ts";
import { decodeJSON, record, string } from "./wire.ts";

const SCHEMA = "opl_link_studio_wire.v2";
export interface EventStreamOptions {
  onStateChange?: (state: "connected" | "reconnecting") => void;
  partial?: boolean;
  initialAfterSeq?: number;
}
const JSON_LIMIT = 16 * 1024 * 1024;
const STREAM_LIMIT = 64 * 1024 * 1024;
const SSE_LIMIT = 8 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 256 * 1024;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_CHUNK_BYTES = 512 * 1024;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
type LinkTransport = Pick<RelayTransport, "connect" | "epoch" | "httpOpen" | "httpRead" | "httpClose" | "close" | "transportMode"> &
  Partial<Pick<RelayTransport, "stats">>;
type Gunzip = (bytes: Uint8Array, maximum: number) => Uint8Array | Promise<Uint8Array>;
interface LinkAPIOptions {
  gunzip?: Gunzip;
  expectedHostId?: string;
  onVerifiedHostName?: (name: string) => void;
}

export class HostError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HostError";
    this.status = status;
    this.code = code;
  }
}

export class SSEParser {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private pending = "";
  private data: string[] = [];
  private size = 0;

  *push(bytes: Uint8Array): Generator<OwnerEvent> {
    const text = this.pending + this.decoder.decode(bytes, { stream: true });
    let start = 0;
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", start)) {
      const line = text.slice(start, text[end - 1] === "\r" ? end - 1 : end);
      start = end + 1;
      if (!line && this.data.length) {
        const event = record(decodeJSON(utf8(this.data.join("\n"))));
        this.data = [];
        this.size = 0;
        const seq = typeof event.seq === "number" && Number.isSafeInteger(event.seq) ? event.seq : undefined;
        yield { method: string(event.method), params: record(event.params), ...(seq === undefined ? {} : { seq }) };
      } else if (line.startsWith("data:") || line === "data") {
        const value = line.slice(5).replace(/^ /, "");
        this.size += utf8(value).length + (this.data.length ? 1 : 0);
        if (this.size > SSE_LIMIT) throw new Error("SSE event exceeds wire limit");
        this.data.push(value);
      }
    }
    this.pending = text.slice(start);
    if (this.pending.length > SSE_LIMIT || utf8(this.pending).length > SSE_LIMIT) throw new Error("SSE line exceeds wire limit");
  }

  finish() { this.decoder.decode(); }
}

export class LinkAPI {
  private token?: string;
  private gzipUnsupportedForEpoch?: TransportEpoch;
  private claimDeviceName?: string;
  private claimInflight?: Promise<void>;

  readonly transport: LinkTransport;
  private readonly gunzip: Gunzip;
  private readonly apiOptions: LinkAPIOptions;

  constructor(transport: LinkTransport, options: LinkAPIOptions = {}) {
    this.transport = transport;
    this.gunzip = options.gunzip ?? decompressGzip;
    this.apiOptions = options;
  }

  close() {
    this.token = undefined;
    this.claimInflight = undefined;
    this.transport.close();
  }

  transportStats(): TransportStats {
    return this.transport.stats?.() ?? {
      mode: this.transport.transportMode,
      state: this.transport.epoch === undefined ? "idle" : "connected",
      connectedAt: null,
      connectionSentBytes: 0,
      connectionReceivedBytes: 0,
      connectionRelayBytes: 0,
      sessionSentBytes: 0,
      sessionReceivedBytes: 0,
      sessionRelayBytes: 0,
    };
  }

  async claimAccount(deviceName = "OPL Link Web") {
    this.claimDeviceName = deviceName;
    const claim = record(await this.json("account/claim", { deviceName }, { gzip: false }));
    if (claim.schema !== SCHEMA || !string(claim.token)) throw new Error("Invalid companion claim");
    this.verifyHost(claim.host);
    this.token = string(claim.token);
  }

  private async reclaimAccount(expectedToken?: string): Promise<void> {
    if (!this.claimDeviceName) throw new Error("No companion claim device name");
    if (this.token && expectedToken && this.token !== expectedToken) return;
    if (!this.claimInflight) {
      const deviceName = this.claimDeviceName;
      this.claimInflight = this.claimAccount(deviceName).finally(() => {
        this.claimInflight = undefined;
      });
    }
    await this.claimInflight;
  }

  async bootstrap(): Promise<BootstrapResponse> {
    const response = await this.json<BootstrapResponse>("bootstrap");
    if (response.schema !== SCHEMA) throw new Error("Unsupported companion schema");
    const name = this.verifyHost(response.host);
    return this.apiOptions.expectedHostId === undefined ? response : { ...response, host: { ...response.host, name: name ?? "" } };
  }

  private verifyHost(value: unknown) {
    if (this.apiOptions.expectedHostId === undefined) return;
    const host = value as Partial<BootstrapResponse["host"]> | undefined;
    if (host?.id !== this.apiOptions.expectedHostId) {
      this.close();
      throw new HostError(502, "identity_changed", "Host identity changed");
    }
    if (typeof host.name !== "string" || /[\p{Cc}\p{Cf}]/u.test(host.name)) return;
    const name = host.name.trim();
    if (!name || utf8(name).length > 128) return;
    this.apiOptions.onVerifiedHostName?.(name);
    return name;
  }

  listThreads(query: ThreadQuery = {}) { return this.invoke<{ data: ThreadSummary[] }>("listThreads", { ...query }); }

  readThread(threadId: string, options: ReadThreadOptions = {}): Promise<ThreadSnapshot | UnchangedThread> {
    return this.invoke("readThread", { ...options, threadId }, STREAM_LIMIT);
  }

  async readThreadItem(threadId: string, itemId: string, turnId?: string, harnessId?: string): Promise<ThreadItemResult> {
    if (turnId === undefined) {
      const thread = await this.readThread(threadId, { slim: true, harnessId });
      if (thread.unchanged) throw new Error("Expected a full thread snapshot");
      const matches = thread.turns.filter(turn => turn.items.some(item => item.id === itemId));
      if (matches.length !== 1) throw new HostError(404, "link_item_not_found", "Select the item's turn");
      turnId = matches[0].id;
      harnessId = thread.harnessId;
    }
    return this.invoke("readThreadItem", { threadId, itemId, turnId, harnessId });
  }

  startThread(params: TurnParams) { return this.invoke<TurnReceipt>("startTurn", { ...params }); }
  startTurn(threadId: string, params: TurnParams) { return this.invoke<TurnReceipt>("startTurn", { ...params, threadId }); }
  forkThread(forkFromThreadId: string, params: TurnParams) {
    return this.invoke<TurnReceipt>("startTurn", { ...params, forkFromThreadId });
  }
  releaseThread(threadId?: string, harnessId?: string) {
    return this.invoke<ReleaseThreadReceipt>("releaseThread", {
      ...(threadId ? { threadId } : {}),
      ...(harnessId ? { harnessId } : {}),
    });
  }
  steerTurn(threadId: string, params: SteerParams) { return this.invoke("steerTurn", { ...params, threadId }); }
  renameThread(threadId: string, name: string, harnessId?: string) {
    return this.invoke<{ threadId: string; name: string }>("renameThread", { threadId, name, harnessId });
  }

  async interruptTurn(threadId: string, turnId?: string, harnessId?: string) {
    if (turnId === undefined) {
      const thread = await this.readThread(threadId, { slim: true, harnessId });
      if (thread.unchanged) throw new Error("Expected a full thread snapshot");
      const active = thread.turns.filter(turn => turn.status === "inProgress");
      if (active.length !== 1) throw new HostError(409, "link_active_turn_required", "Select the active turn");
      turnId = active[0].id;
      harnessId = thread.harnessId;
    }
    return this.invoke("interruptTurn", { threadId, turnId, harnessId });
  }

  listPendingRequests(harnessId?: string) { return this.invoke<PendingServerRequest[]>("listPendingServerRequests", { harnessId }); }
  respondToRequest(id: string | number, response: Fields, harnessId?: string) {
    return this.invoke("respondToServerRequest", { id, response, harnessId });
  }
  handoffReadOnlyThread(threadId: string, targetHarness = "antigravity-cli") {
    return this.invoke<HandoffReceipt>("startTurn", { harnessId: targetHarness, handoffFrom: { threadId, harnessId: "antigravity-desktop" } });
  }
  setArchived(threadId: string, archived: boolean, harnessId?: string) {
    return this.invoke<{ threadId: string; archived: boolean }>("setArchived", { threadId, archived, confirmed: true, harnessId });
  }
  listModels(harnessId?: string) { return this.invoke("readCodexModels", { harnessId }); }
  readDesktopInfo(options: { includeSecret?: boolean } = {}): Promise<DesktopInfo> {
    return this.invoke<DesktopInfo>("readDesktopInfo", options.includeSecret ? { includeSecret: true } : {});
  }
  configureDesktop(options: { installIfMissing?: boolean; rotatePassword?: boolean } = {}): Promise<DesktopConfigureResult> {
    return this.invoke<DesktopConfigureResult>("configureDesktop", {
      ...(options.installIfMissing !== undefined ? { installIfMissing: options.installIfMissing } : {}),
      ...(options.rotatePassword !== undefined ? { rotatePassword: options.rotatePassword } : {}),
    });
  }
  listWorkspace(threadId: string, relativePath?: string, harnessId?: string) {
    return this.invoke<WorkspaceListing>("listThreadWorkspace", { threadId, relativePath, harnessId });
  }
  readWorkspaceFile(threadId: string, relativePath: string, harnessId?: string) {
    return this.invoke<WorkspaceFile>("readThreadWorkspaceFile", { threadId, relativePath, harnessId });
  }
  readWorkspaceGit(threadId: string, harnessId?: string) {
    return this.invoke<GitSummary>("readThreadWorkspaceGit", { threadId, harnessId });
  }

  async uploadAttachment(
    file: Blob,
    options: { name: string; mimeType?: string; threadId?: string; cwd?: string; harnessId?: string },
    signal?: AbortSignal,
  ): Promise<UploadedAttachment> {
    const raw = new Uint8Array(await file.arrayBuffer());
    if (raw.byteLength < 1 || raw.byteLength > MAX_UPLOAD_BYTES) {
      throw new Error("单个附件大小需在 1B 至 10MB 之间");
    }
    const digestBuf = await crypto.subtle.digest("SHA-256", raw);
    const sha256 = Array.from(new Uint8Array(digestBuf), b => b.toString(16).padStart(2, "0")).join("");
    const receipt = await this.pathJson<UploadReceipt>("/api/link/uploads", "POST", {
      requestId: crypto.randomUUID(),
      name: options.name,
      mimeType: options.mimeType || file.type || "application/octet-stream",
      size: raw.byteLength,
      sha256,
      ...(options.threadId ? { threadId: options.threadId } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.harnessId ? { harnessId: options.harnessId } : {}),
    }, { signal });
    for (let offset = 0; offset < raw.byteLength; offset += UPLOAD_CHUNK_BYTES) {
      signal?.throwIfAborted();
      const chunk = raw.subarray(offset, Math.min(raw.byteLength, offset + UPLOAD_CHUNK_BYTES));
      await this.pathJson<UploadReceipt>(`/api/link/uploads/${receipt.id}`, "PUT", {
        offset,
        base64: base64(chunk),
      }, { signal });
    }
    return { uploadId: receipt.id, name: options.name, sizeBytes: raw.byteLength };
  }

  deleteUpload(uploadId: string) {
    return this.pathJson<{ id: string; removed: boolean }>(`/api/link/uploads/${uploadId}`, "DELETE");
  }

  async downloadWorkspaceFile(
    threadId: string,
    relativePath: string,
    harnessId?: string,
    signal?: AbortSignal,
  ): Promise<DownloadedWorkspaceFile> {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    let etag: string | undefined;
    let expectedSize = 0;
    while (true) {
      signal?.throwIfAborted();
      const qs = new URLSearchParams({
        threadId,
        relativePath,
        offset: String(offset),
        length: String(DOWNLOAD_CHUNK_BYTES),
        ...(harnessId ? { harnessId } : {}),
      });
      const res = await this.rawRequest(`/api/link/download?${qs.toString()}`, "GET", {
        headers: etag ? { "if-match": etag } : {},
        gzip: false,
        maximum: DOWNLOAD_CHUNK_BYTES + 4096,
        signal,
      });
      etag ??= res.headers.etag;
      const sizeHeader = Number(res.headers["x-opl-file-size"]);
      if (Number.isSafeInteger(sizeHeader) && sizeHeader >= 0) {
        if (sizeHeader > MAX_DOWNLOAD_BYTES) throw new Error("文件超过网页端 64MB 安全下载上限，请在桌面端查看");
        expectedSize = sizeHeader;
      }
      if (res.bytes.byteLength > 0) {
        chunks.push(res.bytes);
        offset += res.bytes.byteLength;
      }
      if (offset > MAX_DOWNLOAD_BYTES) throw new Error("下载大小超过安全上限");
      if (res.headers["x-opl-file-eof"] === "true" || res.bytes.byteLength === 0 || (expectedSize > 0 && offset >= expectedSize)) {
        break;
      }
    }
    return { bytes: concatBytes(...chunks), sizeBytes: expectedSize || offset };
  }

  async openEvents(
    onEvent: (event: OwnerEvent) => void,
    onError: (error: unknown) => void,
    signal: AbortSignal,
    options?: EventStreamOptions,
  ): Promise<void> {
    let backoffMs = 1000;
    let reclaimedSinceSuccess = false;
    let lastSeq = options?.initialAfterSeq ?? 0;
    while (!signal.aborted) {
      const usedToken = this.token;
      try {
        const epoch = await this.transport.connect();
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        try {
          const query = new URLSearchParams();
          if (options?.partial) query.set("partial", "1");
          if (lastSeq > 0) query.set("afterSeq", String(lastSeq));
          const path = query.size ? "/api/link/events?" + query.toString() : "/api/link/events";
          const head = await this.transport.httpOpen({
            id, path, method: "GET", headers: this.headers({ accept: "text/event-stream" }),
          }, epoch, signal);
          if (head.status !== 200) throw new HostError(head.status, "link_event_stream_rejected", "Host rejected the event stream");
          if (head.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "text/event-stream") {
            throw new Error("Invalid event stream content type");
          }
          backoffMs = 1000;
          reclaimedSinceSuccess = false;
          options?.onStateChange?.("connected");
          const parser = new SSEParser();
          let total = 0;
          while (!signal.aborted) {
            const { data, done } = await this.transport.httpRead(id, epoch, signal);
            this.assertEpoch(epoch);
            total += data.length;
            if (total > STREAM_LIMIT) throw new Error("SSE stream exceeds wire limit");
            for (const event of parser.push(data)) {
              if (signal.aborted) break;
              this.assertEpoch(epoch);
              if (typeof event.seq === "number" && Number.isSafeInteger(event.seq) && event.seq > 0) lastSeq = event.seq;
              if (event.method === "host/ready" && record(event.params).streamReset === true) {
                const latestSeq = Number(record(event.params).latestSeq);
                lastSeq = Number.isSafeInteger(latestSeq) && latestSeq > 0 ? latestSeq : 0;
              }
              onEvent(event);
            }
            if (done || total === STREAM_LIMIT) { if (done) parser.finish(); break; }
          }
        } finally { await this.closeHandle(id, epoch); }
        if (!signal.aborted) await waitAbortable(250, signal);
      } catch (error) {
        if (signal.aborted) return;
        let currentError = error;
        if (
          currentError instanceof HostError &&
          currentError.status === 401 &&
          this.claimDeviceName &&
          !reclaimedSinceSuccess
        ) {
          try {
            await this.reclaimAccount(usedToken);
            reclaimedSinceSuccess = true;
            backoffMs = 1000;
            continue;
          } catch (reclaimError) {
            currentError = reclaimError;
          }
        }
        const sessionStatus = currentError instanceof Error && currentError.name === "SessionError"
          ? (currentError as Error & { status?: unknown }).status
          : undefined;
        const authStatus = currentError instanceof HostError
          ? currentError.status
          : (typeof sessionStatus === "number" ? sessionStatus : 0);
        if (authStatus === 401 || authStatus === 403) {
          onError(currentError);
          return;
        }
        options?.onStateChange?.("reconnecting");
        onError(currentError);
        await waitAbortable(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, 10_000);
      }
    }
  }

  private async invoke<T>(method: string, payload: Fields, maximum = JSON_LIMIT): Promise<T> {
    const response = await this.json<{ result: T }>("invoke", { method, payload, requestId: crypto.randomUUID() }, { maximum });
    if (!Object.hasOwn(record(response), "result")) throw new Error("Invalid companion response");
    return response.result;
  }

  private headers(headers: Record<string, string>) {
    return { ...headers, ...(this.token ? { authorization: "Bearer " + this.token } : {}) };
  }

  private json<T>(route: string, body?: Fields, options: { gzip?: boolean; maximum?: number; signal?: AbortSignal } = {}): Promise<T> {
    return this.pathJson<T>("/api/link/" + route, body ? "POST" : "GET", body, options);
  }

  private async pathJson<T>(
    path: string,
    method: LoopbackRequest["method"],
    body?: Fields,
    options: { gzip?: boolean; maximum?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const res = await this.rawRequest(path, method, {
      gzip: options.gzip,
      maximum: options.maximum,
      signal: options.signal,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: utf8(JSON.stringify(body)) } : {}),
    });
    return decodeJSON(res.bytes) as T;
  }

  private async rawRequest(
    path: string,
    method: LoopbackRequest["method"],
    options: { headers?: Record<string, string>; body?: Uint8Array; gzip?: boolean; maximum?: number; signal?: AbortSignal } = {},
    reclaimAttempted = false,
  ): Promise<{ status: number; headers: Record<string, string>; bytes: Uint8Array }> {
    const usedToken = this.token;
    try {
      return await this.rawRequestOnce(path, method, options);
    } catch (error) {
      if (
        !reclaimAttempted &&
        error instanceof HostError &&
        error.status === 401 &&
        path !== "/api/link/account/claim" &&
        path !== "/api/link/claim" &&
        this.claimDeviceName
      ) {
        await this.reclaimAccount(usedToken);
        options.signal?.throwIfAborted();
        return this.rawRequest(path, method, options, true);
      }
      throw error;
    }
  }

  private async rawRequestOnce(
    path: string,
    method: LoopbackRequest["method"],
    options: { headers?: Record<string, string>; body?: Uint8Array; gzip?: boolean; maximum?: number; signal?: AbortSignal } = {},
  ): Promise<{ status: number; headers: Record<string, string>; bytes: Uint8Array }> {
    const maximum = options.maximum ?? JSON_LIMIT;
    const epoch = await this.transport.connect();
    const id = crypto.randomUUID();
    const request: LoopbackRequest = {
      id, path, method,
      headers: this.headers(options.headers ?? {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
    };
    const gzip = options.gzip !== false && this.gzipUnsupportedForEpoch !== epoch;
    let head: { status: number; headers: Record<string, string> };
    let bytes: Uint8Array;
    try {
      try {
        head = await this.transport.httpOpen({
          ...request, headers: { ...request.headers, ...(gzip ? { "accept-encoding": "gzip" } : {}) },
        }, epoch, options.signal);
      } catch (error) {
        if (!gzip || !(error instanceof RelayError) || error.code !== "INVALID_MESSAGE" ||
            !["Unsupported or duplicate request header", "Unsupported or duplicate request header."].includes(error.message)) throw error;
        // This RPC rejection precedes handle allocation and any owner mutation.
        this.assertEpoch(epoch);
        this.gzipUnsupportedForEpoch = epoch;
        head = await this.transport.httpOpen(request, epoch, options.signal);
      }
      const parts: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { data, done } = await this.transport.httpRead(id, epoch, options.signal);
        total += data.length;
        if (total > maximum) throw new Error("Host response exceeds wire limit");
        if (data.length) parts.push(data);
        if (done) break;
      }
      bytes = concatBytes(...parts);
      const encoding = head.headers["content-encoding"]?.trim().toLowerCase();
      if (encoding && encoding !== "identity") {
        if (encoding !== "gzip") throw new Error("Unsupported Host content encoding");
        const inflated = await this.gunzip(bytes, maximum);
        if (inflated.length > maximum) throw new Error("Inflated response exceeds wire limit");
        bytes = new Uint8Array(inflated);
      }
      this.assertEpoch(epoch);
      if (head.status < 200 || head.status >= 300) {
        const decoded = decodeJSON(bytes);
        const error = record(record(decoded).error);
        throw new HostError(head.status, string(error.code), string(error.message));
      }
    } finally { await this.closeHandle(id, epoch); }
    this.assertEpoch(epoch);
    return { status: head.status, headers: head.headers, bytes };
  }

  private assertEpoch(epoch: TransportEpoch) {
    if (this.transport.epoch !== epoch) throw new RelayError("TRANSPORT_CLOSED", "Relay connection changed");
  }

  private async closeHandle(id: string, epoch: TransportEpoch) {
    await this.transport.httpClose(id, epoch).catch(() => {});
  }
}

async function decompressGzip(bytes: Uint8Array, maximum: number) {
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return concatBytes(...parts);
      total += value.length;
      if (total > maximum) throw new Error("Inflated response exceeds wire limit");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
