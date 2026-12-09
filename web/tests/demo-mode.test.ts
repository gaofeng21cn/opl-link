import assert from "node:assert/strict";
import test from "node:test";
import { createDemoLinkAPI, DEMO_ACCOUNT_EMAIL, DEMO_ACCOUNT_HOSTS, DEMO_ACCOUNT_SUMMARY } from "../src/demo/demo-mode.ts";

test("demo mode provides interactive offline hosts, threads, approvals and files", async () => {
  assert.equal(DEMO_ACCOUNT_EMAIL, "demo@onepersonlab.local");
  assert.equal(DEMO_ACCOUNT_HOSTS.items.length, 2);
  assert.equal(DEMO_ACCOUNT_SUMMARY.entitlements.linkRelay.enabled, true);

  const api = createDemoLinkAPI(DEMO_ACCOUNT_HOSTS.items[0]);
  const boot = await api.bootstrap();
  assert.equal(boot.host.id, "demo-mac-studio");
  assert.ok(boot.harnesses.length >= 3);

  const list = await api.listThreads({ archived: false });
  assert.deepEqual(
    list.data.map(t => t.name),
    ["结直肠癌多组学研究汇报", "整理项目参考材料", "讲课幻灯片：术后随访"],
  );

  const crc = await api.readThread("demo-thread-crc");
  assert.equal(crc.unchanged, undefined);
  if (!crc.unchanged) {
    assert.ok(crc.turns[0].items.some(it => it.type === "agentMessage" && it.text?.includes("WNT / MYC")));
    assert.equal(crc.artifactsSummary?.length, 3);
  }

  const pendingBefore = await api.listPendingRequests();
  assert.equal(pendingBefore.length, 2);
  await api.respondToRequest("demo-req-command-1", { result: { decision: "accept" } });
  const pendingAfter = await api.listPendingRequests();
  assert.equal(pendingAfter.length, 1);

  const turn = await api.startTurn("demo-thread-crc", { prompt: "生成随访摘要" });
  assert.equal(turn.accepted, true);
  const crcUpdated = await api.readThread("demo-thread-crc");
  if (!crcUpdated.unchanged) {
    assert.equal(crcUpdated.turns.length, 2);
  }

  const file = await api.downloadWorkspaceFile("demo-thread-crc", "summary.md");
  assert.ok(file.sizeBytes > 20);
  const git = await api.readWorkspaceGit("demo-thread-crc");
  assert.equal(git.status, "available");

  const agyModels = await api.listModels("antigravity-cli") as { defaultModel?: string; data: Array<{ id: string }> };
  assert.equal(agyModels.defaultModel, "gemini-4-neon");
  assert.ok(agyModels.data.some(m => m.id === "claude-opus-5-5"));
  const codexModels = await api.listModels("codex") as { data: Array<{ id: string }> };
  assert.ok(codexModels.data.some(m => m.id === "gpt-5.3-codex"));
});
