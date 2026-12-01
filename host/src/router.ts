import { EventEmitter } from "node:events";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { isTemporaryWorkspacePath } from "./adapters/antigravity-desktop.js";
import { queryThreads } from "./adapters/common.js";
import { projectThreadForLink, readSingleThreadItem, validateThreadProjectionOptions } from "./projection.js";
import { LinkError, array, fields, isRecord, required, string, threadNotFound } from "./types.js";
import type { CanonicalThread, Fields, HarnessAdapter, OwnerEvent, PendingRequest, ThreadQuery, TurnInput } from "./types.js";
import { Workspace } from "./workspace.js";

const ORDER = ["codex", "antigravity-cli", "antigravity-desktop", "dsh"];
const NOT_FOUND = new Set(["link_thread_not_found", "thread_not_found"]);
const DISALLOWED_WORKSPACES = new Set([
  "/", "/etc", "/private", "/private/etc", "/private/var", "/system", "/usr", "/bin", "/sbin", "/var",
  "/dev", "/proc", "/sys", "/library", "/applications", "/volumes",
]);
export const READ_METHODS = ["listThreads", "readThread", "readThreadItem", "listPendingServerRequests", "readCodexModels",
  "listThreadWorkspace", "readThreadWorkspaceFile", "readThreadWorkspaceGit"] as const;
export const MUTATIONS = ["startTurn", "steerTurn", "interruptTurn", "respondToServerRequest", "renameThread", "setArchived"] as const;
export const LINK_METHODS = [...READ_METHODS, ...MUTATIONS];
export type LinkMethod = typeof LINK_METHODS[number];
const payloadKeys: Record<LinkMethod, readonly string[]> = {
  listThreads: ["archived", "limit", "searchTerm", "workspace", "projectKey"],
  readThread: ["threadId", "includeTurns", "slim", "tailTurns", "beforeTurnId", "afterTurnId", "ifRevision"],
  readThreadItem: ["threadId", "turnId", "itemId"],
  startTurn: ["threadId", "cwd", "prompt", "model", "reasoningEffort", "attachments", "handoffFrom"],
  steerTurn: ["threadId", "expectedTurnId", "prompt", "attachments"],
  interruptTurn: ["threadId", "turnId"],
  listPendingServerRequests: [],
  respondToServerRequest: ["id", "response"],
  readCodexModels: [],
  listThreadWorkspace: ["threadId", "relativePath"],
  readThreadWorkspaceFile: ["threadId", "relativePath"],
  readThreadWorkspaceGit: ["threadId"],
  renameThread: ["threadId", "name"],
  setArchived: ["threadId", "archived", "confirmed"]
};
const unsupported = () => new LinkError("link_harness_capability_unavailable", "This action is unavailable for the selected Harness", 403);

export function validatePayload(method: LinkMethod, payload: Fields) {
  if (Object.keys(payload).some(key => key !== "harnessId" && !payloadKeys[method].includes(key))) {
    throw new LinkError("link_method_payload_rejected", "Unsupported method payload");
  }
  for (const key of ["harnessId", "threadId", "turnId", "itemId", "expectedTurnId", "name", "model", "reasoningEffort"]) {
    if (payload[key] !== undefined) required(payload[key], key);
  }
  for (const key of ["cwd", "workspace", "relativePath", "searchTerm", "projectKey"]) {
    if (payload[key] !== undefined && !(key === "relativePath" && payload[key] === "")) required(payload[key], key, 4096);
  }
  for (const key of ["includeTurns", "archived", "confirmed"]) {
    if (payload[key] !== undefined && typeof payload[key] !== "boolean") throw new LinkError("invalid_link_request", key + " is invalid");
  }
  if (payload.limit !== undefined && (typeof payload.limit !== "number" || !Number.isSafeInteger(payload.limit) || payload.limit < 1 || payload.limit > 200)) {
    throw new LinkError("invalid_link_request", "limit is invalid");
  }
  if (payload.prompt !== undefined && (typeof payload.prompt !== "string" || payload.prompt.length > 200_000)) {
    throw new LinkError("invalid_link_prompt", "Message is too large");
  }
  if (method === "readThread") validateThreadProjectionOptions(payload);
}

/** Resolves an owner once before a mutation. Only canonical reads may probe other Harnesses. */
export class MultiHarnessRouter extends EventEmitter {
  private readonly adapters = new Map<string, HarnessAdapter>();
  private readonly owners = new Map<string, string>();
  private readonly requests = new Map<string, string>();
  private readonly knownWorkspaces = new Set<string>();
  private readonly resolvedWorkspaces = new Map<string, string | null>();
  private readonly isTemporaryWorkspace: (path: string) => boolean;
  private workspacesBootstrapped = false;
  private enabledIds?: Set<string>;
  private lifecycle = Promise.resolve();
  constructor(
    adapters: HarnessAdapter[] = [],
    readonly cwd = process.cwd(),
    enabledIds?: string[],
    options: { isTemporaryWorkspace?: (path: string) => boolean } = {},
  ) {
    super();
    this.isTemporaryWorkspace = options.isTemporaryWorkspace ?? isTemporaryWorkspacePath;
    for (const adapter of adapters) this.register(adapter);
    if (enabledIds !== undefined) this.enabledIds = this.validateEnabledIds(enabledIds);
  }
  register(adapter: HarnessAdapter) {
    const { id } = adapter.descriptor();
    if (this.adapters.has(id)) throw new Error("Duplicate Harness: " + id);
    this.adapters.set(id, adapter);
    adapter.on("event", (event: OwnerEvent) => {
      if (!this.isEnabled(id)) return;
      const threadId = event.params.threadId || string(fields(event.params.params).threadId);
      if (threadId) this.remember(threadId, id);
      if (event.method === "codex/server-request") this.rememberRequest(event.params.id, id);
      if (event.method === "codex/server-requests-cleared") {
        for (const requestId of array(event.params.requestIds)) if (this.requests.get(this.requestKey(requestId)) === id) {
          this.requests.delete(this.requestKey(requestId));
        }
      }
      this.emit("event", { method: event.method, params: { ...event.params, ...(threadId ? { threadId } : {}), harnessId: id } });
    });
  }
  private requestKey(id: unknown) { return typeof id + ":" + String(id); }
  private rememberRequest(id: unknown, owner: string) {
    if (this.isEnabled(owner) && (typeof id === "string" || typeof id === "number")) this.requests.set(this.requestKey(id), owner);
  }
  private ordered() {
    return [...this.adapters.values()].sort((a, b) => this.priority(a.descriptor().id) - this.priority(b.descriptor().id));
  }
  private priority(id: string) { const rank = ORDER.indexOf(id); return rank < 0 ? ORDER.length : rank; }
  private remember(id: string, owner: string) {
    if (!this.isEnabled(owner)) return;
    const current = this.owners.get(id);
    if (current === undefined || this.priority(owner) < this.priority(current)) this.owners.set(id, owner);
    if (this.owners.size > 20_000) this.owners.delete(this.owners.keys().next().value!);
  }
  private isEnabled(id: string) { return this.enabledIds?.has(id) ?? true; }
  private requireEnabled(id: string) {
    if (!this.isEnabled(id)) throw new LinkError("link_harness_disabled", "Enable this Harness in OPL Link settings", 403);
  }
  private enabledAdapters() { return this.ordered().filter(adapter => this.isEnabled(adapter.descriptor().id)); }
  private validateEnabledIds(ids: string[]) {
    if (ids.some(id => !this.adapters.has(id))) throw new LinkError("invalid_link_harness", "Choose registered Harness IDs");
    return new Set(ids);
  }
  private transition(run: () => Promise<void>) {
    const result = this.lifecycle.then(run);
    this.lifecycle = result.catch(() => {});
    return result;
  }
  harnesses() {
    return this.ordered().map(adapter => {
      const descriptor = adapter.descriptor();
      const enabled = this.isEnabled(descriptor.id);
      return { ...descriptor, enabled, ...(!enabled ? { online: false, statusDetail: "Disabled in host settings" } : {}) };
    });
  }
  start() {
    return this.transition(async () => { await Promise.allSettled(this.enabledAdapters().map(adapter => adapter.start())); });
  }
  stop() {
    return this.transition(async () => { await Promise.allSettled(this.enabledAdapters().map(adapter => adapter.stop())); });
  }
  async setEnabledHarnesses(ids: string[]): Promise<void> {
    const next = this.validateEnabledIds(ids);
    await this.transition(async () => {
      const previous = new Set(this.enabledAdapters().map(adapter => adapter.descriptor().id));
      this.enabledIds = next;
      for (const [id, owner] of this.owners) if (!next.has(owner)) this.owners.delete(id);
      for (const [id, owner] of this.requests) if (!next.has(owner)) this.requests.delete(id);
      await Promise.allSettled(this.ordered().map(async adapter => {
        const { id } = adapter.descriptor();
        if (next.has(id) && !previous.has(id)) await adapter.start();
        else if (!next.has(id) && previous.has(id)) await adapter.stop();
      }));
      this.emit("event", { method: "harnesses/changed", params: { harnesses: this.harnesses() } });
    });
  }

  private adapter(id: string): HarnessAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new LinkError("link_harness_not_found", "Unknown Harness", 404);
    this.requireEnabled(id);
    return adapter;
  }
  private online(adapter: HarnessAdapter) {
    const descriptor = adapter.descriptor();
    this.requireEnabled(descriptor.id);
    if (!descriptor.online) throw new LinkError("link_harness_offline", descriptor.statusDetail ?? "Harness is offline", 503);
    return adapter;
  }
  private writable(adapter: HarnessAdapter) {
    this.requireEnabled(adapter.descriptor().id);
    if (adapter.descriptor().mode === "readonly") throw new LinkError("link_harness_readonly", "This Harness is read-only", 403);
    return this.online(adapter);
  }
  private archivable(adapter: HarnessAdapter) {
    const descriptor = adapter.descriptor();
    this.requireEnabled(descriptor.id);
    if (descriptor.capabilities.includes("setArchived") || descriptor.id === "dsh") return this.online(adapter);
    return this.writable(adapter);
  }
  private async recordKnownWorkspace(raw: string, markedTemp = false) {
    if (!raw || !isAbsolute(raw) || markedTemp || this.isTemporaryWorkspace(raw)) return;
    let resolved = this.resolvedWorkspaces.get(raw);
    if (resolved === undefined) {
      const candidate = await realpath(raw).catch(() => "");
      const ok = Boolean(
        candidate
        && !DISALLOWED_WORKSPACES.has(candidate.toLowerCase())
        && !this.isTemporaryWorkspace(candidate)
        && (await stat(candidate).catch(() => undefined))?.isDirectory()
      );
      resolved = ok ? candidate : null;
      if (this.resolvedWorkspaces.size > 4096) this.resolvedWorkspaces.clear();
      this.resolvedWorkspaces.set(raw, resolved);
    }
    if (resolved) this.knownWorkspaces.add(resolved);
  }
  async isAllowedWorkspace(candidate: string): Promise<string | null> {
    if (!candidate || !isAbsolute(candidate)) return null;
    const realCandidate = await realpath(candidate).catch(() => "");
    if (!realCandidate || !(await stat(realCandidate).catch(() => undefined))?.isDirectory()) return null;
    const hostRoot = await realpath(this.cwd).catch(() => resolve(this.cwd));
    if (realCandidate === hostRoot) return realCandidate;
    if (DISALLOWED_WORKSPACES.has(realCandidate.toLowerCase()) || this.isTemporaryWorkspace(realCandidate)) return null;
    if (!this.knownWorkspaces.has(realCandidate) && !this.workspacesBootstrapped) {
      await this.listThreads({ archived: false, limit: 150 }).catch(() => undefined);
    }
    return this.knownWorkspaces.has(realCandidate) ? realCandidate : null;
  }

  async listThreads(query: ThreadQuery = {}) {
    const adapters = query.harnessId ? [this.adapter(query.harnessId)] : this.enabledAdapters();
    const results = await Promise.allSettled(adapters.filter(adapter => adapter.descriptor().online)
      .map(async adapter => (await adapter.listThreads(query)).data.map(thread => this.tag(thread, adapter))));
    if (query.harnessId) this.requireEnabled(query.harnessId);
    const threads = results.flatMap(result => result.status === "fulfilled" ? result.value : [])
      .filter(thread => this.isEnabled(thread.harnessId));
    const uniquePaths = new Map<string, boolean>();
    for (const thread of threads) {
      const raw = thread.workspace || thread.cwd;
      if (!raw) continue;
      const markedTemp = thread.isTemporaryWorkspace === true;
      uniquePaths.set(raw, (uniquePaths.get(raw) ?? false) || markedTemp);
    }
    await Promise.all([...uniquePaths.entries()].map(([raw, markedTemp]) => this.recordKnownWorkspace(raw, markedTemp)));
    if (!query.harnessId && !query.workspace && !query.searchTerm) this.workspacesBootstrapped = true;
    return { data: queryThreads(threads, query) };
  }

  private tag(thread: CanonicalThread, adapter: HarnessAdapter): CanonicalThread {
    const { id, kind, name, mode } = adapter.descriptor();
    this.requireEnabled(id);
    this.remember(thread.id, id);
    return { ...thread, harnessId: id, harnessKind: kind, harnessName: name, readOnly: mode === "readonly" };
  }

  private async resolveThread(threadId: string, explicit?: string): Promise<{ adapter: HarnessAdapter; thread?: CanonicalThread }> {
    if (explicit) return { adapter: this.adapter(explicit) };
    const cached = this.owners.get(threadId);
    if (cached) return { adapter: this.adapter(cached) };
    let failure: unknown;
    for (const adapter of this.enabledAdapters()) {
      if (!this.isEnabled(adapter.descriptor().id) || !adapter.descriptor().online) continue;
      try {
        const thread = this.tag(await adapter.readThread(threadId), adapter);
        return { adapter, thread };
      } catch (error) {
        if (this.isEnabled(adapter.descriptor().id) && !NOT_FOUND.has(string(fields(error).code))) failure ??= error;
      }
    }
    if (failure) throw failure;
    throw threadNotFound();
  }

  async readThread(threadId: string, harnessId?: string) {
    const { adapter, thread } = await this.resolveThread(threadId, harnessId);
    this.requireEnabled(adapter.descriptor().id);
    return thread ?? this.tag(await this.online(adapter).readThread(threadId), adapter);
  }
  async workspace(threadId: string, harnessId?: string) {
    const thread = await this.readThread(threadId, harnessId);
    const root = isAbsolute(thread.workspace) ? thread.workspace : thread.cwd;
    return { adapter: this.adapter(thread.harnessId), workspace: new Workspace(root, thread.id), thread };
  }
  async download(threadId: string, path: string, harnessId?: string) {
    const { adapter, workspace } = await this.workspace(threadId, harnessId);
    this.requireEnabled(adapter.descriptor().id);
    return adapter.downloadWorkspaceFile ? adapter.downloadWorkspaceFile(threadId, path) : workspace.download(path);
  }

  async approveTarget(method: LinkMethod, payload: Fields) {
    const harnessId = string(payload.harnessId);
    const threadId = string(payload.threadId);
    const requestOwner = this.requests.get(this.requestKey(payload.id));
    if (payload.handoffFrom !== undefined) {
      if (threadId) throw new LinkError("invalid_link_handoff", "A handoff creates a new conversation");
      const adapter = this.writable(this.adapter(harnessId || "antigravity-cli"));
      if (!adapter.handoffFromReadOnly || adapter.descriptor().id !== "antigravity-cli") throw unsupported();
      return adapter;
    }
    if (harnessId) return method === "setArchived" ? this.archivable(this.adapter(harnessId)) : this.writable(this.adapter(harnessId));
    if (threadId) return method === "setArchived" ? this.archivable((await this.resolveThread(threadId)).adapter) : this.writable((await this.resolveThread(threadId)).adapter);
    if (method === "startTurn") {
      const candidate = this.enabledAdapters().find(adapter => adapter.descriptor().online && adapter.descriptor().mode === "readwrite" && adapter.startTurn);
      if (candidate) return candidate;
      throw unsupported();
    }
    if (method === "respondToServerRequest") return this.writable(this.adapter(requestOwner || "codex"));
    throw new LinkError("invalid_link_request", "threadId is required");
  }

  private async handoff(adapter: HarnessAdapter, source: unknown, input: TurnInput) {
    if (!isRecord(source) || Object.keys(source).some(key => !["harnessId", "threadId"].includes(key))) {
      throw new LinkError("invalid_link_handoff", "A source Harness and conversation are required");
    }
    if (source.harnessId !== "antigravity-desktop") throw new LinkError("invalid_link_handoff", "Choose an Antigravity Desktop conversation");
    const thread = await this.readThread(required(source.threadId, "threadId"), source.harnessId);
    if (!thread.readOnly || !isAbsolute(thread.workspace || thread.cwd)) {
      throw new LinkError("invalid_link_handoff", "The source conversation has no available workspace", 409);
    }
    const summary = thread.turns.slice(-8).flatMap(turn => turn.items.filter(item => ["userMessage", "agentMessage"].includes(item.type)))
      .map(item => (item.type === "userMessage" ? "User: " : "Assistant: ") +
        (string(item.text) || array(item.content).map(value => string(fields(value).text)).join("\n")).slice(0, 3000))
      .slice(-16).join("\n\n").slice(-24_000);
    const handoff = adapter.handoffFromReadOnly;
    if (!handoff) throw unsupported();
    this.writable(adapter);
    const result = await handoff.call(adapter, { threadId: thread.id, title: thread.name, workspace: thread.workspace || thread.cwd, summary }, input);
    this.remember(result.threadId, adapter.descriptor().id);
    return { ...result, accepted: true };
  }

  async invoke(method: LinkMethod, payload: Fields = {}, inputs?: Fields[], admitted?: HarnessAdapter): Promise<unknown> {
    validatePayload(method, payload);
    const harnessId = string(payload.harnessId) || undefined;
    if (harnessId) this.adapter(harnessId);
    const threadId = () => required(payload.threadId, "threadId");
    switch (method) {
      case "listThreads": return this.listThreads(payload as ThreadQuery);
      case "readThread": {
        validateThreadProjectionOptions(payload);
        return projectThreadForLink(await this.readThread(threadId(), harnessId), payload);
      }
      case "readThreadItem": return readSingleThreadItem(await this.readThread(threadId(), harnessId), {
        turnId: required(payload.turnId, "turnId"), itemId: required(payload.itemId, "itemId")
      });
      case "listPendingServerRequests": return this.pendingRequests(harnessId);
      case "readCodexModels": {
        const adapter = this.online(this.adapter(harnessId || "codex"));
        if (!adapter.readModels) throw unsupported();
        const models = await adapter.readModels();
        this.requireEnabled(adapter.descriptor().id);
        return models;
      }
      case "listThreadWorkspace":
      case "readThreadWorkspaceFile":
      case "readThreadWorkspaceGit": {
        const id = threadId();
        const { adapter, workspace } = await this.workspace(id, harnessId);
        this.requireEnabled(adapter.descriptor().id);
        if (method === "listThreadWorkspace") {
          const relativePath = string(payload.relativePath);
          return adapter.listWorkspace ? adapter.listWorkspace(id, relativePath) : workspace.list(relativePath);
        }
        if (method === "readThreadWorkspaceFile") {
          const relativePath = required(payload.relativePath, "relativePath", 4096);
          return adapter.readWorkspaceFile ? adapter.readWorkspaceFile(id, relativePath) : workspace.preview(relativePath);
        }
        return adapter.readWorkspaceGit ? adapter.readWorkspaceGit(id) : workspace.git();
      }
    }
    const target = admitted ?? await this.approveTarget(method, payload);
    const adapter = method === "setArchived" ? this.archivable(target) : this.writable(target);
    const input: TurnInput = { threadId: string(payload.threadId) || undefined, cwd: string(payload.cwd) || this.cwd,
      prompt: string(payload.prompt), model: string(payload.model) || undefined, reasoningEffort: string(payload.reasoningEffort) || undefined, inputs };
    switch (method) {
      case "startTurn": {
        if (payload.handoffFrom !== undefined) return this.handoff(adapter, payload.handoffFrom, input);
        if (!adapter.startTurn) throw unsupported();
        if (!input.threadId) {
          const allowedCwd = await this.isAllowedWorkspace(input.cwd ?? this.cwd);
          if (!allowedCwd) throw new LinkError("invalid_link_workspace", "Choose an existing project workspace or the host workspace", 403);
          input.cwd = allowedCwd;
        }
        if (input.threadId) input.cwd = undefined;
        const result = await adapter.startTurn(input);
        this.remember(result.threadId, adapter.descriptor().id);
        return result;
      }
      case "steerTurn":
        if (!adapter.steerTurn) throw unsupported();
        return adapter.steerTurn({ ...input, threadId: threadId(), expectedTurnId: required(payload.expectedTurnId, "expectedTurnId") });
      case "interruptTurn":
        if (!adapter.interruptTurn) throw unsupported();
        return adapter.interruptTurn(threadId(), required(payload.turnId, "turnId"));
      case "renameThread":
        if (!adapter.renameThread) throw unsupported();
        return adapter.renameThread(threadId(), required(payload.name, "name"));
      case "setArchived":
        if (!adapter.setArchived) throw unsupported();
        if (typeof payload.archived !== "boolean" || payload.confirmed !== true) throw new LinkError("link_archive_confirmation_required", "Confirm the archive change");
        return adapter.setArchived(threadId(), payload.archived);
      case "respondToServerRequest":
        return this.respond(adapter, payload);
    }
  }

  private async pendingRequests(harnessId?: string) {
    const candidates = harnessId ? [this.adapter(harnessId)] : this.enabledAdapters();
    const results = await Promise.allSettled(candidates.filter(adapter => adapter.descriptor().online && adapter.listPendingServerRequests)
      .map(async adapter => (await adapter.listPendingServerRequests!()).map(request => {
        const id = adapter.descriptor().id;
        this.rememberRequest(request.id, id);
        return { ...request, harnessId: id };
      })));
    if (harnessId) this.requireEnabled(harnessId);
    return results.flatMap(result => result.status === "fulfilled" ? result.value : [])
      .filter(request => this.isEnabled(request.harnessId));
  }
  private async respond(adapter: HarnessAdapter, payload: Fields) {
    if (!adapter.listPendingServerRequests || !adapter.respondToServerRequest) throw unsupported();
    const request = (await adapter.listPendingServerRequests()).find(request => request.id === payload.id);
    if (!request) throw new LinkError("link_request_expired", "This request was answered or expired", 409);
    const wrapper = fields(payload.response);
    if (Object.keys(wrapper).length !== 1 || !isRecord(wrapper.result)) throw new LinkError("invalid_link_response", "A typed result is required");
    const result = wrapper.result;
    this.validateResponse(request, result);
    if (request.method === "item/fileChange/requestApproval" && result.decision === "accept") {
      const { threadId, turnId, itemId } = request.params;
      const thread = await this.readThread(required(threadId, "threadId"), adapter.descriptor().id);
      const { item } = readSingleThreadItem(thread, { turnId: required(turnId, "turnId"), itemId: required(itemId, "itemId") });
      const changes = array(item.changes).map(fields);
      if (item.type !== "fileChange" || item.truncated || !changes.length || changes.some(change =>
        !string(change.path) || typeof change.diff !== "string" || !change.diff || Buffer.byteLength(change.diff) > 65536)) {
        throw new LinkError("link_approval_diff_unavailable", "Review the full change in Codex before approving", 403);
      }
    }
    this.writable(adapter);
    return adapter.respondToServerRequest(request.id, result);
  }

  private validateResponse(request: PendingRequest, result: Fields) {
    if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(request.method)) {
      const offered = request.params.availableDecisions;
      if (Object.keys(result).length !== 1 || !["accept", "decline"].includes(string(result.decision)) ||
        (Array.isArray(offered) && !offered.includes(result.decision))) {
        throw new LinkError("link_approval_scope_rejected", "Only an offered allow-once or deny decision is available", 403);
      }
      return;
    }
    if (request.method !== "item/tool/requestUserInput") throw unsupported();
    const ids = new Set(array(request.params.questions).map(question => fields(question).id));
    if (Object.keys(result).length !== 1 || !isRecord(result.answers) ||
      Object.entries(result.answers).some(([id, raw]) => {
        const answer = fields(raw);
        return !ids.has(id) || Object.keys(answer).length !== 1 || !Array.isArray(answer.answers) ||
          answer.answers.length > 20 || answer.answers.some(value => typeof value !== "string" || value.length > 20_000);
      })) throw new LinkError("invalid_link_response", "Invalid answer or unknown question");
  }
}

