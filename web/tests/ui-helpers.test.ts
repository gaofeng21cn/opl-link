import assert from "node:assert/strict";
import test from "node:test";
import {
  groupThreads, hasReadableApprovalScope, hostsEquivalent, normalizeDisplayHosts, parseMarkdownBlocks,
  pickPreferredHost, prependOlderTurns, sanitizeDisplayText, sanitizeExternalUrl, threadDisplayInfo, tokenizeInline,
} from "../src/ui-helpers.ts";
import type { AccountHostSummary, PendingServerRequest, ThreadSnapshot, ThreadSummary } from "../src/protocol/types.ts";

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
  assert.equal(groups.length, 3);
  assert.equal(groups[0].label, "proj");
  assert.equal(groups[0].path, "/Users/me/archive/proj");
  assert.equal(groups[0].subtitle, "/Users/me/archive/proj");
  assert.equal(groups[1].label, "proj");
  assert.equal(groups[1].subtitle, "/Users/me/work/proj");
  assert.equal(groups[2].key, "__scratch__");
  assert.equal(groups[2].isProjectless, true);
  assert.equal(groups[2].items.length, 2);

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
