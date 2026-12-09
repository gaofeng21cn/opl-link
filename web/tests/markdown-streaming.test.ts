import assert from "node:assert/strict";
import test from "node:test";
import remend from "remend";
import { applyStreamingDraftToSnapshot, prepareStreamingMarkdown, stripIncompleteTrailingTable } from "../src/ui-helpers.ts";
import type { ThreadSnapshot } from "../src/protocol/types.ts";

test("stripIncompleteTrailingTable holds back pipe header until delimiter row arrives", () => {
  assert.equal(stripIncompleteTrailingTable("Hello\n\n| Name | Value |"), "Hello");
  assert.equal(stripIncompleteTrailingTable("Hello\n\n| Name | Value |\n| ---"), "Hello");
  const complete = "Hello\n\n| Name | Value |\n| --- | --- |\n| A | 1 |";
  assert.equal(stripIncompleteTrailingTable(complete), complete);
  const inFence = "```md\n| Name | Value |\n";
  assert.equal(stripIncompleteTrailingTable(inFence), inFence);
});

test("prepareStreamingMarkdown separates completed prefix blocks and heals trailing markdown via remend", () => {
  const input = "# Heading\n\nFirst paragraph.\n\n**streaming bold and `code";
  const prepared = prepareStreamingMarkdown(input, remend);
  assert.equal(prepared.stable, "# Heading\n\nFirst paragraph.");
  assert.equal(prepared.active, "**streaming bold and `code`**");
});

test("applyStreamingDraftToSnapshot upserts draft assistant text and reasoning immutably", () => {
  const base: ThreadSnapshot = {
    id: "t-1",
    name: "Demo",
    preview: "",
    cwd: "/repo",
    workspace: "/repo",
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    status: { type: "active" },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
    revision: "rev-1",
    turns: [{ id: "turn-1", status: "inProgress", items: [{ id: "u-1", type: "userMessage", text: "hi" }] }],
  };
  const next = applyStreamingDraftToSnapshot(base, {
    turnId: "turn-1",
    itemId: "a-1",
    text: "partial reply",
    reasoning: "thinking step",
  });
  assert.equal(base.turns[0].items.length, 1);
  assert.equal(next.turns[0].items.length, 3);
  assert.equal(next.turns[0].items[1].type, "reasoning");
  assert.equal(next.turns[0].items[1].status, "inProgress");
  assert.equal(next.turns[0].items[1].text, "thinking step");
  assert.equal(next.turns[0].items[2].id, "a-1");
  assert.equal(next.turns[0].items[2].text, "partial reply");
  assert.equal(applyStreamingDraftToSnapshot(next, { turnId: "turn-1", clear: true }), next);
});
