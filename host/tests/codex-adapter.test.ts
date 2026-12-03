import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { applyConfiguredModelDefaults, CodexAdapter } from "../dist/adapters/codex.js";
import { mockBinary, temporary } from "./helpers.ts";

const server = [
  'const { createInterface } = require("node:readline");',
  'if (process.argv.includes("proxy") && process.env.FAIL_PROXY) process.exit(2);',
  'if (process.argv[2] !== "app-server" || !["proxy","--stdio"].includes(process.argv[3])) process.exit(4);',
  'const send = value => process.stdout.write(JSON.stringify(value) + "\\n");',
  'const thread = { id: "codex-thread", name: "fixture", cwd: process.cwd(), updatedAt: 42, turns: [] };',
  'createInterface({ input: process.stdin }).on("line", line => {',
  ' const p = JSON.parse(line);',
  ' if (p.method === "initialized") return;',
  ' if (p.result && p.id === "request-1") { send({method: "serverRequest/resolved", params: { requestId: p.id, threadId: thread.id }}); return; }',
  ' let result = {};',
  ' if (p.method === "thread/list") result = { data: p.params.archived ? [] : [thread] };',
  ' if (["thread/start","thread/read","thread/resume"].includes(p.method)) result = { thread };',
  ' if (p.method === "turn/start") { if (p.params.input[0].text !== "test") process.exit(8); result = { turn: { id: "turn" } }; }',
  ' if (p.method === "model/list") result = { data: [{ id: "model" }] };',
  ' if (p.id !== undefined) send({ id: p.id, result });',
  ' if (p.method === "turn/start") send({ id: "request-1", method: "item/commandExecution/requestApproval", params: { threadId: thread.id, turnId: "turn" } });',
  '});'
].join("\n");

test("Codex stdio uses the owner protocol and the iOS approval event envelope", async t => {
  const codexHome = await temporary(t);
  const binary = await mockBinary(codexHome, "codex", server);
  const adapter = new CodexAdapter({ home: codexHome, cwd: codexHome, env: { ...process.env, OPL_CODEX_BIN: binary } });
  t.after(() => adapter.stop());
  await adapter.start();
  assert.equal(adapter.descriptor().statusDetail, "App-server stdio");
  assert.equal((await adapter.listThreads({ archived: false })).data[0].id, "codex-thread");
  assert.equal((await adapter.readThread("codex-thread")).workspace, codexHome);
  const request = once(adapter, "event");
  assert.deepEqual(await adapter.startTurn({ cwd: codexHome, prompt: "test" }), { threadId: "codex-thread", turnId: "turn", accepted: true });
  const [event] = await request;
  assert.deepEqual(event, { method: "codex/server-request", params: { id: "request-1",
    method: "item/commandExecution/requestApproval", params: { threadId: "codex-thread", turnId: "turn" } } });
  assert.equal((await adapter.listPendingServerRequests()).length, 1);
  const clear = once(adapter, "event");
  await adapter.respondToServerRequest("request-1", { decision: "decline" });
  const [cleared] = await clear;
  assert.equal(cleared.method, "codex/server-requests-cleared");
  assert.deepEqual(cleared.params.requestIds, ["request-1"]);
  assert.equal((await adapter.listPendingServerRequests()).length, 0);
  assert.deepEqual(await adapter.readModels(), { data: [{ id: "model" }] });
  assert.deepEqual(await adapter.renameThread("codex-thread", "renamed"), { threadId: "codex-thread", name: "renamed" });
  assert.equal((await adapter.setArchived("codex-thread", true)).archived, true);
  assert.equal((await adapter.readThread("codex-thread")).archived, true);
  await adapter.steerTurn({ threadId: "codex-thread", expectedTurnId: "turn", prompt: "next" });
  await adapter.interruptTurn("codex-thread", "turn");
});

test("Codex selects a live proxy socket, then falls back after proxy initialization fails", async t => {
  const home = await temporary(t);
  const binary = await mockBinary(home, "codex", server);
  await mkdir(join(home, "app-server-control"));
  const socket = createServer(connection => connection.end());
  await new Promise<void>(resolve => socket.listen(join(home, "app-server-control", "app-server-control.sock"), resolve));
  t.after(() => new Promise<void>(resolve => socket.close(() => resolve())));
  const good = new CodexAdapter({ home, env: { ...process.env, OPL_CODEX_BIN: binary } });
  const fallback = new CodexAdapter({ home, env: { ...process.env, OPL_CODEX_BIN: binary, FAIL_PROXY: "1" } });
  t.after(async () => { await good.stop(); await fallback.stop(); });
  await good.start();
  await fallback.start();
  assert.equal(good.descriptor().statusDetail, "Shared app-server proxy");
  assert.equal(fallback.descriptor().statusDetail, "App-server stdio");
  assert.ok(fallback.descriptor().online);
});

test("an absent Codex binary is a degraded adapter", async t => {
  const home = await temporary(t);
  const adapter = new CodexAdapter({ home, env: { PATH: home } });
  await adapter.start();
  assert.equal(adapter.descriptor().online, false);
  assert.equal(adapter.descriptor().statusDetail, "codex CLI not found");
});

test("Codex readModels overlays config/read default model and reasoning effort onto model/list", async t => {
  const richServer = [
    'const { createInterface } = require("node:readline");',
    'const send = value => process.stdout.write(JSON.stringify(value) + "\\n");',
    'createInterface({ input: process.stdin }).on("line", line => {',
    ' const p = JSON.parse(line);',
    ' if (p.method === "initialized") return;',
    ' let result = {};',
    ' if (p.method === "model/list") result = { data: [',
    '  { id: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }] },',
    '  { id: "gpt-6.2-astra", displayName: "GPT-6.2-Astra", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }, { reasoningEffort: "ultra" }] }',
    ' ] };',
    ' if (p.method === "config/read") result = { config: { model: "gpt-6.2-astra", model_reasoning_effort: "xhigh" } };',
    ' if (p.id !== undefined) send({ id: p.id, result });',
    '});',
  ].join("\n");

  const home = await temporary(t);
  const binary = await mockBinary(home, "codex", richServer);
  const adapter = new CodexAdapter({ home, cwd: home, env: { ...process.env, OPL_CODEX_BIN: binary } });
  t.after(() => adapter.stop());
  await adapter.start();

  const models = await adapter.readModels() as {
    defaultModel: string;
    defaultReasoningEffort: string;
    data: { id: string; isDefault?: boolean; defaultReasoningEffort?: string }[];
  };
  assert.equal(models.defaultModel, "gpt-6.2-astra");
  assert.equal(models.defaultReasoningEffort, "xhigh");
  assert.equal(models.data.find(m => m.id === "gpt-6.2-sol")?.isDefault, false);
  const astra = models.data.find(m => m.id === "gpt-6.2-astra")!;
  assert.equal(astra.isDefault, true);
  assert.equal(astra.defaultReasoningEffort, "xhigh");

  const untouched = applyConfiguredModelDefaults({ data: [{ id: "m1" }] }, null);
  assert.deepEqual(untouched, { data: [{ id: "m1" }] });
});

test("Codex listThreads sends useStateDbOnly, falls back on -32602, and deduplicates segmented rollouts across pages", async t => {
  const segServer = [
    'const { createInterface } = require("node:readline");',
    'const send = value => process.stdout.write(JSON.stringify(value) + "\\n");',
    'const mode = process.env.TEST_MODE || "dedupe";',
    'createInterface({ input: process.stdin }).on("line", line => {',
    ' const p = JSON.parse(line);',
    ' if (p.method === "initialized") return;',
    ' if (p.method === "thread/list") {',
    '  if (mode === "legacy" && "useStateDbOnly" in (p.params || {})) {',
    '   send({ id: p.id, error: { code: -32602, message: "unknown field `useStateDbOnly`" } });',
    '   return;',
    '  }',
    '  if (mode === "legacy") {',
    '   send({ id: p.id, result: { data: [{ id: "legacy-1", name: "legacy", cwd: process.cwd(), updatedAt: 100 }] } });',
    '   return;',
    '  }',
    '  if (p.params.archived) { send({ id: p.id, result: { data: [] } }); return; }',
    '  if (!p.params.useStateDbOnly) { send({ id: p.id, error: { code: -32602, message: "expected useStateDbOnly" } }); return; }',
    '  if (!p.params.cursor) {',
    '   send({ id: p.id, result: { data: [',
    '    { id: "mail-1", name: "邮件工作台（长线任务）", preview: "seg-old-1", cwd: process.cwd(), updatedAt: 100 },',
    '    { id: "mail-1", name: "", preview: "seg-newest", cwd: process.cwd(), updatedAt: 300 },',
    '    { id: "other-1", name: "Other 1", cwd: process.cwd(), updatedAt: 250 }',
    '   ], nextCursor: "page-2" } });',
    '   return;',
    '  }',
    '  send({ id: p.id, result: { data: [',
    '   { id: "mail-1", name: "邮件工作台（长线任务）", preview: "seg-page-2", cwd: process.cwd(), updatedAt: 200 },',
    '   { id: "other-2", name: "Other 2", cwd: process.cwd(), updatedAt: 150 }',
    '  ], nextCursor: null } });',
    '  return;',
    ' }',
    ' send({ id: p.id, result: {} });',
    '});',
  ].join("\n");

  const home = await temporary(t);
  const binary = await mockBinary(home, "codex", segServer);
  const adapter = new CodexAdapter({ home, cwd: home, env: { ...process.env, OPL_CODEX_BIN: binary, TEST_MODE: "dedupe" } });
  t.after(() => adapter.stop());
  await adapter.start();

  const listed = (await adapter.listThreads({ archived: false, limit: 3 })).data;
  assert.deepEqual(listed.map(item => item.id), ["mail-1", "other-1", "other-2"]);
  assert.equal(listed[0].updatedAt, 300);
  assert.equal(listed[0].preview, "seg-newest");
  assert.equal(listed[0].name, "邮件工作台（长线任务）");

  const legacyHome = await temporary(t);
  const legacyServer = [
    'const { createInterface } = require("node:readline");',
    'const fs = require("node:fs");',
    'const send = value => process.stdout.write(JSON.stringify(value) + "\\n");',
    'createInterface({ input: process.stdin }).on("line", line => {',
    ' const p = JSON.parse(line);',
    ' if (p.method === "initialized") return;',
    ' if (p.method === "thread/list") {',
    '  fs.appendFileSync(process.env.CALL_LOG, JSON.stringify(p.params) + "\\n");',
    '  if ("useStateDbOnly" in (p.params || {})) {',
    '   send({ id: p.id, error: { code: -32602, message: "unknown field `useStateDbOnly`" } });',
    '   return;',
    '  }',
    '  send({ id: p.id, result: { data: [{ id: "legacy-1", name: "legacy", cwd: process.cwd(), updatedAt: 100 }] } });',
    '  return;',
    ' }',
    ' send({ id: p.id, result: {} });',
    '});',
  ].join("\n");
  const callLog = join(legacyHome, "calls.jsonl");
  const legacyBin = await mockBinary(legacyHome, "codex", legacyServer);
  const legacyAdapter = new CodexAdapter({
    home: legacyHome,
    cwd: legacyHome,
    env: { ...process.env, OPL_CODEX_BIN: legacyBin, CALL_LOG: callLog },
  });
  t.after(() => legacyAdapter.stop());
  await legacyAdapter.start();

  assert.deepEqual((await legacyAdapter.listThreads({ archived: false })).data.map(item => item.id), ["legacy-1"]);
  assert.deepEqual((await legacyAdapter.listThreads({ archived: false })).data.map(item => item.id), ["legacy-1"]);
  const { readFile } = await import("node:fs/promises");
  const logged = (await readFile(callLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(logged.length, 3);
  assert.equal(logged[0].useStateDbOnly, true);
  assert.equal("useStateDbOnly" in logged[1], false);
  assert.equal("useStateDbOnly" in logged[2], false);
});

test("Codex sends approval policy only when starting a new thread", async t => {
  const home = await temporary(t);
  const log = join(home, "calls.jsonl");
  const script = [
    'const { createInterface } = require("node:readline");',
    'const fs = require("node:fs");',
    'const send = value => process.stdout.write(JSON.stringify(value) + "\\n");',
    'createInterface({ input: process.stdin }).on("line", line => {',
    ' const p = JSON.parse(line); if (p.method === "initialized") return;',
    ' if (p.method === "thread/start" || p.method === "thread/resume") fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({method:p.method,params:p.params}) + "\\n");',
    ' let result = {}; if (p.method === "thread/start" || p.method === "thread/resume") result = { thread: { id: "thread-1" } };',
    ' if (p.method === "turn/start") result = { turn: { id: "turn-1" } };',
    ' if (p.id !== undefined) send({ id: p.id, result });',
    '});',
  ].join("\n");
  const binary = await mockBinary(home, "codex", script);
  const adapter = new CodexAdapter({ home, cwd: home, approvalMode: "manual", env: { ...process.env, OPL_CODEX_BIN: binary, CALL_LOG: log } });
  t.after(() => adapter.stop());
  await adapter.start();
  await adapter.startTurn({ cwd: home, prompt: "new" });
  await adapter.startTurn({ threadId: "thread-1", prompt: "resume" });
  const calls = (await import("node:fs/promises")).readFile(log, "utf8").then(value => value.trim().split("\n").map(line => JSON.parse(line)));
  const rows = await calls;
  assert.deepEqual(rows[0], { method: "thread/start", params: { cwd: home, sandbox: "workspace-write", approvalPolicy: "on-request" } });
  assert.deepEqual(rows[1], { method: "thread/resume", params: { threadId: "thread-1" } });
});


