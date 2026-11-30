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

