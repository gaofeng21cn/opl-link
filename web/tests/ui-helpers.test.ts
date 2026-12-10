import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCockpitSummary, canArchiveThread, canRenameThread, captureGroupLayoutSnapshot, classifyDiffLines,
  createThreadOrderState, dedupeThreads, describeHarnessModelBehavior, describePendingRequest, disambiguateHostLabel,
  draftStorageKey, formatByteSize, formatEffortLabel, formatHarnessDisplayName, formatHarnessExecutionName,
  formatHarnessShortName, formatHostDirectoryError, formatRelativeTime, groupThreads,
  groupTurnItems, harnessFilterOptions, hasReadableApprovalScope, hostsEquivalent, isThreadUnreadCompleted,
  markThreadOrderRead, matchesHarnessFilter, normalizeDisplayHosts, normalizeModels, parseMarkdownBlocks,
  pickPreferredHost, prependOlderTurns, readCumulativeRelayBytes, reconcileThreadOrderState, requestsEquivalent,
  resolveContextualNewHarness, resolveEffortChoices, resolveHostPlatform, sanitizeDisplayText, sanitizeExternalUrl,
  stabilizeGroupsWhileHovered, supportsHarnessModels, syncNewHarnessWithFilter, threadDisplayInfo, threadOrderKey,
  deskHostsEquivalent, formatSiteLabel, threadSourceBadge, threadsEquivalent, tokenizeInline, writeCumulativeRelayBytes,
} from "../src/ui-helpers.ts";
import type {
  AccountHostSummary, HarnessDescriptor, PendingServerRequest, ThreadItem, ThreadSnapshot, ThreadSummary,
} from "../src/protocol/types.ts";

test("Markdown sanitizer rejects javascript/data links while preserving https links", () => {
  assert.equal(sanitizeExternalUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeExternalUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeExternalUrl("https://medopl.com/docs?a=1"), "https://medopl.com/docs?a=1");

  const tokens = tokenizeInline("See [safe](https://medopl.com) and [xss](javascript:alert(1)) with `code`");
  assert.equal(tokens.find(t => t.kind === "link")?.href, "https://medopl.com/");
  assert.ok(!tokens.some(t => t.kind === "link" && t.href.startsWith("javascript:")));
  assert.ok(tokens.some(t => t.kind === "text" && t.text === "xss"));
});

test("parseMarkdownBlocks separates fenced code, tables, lists and headings", () => {
  const blocks = parseMarkdownBlocks([
    "# Title",
    "",
    "| Col | Val |",
    "| --- | --- |",
    "| a | b |",
    "",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n"));
  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[1].kind, "table");
  assert.equal(blocks[2].kind, "code");
  assert.equal(blocks[2].lang, "ts");
});

test("hasReadableApprovalScope blocks truncated or oversized file diffs and permits complete bounded diffs", () => {
  const baseReq: PendingServerRequest = {
    id: "req-1",
    method: "item/fileChange/requestApproval",
    harnessId: "codex",
    params: { threadId: "t1", turnId: "turn1", itemId: "item1" },
  };
  const makeThread = (diff: string, truncated = false): ThreadSnapshot => ({
    id: "t1", name: "T", preview: "", cwd: "/repo", workspace: "/repo",
    createdAt: 1, updatedAt: 2, archived: false, status: { type: "idle" },
    harnessId: "codex", harnessKind: "codex", harnessName: "Codex", readOnly: false,
    revision: "rev1",
    turns: [{ id: "turn1", status: "inProgress", items: [{ id: "item1", type: "fileChange", truncated, changes: [{ path: "a.ts", diff }] }] }],
  });

  assert.equal(hasReadableApprovalScope(baseReq, makeThread("@@ -1 +1 @@\n-a\n+b", false)), true);
  assert.equal(hasReadableApprovalScope(baseReq, makeThread("@@ -1 +1 @@", true)), false);
  assert.equal(hasReadableApprovalScope(baseReq, makeThread("x".repeat(70_000), false)), false);
});

test("groupThreads puts real projects above temporary conversations and disambiguates duplicate names", () => {
  const threads: ThreadSummary[] = [
    { id: "1", name: "A", preview: "", cwd: "/Users/me/work/proj", workspace: "/Users/me/work/proj", createdAt: 1, updatedAt: 10, archived: false, status: { type: "idle" }, harnessId: "codex", harnessKind: "codex", harnessName: "Codex", readOnly: false },
    { id: "2", name: "B", preview: "", cwd: "/tmp/scratch", workspace: "/tmp/scratch", createdAt: 1, updatedAt: 50, archived: false, status: { type: "idle" }, harnessId: "dsh", harnessKind: "dsh", harnessName: "OPL DSH", readOnly: false },
    { id: "2b", name: "B2", preview: "", cwd: "/Users/gaofeng/Documents/Codex", workspace: "/Users/gaofeng/Documents/Codex", createdAt: 1, updatedAt: 40, archived: false, status: { type: "idle" }, harnessId: "codex", harnessKind: "codex", harnessName: "Codex", readOnly: false },
    { id: "3", name: "C", preview: "", cwd: "/Users/me/archive/proj", workspace: "/Users/me/archive/proj", createdAt: 1, updatedAt: 20, archived: false, status: { type: "idle" }, harnessId: "antigravity-desktop", harnessKind: "antigravity", harnessName: "Antigravity 桌面", readOnly: true },
  ];
  const groups = groupThreads(threads);
  assert.equal(groups.length, 4);
  assert.equal(groups[0].label, "proj");
  assert.equal(groups[0].path, "/Users/me/archive/proj");
  assert.equal(groups[0].subtitle, "/Users/me/archive/proj");
  assert.equal(groups[1].label, "proj");
  assert.equal(groups[1].subtitle, "/Users/me/work/proj");
  assert.equal(groups[2].key, "scratch:dsh");
  assert.equal(groups[2].label, "临时对话 · 协作工作台");
  assert.equal(groups[2].isProjectless, true);
  assert.equal(groups[2].items.length, 1);
  assert.equal(groups[3].key, "scratch:codex");
  assert.equal(groups[3].label, "临时对话 · Codex");
  assert.equal(groups[3].items.length, 1);

  const current: ThreadSnapshot = { ...threads[0], revision: "r2", hasOlderTurns: true, oldestTurnId: "t2", turns: [{ id: "t2", status: "completed", items: [] }] };
  const older: ThreadSnapshot = { ...threads[0], revision: "r1", hasOlderTurns: false, oldestTurnId: "t1", turns: [{ id: "t1", status: "completed", items: [] }, { id: "t2", status: "completed", items: [] }] };
  const merged = prependOlderTurns(current, older);
  assert.deepEqual(merged.turns.map(t => t.id), ["t1", "t2"]);
  assert.equal(merged.hasOlderTurns, false);
});

test("normalizeDisplayHosts hides offline duplicate ghost hosts and keeps most recent offline host", () => {
  const hosts: AccountHostSummary[] = [
    { deviceId: "old-mini", name: "Gaofeng-Mini", identityKey: "k1", online: false, lastSeenAt: 100 },
    { deviceId: "new-mini", name: "Gaofeng-Mini", identityKey: "k2", online: true, lastSeenAt: 200 },
    { deviceId: "studio-old", name: "Mac-Studio", identityKey: "k3", online: false, lastSeenAt: 150 },
    { deviceId: "studio-older", name: "Mac-Studio", identityKey: "k4", online: false, lastSeenAt: 50 },
  ];
  const normalized = normalizeDisplayHosts(hosts);
  assert.deepEqual(normalized.map(h => h.deviceId), ["new-mini", "studio-old"]);
  assert.equal(pickPreferredHost(normalized, "old-mini"), "new-mini");
  assert.equal(hostsEquivalent(normalized, normalizeDisplayHosts([...hosts].reverse())), true);
});

test("sanitizeDisplayText and threadDisplayInfo strip Antigravity wrapper boilerplate", () => {
  assert.equal(sanitizeDisplayText("<USER_REQUEST>\nUser Prompt\n修复分组\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx"), "修复分组");
  const info = threadDisplayInfo({
    id: "ag-1",
    name: "<USER_REQUEST>\n会话上下文：\nuser: <system-reminder>abc</system-reminder>\n优化路由\n</USER_REQUEST>",
    preview: "<USER_REQUEST>",
    cwd: "",
    workspace: "",
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    status: { type: "idle" },
    harnessId: "antigravity-desktop",
    harnessKind: "antigravity",
    harnessName: "Antigravity 桌面",
    readOnly: true,
  });
  assert.equal(info.title, "优化路由");
  assert.equal(info.preview, "");
});

test("normalizeModels, full Agent display names, filter dropdown counts and decoupled new-chat resolution work cleanly", () => {
  const models = normalizeModels({
    defaultModel: "gpt-6.2-astra",
    defaultReasoningEffort: "xhigh",
    data: [
      {
        id: "gpt-6.2-sol",
        displayName: "GPT-6.2-Sol",
        isDefault: true,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: [
          { reasoningEffort: "low", description: "Fast responses with lighter reasoning" },
          { reasoningEffort: "medium", description: "Balanced" },
          "xhigh",
          "max",
          "ultra",
        ],
      },
      {
        id: "gpt-6.2-astra",
        displayName: "GPT-6.2-Astra",
        isDefault: false,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        model: "gpt-5-mini",
        displayName: "GPT-5 Mini",
        supportedReasoningEfforts: ["minimal", "low"],
      },
    ],
  });

  assert.equal(models.length, 3);
  assert.equal(Boolean(models[0].isDefault), false);
  assert.equal(models[1].isDefault, true);
  assert.equal(models[1].defaultEffort, "xhigh");
  assert.deepEqual(models[0].efforts, [
    { value: "low", label: "低", description: "轻量思考，响应更快" },
    { value: "medium", label: "中", description: "兼顾速度与思考深度，适合日常任务" },
    { value: "xhigh", label: "极高", description: "超高深度思考，适合高难度工程任务" },
    { value: "max", label: "最高", description: "使用最高思考强度" },
    { value: "ultra", label: "极限", description: "使用极限思考强度" },
  ]);
  assert.equal(resolveHostPlatform("sandbox", "Cloud WS").kind, "cloud");
  assert.match(formatRelativeTime(Math.floor(Date.now() / 1000) - 10 * 86_400), /^\d+月\d+日$/);
  assert.equal(formatEffortLabel("xhigh"), "极高");
  assert.equal(formatEffortLabel("max"), "最高");
  assert.equal(formatEffortLabel("ultra"), "极限");

  const defaultEfforts = resolveEffortChoices(models, "");
  assert.equal(defaultEfforts.defaultEffort, "xhigh");
  assert.equal(defaultEfforts.efforts.length, 4);
  assert.equal(resolveEffortChoices(models, "gpt-5-mini").efforts[0].label, "极低");

  const harnesses: HarnessDescriptor[] = [
    { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: true, capabilities: ["readCodexModels", "startTurn"] },
    { id: "antigravity-cli", kind: "antigravity", name: "Antigravity CLI", mode: "readwrite", online: true, capabilities: ["startTurn"] },
    { id: "antigravity-desktop", kind: "antigravity", name: "Antigravity Desktop", mode: "readonly", online: true, capabilities: ["listThreads"] },
    { id: "claude", kind: "claude", name: "Claude Code", mode: "readwrite", online: true, capabilities: ["startTurn"] },
    { id: "dsh", kind: "dsh", name: "DSH", mode: "readonly", online: false, capabilities: ["listThreads"] },
    { id: "kimi", kind: "acp", name: "Kimi", mode: "readonly", online: false, capabilities: ["listThreads"] },
  ];

  assert.equal(supportsHarnessModels(harnesses[0]), true);
  assert.equal(supportsHarnessModels(harnesses[1]), false);
  assert.equal(supportsHarnessModels(harnesses[2]), false);

  assert.equal(describeHarnessModelBehavior(harnesses[1]), "沿用当前设备的 Antigravity 默认模型");
  assert.equal(describeHarnessModelBehavior(harnesses[2]), "沿用当前设备的 Antigravity 默认模型");
  assert.equal(describeHarnessModelBehavior(harnesses[3]), "沿用当前设备的 Claude Code 默认模型");
  assert.equal(describeHarnessModelBehavior(harnesses[4]), "沿用当前设备的协作工作台默认配置");

  assert.equal(formatHarnessExecutionName(harnesses[0]), "Codex");
  assert.equal(formatHarnessExecutionName(harnesses[1]), "Antigravity CLI");
  assert.equal(formatHarnessExecutionName(harnesses[2]), "Antigravity 桌面版");
  assert.equal(formatHarnessShortName(harnesses[1]), "Antigravity");
  assert.equal(formatHarnessDisplayName(harnesses[3]), "Claude Code");
  assert.equal(formatHarnessDisplayName(harnesses[4]), "协作工作台");
  assert.equal(formatHostDirectoryError(new Error("relay_request_failed")), "云端目录同步暂时失败，正在自动重试");
  assert.equal(formatHostDirectoryError(new Error("upstream_unavailable")), "云端连接服务暂时不可达，正在自动重试");
  assert.equal(formatHostDirectoryError(new Error("custom_err")), "读取设备目录失败");

  // Without threads argument, returns all registered groups with full names
  const rawOptions = harnessFilterOptions(harnesses);
  assert.deepEqual(rawOptions.map(option => option.id), ["codex", "antigravity", "claude", "dsh", "kimi"]);
  assert.equal(rawOptions.find(option => option.id === "antigravity")?.label, "Antigravity");
  assert.equal(rawOptions.find(option => option.id === "dsh")?.label, "协作工作台");
  assert.equal(rawOptions.find(option => option.id === "claude")?.label, "Claude Code");

  // With threads argument, computes threadCount/runningCount and hides offline zero-thread options (kimi) while keeping offline dsh if it has history
  const sampleThreads: ThreadSummary[] = [
    { id: "c1", name: "T1", preview: "", cwd: "/repo", workspace: "/repo", createdAt: 1, updatedAt: 10, archived: false, status: { type: "active" }, harnessId: "claude", harnessKind: "claude", harnessName: "Claude Code", readOnly: false },
    { id: "d1", name: "D1", preview: "", cwd: "/repo", workspace: "/repo", createdAt: 1, updatedAt: 9, archived: false, status: { type: "idle" }, harnessId: "dsh", harnessKind: "dsh", harnessName: "DSH", readOnly: true },
  ];
  const scopedOptions = harnessFilterOptions(harnesses, sampleThreads, "all");
  assert.deepEqual(scopedOptions.map(o => o.id), ["codex", "antigravity", "claude", "dsh"]);
  assert.equal(scopedOptions.find(o => o.id === "claude")?.threadCount, 1);
  assert.equal(scopedOptions.find(o => o.id === "claude")?.runningCount, 1);
  assert.equal(scopedOptions.find(o => o.id === "dsh")?.threadCount, 1);

  assert.equal(matchesHarnessFilter("antigravity-desktop", "antigravity"), true);
  assert.equal(matchesHarnessFilter("dsh", "antigravity"), false);
  assert.equal(syncNewHarnessWithFilter("antigravity-cli", harnesses, "codex"), "antigravity-cli");
  assert.equal(syncNewHarnessWithFilter("antigravity", harnesses, "codex"), "antigravity-cli");
  assert.equal(syncNewHarnessWithFilter("antigravity-desktop", harnesses, "codex"), "codex");

  // Decoupled contextual resolution when starting a new chat
  assert.equal(resolveContextualNewHarness("claude", harnesses, "codex"), "claude");
  assert.equal(resolveContextualNewHarness("all", harnesses, "codex"), "codex");
  assert.equal(resolveContextualNewHarness("dsh", harnesses, "codex"), "codex");
});

test("groupTurnItems collapses consecutive reasoning and tool items without reordering messages", () => {
  const items: ThreadItem[] = [
    { id: "u1", type: "userMessage", text: "Fix build" },
    { id: "r1", type: "reasoning", text: "Checking logs" },
    { id: "c1", type: "commandExecution", command: "npm test", status: "completed" },
    { id: "f1", type: "fileChange", changes: [{ path: "src/app.ts", diff: "+ok" }] },
    { id: "a1", type: "agentMessage", text: "Fixed the issue." },
  ];

  const segments = groupTurnItems(items);
  assert.equal(segments.length, 3);
  assert.equal(segments[0].kind, "user");
  assert.equal(segments[1].kind, "processGroup");
  if (segments[1].kind === "processGroup") {
    assert.deepEqual(segments[1].items.map(i => i.id), ["r1", "c1", "f1"]);
  }
  assert.equal(segments[2].kind, "assistant");
});

test("groupThreads unifies Antigravity conversations by project and labels temporary conversations with full name", () => {
  const threads: ThreadSummary[] = [
    { id: "desk-proj", name: "Desktop Project", preview: "", cwd: "/work/app", workspace: "/work/app", createdAt: 1, updatedAt: 10, archived: false, status: { type: "idle" }, harnessId: "antigravity-desktop", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: true },
    { id: "cli-proj", name: "CLI Task", preview: "", cwd: "/work/app", workspace: "/work/app", createdAt: 1, updatedAt: 90, archived: false, status: { type: "idle" }, harnessId: "antigravity-cli", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: false },
    { id: "desk-tmp", name: "Desk Temp", preview: "", cwd: "", workspace: "", createdAt: 1, updatedAt: 50, archived: false, status: { type: "idle" }, harnessId: "antigravity-desktop", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: true },
    { id: "cli-tmp", name: "CLI Temp", preview: "", cwd: "/tmp/probe", workspace: "/tmp/probe", createdAt: 1, updatedAt: 80, archived: false, status: { type: "idle" }, harnessId: "antigravity-cli", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: false },
  ];
  const groups = groupThreads(threads);
  assert.deepEqual(groups.map(g => g.key), ["workspace:/work/app", "scratch:antigravity"]);
  assert.deepEqual(groups[0].items.map(t => t.id), ["cli-proj", "desk-proj"]);
  assert.equal(groups[1].label, "临时对话 · Antigravity");
  assert.deepEqual(groups[1].items.map(t => t.id), ["cli-tmp", "desk-tmp"]);
});

test("canArchiveThread allows Codex and readonly DSH with setArchived capability", () => {
  const harnesses: HarnessDescriptor[] = [
    { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: true, capabilities: ["listThreads", "setArchived"] },
    { id: "dsh", kind: "dsh", name: "OPL DSH", mode: "readonly", online: true, capabilities: ["listThreads", "readThread", "setArchived"] },
    { id: "antigravity-desktop", kind: "antigravity", name: "Antigravity 桌面", mode: "readonly", online: true, capabilities: ["listThreads", "readThread"] },
  ];
  assert.equal(canArchiveThread({ harnessId: "codex", readOnly: false }, harnesses), true);
  assert.equal(canArchiveThread({ harnessId: "dsh", readOnly: true }, harnesses), true);
  assert.equal(canArchiveThread({ harnessId: "dsh", readOnly: true }, [
    { ...harnesses[1], online: false },
  ]), false);
  assert.equal(canArchiveThread({ harnessId: "antigravity-desktop", readOnly: true }, harnesses), false);
});

test("canArchiveThread keeps the Codex compatibility path and rejects unknown Harnesses without capability", () => {
  const harnesses: HarnessDescriptor[] = [
    { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: true, capabilities: [] },
    { id: "custom", kind: "dsh", name: "Custom", mode: "readwrite", online: true, capabilities: ["listThreads"] },
  ];
  assert.equal(canArchiveThread({ harnessId: "codex", readOnly: false }, harnesses), true);
  assert.equal(canArchiveThread({ harnessId: "codex", readOnly: false }, []), true);
  assert.equal(canArchiveThread({ harnessId: "custom", readOnly: false }, harnesses), false);
  assert.equal(canArchiveThread({ harnessId: "unknown", readOnly: false }, []), false);
});

test("cumulative relay byte helpers persist and sanitize stored values", () => {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value); },
  };
  assert.equal(readCumulativeRelayBytes(storage), 0);
  assert.equal(writeCumulativeRelayBytes(4096.8, storage), 4096);
  assert.equal(readCumulativeRelayBytes(storage), 4096);
  assert.equal(writeCumulativeRelayBytes(-10, storage), 0);
  assert.equal(readCumulativeRelayBytes(storage), 0);
  assert.equal(readCumulativeRelayBytes({ getItem: () => { throw new Error("storage unavailable"); } }), 0);
  assert.equal(writeCumulativeRelayBytes(128, { setItem: () => { throw new Error("storage unavailable"); } }), 128);
});

test("sanitizeDisplayText strips nested AGY skill reminders and DSH boilerplate", () => {
  const sample = "<USER_REQUEST>\nBrowser time zone for this request: Asia/Shanghai.\n<system-reminder>\nIf the user names a skill:\n<available_skills>\n- demo\n</available_skills>\n</system-reminder>\n当前用户请求：\n理解这个目录的现状、进度\n</USER_REQUEST>";
  assert.equal(sanitizeDisplayText(sample), "理解这个目录的现状、进度");
  assert.equal(sanitizeDisplayText("user: [model changed: gemini]\n修复导出脚本"), "修复导出脚本");

  const smokeGroups = groupThreads([
    { id: "s1", name: "Smoke", preview: "", cwd: "/tmp/antigravity-chain-smoke-1", workspace: "/tmp/antigravity-chain-smoke-1", createdAt: 1, updatedAt: 10, archived: false, status: { type: "idle" }, harnessId: "antigravity-cli", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: false },
    { id: "s2", name: "Recovery", preview: "", cwd: "/Users/me/antigravity-installed-recovery-9", workspace: "/Users/me/antigravity-installed-recovery-9", createdAt: 1, updatedAt: 20, archived: false, status: { type: "idle" }, harnessId: "antigravity-cli", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: false },
    { id: "s3", name: "RouteCheck", preview: "", cwd: "/Users/me/agy-route-check-2", workspace: "/Users/me/agy-route-check-2", createdAt: 1, updatedAt: 30, archived: false, status: { type: "idle" }, harnessId: "antigravity-cli", harnessKind: "antigravity", harnessName: "Antigravity", readOnly: false },
  ]);
  assert.deepEqual(smokeGroups.map(g => g.key), ["scratch:antigravity"]);
  assert.equal(smokeGroups[0].items.length, 3);
});

test("threadSourceBadge, canRenameThread and disambiguateHostLabel use full Agent names in mixed view and hide redundant badges in filtered view", () => {
  assert.equal(threadSourceBadge({ harnessId: "antigravity-desktop" }, "antigravity"), "桌面");
  assert.equal(threadSourceBadge({ harnessId: "antigravity-cli" }, "antigravity"), "CLI");
  assert.equal(threadSourceBadge({ harnessId: "antigravity-desktop" }, "all"), "Antigravity");
  assert.equal(threadSourceBadge({ harnessId: "antigravity-cli" }, "all"), "Antigravity CLI");
  assert.equal(threadSourceBadge({ harnessId: "codex" }, "all"), "Codex");
  assert.equal(threadSourceBadge({ harnessId: "claude" }, "all"), "Claude Code");
  assert.equal(threadSourceBadge({ harnessId: "dsh" }, "all"), "协作工作台");
  assert.equal(threadSourceBadge({ harnessId: "claude" }, "claude"), "");
  assert.equal(threadSourceBadge({ harnessId: "codex" }, "codex"), "");

  const harnesses: HarnessDescriptor[] = [
    { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: true, capabilities: ["renameThread", "setArchived"] },
    { id: "antigravity-desktop", kind: "antigravity", name: "Antigravity Desktop", mode: "readonly", online: true, capabilities: ["listThreads", "setArchived"] },
  ];
  assert.equal(canRenameThread({ harnessId: "codex", readOnly: false }, harnesses), true);
  assert.equal(canRenameThread({ harnessId: "antigravity-desktop", readOnly: true }, harnesses), false);

  const dupHosts: AccountHostSummary[] = [
    { deviceId: "dev-112233", name: "Mac-Mini", identityKey: "k1", online: true, lastSeenAt: 10 },
    { deviceId: "dev-aabbcc", name: "Mac-Mini", identityKey: "k2", online: true, lastSeenAt: 20 },
    { deviceId: "dev-studio", name: "Mac-Studio", identityKey: "k3", online: true, lastSeenAt: 30 },
  ];
  assert.equal(disambiguateHostLabel(dupHosts[0], dupHosts), "Mac-Mini (dev-11)");
  assert.equal(disambiguateHostLabel(dupHosts[1], dupHosts), "Mac-Mini (dev-aa)");
  assert.equal(disambiguateHostLabel(dupHosts[2], dupHosts), "Mac-Studio");
});

test("formatByteSize, describePendingRequest, classifyDiffLines, draftStorageKey and buildCockpitSummary cover P0-P2 helpers", () => {
  assert.equal(formatByteSize(-5), "0 B");
  assert.equal(formatByteSize(512), "512 B");
  assert.equal(formatByteSize(2560), "2.5 KB");
  assert.equal(formatByteSize(15 * 1024), "15 KB");
  assert.equal(formatByteSize(2 * 1024 * 1024), "2.0 MB");

  assert.deepEqual(
    describePendingRequest({
      id: 1,
      method: "item/commandExecution/requestApproval",
      harnessId: "codex",
      params: { command: "npm test\necho done" },
    }),
    { kindLabel: "执行命令", title: "确认执行命令", summary: "npm test" },
  );
  assert.deepEqual(
    describePendingRequest({
      id: 2,
      method: "item/fileChange/requestApproval",
      harnessId: "codex",
      params: {},
    }),
    { kindLabel: "修改文件", title: "确认修改文件", summary: "等待确认文件代码改动" },
  );
  assert.deepEqual(
    describePendingRequest({
      id: 3,
      method: "item/tool/requestUserInput",
      harnessId: "codex",
      params: { questions: [{ question: "选择构建模式？" }] },
    }),
    { kindLabel: "补充回答", title: "需要你的确认与回复", summary: "选择构建模式？" },
  );

  assert.deepEqual(
    classifyDiffLines("+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n").map(l => l.kind),
    ["meta", "hunk", "del", "add", "context"],
  );

  assert.equal(draftStorageKey("host-1", null), "host-1::__new__");
  assert.equal(draftStorageKey("host-1", "t-9"), "host-1::t-9");

  const mkThread = (id: string, name: string, updatedAt: number, active = false): ThreadSummary => ({
    id,
    name,
    preview: "",
    cwd: "/work/opl",
    workspace: "/work/opl",
    createdAt: 1,
    updatedAt,
    archived: false,
    status: { type: active ? "active" : "idle" },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
  });

  const summary = buildCockpitSummary({
    activeHostId: "h1",
    hosts: [
      { deviceId: "h2", label: "Linux" },
      { deviceId: "h1", label: "Mac Mini" },
    ],
    threadsByHost: {
      h1: [mkThread("t1", "修复审批", 50, true), mkThread("t2", "最近任务", 40, false)],
      h2: [mkThread("t9", "远端编译", 90, true)],
    },
    requestsByHost: {
      h2: [{ id: "r2", method: "item/commandExecution/requestApproval", harnessId: "codex", params: { threadId: "t9", command: "cargo test" } }],
      h1: [{ id: "r1", method: "item/fileChange/requestApproval", harnessId: "codex", params: { threadId: "t1", reason: "写入配置" } }],
    },
  });

  assert.deepEqual(summary.pendingRequests.map(item => `${item.hostId}:${item.threadTitle}`), ["h1:修复审批", "h2:远端编译"]);
  assert.deepEqual(summary.runningThreads.map(item => item.thread.id), ["t1", "t9"]);
  assert.deepEqual(summary.recentThreads.map(item => item.thread.id), ["t2"]);
});

test("reconcileThreadOrderState prevents UI jitter across 14 concurrent active threads while preserving unread completion and explicit user bumps", () => {
  const mkConcurrent = (
    id: string,
    project: string,
    updatedAt: number,
    status: "active" | "idle" | "failed" = "active",
  ): ThreadSummary => ({
    id,
    name: `Task ${id}`,
    preview: "",
    cwd: `/work/${project}`,
    workspace: `/work/${project}`,
    createdAt: 1,
    updatedAt,
    archived: false,
    status: { type: status },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
  });

  // Initial snapshot with 14 concurrent running threads across 3 projects
  const initialThreads: ThreadSummary[] = Array.from({ length: 14 }, (_, idx) => {
    const proj = idx < 5 ? "alpha" : idx < 10 ? "beta" : "gamma";
    return mkConcurrent(`t-${idx + 1}`, proj, 1000 - idx * 10, "active");
  });

  let orderState = reconcileThreadOrderState(createThreadOrderState(), initialThreads);
  const initialGroups = groupThreads(initialThreads, { orderState });
  assert.deepEqual(initialGroups.map(g => g.key), ["workspace:/work/alpha", "workspace:/work/beta", "workspace:/work/gamma"]);
  const initialAlphaOrder = initialGroups[0].items.map(t => t.id);
  const initialCockpit = buildCockpitSummary({
    activeHostId: "h1",
    hosts: [{ deviceId: "h1", label: "Mac" }],
    threadsByHost: { h1: initialThreads },
    requestsByHost: {},
    orderByHost: { h1: orderState },
  });
  // Retains all 14 running threads without dropping 8 of them
  assert.equal(initialCockpit.runningThreads.length, 14);
  const initialCockpitOrder = initialCockpit.runningThreads.map(item => item.thread.id);

  // Simulate chaotic background ticks: gamma's tail thread updates to timestamp 9999, alpha's last thread updates to 8888
  const tickThreads = initialThreads.map((t, idx) => ({
    ...t,
    updatedAt: idx === 13 ? 9999 : idx === 4 ? 8888 : t.updatedAt + (idx % 3) * 500,
  }));
  orderState = reconcileThreadOrderState(orderState, tickThreads, { selectedThreadId: "t-1" });
  const tickGroups = groupThreads(tickThreads, { orderState });

  // Zero outer group jumping and zero inner row jumping!
  assert.deepEqual(tickGroups.map(g => g.key), ["workspace:/work/alpha", "workspace:/work/beta", "workspace:/work/gamma"]);
  assert.deepEqual(tickGroups[0].items.map(t => t.id), initialAlphaOrder);

  const tickCockpit = buildCockpitSummary({
    activeHostId: "h1",
    hosts: [{ deviceId: "h1", label: "Mac" }],
    threadsByHost: { h1: tickThreads },
    requestsByHost: {},
    orderByHost: { h1: orderState },
  });
  assert.deepEqual(tickCockpit.runningThreads.map(item => item.thread.id), initialCockpitOrder);

  // Background completion on t-5 (unviewed) vs t-1 (currently viewed)
  const completedThreads = tickThreads.map(t => (
    t.id === "t-5" || t.id === "t-1"
      ? { ...t, status: { type: "idle" }, updatedAt: 12000 }
      : t
  ));
  orderState = reconcileThreadOrderState(orderState, completedThreads, { selectedThreadId: "t-1" });
  assert.equal(isThreadUnreadCompleted(orderState, completedThreads.find(t => t.id === "t-5")!), true);
  assert.equal(isThreadUnreadCompleted(orderState, completedThreads.find(t => t.id === "t-1")!), false);
  // Still zero jumping on completion
  assert.deepEqual(groupThreads(completedThreads, { orderState })[0].items.map(t => t.id), initialAlphaOrder);

  // Clicking t-5 clears unreadCompleted
  orderState = markThreadOrderRead(orderState, "t-5");
  assert.equal(isThreadUnreadCompleted(orderState, completedThreads.find(t => t.id === "t-5")!), false);

  // Explicit user prompt sent on t-14 (in gamma) promotes t-14 to top of gamma AND promotes gamma to top project!
  const bumpedKey = threadOrderKey(completedThreads.find(t => t.id === "t-14")!);
  orderState = reconcileThreadOrderState(orderState, completedThreads, {
    selectedThreadId: "t-14",
    bumpedThreadKeys: [bumpedKey],
    nowSec: 20000,
  });
  const afterUserSendGroups = groupThreads(completedThreads, { orderState });
  assert.equal(afterUserSendGroups[0].key, "workspace:/work/gamma");
  assert.equal(afterUserSendGroups[0].items[0].id, "t-14");

  // Hover layout freeze keeps rows under pointer stationary even if a new thread arrives
  const frozen = captureGroupLayoutSnapshot(afterUserSendGroups);
  const withNewThread = [mkConcurrent("t-new", "beta", 30000, "active"), ...completedThreads];
  const nextOrder = reconcileThreadOrderState(orderState, withNewThread, { nowSec: 30000 });
  const unhoveredGroups = groupThreads(withNewThread, { orderState: nextOrder });
  assert.equal(unhoveredGroups[0].key, "workspace:/work/beta");
  const hoveredGroups = stabilizeGroupsWhileHovered(unhoveredGroups, frozen);
  assert.equal(hoveredGroups[0].key, "workspace:/work/gamma");
  assert.equal(hoveredGroups.find(g => g.key === "workspace:/work/beta")?.items.at(-1)?.id, "t-new");
});

test("dedupeThreads and groupThreads collapse duplicated segmented Codex rollouts while keeping distinct harnesses", () => {
  const mkMailSegment = (updatedAt: number, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({
    id: "019fa63d-aa6b-7cb0-8e40-5db43db6dc03",
    name: "邮件工作台（长线任务）",
    preview: `segment-${updatedAt}`,
    cwd: "/Users/gaofeng/workspace/opl-relay",
    workspace: "/Users/gaofeng/workspace/opl-relay",
    createdAt: updatedAt - 100,
    updatedAt,
    archived: false,
    status: { type: "notLoaded" },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
    ...overrides,
  });

  const deduped = dedupeThreads([
    mkMailSegment(100, { preview: "older-preview" }),
    mkMailSegment(600, { name: "", preview: "" }),
    mkMailSegment(300, { preview: "mid-preview" }),
    mkMailSegment(200, { harnessId: "antigravity-cli", harnessKind: "antigravity", harnessName: "Antigravity" }),
  ]);

  assert.equal(deduped.length, 2);
  const codexWinner = deduped.find(item => item.harnessId === "codex")!;
  assert.equal(codexWinner.updatedAt, 600);
  assert.equal(codexWinner.name, "邮件工作台（长线任务）");
  assert.equal(codexWinner.preview, "mid-preview");

  const sixSegments = [100, 200, 300, 400, 500, 600].map(ts => mkMailSegment(ts));
  const groups = groupThreads(sixSegments);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "opl-relay");
  assert.equal(groups[0].items.length, 1);
  assert.equal(groups[0].items[0].updatedAt, 600);
});

test("threadsEquivalent and requestsEquivalent short-circuit identical polling payloads and detect real changes", () => {
  const mkThread = (id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({
    id,
    name: `Thread ${id}`,
    preview: `Preview ${id}`,
    cwd: "/work/opl",
    workspace: "/work/opl",
    createdAt: 10,
    updatedAt: 20,
    archived: false,
    status: { type: "idle" },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
    ...overrides,
  });

  const baseA = [mkThread("t1"), mkThread("t2")];
  const baseB = [mkThread("t1"), mkThread("t2")];
  assert.equal(threadsEquivalent(baseA, baseA), true);
  assert.equal(threadsEquivalent(baseA, baseB), true);
  assert.equal(threadsEquivalent(baseA, [mkThread("t1")]), false);
  assert.equal(threadsEquivalent(baseA, [mkThread("t2"), mkThread("t1")]), false);
  assert.equal(threadsEquivalent(baseA, [mkThread("t1", { name: "Renamed" }), mkThread("t2")]), false);
  assert.equal(threadsEquivalent(baseA, [mkThread("t1", { updatedAt: 21 }), mkThread("t2")]), false);
  assert.equal(threadsEquivalent(baseA, [mkThread("t1", { archived: true }), mkThread("t2")]), false);
  assert.equal(threadsEquivalent(baseA, [mkThread("t1", { status: { type: "active" } }), mkThread("t2")]), false);
  assert.equal(threadsEquivalent(baseA, [mkThread("t1", { workspace: "/work/other" }), mkThread("t2")]), false);

  const reqA: PendingServerRequest[] = [
    { id: "r1", method: "item/commandExecution/requestApproval", harnessId: "codex", params: { threadId: "t1", command: "ls" } },
  ];
  const reqB: PendingServerRequest[] = [
    { id: "r1", method: "item/commandExecution/requestApproval", harnessId: "codex", params: { threadId: "t1", command: "ls" } },
  ];
  assert.equal(requestsEquivalent(reqA, reqA), true);
  assert.equal(requestsEquivalent(reqA, reqB), true);
  assert.equal(requestsEquivalent(reqA, []), false);
  assert.equal(requestsEquivalent(reqA, [{ ...reqA[0], id: "r2" }]), false);
  assert.equal(requestsEquivalent(reqA, [{ ...reqA[0], method: "item/fileChange/requestApproval" }]), false);
  assert.equal(requestsEquivalent(reqA, [{ ...reqA[0], params: { threadId: "t1", command: "pwd" } }]), false);
});

test("isWriterLockConflictError and canForkLockedThread detect Codex writer-lock conflicts and fork capability", async () => {
  const { isWriterLockConflictError, canForkLockedThread } = await import("../src/ui-helpers.ts");
  assert.equal(isWriterLockConflictError(Object.assign(new Error("locked"), { code: "link_thread_locked" })), true);
  assert.equal(isWriterLockConflictError(new Error("thread 123 already has an active writer")), true);
  assert.equal(isWriterLockConflictError(new Error("network timeout")), false);
  assert.equal(canForkLockedThread({ harnessId: "codex", readOnly: false }, ["forkThread"]), true);
  assert.equal(canForkLockedThread({ harnessId: "codex", readOnly: false }, []), false);
  assert.equal(canForkLockedThread({ harnessId: "claude", readOnly: false }, ["forkThread"]), false);
  assert.equal(canForkLockedThread({ harnessId: "codex", readOnly: true }, ["forkThread"]), false);
});

test("setCachedSnapshot and getCachedSnapshot enforce LRU cap while keeping pinned thread", async () => {
  const { getCachedSnapshot, setCachedSnapshot } = await import("../src/ui-helpers.ts");
  const snapshots = new Map<string, import("../src/protocol/index.ts").ThreadSnapshot>();
  const mkSnap = (id: string): import("../src/protocol/index.ts").ThreadSnapshot => ({
    id,
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
    name: id,
    preview: id,
    cwd: "/work",
    updatedAt: 1,
    archived: false,
    turns: [],
    hasOlderTurns: false,
  });

  setCachedSnapshot(snapshots, "pinned", mkSnap("pinned"), 3, "pinned");
  setCachedSnapshot(snapshots, "t2", mkSnap("t2"), 3, "pinned");
  setCachedSnapshot(snapshots, "t3", mkSnap("t3"), 3, "pinned");
  assert.ok(getCachedSnapshot(snapshots, "t2"));
  setCachedSnapshot(snapshots, "t4", mkSnap("t4"), 3, "pinned");
  assert.equal(snapshots.has("pinned"), true);
  assert.equal(snapshots.has("t2"), true);
  assert.equal(snapshots.has("t3"), false);
  assert.equal(snapshots.has("t4"), true);
});

test("resolveHostPlatform and formatLinkError map platform descriptors and user-facing errors consistently", async () => {
  const { resolveHostPlatform, formatLinkError } = await import("../src/ui-helpers.ts");
  assert.deepEqual(resolveHostPlatform("darwin", "Studio Mac"), {
    kind: "darwin",
    label: "Mac",
    supportsDesktopBridge: true,
  });
  assert.deepEqual(resolveHostPlatform("android", "MatePad Pro"), {
    kind: "android",
    label: "Android 平板",
    supportsDesktopBridge: false,
  });
  assert.deepEqual(resolveHostPlatform("cloud", "Runner"), {
    kind: "cloud",
    label: "云端工作空间",
    supportsDesktopBridge: false,
  });
  assert.deepEqual(resolveHostPlatform(undefined, "Unknown box"), {
    kind: "device",
    label: "设备",
    supportsDesktopBridge: false,
  });

  assert.equal(
    formatLinkError({ code: "host_offline", message: "Host is offline" }),
    "目标设备当前离线，上线后将自动恢复连接",
  );
  assert.equal(
    formatLinkError(new Error("relay_data_enabled required")),
    "当前 OPL Cloud 账号未开通云端安全中转服务，请改用直连或在 OPL Cloud 开通服务",
  );
  assert.equal(formatLinkError(new Error("raw internal trace"), "后备文案"), "后备文案");
  assert.equal(formatLinkError(new Error("工作区暂时只读，无法保存"), "后备文案"), "工作区暂时只读，无法保存");
});

test("sanitizeDisplayText hides phone capability raw JSON behind human-readable titles and supports antigravity-cli model discovery", async () => {
  const { normalizeModels, sanitizeDisplayText, supportsHarnessModels } = await import("../src/ui-helpers.ts");
  assert.equal(
    sanitizeDisplayText('[手机能力：日历]\n{"module":"calendar","value":{"windowDays":7,"events":[]}}\n\n帮我安排明天上午的工作'),
    "帮我安排明天上午的工作",
  );
  assert.equal(
    sanitizeDisplayText('[手机能力：健康摘要]\n{"module":"health","value":{"windowHours":24,"steps":3200,"walkingMeters":2100,"heartRate":null}}'),
    "健康摘要 · 近 24 小时：步数 3,200 步 · 步行/跑步 2.1 公里",
  );
  assert.equal(
    supportsHarnessModels({
      id: "antigravity-cli",
      kind: "antigravity",
      name: "Antigravity",
      mode: "readwrite",
      online: true,
      capabilities: ["readCodexModels"],
    }),
    true,
  );
  const agyModels = normalizeModels({
    defaultModel: "gemini-4-neon",
    defaultReasoningEffort: "high",
    data: [
      {
        id: "gemini-4-neon",
        model: "gemini-4-neon",
        displayName: "Gemini 4 Neon",
        isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }],
      },
      {
        id: "gemini-pro-orchestrator-neon",
        model: "gemini-pro-orchestrator-neon",
        displayName: "Orchestrator (Neon)",
        supportedReasoningEfforts: [],
      },
    ],
  });
  assert.equal(agyModels.length, 2);
  assert.equal(agyModels[0].isDefault, true);
  assert.equal(agyModels[0].defaultEffort, "high");
  assert.deepEqual(agyModels[0].efforts.map(e => e.value), ["low", "high", "xhigh"]);
  assert.deepEqual(agyModels[1].efforts, []);

  assert.equal(formatSiteLabel("home"), "家庭");
  assert.equal(formatSiteLabel("lab"), "实验室");
  assert.equal(formatSiteLabel("portable"), "便携");
  const deskA = [{ deviceId: "772590003", protocol: "crossdesk", alias: "4090", wolConfigured: true, online: false, site: "home" }];
  const deskB = [{ deviceId: "772590003", protocol: "crossdesk", alias: "4090", wolConfigured: true, online: true, site: "home" }];
  assert.equal(deskHostsEquivalent(deskA, deskB), false);
  assert.equal(
    hostsEquivalent(
      [{ deviceId: "h1", name: "Mini", identityKey: "k1", online: true, lastSeenAt: 1, desk: deskA[0] }],
      [{ deviceId: "h1", name: "Mini", identityKey: "k1", online: true, lastSeenAt: 1, desk: deskB[0] }],
    ),
    false,
  );
});
