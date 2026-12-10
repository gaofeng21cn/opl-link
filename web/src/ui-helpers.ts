import { extractPhoneCapabilityBlocks } from "./phone-context.ts";
import type {
  AccountHostSummary, DeskHostMeta, Fields, HarnessDescriptor, PendingServerRequest, ThreadItem, ThreadSnapshot,
  ThreadSummary, ThreadTurn,
} from "./protocol/index.ts";

export interface ThreadGroup {
  key: string;
  label: string;
  path: string;
  subtitle?: string;
  isProjectless: boolean;
  isSecondary?: boolean;
  items: ThreadSummary[];
}

export function harnessFilterID(harnessID: string): string {
  return harnessID === "antigravity-cli" || harnessID === "antigravity-desktop" ? "antigravity" : harnessID;
}

export function matchesHarnessFilter(harnessID: string, filterID: string): boolean {
  return filterID === "all" || harnessFilterID(harnessID) === filterID;
}

export interface HarnessFilterOption {
  id: string;
  label: string;
  online: boolean;
  mode: HarnessDescriptor["mode"];
  harnessIDs: string[];
  threadCount: number;
  runningCount: number;
}

export function formatHarnessDisplayName(
  harness: { id?: string; name?: string } | null | undefined,
): string {
  if (!harness) return "默认工具";
  switch (harness.id) {
    case "codex": return "Codex";
    case "antigravity":
    case "antigravity-cli":
    case "antigravity-desktop": return "Antigravity";
    case "claude": return "Claude Code";
    case "dsh": return "协作工作台";
    case "opencode": return "OpenCode";
    case "cursor": return "Cursor";
    case "copilot": return "Copilot CLI";
    case "kimi": return "Kimi";
    case "qwen": return "Qwen Code";
    case "gemini": return "Gemini CLI";
    default: {
      const cleaned = harness.name?.trim();
      if (cleaned && cleaned.toUpperCase() !== "AGY" && cleaned.toUpperCase() !== "DSH") {
        return cleaned;
      }
      return harness.id || "未知工具";
    }
  }
}

export function formatHarnessExecutionName(
  harness: { id?: string; name?: string } | null | undefined,
): string {
  if (!harness) return "默认工具";
  if (harness.id === "antigravity-cli") return "Antigravity CLI";
  if (harness.id === "antigravity-desktop") return "Antigravity 桌面版";
  return formatHarnessDisplayName(harness);
}

export function formatHarnessShortName(harness: Pick<HarnessDescriptor, "id" | "name">): string {
  return formatHarnessDisplayName(harness);
}

export type HostPlatformKind = "darwin" | "win32" | "linux" | "android" | "cloud" | "device";

export interface HostPlatformInfo {
  kind: HostPlatformKind;
  label: string;
  supportsDesktopBridge: boolean;
}

export function resolveHostPlatform(
  platform?: string | null,
  fallbackName?: string | null,
): HostPlatformInfo {
  const raw = (platform ?? "").trim().toLowerCase();
  if (raw === "darwin" || raw === "macos" || raw === "mac") {
    return { kind: "darwin", label: "Mac", supportsDesktopBridge: true };
  }
  if (raw === "win32" || raw === "windows" || raw === "win") {
    return { kind: "win32", label: "Windows", supportsDesktopBridge: true };
  }
  if (raw === "android") {
    return { kind: "android", label: "Android 平板", supportsDesktopBridge: false };
  }
  if (raw === "cloud" || raw === "docker" || raw === "container" || raw === "sandbox" || raw === "remote-cloud") {
    return { kind: "cloud", label: "云端工作空间", supportsDesktopBridge: false };
  }
  if (raw === "linux") {
    return { kind: "linux", label: "Linux", supportsDesktopBridge: true };
  }
  const name = (fallbackName ?? "").trim().toLowerCase();
  if (name.includes("android") || name.includes("pad") || name.includes("tablet") || name.includes("xiaomi")) {
    return { kind: "android", label: "Android 平板", supportsDesktopBridge: false };
  }
  if (name.includes("cloud") || name.includes("docker")) {
    return { kind: "cloud", label: "云端工作空间", supportsDesktopBridge: false };
  }
  if (name.includes("mac")) {
    return { kind: "darwin", label: "Mac", supportsDesktopBridge: true };
  }
  return { kind: "device", label: "设备", supportsDesktopBridge: false };
}

export function formatHostDirectoryError(err: unknown): string {
  const raw = err instanceof Error ? err.message.trim() : "";
  if (raw === "relay_request_failed") return "云端目录同步暂时失败，正在自动重试";
  if (raw === "upstream_unavailable") return "云端连接服务暂时不可达，正在自动重试";
  return raw ? formatLinkError(err, "读取设备目录失败") : "读取设备目录失败";
}

export function formatLinkError(err: unknown, fallback = "操作失败，请稍后重试"): string {
  const objMessage = err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string"
    ? (err as { message: string }).message.trim()
    : "";
  const raw = (err instanceof Error ? err.message : typeof err === "string" ? err : objMessage).trim();
  const code = err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
    ? (err as { code: string }).code.trim()
    : "";
  if (!raw && !code) return fallback;
  const lower = raw.toLowerCase();
  if (code === "relay_data_enabled" || code === "link_relay_not_entitled" || lower.includes("relay_data_enabled")) {
    return "当前 OPL Cloud 账号未开通云端安全中转服务，请改用直连或在 OPL Cloud 开通服务";
  }
  if (code === "host_offline" || code === "HOST_OFFLINE" || lower.includes("host is offline") || lower.includes("offline")) {
    return "目标设备当前离线，上线后将自动恢复连接";
  }
  if (lower.includes("identity") && (lower.includes("changed") || lower.includes("mismatch"))) {
    return "目标设备安全身份已变化，请重新配对或重新授权后连接";
  }
  if (lower.includes("ice negotiation timed out") || lower.includes("rtc") && lower.includes("timed out")) {
    return "直连协商超时，正在尝试云端安全中转通道";
  }
  if (lower.includes("relay connection closed") || lower.includes("websocket closed") || lower.includes("socket closed")) {
    return "与设备的安全连接已断开";
  }
  if (lower.includes("rejected the event stream") || code === "link_event_stream_rejected") {
    return "实时进度同步暂时中断，正在恢复";
  }
  if (lower.includes("invalid event stream content type")) {
    return "实时同步响应格式异常，请稍后刷新";
  }
  if (lower.includes("sse stream exceeds wire limit")) {
    return "单次进度数据超出缓冲上限，已自动切换重新读取";
  }
  if (lower.includes("request_failed") || lower.includes("failed to fetch") || lower.includes("network error")) {
    return "网络请求未能送达，请检查网络连接后重试";
  }
  if (/[\u4e00-\u9fff]/.test(raw)) return raw;
  if (lower.includes("unauthorized") || lower.includes("expired") || code === "AUTH_INVALID") {
    return "登录或设备授权已失效，请重新连接";
  }
  if (/[\u4e00-\u9fff]/.test(raw)) {
    return raw;
  }
  return fallback;
}

export function harnessFilterOptions(
  harnesses: HarnessDescriptor[],
  threads?: ThreadSummary[],
  activeFilterId?: string,
): HarnessFilterOption[] {
  const dedupedThreads = threads ? dedupeThreads(threads) : [];
  const countsByFilter = new Map<string, { total: number; running: number }>();
  for (const thread of dedupedThreads) {
    const fid = harnessFilterID(thread.harnessId);
    const prev = countsByFilter.get(fid) ?? { total: 0, running: 0 };
    prev.total += 1;
    if (thread.status?.type === "active") prev.running += 1;
    countsByFilter.set(fid, prev);
  }

  const options = new Map<string, HarnessFilterOption>();
  for (const harness of harnesses) {
    const id = harnessFilterID(harness.id);
    const counts = countsByFilter.get(id) ?? { total: 0, running: 0 };
    const existing = options.get(id);
    if (existing) {
      existing.online ||= harness.online;
      if (harness.mode === "readwrite") existing.mode = "readwrite";
      if (!existing.harnessIDs.includes(harness.id)) existing.harnessIDs.push(harness.id);
      continue;
    }
    options.set(id, {
      id,
      label: formatHarnessDisplayName({ id, name: harness.name }),
      online: harness.online,
      mode: harness.mode,
      harnessIDs: [harness.id],
      threadCount: counts.total,
      runningCount: counts.running,
    });
  }

  // Include historical threads from harnesses not currently reported in bootstrap
  for (const thread of dedupedThreads) {
    const id = harnessFilterID(thread.harnessId);
    if (options.has(id)) continue;
    const counts = countsByFilter.get(id) ?? { total: 0, running: 0 };
    options.set(id, {
      id,
      label: formatHarnessDisplayName({ id, name: thread.harnessName }),
      online: false,
      mode: thread.readOnly ? "readonly" : "readwrite",
      harnessIDs: [thread.harnessId],
      threadCount: counts.total,
      runningCount: counts.running,
    });
  }

  const all = [...options.values()];
  if (threads === undefined) return all;

  // Hide offline optional/frozen Agents that have zero conversations unless currently selected
  const visible = all.filter(opt => opt.online || opt.threadCount > 0 || opt.id === activeFilterId);
  return visible.length > 0 ? visible : all;
}

export interface EffortChoice {
  value: string;
  label: string;
  description?: string;
}

export interface ModelChoice {
  id: string;
  label: string;
  isDefault?: boolean;
  defaultEffort?: string;
  efforts: EffortChoice[];
}

export type TurnDisplaySegment =
  | { kind: "user"; id: string; item: ThreadItem }
  | { kind: "assistant"; id: string; item: ThreadItem }
  | { kind: "processGroup"; id: string; items: ThreadItem[] };

export type MarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "blockquote"; text: string }
  | { kind: "hr" }
  | { kind: "list"; ordered: boolean; items: string[]; depths?: number[] }
  | { kind: "code"; lang: string; code: string }
  | { kind: "table"; headers: string[]; rows: string[][] };

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "em"; text: string }
  | { kind: "del"; text: string }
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

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6, text: heading[2].trim() });
      i++;
      continue;
    }

    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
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
      const depths: number[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const m = /^(\s*)[-*+]\s+(.*)$/.exec(lines[i]);
        depths.push(Math.min(4, Math.floor((m?.[1]?.length ?? 0) / 2)));
        items.push(m?.[2] ?? lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "list", ordered: false, items, depths });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      const depths: number[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const m = /^(\s*)\d+\.\s+(.*)$/.exec(lines[i]);
        depths.push(Math.min(4, Math.floor((m?.[1]?.length ?? 0) / 2)));
        items.push(m?.[2] ?? lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ kind: "list", ordered: true, items, depths });
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith("```") &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(lines[i]) &&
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

/** Hold back an incomplete trailing GFM pipe table header until its delimiter row arrives. */
export function stripIncompleteTrailingTable(source: string): string {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let inFence = false;
  let lastBlockStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && !line.trim()) {
      lastBlockStart = i + 1;
    }
  }
  if (inFence) return normalized;

  const tail = lines.slice(lastBlockStart);
  const firstPipeIndex = tail.findIndex(line => /^\s*\|.*\|\s*$/.test(line) || (line.includes("|") && line.trim().startsWith("|")));
  if (firstPipeIndex === -1) return normalized;
  const delimIndex = tail.slice(firstPipeIndex + 1).findIndex(line => /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line));
  if (delimIndex !== -1) return normalized;

  return lines.slice(0, lastBlockStart + firstPipeIndex).join("\n").replace(/\n+$/, "");
}

/** Split completed prefix blocks from the trailing streaming block and heal incomplete tokens. */
export function prepareStreamingMarkdown(
  source: string,
  heal?: (value: string) => string,
): { stable: string; active: string } {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let inFence = false;
  let splitAt = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && !line.trim()) {
      const hasContentBefore = lines.slice(0, i).some(entry => entry.trim().length > 0);
      const hasContentAfter = lines.slice(i + 1).some(entry => entry.trim().length > 0);
      if (hasContentBefore && hasContentAfter) splitAt = i;
    }
  }

  const stable = splitAt >= 0 ? lines.slice(0, splitAt).join("\n") : "";
  const rawActive = splitAt >= 0 ? lines.slice(splitAt + 1).join("\n") : normalized;
  const safeActive = stripIncompleteTrailingTable(rawActive);
  const healedActive = safeActive && heal ? heal(safeActive) : safeActive;
  return { stable, active: healedActive };
}

/** Apply an ephemeral 100ms coalesced `agent/draft` update to an immutable snapshot copy. */
export function applyStreamingDraftToSnapshot(
  snapshot: ThreadSnapshot,
  draft: { turnId?: string; itemId?: string; text?: string; reasoning?: string; clear?: boolean },
): ThreadSnapshot {
  const turnId = draft.turnId;
  if (!turnId || draft.clear) return snapshot;
  const text = typeof draft.text === "string" ? draft.text : "";
  const reasoning = typeof draft.reasoning === "string" ? draft.reasoning : "";
  const assistantId = draft.itemId || `${turnId}:draft`;
  const reasoningId = `${assistantId}:reasoning`;
  const turnIdx = snapshot.turns.findIndex(t => t.id === turnId);
  const existingTurn = turnIdx >= 0 ? snapshot.turns[turnIdx] : { id: turnId, status: "inProgress", items: [] };
  const nextItems = [...existingTurn.items];

  if (reasoning) {
    const rIdx = nextItems.findIndex(item => item.id === reasoningId);
    const updatedReasoning: ThreadItem = { ...(rIdx >= 0 ? nextItems[rIdx] : { id: reasoningId, type: "reasoning" }), id: reasoningId, type: "reasoning", status: "inProgress", text: reasoning };
    if (rIdx >= 0) nextItems[rIdx] = updatedReasoning;
    else nextItems.push(updatedReasoning);
  }
  if (text) {
    const aIdx = nextItems.findIndex(item => item.id === assistantId);
    const updatedAgent: ThreadItem = { ...(aIdx >= 0 ? nextItems[aIdx] : { id: assistantId, type: "agentMessage" }), id: assistantId, type: "agentMessage", text };
    if (aIdx >= 0) nextItems[aIdx] = updatedAgent;
    else nextItems.push(updatedAgent);
  }

  const updatedTurn = { ...existingTurn, items: nextItems };
  const nextTurns = turnIdx >= 0
    ? snapshot.turns.map((turn, idx) => (idx === turnIdx ? updatedTurn : turn))
    : [...snapshot.turns, updatedTurn];
  return { ...snapshot, turns: nextTurns };
}

export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\(([^)\s]+)\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) tokens.push({ kind: "text", text: text.slice(last, start) });
    const full = match[0];
    if (full.startsWith("`")) {
      tokens.push({ kind: "code", text: full.slice(1, -1) });
    } else if (full.startsWith("**")) {
      tokens.push({ kind: "strong", text: full.slice(2, -2) });
    } else if (full.startsWith("~~")) {
      tokens.push({ kind: "del", text: full.slice(2, -2) });
    } else if (full.startsWith("*")) {
      tokens.push({ kind: "em", text: full.slice(1, -1) });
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
    return { title: "思考过程", badge: "思考", detail: extractText(item) };
  }
  const tool = typeof item.tool === "string" ? item.tool : (typeof item.name === "string" ? item.name : type);
  const parts: string[] = [];
  if (item.arguments !== undefined) parts.push(typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments, null, 2));
  if (item.output !== undefined) parts.push(typeof item.output === "string" ? item.output : JSON.stringify(item.output, null, 2));
  if (item.result !== undefined) parts.push(typeof item.result === "string" ? item.result : JSON.stringify(item.result, null, 2));
  if (item.error !== undefined) parts.push(String(item.error));
  return { title: tool || "工具调用", badge: "工具", detail: parts.filter(Boolean).join("\n\n") || extractText(item) };
}

const SCRATCH_PATH_RE = /(?:^\/(?:private\/)?tmp(?:\/|$)|^\/(?:private\/)?var\/folders\/|\/\.opl-scratch(?:\/|$)|\/scratch(?:\/|$)|^\/Users\/[^/]+\/Documents\/Codex(?:\/|$)|^\/home\/[^/]+\/Documents\/Codex(?:\/|$)|\/(?:Library\/Application Support\/One Person Lab\/opl-data|\.opl-app-data)\/conversations(?:\/[^/]+)*\/codex-temp-[^/]+$|antigravity-probe-|antigravity-real-chain-|antigravity-chain-smoke-|antigravity-installed-recovery-|agy-route-check)/i;
const WRAPPER_LINE_RE = /^(?:#{1,6}\s*)?(?:user\s+prompt|user\s+request|会话上下文|context\s+summary|当前用户请求|current\s+user\s+request)\s*[:：]?$/i;
const HIDDEN_TAG_NAMES = [
  "system-reminder",
  "available_skills",
  "skill_content",
  "ADDITIONAL_METADATA",
  "USER_SETTINGS_CHANGE",
  "CONTEXT_SUMMARY",
  "SYSTEM_MESSAGE",
  "proposed_plan",
  "task_notification",
];

export function normalizeDisplayHosts(hosts: AccountHostSummary[]): AccountHostSummary[] {
  const sorted = [...hosts].sort((a, b) => (
    Number(b.online) - Number(a.online)
    || ((b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))
    || a.name.localeCompare(b.name)
    || a.deviceId.localeCompare(b.deviceId)
  ));
  const groups = new Map<string, AccountHostSummary[]>();
  for (const host of sorted) {
    const key = host.name.trim().toLowerCase() || host.deviceId;
    const list = groups.get(key);
    if (list) list.push(host);
    else groups.set(key, [host]);
  }
  const result: AccountHostSummary[] = [];
  for (const group of groups.values()) {
    const online = group.filter(h => h.online);
    if (online.length > 0) result.push(...online);
    else result.push(group[0]);
  }
  return result;
}

export function pickPreferredHost(displayHosts: AccountHostSummary[], previousId: string | null): string | null {
  if (previousId && displayHosts.some(h => h.deviceId === previousId && h.online)) return previousId;
  const firstOnline = displayHosts.find(h => h.online);
  if (firstOnline) return firstOnline.deviceId;
  if (previousId && displayHosts.some(h => h.deviceId === previousId)) return previousId;
  return displayHosts[0]?.deviceId ?? null;
}

export function formatSiteLabel(site?: string): string {
  switch ((site ?? "").trim().toLowerCase()) {
    case "home":
      return "家庭";
    case "lab":
      return "实验室";
    case "portable":
      return "便携";
    case "cloud":
      return "云端";
    default:
      return (site ?? "").trim();
  }
}

function deskMetaEquivalent(a?: DeskHostMeta, b?: DeskHostMeta): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.deviceId === b.deviceId
    && a.protocol === b.protocol
    && a.alias === b.alias
    && (a.fleetNodeId ?? "") === (b.fleetNodeId ?? "")
    && (a.site ?? "") === (b.site ?? "")
    && (a.wolTarget ?? "") === (b.wolTarget ?? "")
    && (a.wolRelayId ?? "") === (b.wolRelayId ?? "")
    && a.wolConfigured === b.wolConfigured
    && (a.hardwareSummary ?? "") === (b.hardwareSummary ?? "")
    && (a.availabilityPolicy ?? "") === (b.availabilityPolicy ?? "")
    && (a.hostname ?? "") === (b.hostname ?? "")
    && (a.linkHostId ?? "") === (b.linkHostId ?? "")
    && (a.rustdeskId ?? "") === (b.rustdeskId ?? "")
    && a.online === b.online;
}

export function deskHostsEquivalent(a: DeskHostMeta[], b: DeskHostMeta[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => deskMetaEquivalent(item, b[idx]));
}

export function hostsEquivalent(a: AccountHostSummary[], b: AccountHostSummary[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((host, idx) => {
    const other = b[idx];
    return host.deviceId === other.deviceId
      && host.name === other.name
      && host.online === other.online
      && host.identityKey === other.identityKey
      && (host.lastSeenAt ?? null) === (other.lastSeenAt ?? null)
      && deskMetaEquivalent(host.desk, other.desk);
  });
}

export function threadsEquivalent(a: ThreadSummary[], b: ThreadSummary[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((thread, idx) => {
    const other = b[idx];
    return thread.id === other.id
      && thread.harnessId === other.harnessId
      && thread.harnessKind === other.harnessKind
      && thread.harnessName === other.harnessName
      && thread.name === other.name
      && thread.preview === other.preview
      && thread.cwd === other.cwd
      && thread.workspace === other.workspace
      && thread.canonicalProjectId === other.canonicalProjectId
      && thread.canonical_project_id === other.canonical_project_id
      && thread.projectId === other.projectId
      && thread.projectLabel === other.projectLabel
      && thread.projectName === other.projectName
      && thread.isTemporaryWorkspace === other.isTemporaryWorkspace
      && thread.is_temporary_workspace === other.is_temporary_workspace
      && thread.updatedAt === other.updatedAt
      && thread.archived === other.archived
      && thread.readOnly === other.readOnly
      && thread.status?.type === other.status?.type;
  });
}

export function requestsEquivalent(a: PendingServerRequest[], b: PendingServerRequest[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((req, idx) => {
    const other = b[idx];
    return req.id === other.id
      && req.method === other.method
      && JSON.stringify(req.params ?? null) === JSON.stringify(other.params ?? null);
  });
}

export function disambiguateHostLabel(host: Pick<AccountHostSummary, "deviceId" | "name">, allHosts: Pick<AccountHostSummary, "name">[]): string {
  const base = host.name.trim() || host.deviceId;
  const duplicates = allHosts.filter(entry => (entry.name.trim() || "") === host.name.trim()).length;
  return duplicates > 1 ? `${base} (${host.deviceId.slice(0, 6)})` : base;
}

export function sanitizeDisplayText(raw: string | undefined): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n");
  const requestMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (requestMatch) text = requestMatch[1];
  for (const tag of HIDDEN_TAG_NAMES) {
    text = text
      .replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi"), "")
      .replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*$`, "gi"), "");
  }
  text = text
    .replace(new RegExp(`<\\/?(?:USER_REQUEST|${HIDDEN_TAG_NAMES.join("|")})[^>]*>`, "gi"), "")
    .replace(/^.*(?:The current local time is:|The user changed setting\b|Time sampled while preparing turn\b|Browser time zone for this request:|Elapsed since the preceding model-visible message:)[^\n]*$/gim, "")
    .replace(/^(?:(?:user|用户)\s*[:：]\s*)?\[model changed:[^\]]*\]\s*$/gim, "")
    .replace(/^(?:以下是先前会话记录.*|The following information describes your current session:.*|Current working directory:.*|Current DSH .*|Current DeepSeek Harness .*|Approval prompts are disabled.*|You are the root agent.*|To message other agents.*|Use list_agents.*|Instructions from:.*|A skill is a reusable set of.*)$/gim, "");
  if (/\[手机能力[：:]/.test(text)) {
    const extracted = extractPhoneCapabilityBlocks(text);
    if (extracted.bodyText) {
      text = extracted.bodyText;
    } else if (extracted.contexts.length > 0) {
      return `${extracted.contexts[0].title} · ${extracted.contexts[0].summary}`;
    }
  }
  for (const rawLine of text.split("\n")) {
    const cleaned = rawLine.replace(/^(?:user|assistant|用户)\s*[:：]\s*/i, "").replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();
    if (!cleaned || WRAPPER_LINE_RE.test(cleaned) || /^["'“”‘’.,:;!?-]+$/.test(cleaned)) continue;
    return cleaned;
  }
  return "";
}

export function threadDisplayInfo(item: ThreadSummary): { title: string; preview: string } {
  const cleanName = sanitizeDisplayText(item.name);
  const cleanPreview = sanitizeDisplayText(item.preview);
  const title = cleanName || cleanPreview || "未命名对话";
  const preview = cleanPreview && cleanPreview !== title ? cleanPreview : "";
  return { title, preview };
}

function firstString(values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function pathBase(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).pop() || value;
}

export function threadOrderKey(thread: Pick<ThreadSummary, "id" | "harnessId">): string {
  return `${thread.harnessId || ""}\0${thread.id}`;
}

function resolveThreadGroupMeta(t: ThreadSummary): {
  key: string;
  label: string;
  path: string;
  isProjectless: boolean;
} {
  const extra = t.extra && typeof t.extra === "object" ? (t.extra as Fields) : undefined;
  const canonicalProjectId = firstString([t.canonicalProjectId, t.canonical_project_id, extra?.canonicalProjectId, extra?.canonical_project_id, t.projectId]);
  const projectLabel = firstString([t.projectLabel, t.projectName]);
  const explicitTemp = [t.isTemporaryWorkspace, t.is_temporary_workspace, extra?.isTemporaryWorkspace, extra?.is_temporary_workspace].includes(true);
  const rawPath = firstString([t.workspace, t.cwd]).replace(/\/+$/, "") || "";
  const isProjectless = !canonicalProjectId && (explicitTemp || !rawPath || SCRATCH_PATH_RE.test(rawPath));
  const scratchFilterId = harnessFilterID(t.harnessId);
  const harnessLabel = temporaryHarnessLabel(scratchFilterId);
  const key = isProjectless
    ? `scratch:${scratchFilterId}`
    : canonicalProjectId
      ? `project:${canonicalProjectId}`
      : `workspace:${rawPath}`;
  const label = isProjectless
    ? `临时对话 · ${harnessLabel}`
    : (projectLabel || pathBase(canonicalProjectId || rawPath) || "临时对话");
  return {
    key,
    label,
    path: isProjectless ? "" : rawPath,
    isProjectless,
  };
}

export interface ThreadOrderRecord {
  sortAt: number;
  activePinSeq: number | null;
  lastStatus: string;
  lastUpdatedAt: number;
  unreadCompleted: boolean;
}

export interface ThreadOrderState {
  hydrated: boolean;
  nextSeq: number;
  records: Map<string, ThreadOrderRecord>;
  groupSortAt: Map<string, number>;
}

export function createThreadOrderState(): ThreadOrderState {
  return {
    hydrated: false,
    nextSeq: 0,
    records: new Map(),
    groupSortAt: new Map(),
  };
}

/**
 * Stabilizes thread & project-group ordering across frequent background refreshes:
 * - Initial directory hydration seeds sort order from `updatedAt` and assigns stable `activePinSeq` slots.
 * - Background active ticks (`updatedAt` advancing while `status.type === "active"`) NEVER reshuffle `sortAt`,
 *   `activePinSeq`, or `groupSortAt`.
 * - Background completion (`active` -> `idle`/`failed`) keeps the item in place and sets `unreadCompleted = true`
 *   when the user is not currently viewing that thread.
 * - Only brand-new threads or explicit user mutations (`bumpedThreadKeys`) advance `sortAt` and `groupSortAt`.
 */
export function reconcileThreadOrderState(
  prev: ThreadOrderState,
  incoming: ThreadSummary[],
  options: {
    selectedThreadId?: string | null;
    bumpedThreadKeys?: Iterable<string>;
    nowSec?: number;
  } = {},
): ThreadOrderState {
  const deduped = dedupeThreads(incoming);
  const isInitial = !prev.hydrated || prev.records.size === 0;
  if (deduped.length === 0 && isInitial) return prev;

  const bumped = new Set(options.bumpedThreadKeys ?? []);
  const records = new Map(prev.records);
  const groupSortAt = new Map(prev.groupSortAt);
  let nextSeq = prev.nextSeq;

  if (isInitial) {
    const initialOrdered = [...deduped].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id));
    for (const t of initialOrdered) {
      const key = threadOrderKey(t);
      const status = t.status?.type || "idle";
      const updatedAt = t.updatedAt ?? 0;
      records.set(key, {
        sortAt: updatedAt,
        activePinSeq: status === "active" ? ++nextSeq : null,
        lastStatus: status,
        lastUpdatedAt: updatedAt,
        unreadCompleted: false,
      });
      const gKey = resolveThreadGroupMeta(t).key;
      groupSortAt.set(gKey, Math.max(groupSortAt.get(gKey) ?? 0, updatedAt));
    }
    return { hydrated: true, nextSeq, records, groupSortAt };
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  for (const t of deduped) {
    const key = threadOrderKey(t);
    const gKey = resolveThreadGroupMeta(t).key;
    const status = t.status?.type || "idle";
    const updatedAt = t.updatedAt ?? 0;
    const isSelected = Boolean(options.selectedThreadId && t.id === options.selectedThreadId);
    const existing = records.get(key);

    if (!existing) {
      const sortAt = bumped.has(key) ? Math.max(nowSec, updatedAt) : updatedAt;
      records.set(key, {
        sortAt,
        activePinSeq: status === "active" ? ++nextSeq : null,
        lastStatus: status,
        lastUpdatedAt: updatedAt,
        unreadCompleted: false,
      });
      groupSortAt.set(gKey, Math.max(groupSortAt.get(gKey) ?? 0, sortAt));
      continue;
    }

    if (bumped.has(key)) {
      const topGroupSort = Math.max(nowSec, updatedAt, existing.sortAt + 1);
      records.set(key, {
        sortAt: topGroupSort,
        activePinSeq: status === "active" ? (existing.activePinSeq ?? ++nextSeq) : null,
        lastStatus: status,
        lastUpdatedAt: updatedAt,
        unreadCompleted: false,
      });
      groupSortAt.set(gKey, Math.max(groupSortAt.get(gKey) ?? 0, topGroupSort));
      continue;
    }

    if (!groupSortAt.has(gKey)) {
      groupSortAt.set(gKey, existing.sortAt);
    }
    const activePinSeq = status === "active" ? (existing.activePinSeq ?? ++nextSeq) : null;
    const unreadCompleted = isSelected
      ? false
      : existing.lastStatus === "active" && status !== "active"
        ? true
        : status === "active"
          ? false
          : existing.unreadCompleted;

    records.set(key, {
      sortAt: existing.sortAt,
      activePinSeq,
      lastStatus: status,
      lastUpdatedAt: updatedAt,
      unreadCompleted,
    });
  }

  return { hydrated: true, nextSeq, records, groupSortAt };
}

export function markThreadOrderRead(state: ThreadOrderState, threadId: string): ThreadOrderState {
  let changed = false;
  const records = new Map(state.records);
  for (const [key, rec] of records.entries()) {
    if ((key.endsWith(`\0${threadId}`) || key === threadId) && rec.unreadCompleted) {
      records.set(key, { ...rec, unreadCompleted: false });
      changed = true;
    }
  }
  return changed ? { ...state, records } : state;
}

export function isThreadUnreadCompleted(
  state: ThreadOrderState | null | undefined,
  thread: Pick<ThreadSummary, "id" | "harnessId">,
): boolean {
  if (!state) return false;
  return state.records.get(threadOrderKey(thread))?.unreadCompleted === true;
}

function preferThreadSummary(existing: ThreadSummary, candidate: ThreadSummary): ThreadSummary {
  const existingAt = existing.updatedAt ?? 0;
  const candidateAt = candidate.updatedAt ?? 0;
  const sameTime = candidateAt === existingAt;
  const candidateWins = candidateAt > existingAt || (sameTime && (
    (existing.archived && !candidate.archived)
    || (existing.archived === candidate.archived && existing.status?.type === "notLoaded" && candidate.status?.type !== "notLoaded")
    || (existing.archived === candidate.archived && !existing.name && Boolean(candidate.name))
  ));
  const winner = candidateWins ? candidate : existing;
  const loser = candidateWins ? existing : candidate;
  const name = winner.name || loser.name;
  const preview = winner.preview || loser.preview;
  const workspace = winner.workspace || loser.workspace;
  const cwd = winner.cwd || loser.cwd;
  if (name === winner.name && preview === winner.preview && workspace === winner.workspace && cwd === winner.cwd) {
    return winner;
  }
  return { ...winner, name, preview, workspace, cwd };
}

export function dedupeThreads(threads: ThreadSummary[]): ThreadSummary[] {
  const groups = new Map<string, ThreadSummary[]>();
  for (let i = 0; i < threads.length; i++) {
    const thread = threads[i];
    const key = thread.id ? threadOrderKey(thread) : `__empty:${i}`;
    const list = groups.get(key);
    if (list) list.push(thread);
    else groups.set(key, [thread]);
  }
  const result: ThreadSummary[] = [];
  for (const list of groups.values()) {
    if (list.length === 1) {
      result.push(list[0]);
      continue;
    }
    const ordered = [...list].sort((a, b) => ((b.updatedAt ?? 0) - (a.updatedAt ?? 0)) || (Number(a.archived) - Number(b.archived)));
    let winner = ordered[0];
    for (let i = 1; i < ordered.length; i++) winner = preferThreadSummary(winner, ordered[i]);
    result.push(winner);
  }
  return result;
}

export interface GroupThreadsOptions {
  orderState?: ThreadOrderState | null;
  pendingCountByThread?: ReadonlyMap<string, number>;
}

export function groupThreads(threads: ThreadSummary[], options?: GroupThreadsOptions): ThreadGroup[] {
  const orderState = options?.orderState ?? null;
  const pendingMap = options?.pendingCountByThread;
  const sortScore = (t: ThreadSummary): number => (
    orderState?.records.get(threadOrderKey(t))?.sortAt ?? (t.updatedAt ?? 0)
  );

  const map = new Map<string, ThreadGroup>();
  const latestByGroup = new Map<string, number>();
  const sorted = dedupeThreads(threads).sort((a, b) => {
    const aPending = (pendingMap?.get(a.id) ?? 0) > 0 ? 1 : 0;
    const bPending = (pendingMap?.get(b.id) ?? 0) > 0 ? 1 : 0;
    if (aPending !== bPending) return bPending - aPending;
    const diff = sortScore(b) - sortScore(a);
    return diff || a.id.localeCompare(b.id);
  });

  for (const t of sorted) {
    const meta = resolveThreadGroupMeta(t);
    const itemSort = sortScore(t);
    let group = map.get(meta.key);
    if (!group) {
      group = {
        key: meta.key,
        label: meta.label,
        path: meta.path,
        isProjectless: meta.isProjectless,
        items: [],
      };
      map.set(meta.key, group);
      latestByGroup.set(meta.key, orderState?.groupSortAt.get(meta.key) ?? itemSort);
    } else if (!orderState?.groupSortAt.has(meta.key)) {
      latestByGroup.set(meta.key, Math.max(latestByGroup.get(meta.key) ?? 0, itemSort));
    }
    group.items.push(t);
  }

  const groups = [...map.values()];
  const labelCounts = new Map<string, number>();
  for (const g of groups) {
    if (!g.isProjectless && !g.isSecondary) labelCounts.set(g.label, (labelCounts.get(g.label) ?? 0) + 1);
  }
  for (const g of groups) {
    if (!g.isProjectless && !g.isSecondary && (labelCounts.get(g.label) ?? 0) > 1 && g.path) {
      g.subtitle = g.path;
    }
  }
  const rank = (g: ThreadGroup) => (g.isProjectless ? 2 : g.isSecondary ? 1 : 0);
  return groups.sort((a, b) => {
    const rankDiff = rank(a) - rank(b);
    if (rankDiff !== 0) return rankDiff;
    const diff = (latestByGroup.get(b.key) ?? 0) - (latestByGroup.get(a.key) ?? 0);
    return diff || a.key.localeCompare(b.key);
  });
}

export function captureGroupLayoutSnapshot(groups: ThreadGroup[]): Map<string, string[]> {
  const layout = new Map<string, string[]>();
  for (const group of groups) {
    layout.set(group.key, group.items.map(item => threadOrderKey(item)));
  }
  return layout;
}

/** Preserves current visual row/group positions while pointer hovers inside sidebar list. */
export function stabilizeGroupsWhileHovered(
  groups: ThreadGroup[],
  frozenLayout: ReadonlyMap<string, string[]> | null,
): ThreadGroup[] {
  if (!frozenLayout || frozenLayout.size === 0) return groups;
  const groupRank = new Map<string, number>();
  let idx = 0;
  for (const key of frozenLayout.keys()) groupRank.set(key, idx++);

  const orderedGroups = [...groups].sort((a, b) => {
    const ra = groupRank.get(a.key);
    const rb = groupRank.get(b.key);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });

  return orderedGroups.map(group => {
    const itemKeys = frozenLayout.get(group.key);
    if (!itemKeys || itemKeys.length === 0) return group;
    const itemRank = new Map<string, number>();
    itemKeys.forEach((k, i) => itemRank.set(k, i));
    const items = [...group.items].sort((a, b) => {
      const ra = itemRank.get(threadOrderKey(a));
      const rb = itemRank.get(threadOrderKey(b));
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
    return { ...group, items };
  });
}

function temporaryHarnessLabel(harnessID: string): string {
  return formatHarnessDisplayName({ id: harnessID, name: harnessID });
}

export function threadSourceBadge(
  thread: Pick<ThreadSummary, "harnessId" | "harnessName">,
  harnessFilter: string,
): string {
  if (harnessFilter === "antigravity") {
    if (thread.harnessId === "antigravity-cli") return "CLI";
    if (thread.harnessId === "antigravity-desktop") return "桌面";
    return "";
  }
  if (harnessFilter !== "all") return "";
  if (thread.harnessId === "antigravity-cli") return "Antigravity CLI";
  return formatHarnessDisplayName({ id: thread.harnessId, name: thread.harnessName });
}

export function canRenameThread(thread: Pick<ThreadSummary, "harnessId" | "readOnly">, harnesses: HarnessDescriptor[]): boolean {
  const descriptor = harnesses.find(h => h.id === thread.harnessId);
  if (descriptor) {
    return descriptor.online && descriptor.mode === "readwrite" && descriptor.capabilities.includes("renameThread");
  }
  return thread.harnessId === "codex" && !thread.readOnly;
}

export function canArchiveThread(thread: Pick<ThreadSummary, "harnessId" | "readOnly">, harnesses: HarnessDescriptor[]): boolean {
  const descriptor = harnesses.find(h => h.id === thread.harnessId);
  if (descriptor?.capabilities.includes("setArchived")) return descriptor.online;
  return thread.harnessId === "codex" && !thread.readOnly
    && (!descriptor || (descriptor.mode === "readwrite" && descriptor.online));
}

const CUMULATIVE_RELAY_STORAGE_KEY = "opl_link_web_relay_usage_v1";

function availableLocalStorage(): Storage | undefined {
  try { return globalThis.localStorage; }
  catch { return undefined; }
}

export function readCumulativeRelayBytes(storage: Pick<Storage, "getItem"> | undefined = availableLocalStorage()): number {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(CUMULATIVE_RELAY_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { relayBytes?: unknown };
    return typeof parsed?.relayBytes === "number" && Number.isFinite(parsed.relayBytes) && parsed.relayBytes >= 0
      ? Math.floor(parsed.relayBytes)
      : 0;
  } catch {
    return 0;
  }
}

export function writeCumulativeRelayBytes(
  relayBytes: number,
  storage: Pick<Storage, "setItem"> | undefined = availableLocalStorage(),
): number {
  const safe = Number.isFinite(relayBytes) && relayBytes >= 0 ? Math.floor(relayBytes) : 0;
  if (!storage) return safe;
  try {
    storage.setItem(CUMULATIVE_RELAY_STORAGE_KEY, JSON.stringify({ relayBytes: safe, updatedAt: Date.now() }));
  } catch { /* ignore quota or private mode errors */ }
  return safe;
}

const EFFORT_LABELS: Record<string, string> = {
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "极限",
};

const EFFORT_DESCRIPTIONS: Record<string, string> = {
  none: "不开启额外深度思考，响应最快",
  minimal: "极轻量思考，适合简单问答",
  low: "轻量思考，响应更快",
  medium: "兼顾速度与思考深度，适合日常任务",
  high: "更深入思考，适合复杂问题与排障",
  xhigh: "超高深度思考，适合高难度工程任务",
  max: "使用最高思考强度",
  ultra: "使用极限思考强度",
};

export function formatEffortLabel(effort: string): string {
  const key = effort.trim().toLowerCase();
  return EFFORT_LABELS[key] ?? effort;
}

export function formatEffortDescription(effort: string, fallback?: string): string | undefined {
  const key = effort.trim().toLowerCase();
  if (EFFORT_DESCRIPTIONS[key]) return EFFORT_DESCRIPTIONS[key];
  const cleaned = fallback?.trim();
  return cleaned || undefined;
}

export function normalizeModels(raw: unknown): ModelChoice[] {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Fields) : undefined;
  const list = Array.isArray(raw) ? raw : (root && Array.isArray(root.data) ? root.data as unknown[] : []);
  const rootDefaultModel = typeof root?.defaultModel === "string" ? root.defaultModel.trim() : "";
  const rootDefaultEffort = typeof root?.defaultReasoningEffort === "string" ? root.defaultReasoningEffort.trim() : "";
  const models: ModelChoice[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Fields;
    const id = typeof obj.model === "string" ? obj.model : (typeof obj.id === "string" ? obj.id : "");
    if (!id) continue;
    const label = typeof obj.displayName === "string" && obj.displayName ? obj.displayName : id;
    const rawEfforts = Array.isArray(obj.supportedReasoningEfforts) ? obj.supportedReasoningEfforts : [];
    const efforts: EffortChoice[] = [];
    for (const e of rawEfforts) {
      if (typeof e === "string" && e.trim()) {
        const value = e.trim();
        efforts.push({ value, label: formatEffortLabel(value), description: formatEffortDescription(value) });
      } else if (e && typeof e === "object") {
        const efObj = e as Fields;
        const value = typeof efObj.reasoningEffort === "string" ? efObj.reasoningEffort.trim() : "";
        if (!value) continue;
        const rawDesc = typeof efObj.description === "string" ? efObj.description : undefined;
        efforts.push({ value, label: formatEffortLabel(value), description: formatEffortDescription(value, rawDesc) });
      }
    }
    const rawDefaultEffort = typeof obj.defaultReasoningEffort === "string" && obj.defaultReasoningEffort.trim()
      ? obj.defaultReasoningEffort.trim()
      : undefined;
    const rootEffortSupported = Boolean(
      rootDefaultEffort && (efforts.length === 0 || efforts.some(ef => ef.value === rootDefaultEffort)),
    );
    const defaultEffort = (rootEffortSupported ? rootDefaultEffort : undefined) ?? rawDefaultEffort;
    const isDefault = rootDefaultModel ? (id === rootDefaultModel || obj.id === rootDefaultModel) : obj.isDefault === true;
    models.push({
      id,
      label,
      ...(isDefault ? { isDefault: true } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
      efforts,
    });
  }
  return models;
}

export function supportsHarnessModels(harness: HarnessDescriptor | null | undefined): boolean {
  return Boolean(
    harness
    && harness.mode === "readwrite"
    && (harness.capabilities.includes("readCodexModels") || harness.capabilities.includes("readModels")),
  );
}

export function getDefaultModelChoice(models: ModelChoice[]): ModelChoice | null {
  return models.find(m => m.isDefault) ?? null;
}

export function resolveEffortChoices(
  models: ModelChoice[],
  selectedModelId: string,
): { efforts: EffortChoice[]; defaultEffort?: string } {
  const target = selectedModelId ? models.find(m => m.id === selectedModelId) : getDefaultModelChoice(models);
  return {
    efforts: target?.efforts ?? [],
    defaultEffort: target?.defaultEffort,
  };
}

export function describeHarnessModelBehavior(harness: HarnessDescriptor | null | undefined): string {
  if (harness?.id === "antigravity-cli" || harness?.kind === "antigravity") return "沿用当前设备的 Antigravity 默认模型";
  if (harness?.id === "claude" || harness?.kind === "claude") return "沿用当前设备的 Claude Code 默认模型";
  if (harness?.kind === "dsh") return "沿用当前设备的协作工作台默认配置";
  return "沿用当前设备默认模型";
}

export function syncNewHarnessWithFilter(
  filterId: string,
  harnesses: HarnessDescriptor[],
  currentHarnessId: string,
): string {
  if (filterId === "all") return currentHarnessId;
  const matched = harnesses.find(h => h.id === filterId && h.online && h.mode === "readwrite")
    ?? harnesses.find(h => harnessFilterID(h.id) === filterId && h.online && h.mode === "readwrite");
  if (matched) return matched.id;
  return currentHarnessId;
}

/**
 * Resolves the target Agent when the user explicitly initiates a new conversation:
 * - Under "all" filter, restores the user's preferred Composer Agent (not polluted by prior directory browsing).
 * - Under a specific Agent filter, contextually adopts that Agent if it is online and writable.
 */
export function resolveContextualNewHarness(
  filterId: string,
  harnesses: HarnessDescriptor[],
  preferredHarnessId: string,
): string {
  const validPreferred = harnesses.find(h => h.id === preferredHarnessId && h.online && h.mode === "readwrite")?.id
    ?? harnesses.find(h => h.online && h.mode === "readwrite")?.id
    ?? preferredHarnessId
    ?? "codex";
  if (filterId === "all") return validPreferred;
  return syncNewHarnessWithFilter(filterId, harnesses, validPreferred);
}

export function groupTurnItems(items: ThreadItem[]): TurnDisplaySegment[] {
  const segments: TurnDisplaySegment[] = [];
  let pendingProcess: ThreadItem[] = [];
  const flushProcess = () => {
    if (pendingProcess.length === 0) return;
    segments.push({
      kind: "processGroup",
      id: `proc:${pendingProcess[0].id}`,
      items: pendingProcess,
    });
    pendingProcess = [];
  };
  for (const item of items) {
    if (item.type === "userMessage") {
      flushProcess();
      segments.push({ kind: "user", id: item.id, item });
    } else if (item.type === "agentMessage") {
      flushProcess();
      segments.push({ kind: "assistant", id: item.id, item });
    } else {
      pendingProcess.push(item);
    }
  }
  flushProcess();
  return segments;
}

export function formatRelativeTime(timestampSecondsOrMs: number | null | undefined): string {
  if (!timestampSecondsOrMs || !Number.isFinite(timestampSecondsOrMs)) return "";
  const ms = timestampSecondsOrMs > 1e12 ? timestampSecondsOrMs : timestampSecondsOrMs * 1000;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86_400);
  if (days < 7) return `${days} 天前`;
  const date = new Date(ms);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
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

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const value = Math.floor(bytes);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function describePendingRequest(req: PendingServerRequest): {
  kindLabel: string;
  title: string;
  summary: string;
} {
  const reason = typeof req.params.reason === "string" ? sanitizeDisplayText(req.params.reason) : "";
  if (req.method === "item/commandExecution/requestApproval") {
    const commandLine = typeof req.params.command === "string"
      ? req.params.command.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? ""
      : "";
    return {
      kindLabel: "执行命令",
      title: "确认执行命令",
      summary: reason || commandLine || "等待确认终端命令",
    };
  }
  if (req.method === "item/fileChange/requestApproval") {
    return {
      kindLabel: "修改文件",
      title: "确认修改文件",
      summary: reason || "等待确认文件代码改动",
    };
  }
  if (req.method === "item/tool/requestUserInput") {
    const rawQuestions = Array.isArray(req.params.questions) ? req.params.questions : [];
    const firstQ = rawQuestions[0] && typeof rawQuestions[0] === "object" ? (rawQuestions[0] as Fields) : null;
    const questionText = firstQ
      ? firstString([firstQ.question, firstQ.header])
      : "";
    return {
      kindLabel: "补充回答",
      title: "需要你的确认与回复",
      summary: reason || sanitizeDisplayText(questionText) || "需要补充信息后继续",
    };
  }
  return {
    kindLabel: "权限确认",
    title: "设备端权限请求",
    summary: reason || "请在原设备上确认此项权限",
  };
}

export interface DiffLine {
  kind: "hunk" | "add" | "del" | "meta" | "context";
  text: string;
}

export function classifyDiffLines(diff: string): DiffLine[] {
  if (!diff) return [];
  const lines = diff.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines.map(text => {
    if (text.startsWith("@@")) return { kind: "hunk", text };
    if (
      text.startsWith("diff --git ")
      || text.startsWith("index ")
      || text.startsWith("+++ ")
      || text.startsWith("--- ")
    ) {
      return { kind: "meta", text };
    }
    if (text.startsWith("+")) return { kind: "add", text };
    if (text.startsWith("-")) return { kind: "del", text };
    return { kind: "context", text };
  });
}

export function draftStorageKey(hostId: string | null, threadId: string | null): string {
  return `${hostId || "__nohost__"}::${threadId || "__new__"}`;
}

export interface CockpitPendingItem {
  hostId: string;
  hostLabel: string;
  request: PendingServerRequest;
  threadTitle: string;
  thread?: ThreadSummary;
}

export interface CockpitThreadItem {
  hostId: string;
  hostLabel: string;
  thread: ThreadSummary;
}

export interface CockpitSummary {
  pendingRequests: CockpitPendingItem[];
  runningThreads: CockpitThreadItem[];
  recentThreads: CockpitThreadItem[];
}

export function buildCockpitSummary(input: {
  activeHostId: string | null;
  hosts: { deviceId: string; label: string }[];
  threadsByHost: Record<string, ThreadSummary[]>;
  requestsByHost: Record<string, PendingServerRequest[]>;
  orderByHost?: Record<string, ThreadOrderState | undefined>;
}): CockpitSummary {
  const orderedHosts = [...input.hosts].sort((a, b) => {
    if (a.deviceId === input.activeHostId) return -1;
    if (b.deviceId === input.activeHostId) return 1;
    return 0;
  });

  const pendingRequests: CockpitPendingItem[] = [];
  const runningThreads: CockpitThreadItem[] = [];
  for (const host of orderedHosts) {
    const hostThreads = dedupeThreads(input.threadsByHost[host.deviceId] ?? []);
    const hostOrder = input.orderByHost?.[host.deviceId];
    const byId = new Map(hostThreads.map(t => [t.id, t]));
    for (const req of input.requestsByHost[host.deviceId] ?? []) {
      const threadId = typeof req.params.threadId === "string" ? req.params.threadId : "";
      const matched = threadId ? byId.get(threadId) : undefined;
      pendingRequests.push({
        hostId: host.deviceId,
        hostLabel: host.label,
        request: req,
        threadTitle: matched ? threadDisplayInfo(matched).title : "等待确认的操作",
        thread: matched,
      });
    }
    const activeInHost = hostThreads
      .filter(t => !t.archived && t.status?.type === "active")
      .sort((a, b) => {
        const pinA = hostOrder?.records.get(threadOrderKey(a))?.activePinSeq ?? null;
        const pinB = hostOrder?.records.get(threadOrderKey(b))?.activePinSeq ?? null;
        if (pinA !== null && pinB !== null && pinA !== pinB) return pinA - pinB;
        if (pinA !== null) return -1;
        if (pinB !== null) return 1;
        return ((b.updatedAt ?? 0) - (a.updatedAt ?? 0)) || a.id.localeCompare(b.id);
      });
    for (const thread of activeInHost) {
      runningThreads.push({ hostId: host.deviceId, hostLabel: host.label, thread });
    }
  }

  const activeHostEntry = orderedHosts.find(h => h.deviceId === input.activeHostId);
  const activeHostOrder = activeHostEntry ? input.orderByHost?.[activeHostEntry.deviceId] : undefined;
  const runningActiveIds = new Set(
    runningThreads.filter(item => item.hostId === input.activeHostId).map(item => item.thread.id),
  );
  const recentThreads: CockpitThreadItem[] = activeHostEntry
    ? dedupeThreads(input.threadsByHost[activeHostEntry.deviceId] ?? [])
      .filter(t => !t.archived && !runningActiveIds.has(t.id))
      .sort((a, b) => {
        const scoreA = activeHostOrder?.records.get(threadOrderKey(a))?.sortAt ?? (a.updatedAt ?? 0);
        const scoreB = activeHostOrder?.records.get(threadOrderKey(b))?.sortAt ?? (b.updatedAt ?? 0);
        return (scoreB - scoreA) || a.id.localeCompare(b.id);
      })
      .slice(0, 6)
      .map(thread => ({ hostId: activeHostEntry.deviceId, hostLabel: activeHostEntry.label, thread }))
    : [];

  return {
    pendingRequests,
    runningThreads,
    recentThreads,
  };
}

export function isWriterLockConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "";
  if (code === "link_thread_locked") return true;
  const message = err instanceof Error ? err.message : "";
  return /already has an active writer|对话正在被桌面端或其他客户端占用/i.test(message);
}

export function canForkLockedThread(
  thread: Pick<ThreadSummary, "harnessId" | "readOnly"> | null | undefined,
  capabilities: readonly string[] | null | undefined,
): boolean {
  if (!thread || thread.readOnly || thread.harnessId !== "codex") return false;
  return Array.isArray(capabilities) && capabilities.includes("forkThread");
}

export const MAX_HOST_SNAPSHOTS = 24;

export function getCachedSnapshot(
  snapshots: Map<string, ThreadSnapshot>,
  threadId: string,
): ThreadSnapshot | undefined {
  const snap = snapshots.get(threadId);
  if (snap !== undefined) {
    snapshots.delete(threadId);
    snapshots.set(threadId, snap);
  }
  return snap;
}

export function setCachedSnapshot(
  snapshots: Map<string, ThreadSnapshot>,
  threadId: string,
  snapshot: ThreadSnapshot,
  maxEntries = MAX_HOST_SNAPSHOTS,
  pinnedThreadId?: string | null,
): void {
  if (snapshots.has(threadId)) snapshots.delete(threadId);
  snapshots.set(threadId, snapshot);
  const cap = Math.max(1, maxEntries);
  if (snapshots.size <= cap) return;
  for (const key of snapshots.keys()) {
    if (snapshots.size <= cap) break;
    if (key === threadId || (pinnedThreadId && key === pinnedThreadId)) continue;
    snapshots.delete(key);
  }
}
