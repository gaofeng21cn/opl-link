import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { zstdDecompressSync } from "node:zlib";
import { errorCode, findBinary, privateDirectory, readPrivateJson, writePrivateJson } from "../runtime.js";
import { LinkError, array, fields, string, threadNotFound } from "../types.js";
import type { CanonicalThread, ConversationTurn, Fields, HarnessDescriptor, TimelineItem, ThreadQuery, TurnInput, TurnReceipt } from "../types.js";
import { isInside } from "../workspace.js";
import { AdapterEvents, WORKSPACE_CAPABILITIES, physicalWorkspace, queryThreads, threadFields, timestamp } from "./common.js";
import { contentText, safeSessionId } from "./antigravity-desktop.js";
import { lines, parseLine, stopProcess } from "./process.js";

const run = promisify(execFile);
const MAX_FILE = 128 * 1024 * 1024;
const FORMAT = ["session.v4.jsonl.zstd", "session.v4.jsonl", "session.v3.jsonl.zstd", "session.v3.jsonl", "session.jsonl"];
const CAPABILITIES = ["listThreads", "readThread", "setArchived", ...WORKSPACE_CAPABILITIES];

function turnStatus(reason: unknown) {
  const value = string(reason);
  if (/error|fail/i.test(value)) return "failed";
  if (/cancel|abort|interrupt/i.test(value)) return "interrupted";
  return "completed";
}

async function lockHeld(path: string): Promise<boolean | undefined> {
  if (!(await stat(path).catch(() => undefined))?.isFile()) return false;
  if (process.platform === "win32") return undefined;
  // DSH leaves the lock file on disk. Probe the advisory lock without changing it.
  try {
    await run("python3", ["-I", "-c", [
      "import fcntl, os, sys",
      "fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)",
      "try: fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)",
      "except BlockingIOError: sys.exit(23)"
    ].join("\n"), path], { timeout: 1500 });
    return false;
  } catch (error) { return fields(error).code === 23 ? true : undefined; }
}

function itemText(item: unknown) {
  const message = fields(item);
  return contentText(message.content ?? message.text);
}
function toolCall(id: string, name: string, input: unknown): TimelineItem {
  const args = typeof input === "string" ? parseLine(input) : fields(input);
  const command = string(args?.command);
  return command ? { id, type: "commandExecution", command, status: "inProgress" }
    : { id, type: "mcpToolCall", tool: name || "Tool", arguments: input, status: "inProgress" };
}

interface SessionFile { id: string; path: string; mtime: number }
interface ActiveRun { child: ChildProcessWithoutNullStreams; thread?: CanonicalThread; turn?: ConversationTurn; interrupted: boolean }

export class DshAdapter extends AdapterEvents {
  readonly home: string;
  private binary?: string;
  private hasSessions = false;
  private readonly files = new Map<string, SessionFile>();
  private readonly active = new Map<string, ActiveRun>();
  private readonly runs = new Set<ActiveRun>();
  private readonly starting = new Set<string>();
  private readonly metadataPath?: string;
  private readonly summaryCache = new Map<string, { stamp: string; thread: CanonicalThread }>();
  private readonly archived = new Set<string>();
  private archiveMetadataLoaded = false;
  private archiveWrite = Promise.resolve();
  private stopped = false;

  constructor(private readonly options: { home?: string; cwd?: string; env?: NodeJS.ProcessEnv; dataDir?: string } = {}) {
    super();
    this.home = options.home ?? this.env.DSH_HOME ?? join(homedir(), ".dsh");
    this.metadataPath = options.dataDir ? join(options.dataDir, "dsh-archive.json") : undefined;
  }
  private get env() { return this.options.env ?? process.env; }
  private get root() { return join(this.home, "sessions"); }
  private async loadArchiveMetadata() {
    if (this.archiveMetadataLoaded) return;
    this.archiveMetadataLoaded = true;
    if (!this.metadataPath) return;
    const value = await readPrivateJson(this.metadataPath, 256 * 1024).catch(error => {
      if (errorCode(error) === "ENOENT") return undefined;
      return undefined;
    });
    const ids = fields(value).archivedThreadIds;
    if (Array.isArray(ids)) {
      for (const id of ids) if (typeof id === "string" && safeSessionId(id)) this.archived.add(id);
    }
  }
  private async persistArchiveMetadata() {
    if (!this.metadataPath) return;
    await privateDirectory(this.options.dataDir!);
    await writePrivateJson(this.metadataPath, {
      schema: "opl_link_dsh_archive.v1",
      archivedThreadIds: [...this.archived].sort(),
    });
  }
  private async withArchiveState(thread: CanonicalThread): Promise<CanonicalThread> {
    await this.loadArchiveMetadata();
    return { ...thread, archived: this.archived.has(thread.id) };
  }
  async detect() {
    this.binary = await findBinary(this.env.OPL_DSH_BIN || "dsh", this.env);
    this.hasSessions = (await stat(this.root).catch(() => undefined))?.isDirectory() === true;
    return { binary: this.binary ?? null, home: this.home, sessions: this.root, found: this.hasSessions };
  }
  descriptor = (): HarnessDescriptor => ({ id: "dsh", kind: "dsh", name: "DSH",
    mode: this.binary ? "readwrite" : "readonly", online: Boolean(this.binary) || this.hasSessions,
    statusDetail: this.binary ? "DSH headless available" : "dsh CLI not found",
    capabilities: this.binary ? [...CAPABILITIES, "startTurn", "interruptTurn"] : [...CAPABILITIES] });
  async start() { this.stopped = false; await this.detect(); }
  async stop() {
    this.stopped = true;
    await Promise.allSettled([...this.runs].map(run => stopProcess(run.child)));
    this.active.clear();
  }

  private async catalog() {
    const root = await realpath(this.root).catch(() => "");
    if (!root) return [];
    const result: SessionFile[] = [];
    const visit = async (directory: string, depth: number) => {
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      const file = FORMAT.find(name => entries.some(entry => entry.name === name && entry.isFile()));
      if (file) {
        const path = join(directory, file);
        const info = await stat(path).catch(() => undefined);
        if (info?.isFile()) result.push({ id: directory.split(/[\\/]/).at(-1)!, path, mtime: info.mtimeMs });
      }
      if (depth >= 2 || result.length >= 5000) return;
      for (const entry of entries) {
        if (!entry.isDirectory() || !safeSessionId(entry.name) && !entry.name.startsWith("--")) continue;
        const next = await realpath(join(directory, entry.name)).catch(() => "");
        if (next && isInside(root, next)) await visit(next, depth + 1);
      }
    };
    await visit(root, 0);
    return result.sort((a, b) => b.mtime - a.mtime);
  }

  private async parse(file: SessionFile, includeTurns: boolean, inspectLock = true) {
    const info = await stat(file.path);
    if (info.size > MAX_FILE) throw new LinkError("link_session_too_large", "DSH session exceeds the read limit", 413);
    const cacheStamp = `${file.path}:${info.ino}:${info.mtimeMs}:${info.size}`;
    if (!includeTurns && !inspectLock) {
      const cached = this.summaryCache.get(file.id);
      if (cached && cached.stamp === cacheStamp) {
        return { ...cached.thread, readOnly: this.descriptor().mode === "readonly" };
      }
    }
    let stream: Readable = createReadStream(file.path);
    if (file.path.endsWith(".zstd")) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_FILE) throw new LinkError("link_session_too_large", "DSH session exceeds the read limit", 413);
        chunks.push(chunk);
      }
      stream = Readable.from([zstdDecompressSync(Buffer.concat(chunks), { maxOutputLength: MAX_FILE })]);
    }
    const turns: ConversationTurn[] = [];
    const tools = new Map<string, TimelineItem>();
    let header: Fields | undefined, current: ConversationTurn | undefined;
    let name = "", preview = "", lastStatus = "completed", index = 0, updatedAt = 0;
    const approvals = new Set<string>();
    for await (const line of lines(stream)) {
      const row = parseLine(line);
      if (!row) continue;
      index++;
      const data = fields(row.data ?? row.payload ?? row);
      if (row.type === "session") { header = { ...row, ...data }; continue; }
      if (!header) continue;
      updatedAt = Math.max(updatedAt, timestamp(row.time ?? row.timestamp ?? row.createdAt));
      if (row.type === "session/title") name = string(data.title ?? data.name) || name;
      if (row.type === "turn/start") {
        lastStatus = "inProgress";
        if (includeTurns) {
          current = { id: string(header.id) + ":dsh:" + String(data.turn ?? data.turnId ?? turns.length + 1), status: lastStatus, items: [] };
          turns.push(current);
        }
        continue;
      }
      if (row.type === "turn/end") {
        lastStatus = turnStatus(data.reason ?? data.status);
        if (current) current.status = lastStatus;
        approvals.clear();
        continue;
      }
      if (row.type === "approval/asked") approvals.add(string(data.id));
      if (row.type === "approval/decided") approvals.delete(string(data.id));
      const message = data.message ?? data;
      const text = itemText(message);
      if (row.type === "user/message" && text) preview ||= text.split("\n", 1)[0].slice(0, 200);
      if (!includeTurns) continue;
      if (!current && ["user/message", "assistant/message", "tool/call", "tool/result"].includes(string(row.type))) {
        current = { id: string(header.id) + ":dsh:1", status: lastStatus, items: [] };
        turns.push(current);
      }
      if (!current) continue;
      const fallback = current.id + ":" + String(row.seq ?? index);
      if (row.type === "user/message" && text) current.items.push({ id: string(fields(message).id) || fallback, type: "userMessage", text });
      if (row.type === "assistant/message") {
        const blocks = array(fields(message).content).map(fields);
        const reasoning = blocks.filter(block => block.type === "reasoning").map(block => string(block.text)).filter(Boolean);
        const answer = blocks.length ? blocks.filter(block => block.type === "text").map(block => string(block.text)).join("\n") : text;
        if (reasoning.length) current.items.push({ id: fallback + ":thinking", type: "reasoning", content: reasoning });
        if (answer) current.items.push({ id: string(fields(message).id) || fallback, type: "agentMessage", text: answer });
      }
      if (row.type === "tool/call") {
        const item = toolCall(string(data.callId) || fallback, string(data.name), data.arguments ?? data.input);
        tools.set(item.id, item);
        current.items.push(item);
      }
      if (row.type === "tool/result") {
        const id = string(data.callId ?? fields(message).toolCallId);
        const item = tools.get(id);
        if (item) {
          if (item.type === "commandExecution") item.aggregatedOutput = text;
          else item.result = text || data.result;
          item.status = fields(message).isError || data.error ? "failed" : "completed";
        }
      }
    }
    const id = string(header?.id);
    if (!safeSessionId(id)) throw threadNotFound();
    this.files.set(id, file);
    const locked = inspectLock ? await lockHeld(join(dirname(file.path), "session.lock")) : undefined;
    const running = Boolean(locked || (locked !== false && lastStatus === "inProgress"));
    if (!running && current?.status === "inProgress") current.status = "interrupted";
    const summaryThread = threadFields({ id, name: name || preview || "DSH session", cwd: header?.cwd, preview,
      createdAt: timestamp(header?.createdAt, info.birthtimeMs / 1000), updatedAt: Math.max(updatedAt, info.mtimeMs / 1000),
      agentPreset: header?.agentPreset, turns: [], status: { type: running ? "active" : lastStatus === "failed" ? "failed" : "idle",
        activeFlags: running && approvals.size ? ["waitingOnApproval"] : [] } }, this.descriptor());
    if (this.summaryCache.size >= 512) this.summaryCache.delete(this.summaryCache.keys().next().value!);
    this.summaryCache.set(file.id, { stamp: cacheStamp, thread: summaryThread });
    return includeTurns ? { ...summaryThread, turns } : summaryThread;
  }

  async listThreads(query: ThreadQuery = {}) {
    await this.loadArchiveMetadata();
    const threads = new Map<string, CanonicalThread>();
    for (const file of await this.catalog()) {
      const parsed = await this.parse(file, false, false).catch(() => undefined);
      const thread = parsed ? await this.withArchiveState(parsed) : undefined;
      if (thread && !threads.has(thread.id)) threads.set(thread.id, thread);
      if (queryThreads([...threads.values()], query).length >= (query.limit ?? 100)) break;
    }
    for (const [id, active] of this.active) if (active.thread) {
      threads.set(id, { ...active.thread, turns: [], archived: this.archived.has(id) });
    }
    return { data: queryThreads([...threads.values()], query) };
  }
  async readThread(id: string) {
    if (!safeSessionId(id)) throw threadNotFound();
    const live = this.active.get(id)?.thread;
    const known = this.files.get(id);
    const files = known ? [known] : (await this.catalog()).filter(file => file.id === id);
    for (const file of files) {
      const thread = await this.parse(file, true).catch(error => {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
      });
      if (thread?.id === id) {
        const archived = await this.withArchiveState(thread);
        if (live) {
          const turns = new Map(archived.turns.map(turn => [turn.id, turn]));
          for (const turn of live.turns) if (!turns.has(turn.id)) turns.set(turn.id, turn);
          return { ...archived, status: live.status, turns: [...turns.values()] };
        }
        return archived;
      }
    }
    if (live) return this.withArchiveState(structuredClone(live));
    throw threadNotFound();
  }

  async setArchived(threadId: string, archived: boolean) {
    if (!safeSessionId(threadId)) throw threadNotFound();
    await this.readThread(threadId);
    await this.loadArchiveMetadata();
    if (archived) this.archived.add(threadId);
    else this.archived.delete(threadId);
    this.archiveWrite = this.archiveWrite.catch(() => {}).then(() => this.persistArchiveMetadata());
    await this.archiveWrite;
    this.publish(archived ? "thread/archived" : "thread/unarchived", { threadId });
    return { threadId, archived };
  }

  async startTurn(input: TurnInput): Promise<TurnReceipt> {
    const binary = this.binary;
    if (!binary || this.stopped) throw new LinkError("link_harness_readonly", "DSH is available for reading only", 403);
    const id = input.threadId;
    if (id && (this.starting.has(id) || this.active.has(id))) throw new LinkError("link_turn_in_progress", "DSH session already has a writer", 409);
    if (id) this.starting.add(id);
    try {
      const thread = id ? await this.readThread(id) : undefined;
      const file = id ? this.files.get(id) : undefined;
      if (file && await lockHeld(join(dirname(file.path), "session.lock"))) {
        throw new LinkError("link_dsh_session_locked", "DSH session already has a writer", 409);
      }
      const cwd = await physicalWorkspace(thread?.cwd || input.cwd || this.options.cwd || process.cwd());
      const prompt = [input.prompt, ...(input.inputs ?? []).map(item => "Attached local file: " + JSON.stringify(item.path))].filter(Boolean).join("\n\n");
      const args = ["--profile", "headless", "--json", ...(id ? ["--session-id", id] : []), "-"];
      const child = spawn(binary, args, { cwd, env: { ...this.env, DSH_HOME: this.home }, stdio: "pipe", windowsHide: true });
      const runtime: ActiveRun = { child, interrupted: false };
      if (id) this.active.set(id, runtime);
      this.runs.add(runtime);
      child.stderr.resume();
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
      return await this.observe(runtime, thread, cwd, prompt, id);
    } finally { if (id) this.starting.delete(id); }
  }

  private observe(runtime: ActiveRun, previous: CanonicalThread | undefined, cwd: string, prompt: string, expected?: string) {
    const { child } = runtime;
    return new Promise<TurnReceipt>((resolve, reject) => {
      let id = expected ?? "";
      let terminal: string | undefined;
      let settled = false;
      let failure = new LinkError("link_dsh_start_failed", "DSH did not confirm a turn", 502);
      const timeout = setTimeout(() => {
        failure = new LinkError("link_owner_timeout", "DSH did not confirm a turn", 504);
        if (!settled) void stopProcess(child);
      }, 12_000);
      const exit = new Promise<number>(done => {
        child.once("error", () => done(1));
        child.once("close", code => done(code ?? 1));
      });
      const consume = async () => {
        for await (const line of lines(child.stdout)) {
          const row = parseLine(line);
          if (!row) continue;
          if (row.type === "session") {
            const actual = string(row.sessionId ?? row.id);
            if (!safeSessionId(actual) || expected && actual !== expected) { void stopProcess(child); break; }
            id = actual;
            runtime.thread = previous ? { ...previous, turns: [] } : threadFields({ id, cwd, name: prompt.slice(0, 120), preview: prompt.slice(0, 200), createdAt: Date.now() }, this.descriptor());
            this.active.set(id, runtime);
            continue;
          }
          if (!runtime.thread || this.stopped) continue;
          if (row.type === "status" && row.phase === "turn_start" && !runtime.turn) {
            const turnId = id + ":dsh:" + String(row.turn ?? (previous?.turns.length ?? 0) + 1);
            const turn = { id: turnId, status: "inProgress", items: [{ id: turnId + ":user", type: "userMessage", text: prompt }] };
            runtime.turn = turn;
            runtime.thread.turns.push(turn);
            runtime.thread.status = { type: "active" };
            runtime.thread.updatedAt = Date.now() / 1000;
            this.publish("turn/started", { threadId: id, turnId, turn: structuredClone(turn) });
            settled = true;
            clearTimeout(timeout);
            resolve({ threadId: id, turnId, accepted: true });
            continue;
          }
          const turn = runtime.turn;
          if (!turn) continue;
          if (row.type === "status" && row.phase === "turn_end" || row.type === "final") terminal = turnStatus(row.reason);
          const scope = { threadId: id, turnId: turn.id };
          if (row.type === "text" || row.type === "thinking") {
            const text = string(row.text);
            const item = { id: turn.id + ":" + turn.items.length, type: row.type === "text" ? "agentMessage" : "reasoning", ...(row.type === "text" ? { text } : { content: [text] }) };
            turn.items.push(item);
            this.publish(row.type === "text" ? "item/agentMessage/delta" : "item/reasoning/textDelta", { ...scope, itemId: item.id, delta: text });
          } else if (row.type === "tool_call") {
            const item = toolCall(string(row.callId), string(row.tool), row.input);
            turn.items.push(item);
            this.publish("item/started", { ...scope, item: { ...item } });
          } else if (row.type === "tool_result") {
            const item = turn.items.find(value => value.id === row.callId);
            if (!item) continue;
            if (item.type === "commandExecution") item.aggregatedOutput = row.result;
            else item.result = row.result;
            item.status = row.status === "error" ? "failed" : "completed";
            this.publish("item/completed", { ...scope, item: { ...item } });
          }
        }
      };
      void consume().catch(() => { void stopProcess(child); }).then(() => exit).then(code => {
        clearTimeout(timeout);
        this.runs.delete(runtime);
        if (this.active.get(id) === runtime) this.active.delete(id);
        if (!settled) { reject(failure); return; }
        const turn = runtime.turn!;
        turn.status = runtime.interrupted ? "interrupted" : code !== 0 ? "failed" : terminal ?? "completed";
        if (!this.stopped) this.publish("turn/completed", { threadId: id, turnId: turn.id, turn });
      });
    });
  }
  async interruptTurn(threadId: string, turnId: string) {
    const active = this.active.get(threadId);
    if (!active || active.turn?.id !== turnId) throw new LinkError("link_turn_not_active", "This turn is no longer running", 409);
    active.interrupted = true;
    await stopProcess(active.child);
    return { threadId, turnId, accepted: true };
  }
}

