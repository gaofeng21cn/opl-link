import { createReadStream, watch, type FSWatcher } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { array, fields, string, threadNotFound } from "../types.js";
import type { CanonicalThread, ConversationTurn, Fields, HarnessDescriptor, ThreadQuery, TimelineItem } from "../types.js";
import { isInside } from "../workspace.js";
import { AdapterEvents, WORKSPACE_CAPABILITIES, queryThreads, threadFields, timestamp } from "./common.js";
import { lines, parseLine } from "./process.js";

const RECENT = 10 * 60_000;
const MAX_WATCHES = 32;
const MAX_TRANSCRIPT = 128 * 1024 * 1024;
const MAX_TURNS = 2000;
const running = /^(running|in_progress|inprogress|pending|streaming|started|executing)$/i;
const failed = /^(error|failed|aborted)$/i;
export const safeSessionId = (id: string) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(id);
export function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  return array(value).map(block => string(fields(block).text)).filter(Boolean).join("\n");
}

function activity(step: Fields) {
  if (step.type === "ERROR_MESSAGE" || failed.test(string(step.status))) return "failed";
  if (running.test(string(step.status))) return "inProgress";
  return step.type === "USER_INPUT" ? "inProgress" : "completed";
}

function toolItem(call: Fields, id: string): TimelineItem {
  const fn = fields(call.function);
  const name = string(call.name) || string(fn.name) || string(call.tool) || "Tool";
  const args = call.arguments ?? fn.arguments ?? call.input;
  let command = string(fields(args).command);
  if (typeof args === "string") command ||= string(fields(parseLine(args)).command);
  return command ? { id, type: "commandExecution", command, aggregatedOutput: contentText(call.output ?? call.result) }
    : { id, type: "mcpToolCall", tool: name, arguments: args, result: call.result ?? call.output };
}

/** Read owner artifacts without opening the desktop database or modifying its history. */
export class AntigravityBrain {
  private readonly cache = new Map<string, { stamp: string; thread: CanonicalThread }>();
  constructor(readonly home: string, private readonly descriptor: () => HarnessDescriptor) {}
  get root() { return join(this.home, "brain"); }
  async exists() { return (await stat(this.root).catch(() => undefined))?.isDirectory() === true; }
  async locate(id: string) {
    if (!safeSessionId(id)) throw threadNotFound();
    const root = await realpath(this.root).catch(() => "");
    if (!root) throw threadNotFound();
    const session = await realpath(join(root, id)).catch(() => "");
    if (!session || session === root || !isInside(root, session)) throw threadNotFound();
    for (const candidate of [join(session, ".system_generated", "logs", "transcript.jsonl"), join(session, "transcript.jsonl")]) {
      const file = await realpath(candidate).catch(() => "");
      if (!file || !isInside(session, file)) continue;
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile()) return { file, info, session };
    }
    throw threadNotFound();
  }
  async entries() {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const result: { id: string; updated: number }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !safeSessionId(entry.name)) continue;
      const found = await this.locate(entry.name).catch(() => undefined);
      if (found) result.push({ id: entry.name, updated: found.info.mtimeMs });
    }
    return result.sort((a, b) => b.updated - a.updated);
  }
  async list(query: ThreadQuery = {}) {
    const rows: CanonicalThread[] = [];
    for (const { id } of await this.entries()) {
      const thread = await this.read(id, false).catch(() => undefined);
      if (!thread) continue;
      rows.push(thread);
      if (queryThreads(rows, query).length >= (query.limit ?? 100)) break;
    }
    return queryThreads(rows, query);
  }
  async read(id: string, includeTurns = true): Promise<CanonicalThread> {
    const { file, info, session } = await this.locate(id);
    const old = Date.now() - info.mtimeMs > RECENT;
    const stamp = [info.ino, info.mtimeMs, info.size, old].join(":");
    const previous = this.cache.get(id);
    if (!includeTurns && previous?.stamp === stamp) return { ...previous.thread, readOnly: this.descriptor().mode === "readonly" };
    const turns: ConversationTurn[] = [];
    let current: ConversationTurn | undefined;
    let title = "", workspace = "";
    let createdAt = 0, updatedAt = 0, index = 0, state = "completed";
    const stream = createReadStream(file, { end: Math.min(info.size, MAX_TRANSCRIPT) - Number(info.size > 0) });
    for await (const line of lines(stream)) {
      const step = parseLine(line);
      if (!step || !["USER_INPUT", "PLANNER_RESPONSE", "ERROR_MESSAGE", "CHECKPOINT"].includes(string(step.type))) continue;
      index++;
      const stepId = String(step.step_index ?? step.id ?? index);
      const text = contentText(step.content ?? step.text ?? step.message);
      const time = timestamp(step.created_at ?? step.createdAt);
      if (time) { createdAt ||= time; updatedAt = Math.max(time, updatedAt); }
      const cwd = string(step.workspace ?? step.cwd ?? step.workspace_path ?? fields(step.metadata).workspace);
      if (isAbsolute(cwd)) workspace ||= cwd;
      if (step.type === "CHECKPOINT") continue;
      state = activity(step);
      if (step.type === "USER_INPUT") title ||= text.split("\n").find(line => line.trim())?.trim().slice(0, 120) ?? "";
      if (!includeTurns) continue;
      if (step.type === "USER_INPUT" || !current) {
        if (current?.status === "inProgress") current.status = "completed";
        current = { id: id + ":" + stepId, status: "inProgress", items: [] };
        turns.push(current);
        if (turns.length > MAX_TURNS) turns.shift();
      }
      const thinking = contentText(step.thinking);
      if (thinking) current.items.push({ id: stepId + ":reasoning", type: "reasoning", content: [thinking] });
      if (text) current.items.push({ id: stepId + ":message", type: step.type === "USER_INPUT" ? "userMessage" : "agentMessage", text });
      for (const [offset, raw] of array(step.tool_calls).entries()) {
        current.items.push(toolItem(fields(raw), stepId + ":tool:" + offset));
      }
      current.status = state;
    }
    if (!title) {
      const artifact = await realpath(join(session, "task.md")).catch(() => "");
      const artifactInfo = artifact && isInside(session, artifact) ? await stat(artifact).catch(() => undefined) : undefined;
      if (artifactInfo?.isFile()) {
        for await (const line of lines(createReadStream(artifact, { end: 4095 }), 4096)) {
          if (line.trim()) { title = line.replace(/^#+\s*/, "").trim().slice(0, 120); break; }
        }
      }
    }
    if (old && state === "inProgress") {
      state = "interrupted";
      if (current) current.status = state;
    }
    const thread = threadFields({ id, name: title || "Antigravity session", preview: title, cwd: workspace,
      createdAt: createdAt || info.birthtimeMs / 1000,
      updatedAt: Math.max(updatedAt, info.mtimeMs / 1000),
      status: { type: state === "inProgress" ? "active" : state === "failed" ? "failed" : "idle" }, turns,
      ...(info.size > MAX_TRANSCRIPT ? { transcriptTruncated: true } : {})
    }, this.descriptor());
    if (this.cache.size >= 512) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(id, { stamp, thread: { ...thread, turns: [] } });
    return thread;
  }
}

export class AntigravityDesktopAdapter extends AdapterEvents {
  readonly home: string;
  private online = false;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private readonly watched = new Map<string, { watcher: FSWatcher; thread?: CanonicalThread; timer?: NodeJS.Timeout; pinned: boolean; file: string; busy?: boolean }>();
  private readonly brain: AntigravityBrain;

  constructor(options: { env?: NodeJS.ProcessEnv; home?: string } = {}) {
    super();
    this.home = options.home ?? (options.env ?? process.env).ANTIGRAVITY_HOME ?? join(homedir(), ".gemini", "antigravity");
    this.brain = new AntigravityBrain(this.home, this.descriptor);
  }
  async detect() { return { home: this.home, brain: this.brain.root, found: await this.brain.exists() }; }
  descriptor = (): HarnessDescriptor => ({ id: "antigravity-desktop", kind: "antigravity", name: "Antigravity 桌面",
    mode: "readonly", online: this.online, statusDetail: this.online ? "Desktop transcript reader" : "Antigravity desktop brain not found",
    capabilities: ["listThreads", "readThread", ...WORKSPACE_CAPABILITIES] });

  async start() {
    this.stopped = false;
    await this.refreshWatches();
    this.timer ??= setInterval(() => { void this.refreshWatches().catch(() => {}); }, 15_000);
    this.timer.unref();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const id of this.watched.keys()) this.unwatch(id);
    this.online = false;
  }
  async listThreads(query?: ThreadQuery) { return { data: await this.brain.list(query) }; }
  async readThread(id: string) {
    const thread = await this.brain.read(id);
    await this.observe(id, true, thread);
    return thread;
  }

  private unwatch(id: string) {
    const current = this.watched.get(id);
    if (!current) return;
    this.watched.delete(id);
    clearTimeout(current.timer);
    current.watcher.close();
  }
  private async refreshWatches() {
    const online = await this.brain.exists();
    if (this.stopped) return;
    this.online = online;
    if (!online) return;
    const ids = (await this.brain.entries()).filter(entry => Date.now() - entry.updated <= RECENT).slice(0, MAX_WATCHES).map(entry => entry.id);
    for (const [id, value] of this.watched) if (!value.pinned && !ids.includes(id)) this.unwatch(id);
    for (const id of ids) await this.observe(id, false);
  }
  private async observe(id: string, pinned: boolean, thread?: CanonicalThread) {
    const existing = this.watched.get(id);
    if (existing) { existing.pinned ||= pinned; existing.thread ??= thread; return; }
    if (this.watched.size >= MAX_WATCHES && !pinned) return;
    const located = await this.brain.locate(id).catch(() => undefined);
    if (!located || this.stopped || this.watched.has(id)) return;
    if (this.watched.size >= MAX_WATCHES) this.unwatch(this.watched.keys().next().value!);
    try {
      const watcher = watch(dirname(located.file), { persistent: false }, () => this.schedule(id));
      const value = { watcher, thread, pinned, file: located.file };
      this.watched.set(id, value);
      watcher.once("error", () => this.unwatch(id));
      if (!thread) void this.brain.read(id).then(initial => {
        const current = this.watched.get(id);
        if (current === value) current.thread ??= initial;
      }).catch(() => {});
    } catch { /* The owner may have moved or deleted this transcript. */ }
  }
  private schedule(id: string) {
    const current = this.watched.get(id);
    if (!current) return;
    clearTimeout(current.timer);
    current.timer = setTimeout(() => {
      if (current.busy) { this.schedule(id); return; }
      current.busy = true;
      void this.update(id).catch(() => {}).finally(() => { current.busy = false; });
    }, 100);
    current.timer.unref();
  }
  private async update(id: string) {
    const current = this.watched.get(id);
    if (!current) return;
    const next = await this.brain.read(id);
    if (this.watched.get(id) !== current || this.stopped) return;
    const previous = current.thread;
    current.thread = next;
    const turn = next.turns.at(-1);
    if (!turn) return;
    const old = previous?.turns.find(value => value.id === turn.id);
    const params = { threadId: id, turnId: turn.id };
    if (!old) this.publish("turn/started", { ...params, turn: { ...turn, status: "inProgress", items: [] } });
    for (const item of turn.items) {
      const before = old?.items.find(value => value.id === item.id);
      if (item.type !== "agentMessage" || item.text === before?.text || typeof item.text !== "string") continue;
      const prior = string(before?.text);
      if (item.text.startsWith(prior)) this.publish("item/agentMessage/delta", { ...params, itemId: item.id, delta: item.text.slice(prior.length) });
      else this.publish("item/completed", { ...params, item });
    }
    if (turn.status !== "inProgress" && (old?.status !== turn.status || JSON.stringify(old.items) !== JSON.stringify(turn.items))) {
      this.publish("turn/completed", { ...params, turn });
    }
  }
}

