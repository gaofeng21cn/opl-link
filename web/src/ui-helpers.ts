import type { Fields, PendingServerRequest, ThreadItem, ThreadSnapshot, ThreadSummary, ThreadTurn } from "./protocol/index.ts";

export interface ThreadGroup {
  key: string;
  label: string;
  path: string;
  items: ThreadSummary[];
}

export interface ModelChoice {
  id: string;
  label: string;
  efforts: string[];
}

export type MarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "blockquote"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; lang: string; code: string }
  | { kind: "table"; headers: string[]; rows: string[][] };

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; label: string; href: string };

const MAX_APPROVAL_DIFF_BYTES = 65_536;

export function sanitizeExternalUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
  } catch { /* ignore invalid URLs */ }
  return null;
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = /^```([A-Za-z0-9_.-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || "";
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].startsWith("```")) i++;
      blocks.push({ kind: "code", lang, code: buf.join("\n") });
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length as 1 | 2 | 3 | 4, text: heading[2].trim() });
      i++;
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quote.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ kind: "blockquote", text: quote.join("\n") });
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const splitRow = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].startsWith(">") &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ kind: "paragraph", text: para.join("\n") });
  }
  return blocks;
}

export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(([^)\s]+)\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) tokens.push({ kind: "text", text: text.slice(last, start) });
    const full = match[0];
    if (full.startsWith("`")) {
      tokens.push({ kind: "code", text: full.slice(1, -1) });
    } else if (full.startsWith("**")) {
      tokens.push({ kind: "strong", text: full.slice(2, -2) });
    } else {
      const closeBracket = full.indexOf("]");
      const label = full.slice(1, closeBracket);
      const rawHref = match[2] ?? "";
      const safe = sanitizeExternalUrl(rawHref);
      if (safe) tokens.push({ kind: "link", label, href: safe });
      else tokens.push({ kind: "text", text: label });
    }
    last = start + full.length;
  }
  if (last < text.length) tokens.push({ kind: "text", text: text.slice(last) });
  return tokens;
}

export function extractText(item: ThreadItem): string {
  if (typeof item.text === "string" && item.text) return item.text;
  const content = item.content;
  if (Array.isArray(content)) {
    const joined = content
      .map(part => (typeof part === "string" ? part : part && typeof part === "object" && typeof (part as Fields).text === "string" ? String((part as Fields).text) : ""))
      .filter(Boolean)
      .join("\n");
    if (joined) return joined;
  }
  return "";
}

export function describeProcessItem(item: ThreadItem): { title: string; badge: string; detail: string } {
  const type = item.type;
  if (type === "commandExecution") {
    const cmd = typeof item.command === "string" ? item.command : "命令执行";
    const out = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : (typeof item.output === "string" ? item.output : "");
    return { title: cmd, badge: "命令", detail: out };
  }
  if (type === "fileChange") {
    const changes = Array.isArray(item.changes) ? (item.changes as Fields[]) : [];
    const paths = changes.map(c => String(c?.path || "")).filter(Boolean);
    const title = paths.length ? `修改 ${paths.slice(0, 2).join("、")}${paths.length > 2 ? ` 等 ${paths.length} 个文件` : ""}` : "文件变更";
    const diffs = changes.map(c => (c?.path ? `=== ${String(c.path)} ===\n${String(c.diff ?? "")}` : String(c?.diff ?? ""))).filter(Boolean).join("\n\n");
    return { title, badge: "变更", detail: diffs };
  }
  if (type === "reasoning") {
    return { title: "思考过程", badge: "推理", detail: extractText(item) };
  }
  const tool = typeof item.tool === "string" ? item.tool : (typeof item.name === "string" ? item.name : type);
  const parts: string[] = [];
  if (item.arguments !== undefined) parts.push(typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments, null, 2));
  if (item.output !== undefined) parts.push(typeof item.output === "string" ? item.output : JSON.stringify(item.output, null, 2));
  if (item.result !== undefined) parts.push(typeof item.result === "string" ? item.result : JSON.stringify(item.result, null, 2));
  if (item.error !== undefined) parts.push(String(item.error));
  return { title: tool || "工具调用", badge: "工具", detail: parts.filter(Boolean).join("\n\n") || extractText(item) };
}

export function groupThreads(threads: ThreadSummary[]): ThreadGroup[] {
  const map = new Map<string, ThreadGroup>();
  const sorted = [...threads].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  for (const t of sorted) {
    const rawPath = t.workspace || t.cwd || "";
    const isScratch = !rawPath || rawPath.includes("/tmp") || rawPath.includes("/scratch");
    const key = isScratch ? "__scratch__" : rawPath;
    let group = map.get(key);
    if (!group) {
      const base = rawPath.split("/").filter(Boolean).pop() || "临时对话";
      group = { key, label: isScratch ? "临时对话" : base, path: isScratch ? "" : rawPath, items: [] };
      map.set(key, group);
    }
    group.items.push(t);
  }
  return [...map.values()];
}

export function normalizeModels(raw: unknown): ModelChoice[] {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === "object" && Array.isArray((raw as Fields).data) ? (raw as Fields).data as unknown[] : []);
  const models: ModelChoice[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Fields;
    const id = typeof obj.model === "string" ? obj.model : (typeof obj.id === "string" ? obj.id : "");
    if (!id) continue;
    const label = typeof obj.displayName === "string" && obj.displayName ? obj.displayName : id;
    const rawEfforts = Array.isArray(obj.supportedReasoningEfforts) ? obj.supportedReasoningEfforts : [];
    const efforts = rawEfforts
      .map(e => (typeof e === "string" ? e : e && typeof e === "object" ? String((e as Fields).reasoningEffort ?? "") : ""))
      .filter(Boolean);
    models.push({ id, label, efforts });
  }
  return models;
}

export function formatRelativeTime(timestampSecondsOrMs: number | null | undefined): string {
  if (!timestampSecondsOrMs || !Number.isFinite(timestampSecondsOrMs)) return "";
  const ms = timestampSecondsOrMs > 1e12 ? timestampSecondsOrMs : timestampSecondsOrMs * 1000;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86_400)} 天前`;
}

export function hasReadableApprovalScope(request: PendingServerRequest, thread: ThreadSnapshot | null): boolean {
  if (request.method !== "item/fileChange/requestApproval") return true;
  if (!thread || thread.id !== request.params.threadId) return false;
  const itemId = typeof request.params.itemId === "string" ? request.params.itemId : "";
  if (!itemId) return false;
  let target: ThreadItem | undefined;
  for (const turn of thread.turns) {
    if (typeof request.params.turnId === "string" && turn.id !== request.params.turnId) continue;
    const found = turn.items.find(it => it.id === itemId);
    if (found) {
      target = found;
      break;
    }
  }
  if (!target || target.truncated === true) return false;
  const changes = Array.isArray(target.changes) ? (target.changes as Fields[]) : [];
  if (!changes.length) return false;
  const encoder = new TextEncoder();
  return changes.every(ch => typeof ch?.path === "string" && ch.path.length > 0 && typeof ch?.diff === "string" && ch.diff.length > 0 && encoder.encode(ch.diff).byteLength <= MAX_APPROVAL_DIFF_BYTES);
}

export function prependOlderTurns(current: ThreadSnapshot, older: ThreadSnapshot): ThreadSnapshot {
  const existing = new Set(current.turns.map(t => t.id));
  const mergedTurns: ThreadTurn[] = [...older.turns.filter(t => !existing.has(t.id)), ...current.turns];
  return {
    ...current,
    turns: mergedTurns,
    hasOlderTurns: older.hasOlderTurns ?? false,
    oldestTurnId: older.oldestTurnId ?? mergedTurns[0]?.id ?? null,
    totalTurns: older.totalTurns ?? current.totalTurns,
  };
}
