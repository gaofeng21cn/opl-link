import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { AntigravityCliAdapter } from "../dist/adapters/antigravity-cli.js";
import { AntigravityDesktopAdapter } from "../dist/adapters/antigravity-desktop.js";
import { mockBinary, ndjson, temporary } from "./helpers.ts";

async function transcript(home: string, id: string, rows: unknown[]) {
  const directory = join(home, "brain", id, ".system_generated", "logs");
  await mkdir(directory, { recursive: true });
  const path = join(directory, "transcript.jsonl");
  await writeFile(path, ndjson(rows));
  return path;
}

test("Antigravity Desktop reads canonical turns and emits append/completion without editing the transcript", { timeout: 6000 }, async t => {
  const home = await temporary(t);
  const path = await transcript(home, "desk", [
    { step_index: 0, type: "SYSTEM_MESSAGE", content: "omitted" },
    { step_index: 1, type: "USER_INPUT", content: "User title\nDetails", cwd: home, created_at: "2026-11-28T12:00:00Z", status: "DONE" },
    { step_index: 2, type: "PLANNER_RESPONSE", content: "partial", thinking: "first thought", status: "RUNNING",
      tool_calls: [{ name: "shell", arguments: { command: "echo hello" } }] }
  ]);
  const adapter = new AntigravityDesktopAdapter({ home });
  t.after(() => adapter.stop());
  await adapter.start();
  const value = await adapter.readThread("desk");
  assert.equal(value.readOnly, true);
  assert.equal(value.name, "User title");
  assert.equal(value.cwd, home);
  assert.equal(value.status.type, "active");
  assert.deepEqual(value.turns[0].items.map(item => item.type), ["userMessage", "reasoning", "agentMessage", "commandExecution"]);
  assert.equal((await adapter.listThreads({ searchTerm: "user title" })).data[0].id, "desk");
  assert.equal(adapter.startTurn, undefined);
  await assert.rejects(adapter.readThread("../outside"), { code: "link_thread_not_found" });
  const collected: string[] = [];
  const completed = new Promise<void>(resolve => adapter.on("event", event => {
    collected.push(event.method);
    if (event.method === "turn/completed") resolve();
  }));
  await appendFile(path, ndjson([{ step_index: 3, type: "PLANNER_RESPONSE", content: "Finished", status: "DONE" }]));
  await completed;
  assert.ok(collected.includes("item/agentMessage/delta"));
  assert.equal((await adapter.readThread("desk")).turns[0].status, "completed");
});

const acp = [
  'const { createInterface } = require("node:readline");',
  'if (process.argv.slice(2).join(" ") !== "acp --stdio --disable-telemetry") process.exit(1);',
  'const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");',
  'const update = (sessionId, value) => send({ method: "session/update", params: { sessionId, update: value } });',
  'const text = (sessionId, sessionUpdate, text) => update(sessionId, { sessionUpdate, content: { type: "text", text } });',
  'let prompt, authenticated = false;',
  'createInterface({ input: process.stdin }).on("line", line => {',
  ' const { id, method, params } = JSON.parse(line);',
  ' let result = {};',
  ' if (method === "initialize") result = { protocolVersion: 1, authMethods: [{ id: "oauth-personal", nonInteractive: true }], agentCapabilities: { loadSession: true } };',
  ' else if (method === "authenticate") authenticated = params.methodId === "oauth-personal";',
  ' else if (!authenticated) process.exit(3);',
  ' else if (method === "session/list") result = { sessions: [{ sessionId: "history", cwd: process.cwd(), title: "ACP title", updatedAt: "2026-11-28T12:00:00Z" }] };',
  ' else if (method === "session/load") { text(params.sessionId, "user_message_chunk", "old question"); text(params.sessionId, "agent_message_chunk", "old answer"); }',
  ' else if (method === "session/new") result = { sessionId: "new-acp" };',
  ' else if (method === "session/prompt") {',
  '  const sid = params.sessionId; prompt = id;',
  '  text(sid, "agent_thought_chunk", "planning");',
  '  update(sid, { sessionUpdate: "tool_call", toolCallId: "tool", kind: "execute", rawInput: { command: "echo test" }, status: "in_progress" });',
  '  update(sid, { sessionUpdate: "tool_call_update", toolCallId: "tool", status: "completed", rawOutput: "test" });',
  '  text(sid, "agent_message_chunk", "live "); text(sid, "agent_message_chunk", "answer");',
  '  if (!params.prompt[0].text.includes("cancel")) send({ id, result: { stopReason: "end_turn" } });',
  '  return;',
  ' } else if (method === "session/cancel") { send({ id: prompt, result: { stopReason: "cancelled" } }); return; }',
  ' if (id !== undefined) send({ id, result });',
  '});'
].join("\n");

test("Antigravity CLI merges local history with ACP, maps streaming updates and supports handoff and cancel", { timeout: 6000 }, async t => {
  const home = await temporary(t);
  const binary = await mockBinary(home, "agy", acp);
  await transcript(home, "local-only", [{ type: "USER_INPUT", content: "Local title", cwd: home }]);
  const adapter = new AntigravityCliAdapter({ home, cwd: home, env: { ...process.env, OPL_AGY_BIN: binary } });
  t.after(() => adapter.stop());
  await adapter.start();
  assert.equal((await adapter.listThreads()).data[0].id, "local-only");
  assert.equal((await adapter.readThread("history")).turns[0].items[1].text, "old answer");
  assert.deepEqual(new Set((await adapter.listThreads()).data.map(thread => thread.id)), new Set(["history", "local-only"]));
  const observed: string[] = [];
  adapter.on("event", event => observed.push(event.method));
  const ended = new Promise(resolve => {
    adapter.on("event", event => { if (event.method === "turn/completed") resolve(event); });
  });
  const receipt = await adapter.handoffFromReadOnly({ threadId: "desk", title: "Design", workspace: home, summary: "Prior discussion" });
  assert.equal(receipt.threadId, "new-acp");
  await ended;
  const canonical = await adapter.readThread("new-acp");
  assert.match(String(canonical.turns[0].items[0].text), /Prior discussion/);
  assert.equal(canonical.turns[0].items.at(-1).text, "live answer");
  assert.ok(observed.includes("item/reasoning/textDelta"));
  assert.ok(observed.includes("item/agentMessage/delta"));
  const interrupted = new Promise(resolve => adapter.on("event", event => {
    if (event.method === "turn/completed" && event.params.turn.status === "interrupted") resolve(event);
  }));
  const live = await adapter.startTurn({ threadId: "new-acp", prompt: "cancel this" });
  await adapter.interruptTurn(live.threadId, live.turnId);
  await interrupted;
  assert.equal((await adapter.readThread("new-acp")).turns.at(-1).status, "interrupted");
});

