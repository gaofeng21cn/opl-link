import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { DshAdapter } from "../dist/adapters/dsh.js";
import { mockBinary, ndjson, temporary } from "./helpers.ts";

const executable = [
  'const args = process.argv.slice(2);',
  'if (args.slice(0,3).join(" ") !== "--profile headless --json" || args.at(-1) !== "-") process.exit(3);',
  'let prompt = ""; process.stdin.on("data", data => { prompt += data; });',
  'const send = value => process.stdout.write(JSON.stringify(value) + "\\n");',
  'process.stdin.on("end", () => {',
  ' if (prompt !== "headless prompt") process.exit(4);',
  ' const sessionId = args[3] === "--session-id" ? args[4] : "new-session";',
  ' send({type:"session",sessionId,cwd:process.cwd()});',
  ' send({type:"status",phase:"turn_start",turn:sessionId === "new-session" ? 1 : 2});',
  ' send({type:"tool_call",callId:"call",tool:"bash",input:{command:"echo fixture"}});',
  ' send({type:"tool_result",callId:"call",status:"completed",result:"fixture"});',
  ' send({type:"text",text:"answer"});',
  ' send({type:"status",phase:"turn_end",reason:"completed"});',
  ' send({type:"final",sessionId,reason:"completed",text:"answer"});',
  '});'
].join("\n");

test("DSH reads a real compressed v4 log, degrades without a binary and resumes through headless NDJSON", { timeout: 7000 }, async t => {
  const home = await temporary(t);
  const session = join(home, "sessions", "--workspace--", "session-fixture");
  await mkdir(session, { recursive: true });
  const records = [
    { type: "session", version: 4, id: "session-fixture", createdAt: 100, cwd: home, agentPreset: "default" },
    { type: "session/title", data: { title: "DSH fixture" } },
    { type: "turn/start", data: { turn: 1 }, seq: 1, time: 101 },
    { type: "user/message", data: { id: "u", role: "user", content: [{ type: "text", text: "question" }] } },
    { type: "assistant/message", data: { message: { id: "a", content: [{ type: "reasoning", text: "reason" }, { type: "text", text: "answer" }] } } },
    { type: "tool/call", data: { callId: "tool", name: "bash", arguments: '{"command":"echo fixture"}' } },
    { type: "approval/asked", data: { id: "approval" } },
    { type: "approval/decided", data: { id: "approval" } },
    { type: "tool/result", data: { message: { toolCallId: "tool", content: [{ type: "text", text: "fixture" }] } } },
    { type: "turn/end", data: { turn: 1, reason: "completed" }, time: 102 }
  ];
  const journal = join(session, "session.v4.jsonl.zstd");
  const text = ndjson(records);
  const cut = text.indexOf("\n", Math.floor(text.length / 2)) + 1;
  await writeFile(journal, Buffer.concat([zstdCompressSync(text.slice(0, cut)), zstdCompressSync(text.slice(cut))]));
  const journalBeforeArchive = await import("node:fs/promises").then(fs => fs.readFile(journal));
  const dataDir = join(home, "link-data");
  const lock = join(session, "session.lock");
  await writeFile(lock, "");
  const readonly = new DshAdapter({ home, env: { PATH: home } });
  await readonly.start();
  assert.equal(readonly.descriptor().mode, "readonly");
  assert.equal((await readonly.listThreads()).data[0].name, "DSH fixture");
  const thread = await readonly.readThread("session-fixture");
  assert.equal(thread.cwd, home);
  assert.equal(thread.readOnly, true);
  assert.equal(thread.status.type, "idle");
  assert.equal(thread.turns[0].status, "completed");
  assert.deepEqual(thread.turns[0].items.map(item => item.type), ["userMessage", "reasoning", "agentMessage", "commandExecution"]);
  assert.equal(thread.turns[0].items.at(-1).aggregatedOutput, "fixture");
  await assert.rejects(readonly.startTurn({ prompt: "x" }), { code: "link_harness_readonly" });

  const binary = await mockBinary(home, "dsh", executable);
  const adapter = new DshAdapter({ home, cwd: home, dataDir, env: { ...process.env, OPL_DSH_BIN: binary } });
  t.after(() => adapter.stop());
  await adapter.start();
  const locker = spawn("python3", ["-c", "import fcntl,sys,time; f=open(sys.argv[1]); fcntl.flock(f,fcntl.LOCK_EX); print('locked',flush=True); time.sleep(60)", lock]);
  if (await Promise.race([once(locker.stdout, "data").then(() => true), once(locker, "error").then(() => false)])) {
    try {
      assert.equal((await adapter.readThread("session-fixture")).status.type, "active");
      await assert.rejects(adapter.startTurn({ threadId: "session-fixture", prompt: "headless prompt" }), { code: "link_dsh_session_locked" });
    } finally {
      const exited = once(locker, "exit");
      locker.kill();
      await exited;
    }
  }
  const events: string[] = [];
  adapter.on("event", event => events.push(event.method));
  const completed = new Promise(resolve => adapter.on("event", event => { if (event.method === "turn/completed") resolve(event); }));
  const result = await adapter.startTurn({ threadId: "session-fixture", prompt: "headless prompt" });
  assert.equal(result.turnId, "session-fixture:dsh:2");
  assert.equal(result.accepted, true);
  await completed;
  assert.deepEqual(events, ["turn/started", "item/started", "item/completed", "item/agentMessage/delta", "turn/completed"]);

  await adapter.setArchived("session-fixture", true);
  assert.deepEqual((await adapter.listThreads({ archived: false })).data, []);
  assert.equal((await adapter.listThreads({ archived: true })).data[0].archived, true);
  assert.equal((await adapter.readThread("session-fixture")).archived, true);
  assert.deepEqual(await import("node:fs/promises").then(fs => fs.readFile(journal)), journalBeforeArchive);
  await adapter.setArchived("session-fixture", false);
  assert.equal((await adapter.listThreads({ archived: false })).data[0].id, "session-fixture");
  assert.deepEqual((await adapter.listThreads({ archived: true })).data, []);

  // Summary cache preserves listing even if a cached entry is listed again, and reflects setArchived toggles.
  const cachedOnce = (await adapter.listThreads({ archived: false })).data;
  const cachedTwice = (await adapter.listThreads({ archived: false })).data;
  assert.deepEqual(cachedTwice.map(t => t.id), cachedOnce.map(t => t.id));
  assert.equal(cachedTwice[0].name, "DSH fixture");
});

