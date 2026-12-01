import { concatBytes, utf8 } from "./encoding.ts";
import { RelayError, type LoopbackRequest, type RelayTransport, type TransportEpoch, type TransportStats } from "./relay-transport.ts";
import type {
  BootstrapResponse, Fields, GitSummary, HandoffReceipt, OwnerEvent, PendingServerRequest, ReadThreadOptions,
  SteerParams, ThreadItemResult, ThreadQuery, ThreadSnapshot, ThreadSummary, TurnParams, TurnReceipt, UnchangedThread,
  WorkspaceFile, WorkspaceListing,
} from "./types.ts";
import { decodeJSON, record, string } from "./wire.ts";

const SCHEMA = "opl_link_studio_wire.v2";
export interface EventStreamOptions {
  onStateChange?: (state: "connected" | "reconnecting") => void;
}
const JSON_LIMIT = 16 * 1024 * 1024;
const STREAM_LIMIT = 64 * 1024 * 1024;
const SSE_LIMIT = 8 * 1024 * 1024;
type LinkTransport = Pick<RelayTransport, "connect" | "epoch" | "httpOpen" | "httpRead" | "httpClose" | "close" | "transportMode"> &
  Partial<Pick<RelayTransport, "stats">>;
type Gunzip = (bytes: Uint8Array, maximum: number) => Uint8Array | Promise<Uint8Array>;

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
        yield { method: string(event.method), params: record(event.params) };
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

  readonly transport: LinkTransport;
  private readonly gunzip: Gunzip;

  constructor(transport: LinkTransport, options: { gunzip?: Gunzip } = {}) {
    this.transport = transport;
    this.gunzip = options.gunzip ?? decompressGzip;
  }

  close() { this.token = undefined; this.transport.close(); }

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
    const claim = record(await this.json("account/claim", { deviceName }, { gzip: false }));
    if (claim.schema !== SCHEMA || !string(claim.token)) throw new Error("Invalid companion claim");
    this.token = string(claim.token);
  }

  async bootstrap(): Promise<BootstrapResponse> {
    const response = await this.json<BootstrapResponse>("bootstrap");
    if (response.schema !== SCHEMA) throw new Error("Unsupported companion schema");
    return response;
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

  startThread(params: TurnParams & { cwd?: string }) { return this.invoke<TurnReceipt>("startTurn", { ...params }); }
  startTurn(threadId: string, params: TurnParams) { return this.invoke<TurnReceipt>("startTurn", { ...params, threadId }); }
  steerTurn(threadId: string, params: SteerParams) { return this.invoke("steerTurn", { ...params, threadId }); }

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
  listWorkspace(threadId: string, relativePath?: string, harnessId?: string) {
    return this.invoke<WorkspaceListing>("listThreadWorkspace", { threadId, relativePath, harnessId });
  }
  readWorkspaceFile(threadId: string, relativePath: string, harnessId?: string) {
    return this.invoke<WorkspaceFile>("readThreadWorkspaceFile", { threadId, relativePath, harnessId });
  }
  readWorkspaceGit(threadId: string, harnessId?: string) {
    return this.invoke<GitSummary>("readThreadWorkspaceGit", { threadId, harnessId });
  }

  async openEvents(
    onEvent: (event: OwnerEvent) => void,
    onError: (error: unknown) => void,
    signal: AbortSignal,
    options?: EventStreamOptions,
  ): Promise<void> {
    let backoffMs = 1000;
    while (!signal.aborted) {
      try {
        const epoch = await this.transport.connect();
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        try {
          const head = await this.transport.httpOpen({
            id, path: "/api/link/events", method: "GET", headers: this.headers({ accept: "text/event-stream" }),
          }, epoch, signal);
          if (head.status !== 200) throw new HostError(head.status, "link_event_stream_rejected", "Host rejected the event stream");
          if (head.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "text/event-stream") {
            throw new Error("Invalid event stream content type");
          }
          backoffMs = 1000;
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
              onEvent(event);
            }
            if (done || total === STREAM_LIMIT) { if (done) parser.finish(); break; }
          }
        } finally { await this.closeHandle(id, epoch); }
        if (!signal.aborted) await waitAbortable(250, signal);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof HostError && (error.status === 401 || error.status === 403)) {
          onError(error);
          return;
        }
        options?.onStateChange?.("reconnecting");
        onError(error);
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

  private async json<T>(route: string, body?: Fields, options: { gzip?: boolean; maximum?: number } = {}): Promise<T> {
    const maximum = options.maximum ?? JSON_LIMIT;
    const epoch = await this.transport.connect();
    const id = crypto.randomUUID();
    const request: LoopbackRequest = {
      id, path: "/api/link/" + route, method: body ? "POST" : "GET",
      headers: this.headers(body ? { "content-type": "application/json" } : {}),
      body: body ? utf8(JSON.stringify(body)) : undefined,
    };
    const gzip = options.gzip !== false && this.gzipUnsupportedForEpoch !== epoch;
    let result: T;
    try {
      let head;
      try {
        head = await this.transport.httpOpen({
          ...request, headers: { ...request.headers, ...(gzip ? { "accept-encoding": "gzip" } : {}) },
        }, epoch);
      } catch (error) {
        if (!gzip || !(error instanceof RelayError) || error.code !== "INVALID_MESSAGE" ||
            !["Unsupported or duplicate request header", "Unsupported or duplicate request header."].includes(error.message)) throw error;
        // This RPC rejection precedes handle allocation and any owner mutation.
        this.assertEpoch(epoch);
        this.gzipUnsupportedForEpoch = epoch;
        head = await this.transport.httpOpen(request, epoch);
      }
      const parts: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { data, done } = await this.transport.httpRead(id, epoch);
        total += data.length;
        if (total > maximum) throw new Error("Host response exceeds wire limit");
        if (data.length) parts.push(data);
        if (done) break;
      }
      let bytes = concatBytes(...parts);
      const encoding = head.headers["content-encoding"]?.trim().toLowerCase();
      if (encoding && encoding !== "identity") {
        if (encoding !== "gzip") throw new Error("Unsupported Host content encoding");
        const inflated = await this.gunzip(bytes, maximum);
        if (inflated.length > maximum) throw new Error("Inflated response exceeds wire limit");
        bytes = new Uint8Array(inflated);
      }
      this.assertEpoch(epoch);
      const decoded = decodeJSON(bytes);
      if (head.status < 200 || head.status >= 300) {
        const error = record(record(decoded).error);
        throw new HostError(head.status, string(error.code), string(error.message));
      }
      result = decoded as T;
    } finally { await this.closeHandle(id, epoch); }
    this.assertEpoch(epoch);
    return result;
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
