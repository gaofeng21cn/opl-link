import assert from "node:assert/strict";
import test from "node:test";
import {
  groupThreads, hasReadableApprovalScope, parseMarkdownBlocks, prependOlderTurns, sanitizeExternalUrl, tokenizeInline,
} from "../src/ui-helpers.ts";
import type { PendingServerRequest, ThreadSnapshot, ThreadSummary } from "../src/protocol/types.ts";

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

test("groupThreads and prependOlderTurns deduplicate turns and keep temporary workspaces grouped", () => {
  const threads: ThreadSummary[] = [
    { id: "1", name: "A", preview: "", cwd: "/Users/me/proj", workspace: "/Users/me/proj", createdAt: 1, updatedAt: 10, archived: false, status: { type: "idle" }, harnessId: "codex", harnessKind: "codex", harnessName: "Codex", readOnly: false },
    { id: "2", name: "B", preview: "", cwd: "/tmp/scratch", workspace: "/tmp/scratch", createdAt: 1, updatedAt: 20, archived: false, status: { type: "idle" }, harnessId: "dsh", harnessKind: "dsh", harnessName: "OPL DSH", readOnly: false },
  ];
  const groups = groupThreads(threads);
  assert.equal(groups[0].key, "__scratch__");
  assert.equal(groups[1].label, "proj");

  const current: ThreadSnapshot = { ...threads[0], revision: "r2", hasOlderTurns: true, oldestTurnId: "t2", turns: [{ id: "t2", status: "completed", items: [] }] };
  const older: ThreadSnapshot = { ...threads[0], revision: "r1", hasOlderTurns: false, oldestTurnId: "t1", turns: [{ id: "t1", status: "completed", items: [] }, { id: "t2", status: "completed", items: [] }] };
  const merged = prependOlderTurns(current, older);
  assert.deepEqual(merged.turns.map(t => t.id), ["t1", "t2"]);
  assert.equal(merged.hasOlderTurns, false);
});
