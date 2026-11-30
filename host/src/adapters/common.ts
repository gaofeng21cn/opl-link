import { EventEmitter } from "node:events";
import { isAbsolute, normalize } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { LinkError, fields, string } from "../types.js";
import type { CanonicalThread, HarnessDescriptor, OwnerEvent, ThreadQuery } from "../types.js";

export const WORKSPACE_CAPABILITIES = ["listThreadWorkspace", "readThreadWorkspaceFile", "readThreadWorkspaceGit", "download"];

export function timestamp(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e11 ? Math.floor(value / 1000) : value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed / 1000;
  }
  return fallback;
}

export function threadFields(raw: unknown, descriptor: HarnessDescriptor): CanonicalThread {
  const value = fields(raw);
  const id = string(value.id);
  const cwd = string(value.workspace) || string(value.cwd);
  const name = string(value.name) || string(value.title);
  const status = typeof value.status === "string" ? { type: value.status } : fields(value.status);
  const createdAt = timestamp(value.createdAt);
  return {
    ...value, id, cwd, workspace: cwd, name, preview: string(value.preview),
    createdAt, updatedAt: timestamp(value.updatedAt, createdAt), archived: value.archived === true,
    status: { ...status, type: string(status.type) || "idle" },
    turns: (Array.isArray(value.turns) ? value.turns : []) as CanonicalThread["turns"],
    harnessId: descriptor.id, harnessKind: descriptor.kind, harnessName: descriptor.name, readOnly: descriptor.mode === "readonly"
  };
}

export function queryThreads(threads: CanonicalThread[], query: ThreadQuery = {}): CanonicalThread[] {
  const term = query.searchTerm?.toLowerCase();
  return threads.filter(thread => (query.archived === undefined || thread.archived === query.archived)
    && (!query.workspace || (thread.workspace && normalize(thread.workspace) === normalize(query.workspace)))
    && (!term || [thread.name, thread.preview, thread.id].some(value => value.toLowerCase().includes(term))))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, query.limit ?? 100);
}
export async function physicalWorkspace(value: string): Promise<string> {
  if (!isAbsolute(value)) throw new LinkError("invalid_link_workspace", "Choose the host workspace", 403);
  const cwd = await realpath(value).catch(() => "");
  if (!cwd || !(await stat(cwd)).isDirectory()) {
    throw new LinkError("invalid_link_workspace", "Choose an available host workspace", 403);
  }
  return cwd;
}

export abstract class AdapterEvents extends EventEmitter {
  protected publish(method: string, params: OwnerEvent["params"]) { this.emit("event", { method, params }); }
}

