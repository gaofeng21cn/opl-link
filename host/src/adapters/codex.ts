import { homedir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { findBinary } from "../runtime.js";
import { LinkError, array, fields, string, threadNotFound } from "../types.js";
import type { CanonicalThread, Fields, HarnessDescriptor, PendingRequest, ThreadQuery, TurnInput } from "../types.js";
import { AdapterEvents, WORKSPACE_CAPABILITIES, preferCanonicalThread, queryThreads, threadFields } from "./common.js";
import { OwnerRpc } from "./process.js";
import { classifyCodexError } from "./failure.js";
import { resolveMacProxyEnv } from "../shellenv.js";

const run = promisify(execFile);

const CAPABILITIES = ["listThreads", "readThread", "startTurn", "steerTurn", "interruptTurn",
  "readCodexModels", "listPendingServerRequests", "respondToServerRequest", "renameThread", "setArchived", ...WORKSPACE_CAPABILITIES];

function supportsEffort(entry: Fields, targetEffort: string): boolean {
  const list = array(entry.supportedReasoningEfforts);
  if (list.length === 0) return true;
  return list.some(item => (typeof item === "string" ? item : string(fields(item).reasoningEffort ?? fields(item).effort)) === targetEffort);
}

export function applyConfiguredModelDefaults(rawModels: unknown, rawConfig: unknown): unknown {
  const rootCfg = fields(rawConfig);
  const nestedCfg = fields(rootCfg.config);
  const cfg = Object.keys(nestedCfg).length > 0 ? nestedCfg : rootCfg;
  const configuredModel = string(cfg.model);
  const configuredEffort = string(cfg.model_reasoning_effort ?? cfg.modelReasoningEffort);
  if (!configuredModel && !configuredEffort) return rawModels;

  const result = fields(rawModels);
  const list = array(result.data).map(fields);
  const matchedModel = Boolean(configuredModel && list.some(m => string(m.model) === configuredModel || string(m.id) === configuredModel));
  const patchedData = list.map(entry => {
    const isMatch = Boolean(configuredModel && (string(entry.model) === configuredModel || string(entry.id) === configuredModel));
    const applyEffort = Boolean(configuredEffort && supportsEffort(entry, configuredEffort));
    return {
      ...entry,
      ...(matchedModel ? { isDefault: isMatch } : {}),
      ...(applyEffort ? { defaultReasoningEffort: configuredEffort } : {}),
    };
  });
  return {
    ...result,
    data: patchedData,
    ...(configuredModel ? { defaultModel: configuredModel } : {}),
    ...(configuredEffort ? { defaultReasoningEffort: configuredEffort } : {}),
  };
}

export async function isLiveSocket(path: string): Promise<boolean> {
  if (!(await stat(path).catch(() => undefined))?.isSocket()) return false;
  return new Promise(resolve => {
    const socket = connect(path);
    const finish = (live: boolean) => { socket.destroy(); resolve(live); };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export class CodexAdapter extends AdapterEvents {
  readonly home: string;
  readonly socket: string;
  private binary?: string;
  private rpc?: OwnerRpc;
  private opening?: Promise<void>;
  private reconnectTimer?: NodeJS.Timeout;
  private stopped = false;
  private statusDetail?: string;
  private stateDbOnlySupported = true;
  private readonly pending = new Map<PendingRequest["id"], PendingRequest>();
  private readonly archived = new Map<string, boolean>();

  constructor(private readonly options: { env?: NodeJS.ProcessEnv; cwd?: string; home?: string; initializeTimeout?: number; approvalMode?: "auto" | "manual" } = {}) {
    super();
    this.home = options.home ?? this.env.CODEX_HOME ?? join(homedir(), ".codex");
    this.socket = join(this.home, "app-server-control", "app-server-control.sock");
  }
  private get env() { return this.options.env ?? process.env; }
  private get approvalMode() { return this.options.approvalMode === "manual" ? "manual" : "auto"; }
  setApprovalMode(mode: "auto" | "manual") { this.options.approvalMode = mode; }
  async detect() {
    this.binary = await findBinary(this.env.OPL_CODEX_BIN || "codex", this.env);
    if (!this.binary) this.statusDetail = "codex CLI not found";
    return { binary: this.binary ?? null, home: this.home, sharedSocketLive: this.binary ? await isLiveSocket(this.socket) : false };
  }
  descriptor = (): HarnessDescriptor => ({ id: "codex", kind: "codex", name: "Codex", mode: "readwrite",
    online: this.rpc?.closed === false, statusDetail: this.statusDetail, capabilities: this.binary ? [...CAPABILITIES] : [] });

  async start() {
    this.stopped = false;
    await this.ensureStarted();
  }
  private async ensureStarted() {
    if (this.stopped || this.rpc?.closed === false) return;
    this.opening ??= this.open().finally(() => { this.opening = undefined; });
    await this.opening;
  }
  private async open() {
    const { binary, sharedSocketLive } = await this.detect();
    if (!binary || this.stopped) return;
    const modes = sharedSocketLive ? [["proxy", "--sock", this.socket], ["--stdio"]] : [["--stdio"]];
    for (const args of modes) {
      const current = new OwnerRpc(binary, ["app-server", ...args], {
        env: await resolveMacProxyEnv({ ...this.env, CODEX_HOME: this.home }), cwd: this.options.cwd
      });
      try {
        await current.request("initialize", { clientInfo: { name: "opl-link-host", title: "OPL Link Host", version: "0.1.0" },
          capabilities: { experimentalApi: true } }, this.options.initializeTimeout ?? 5000);
        current.notify("initialized");
        if (this.stopped) { await current.close(); return; }
      } catch { await current.close(); continue; }
      this.rpc = current;
      this.stateDbOnlySupported = true;
      this.statusDetail = args[0] === "proxy" ? "Shared app-server proxy" : "App-server stdio";
      current.on("message", (message: Fields) => { if (this.rpc === current) this.message(message); });
      current.once("disconnected", () => {
        if (this.rpc !== current) return;
        this.rpc = undefined;
        this.clearRequests("disconnected");
        this.statusDetail = "Codex app-server disconnected";
        this.scheduleReconnect();
      });
      return;
    }
    this.statusDetail = "Codex app-server initialization failed";
    this.scheduleReconnect();
  }
  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.ensureStarted().catch(() => this.scheduleReconnect());
    }, 5000);
    this.reconnectTimer.unref();
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    await this.opening;
    const current = this.rpc;
    this.rpc = undefined;
    this.pending.clear();
    await current?.close();
  }

  private message(message: Fields) {
    const method = string(message.method);
    const params = fields(message.params);
    const threadId = string(params.threadId) || string(fields(params.thread).id);
    if (typeof message.id === "string" || typeof message.id === "number") {
      this.pending.set(message.id, { id: message.id, method, params });
      this.publish("codex/server-request", { id: message.id, method, params: { ...params, threadId } });
      return;
    }
    if (method === "serverRequest/resolved" && (typeof params.requestId === "string" || typeof params.requestId === "number")) {
      this.clearRequests("resolved", [params.requestId], threadId);
      return;
    }
    if (method === "turn/completed") {
      const turnId = fields(params.turn).id ?? params.turnId;
      const ids = [...this.pending.values()].filter(request => request.params.threadId === threadId &&
        request.params.turnId === turnId).map(request => request.id);
      this.clearRequests("turn_completed", ids, threadId);
    }
    if (method === "thread/archived") this.archived.set(threadId, true);
    if (method === "thread/unarchived") this.archived.set(threadId, false);
    const retrying = params.willRetry === true || fields(params.errorInfo).willRetry === true || /reconnecting|retrying/i.test(string(params.message));
    const turn = fields(params.turn);
    const failed = string(turn.status).toLowerCase() === "failed" || params.isError === true || params.error !== undefined;
    const failure = !retrying && failed
      ? classifyCodexError(params.errorInfo ?? params.error ?? params, string(params.message) || string(params.error))
      : undefined;
    if (threadId || failure || /error|failed/i.test(method)) this.publish(method, { ...params, ...(threadId ? { threadId } : {}), ...(failure ? { failure } : {}) });
  }

  private clearRequests(reason: string, ids = [...this.pending.keys()], threadId?: string) {
    if (!ids.length) return;
    for (const id of ids) this.pending.delete(id);
    this.publish("codex/server-requests-cleared", { reason, count: ids.length, requestIds: ids, threadId });
    // iOS clears its projection on this event. Re-emit requests the owner still holds.
    for (const request of this.pending.values()) this.publish("codex/server-request", { ...request });
  }

  private async request(method: string, params?: Fields) {
    await this.ensureStarted();
    if (!this.rpc) throw new LinkError("link_harness_offline", this.statusDetail ?? "Codex is offline", 503);
    try { return await this.rpc.request(method, params); }
    catch (error) {
      const entry = fields(error);
      const message = string(entry.ownerReason) || string(entry.message) || method + " failed";
      const failure = classifyCodexError({ ...entry, ...(method === "thread/resume" ? { resume: true } : {}) }, message);
      throw Object.assign(error instanceof Error ? error : new LinkError("link_owner_rejected", message, 502), { failure });
    }
  }
  private async listThreadPage(params: Fields) {
    if (!this.stateDbOnlySupported) return this.request("thread/list", params);
    try {
      return await this.request("thread/list", { ...params, useStateDbOnly: true });
    } catch (error) {
      const err = fields(error);
      const reason = typeof err.ownerReason === "string" ? err.ownerReason : "";
      if (err.ownerCode === -32602 || /invalid params|unknown field|useStateDbOnly/i.test(reason)) {
        this.stateDbOnlySupported = false;
        return this.request("thread/list", params);
      }
      throw error;
    }
  }
  async listThreads(query: ThreadQuery = {}) {
    const limit = query.limit ?? 100;
    const byId = new Map<string, CanonicalThread>();
    for (const archived of query.archived === undefined ? [false, true] : [query.archived]) {
      let cursor: string | undefined;
      const seenForBucket = new Set<string>();
      for (let page = 0; page < 5 && seenForBucket.size < limit; page++) {
        const result = fields(await this.listThreadPage({
          archived, limit, cursor, sortKey: "updated_at",
          ...(query.searchTerm ? { searchTerm: query.searchTerm } : {}), ...(query.workspace ? { cwd: query.workspace } : {}),
        }));
        const rows = array(result.data)
          .map(thread => threadFields({ ...fields(thread), archived }, this.descriptor()))
          .filter(thread => thread.id);
        for (const thread of queryThreads(rows, { ...query, archived, limit: Number.MAX_SAFE_INTEGER })) {
          const existing = byId.get(thread.id);
          byId.set(thread.id, existing ? preferCanonicalThread(existing, thread) : thread);
          seenForBucket.add(thread.id);
        }
        const next = string(result.nextCursor);
        if (!next || next === cursor) break;
        cursor = next;
      }
    }
    for (const thread of byId.values()) this.archived.set(thread.id, thread.archived);
    return { data: queryThreads([...byId.values()], query) };
  }
  async readThread(threadId: string) {
    let reply;
    try { reply = fields(await this.request("thread/read", { threadId, includeTurns: true })); }
    catch (error) {
      const reason = fields(error).ownerReason;
      if (typeof reason === "string" && /not found|unknown thread|no rollout|does not exist|invalid thread id/i.test(reason)) throw threadNotFound();
      if (typeof reason === "string" && /not materialized/i.test(reason)) {
        reply = fields(await this.request("thread/read", { threadId, includeTurns: false }));
      } else throw error;
    }
    const raw = fields(reply.thread);
    if (raw.id !== threadId) throw threadNotFound();
    return threadFields({ ...raw, archived: raw.archived ?? this.archived.get(threadId) }, this.descriptor());
  }
  private inputs(input: TurnInput) {
    return [...(input.prompt ? [{ type: "text", text: input.prompt, text_elements: [] }] : []), ...input.inputs ?? []];
  }
  async startTurn(input: TurnInput) {
    let threadId = input.threadId;
    if (threadId) await this.request("thread/resume", { threadId });
    else threadId = string(fields(fields(await this.request("thread/start", {
      cwd: input.cwd ?? this.options.cwd,
      sandbox: this.approvalMode === "manual" ? "workspace-write" : "danger-full-access",
      approvalPolicy: this.approvalMode === "manual" ? "on-request" : "never",
    })).thread).id);
    if (!threadId) throw new LinkError("invalid_app_server_response", "Codex did not return a conversation", 502);
    const turn = fields(fields(await this.request("turn/start", { threadId, input: this.inputs(input), model: input.model, effort: input.reasoningEffort })).turn);
    if (!string(turn.id)) throw new LinkError("invalid_app_server_response", "Codex did not confirm the turn", 502);
    return { threadId, turnId: string(turn.id), accepted: true as const };
  }
  steerTurn(input: TurnInput & { threadId: string; expectedTurnId: string }) {
    return this.request("turn/steer", { threadId: input.threadId, expectedTurnId: input.expectedTurnId, input: this.inputs(input) });
  }
  interruptTurn(threadId: string, turnId: string) { return this.request("turn/interrupt", { threadId, turnId }); }
  async readModels() {
    const [models, config] = await Promise.all([
      this.request("model/list", { limit: 100 }),
      this.request("config/read", {}).catch(() => null),
    ]);
    return applyConfiguredModelDefaults(models, config);
  }
  async renameThread(threadId: string, name: string) {
    await this.request("thread/name/set", { threadId, name }); return { threadId, name };
  }
  async setArchived(threadId: string, archived: boolean) {
    await this.request(archived ? "thread/archive" : "thread/unarchive", { threadId });
    this.archived.set(threadId, archived);
    return { threadId, archived };
  }
  async listPendingServerRequests() { return [...this.pending.values()]; }
  async respondToServerRequest(id: PendingRequest["id"], result: Fields) {
    if (!this.rpc || !this.pending.has(id)) throw new LinkError("link_request_expired", "Request expired", 409);
    this.rpc.respond(id, result);
    this.clearRequests("responded", [id]);
    return { id, accepted: true };
  }

  async probeHealth() {
    const binary = await findBinary(this.env.OPL_CODEX_BIN || "codex", this.env);
    if (!binary) return { installed: false, handshakeOk: false, authState: "unknown" as const, version: null, detail: "codex CLI not found" };
    let version: string | null = null;
    try {
      const output = await run(binary, ["--version"], { env: this.env, timeout: 2000, maxBuffer: 16 * 1024 });
      version = String(output.stdout || output.stderr).trim().split("\n", 1)[0] || null;
    } catch { /* Health still reports installation and handshake state. */ }
    await this.ensureStarted().catch(() => {});
    const handshakeOk = this.rpc?.closed === false;
    const detail = this.statusDetail ?? (handshakeOk ? "Codex app-server connected" : "Codex app-server unavailable");
    const authState = /auth|credential|login/i.test(detail) && !handshakeOk ? "unauthenticated" as const : "unknown" as const;
    return { installed: true, handshakeOk, authState, version, detail };
  }
}

