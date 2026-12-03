import type {
  AccountHostSummary, Fields, HarnessDescriptor, PendingServerRequest, ThreadItem, ThreadSnapshot, ThreadSummary,
  ThreadTurn,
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
}

export function harnessFilterOptions(harnesses: HarnessDescriptor[]): HarnessFilterOption[] {
  const options = new Map<string, HarnessFilterOption>();
  for (const harness of harnesses) {
    const id = harnessFilterID(harness.id);
    const existing = options.get(id);
    if (existing) {
      existing.online ||= harness.online;
      if (harness.mode === "readwrite") existing.mode = "readwrite";
      existing.harnessIDs.push(harness.id);
      continue;
    }
    options.set(id, {
      id,
      label: id === "antigravity" ? "AGY" : formatHarnessShortName(harness),
      online: harness.online,
      mode: harness.mode,
      harnessIDs: [harness.id],
    });
  }
  return [...options.values()];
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
    const updatedReasoning: ThreadItem = { ...(rIdx >= 0 ? nextItems[rIdx] : { id: reasoningId, type: "reasoning" }), id: reasoningId, type: "reasoning", text: reasoning };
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

export function hostsEquivalent(a: AccountHostSummary[], b: AccountHostSummary[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((host, idx) => {
    const other = b[idx];
    return host.deviceId === other.deviceId
      && host.name === other.name
      && host.online === other.online
      && host.identityKey === other.identityKey
      && (host.lastSeenAt ?? null) === (other.lastSeenAt ?? null);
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
    const key = thread.id ? `${thread.harnessId || ""}\0${thread.id}` : `__empty:${i}`;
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

export function groupThreads(threads: ThreadSummary[]): ThreadGroup[] {
  const map = new Map<string, ThreadGroup>();
  const latestByGroup = new Map<string, number>();
  const sorted = dedupeThreads(threads).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id));
  for (const t of sorted) {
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
    let group = map.get(key);
    if (!group) {
      const label = isProjectless
        ? `临时对话 · ${harnessLabel}`
        : (projectLabel || pathBase(canonicalProjectId || rawPath) || "临时对话");
      group = {
        key,
        label,
        path: isProjectless ? "" : rawPath,
        isProjectless,
        items: [],
      };
      map.set(key, group);
      latestByGroup.set(key, t.updatedAt ?? 0);
    } else {
      latestByGroup.set(key, Math.max(latestByGroup.get(key) ?? 0, t.updatedAt ?? 0));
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

function temporaryHarnessLabel(harnessID: string): string {
  switch (harnessID) {
    case "antigravity":
    case "antigravity-cli":
    case "antigravity-desktop": return "AGY";
    case "dsh": return "DSH";
    case "codex": return "Codex";
    default: return harnessID || "未知引擎";
  }
}

export function threadSourceBadge(thread: Pick<ThreadSummary, "harnessId">, harnessFilter: string): string {
  if (thread.harnessId === "antigravity-cli") return harnessFilter === "antigravity" ? "CLI" : "AGY CLI";
  return "";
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
  minimal: "极轻量推理，适合简单问答",
  low: "轻量推理，响应更快",
  medium: "兼顾速度与推理深度，适合日常任务",
  high: "更深入推理，适合复杂问题与排障",
  xhigh: "超高深度推理，适合高难度工程任务",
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
  if (harness?.id === "antigravity-cli" || harness?.kind === "antigravity") return "沿用本机 Antigravity 默认模型";
  if (harness?.kind === "dsh") return "沿用本机 DSH 默认配置";
  return "沿用本机默认模型";
}

export function formatHarnessShortName(harness: Pick<HarnessDescriptor, "id" | "name">): string {
  switch (harness.id) {
    case "codex": return "Codex";
    case "antigravity-cli": return "AGY";
    case "antigravity-desktop": return "AGY";
    case "dsh": return "DSH";
    default: return harness.name;
  }
}

export function syncNewHarnessWithFilter(
  filterId: string,
  harnesses: HarnessDescriptor[],
  currentHarnessId: string,
): string {
  if (filterId === "all") return currentHarnessId;
  const matched = harnesses.find(h => h.id === filterId)
    ?? harnesses.find(h => harnessFilterID(h.id) === filterId && h.mode === "readwrite");
  if (matched && matched.online && matched.mode === "readwrite") return matched.id;
  return currentHarnessId;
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
    title: "电脑端权限请求",
    summary: reason || "请在电脑端确认此项权限",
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
}): CockpitSummary {
  const orderedHosts = [...input.hosts].sort((a, b) => {
    if (a.deviceId === input.activeHostId) return -1;
    if (b.deviceId === input.activeHostId) return 1;
    return 0;
  });

  const pendingRequests: CockpitPendingItem[] = [];
  const runningThreads: CockpitThreadItem[] = [];
  for (const host of orderedHosts) {
    const hostThreads = input.threadsByHost[host.deviceId] ?? [];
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
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    for (const thread of activeInHost) {
      runningThreads.push({ hostId: host.deviceId, hostLabel: host.label, thread });
    }
  }

  runningThreads.sort((a, b) => {
    const aActive = a.hostId === input.activeHostId ? 0 : 1;
    const bActive = b.hostId === input.activeHostId ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return (b.thread.updatedAt ?? 0) - (a.thread.updatedAt ?? 0);
  });

  const activeHostEntry = orderedHosts.find(h => h.deviceId === input.activeHostId);
  const runningActiveIds = new Set(
    runningThreads.filter(item => item.hostId === input.activeHostId).map(item => item.thread.id),
  );
  const recentThreads: CockpitThreadItem[] = activeHostEntry
    ? (input.threadsByHost[activeHostEntry.deviceId] ?? [])
      .filter(t => !t.archived && !runningActiveIds.has(t.id))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 6)
      .map(thread => ({ hostId: activeHostEntry.deviceId, hostLabel: activeHostEntry.label, thread }))
    : [];

  return {
    pendingRequests,
    runningThreads: runningThreads.slice(0, 6),
    recentThreads,
  };
}
