import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { type Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { LinkError, fields, isRecord, type Fields } from "../types.js";

/** Bound each NDJSON record even when a sender never writes a newline. */
export async function* lines(stream: Readable, maxLine = 16 * 1024 * 1024): AsyncGenerator<string> {
  let parts: Buffer[] = [];
  let size = 0;
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const part = chunk.subarray(start, newline === -1 ? chunk.length : newline);
      size += part.length;
      if (size <= maxLine && part.length) parts.push(part);
      if (newline === -1) break;
      if (size <= maxLine) yield Buffer.concat(parts, size).toString("utf8").trimEnd();
      parts = [];
      size = 0;
      start = newline + 1;
    }
  }
  if (size && size <= maxLine) yield Buffer.concat(parts, size).toString("utf8").trimEnd();
}

export function parseLine(line: string): Fields | undefined {
  try { const value: unknown = JSON.parse(line); if (isRecord(value)) return value; }
  catch { /* An in-progress record or a non-protocol stdout line. */ }
}

export async function stopProcess(process: ChildProcessWithoutNullStreams) {
  if (process.exitCode !== null || process.signalCode !== null || !process.pid) return;
  const closed = new Promise<void>(resolve => process.once("exit", () => resolve()));
  process.kill();
  await Promise.race([closed, delay(2000, undefined, { ref: false })]);
  if (process.exitCode === null && process.signalCode === null) {
    process.kill("SIGKILL");
    await Promise.race([closed, delay(1000, undefined, { ref: false })]);
  }
}

export class OwnerRpc extends EventEmitter {
  readonly child: ChildProcessWithoutNullStreams;
  closed = false;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();

  constructor(binary: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; jsonrpc?: boolean } = {}) {
    super();
    this.child = spawn(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true });
    this.version = options.jsonrpc ? { jsonrpc: "2.0" } : {};
    this.child.stderr.resume();
    this.child.stdin.on("error", () => this.disconnect());
    this.child.once("error", () => this.disconnect());
    this.child.once("exit", () => this.disconnect());
    void this.consume().catch(() => this.disconnect());
  }
  private readonly version: Fields;

  private async consume() {
    for await (const line of lines(this.child.stdout, 64 * 1024 * 1024)) {
      if (this.closed) return;
      const message = parseLine(line);
      if (!message) continue;
      if (typeof message.method === "string") {
        this.emit("message", message);
        continue;
      }
      if (typeof message.id !== "number") continue;
      const entry = this.pending.get(message.id);
      if (!entry) continue;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        const error = fields(message.error);
        const rejected = new LinkError("link_owner_rejected", "Harness rejected the request", 502);
        const reason = typeof error.message === "string" ? error.message : "";
        entry.reject(Object.assign(rejected, { ownerCode: error.code, ownerReason: reason }));
      } else entry.resolve(message.result);
    }
    this.disconnect();
  }

  private write(message: Fields) {
    if (this.closed) throw new LinkError("link_harness_offline", "Harness connection closed", 503);
    this.child.stdin.write(JSON.stringify({ ...this.version, ...message }) + "\n");
  }

  request(method: string, params: Fields = {}, timeout = 15_000): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new LinkError("link_harness_offline", "Harness connection closed", 503)); return; }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new LinkError("link_owner_timeout", "Harness response timed out", 504));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  notify(method: string, params?: Fields) { this.write({ method, params }); }
  respond(id: string | number, result: Fields) { this.write({ id, result }); }
  reject(id: string | number) { this.write({ id, error: { code: -32601, message: "Client method unavailable" } }); }

  private disconnect() {
    if (this.closed) return;
    this.closed = true;
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new LinkError("link_harness_offline", "Harness connection closed", 503));
    }
    this.pending.clear();
    this.emit("disconnected");
  }
  async close() { this.disconnect(); await stopProcess(this.child); }
}

