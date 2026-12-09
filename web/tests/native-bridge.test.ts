import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAppUpdate,
  createNativeSessionOptions,
  dispatchNativeEvent,
  getNativeCapabilities,
  getNativeInfo,
  getNativePlatform,
  isNativeShell,
  openExternalUrl,
  shareNativeFile,
  startNativeOidcLogin,
  type NativeBridgeHost,
} from "../src/native/bridge.ts";

function installMockNativeBridge(t: test.TestContext, handler: (method: string, params: unknown) => Promise<unknown> | unknown) {
  const calls: { method: string; params: unknown }[] = [];
  const host: NativeBridgeHost = {
    info: {
      platform: "android",
      version: "0.5.0-beta.1",
      deviceName: "Pixel Test",
      capabilities: {
        appUpdate: true,
        haptic: true,
        phoneCapabilities: false,
        pushNotifications: false,
      },
    },
    async invoke(method: string, paramsJson?: string) {
      const params = paramsJson ? JSON.parse(paramsJson) : undefined;
      calls.push({ method, params });
      const result = await handler(method, params);
      return JSON.stringify(result ?? {});
    },
  };
  const g = globalThis as { __OPL_LINK_NATIVE__?: NativeBridgeHost };
  const prev = g.__OPL_LINK_NATIVE__;
  g.__OPL_LINK_NATIVE__ = host;
  t.after(() => {
    if (prev === undefined) delete g.__OPL_LINK_NATIVE__;
    else g.__OPL_LINK_NATIVE__ = prev;
  });
  return calls;
}

test("returns web defaults when native bridge is absent", async () => {
  assert.equal(isNativeShell(), false);
  assert.equal(getNativeInfo(), null);
  assert.equal(getNativePlatform(), "web");
  assert.deepEqual(getNativeCapabilities(), {});
  assert.deepEqual(createNativeSessionOptions(), {});
  assert.deepEqual(await checkAppUpdate(), { supported: false, status: "unsupported", message: "" });
});

test("maps BrowserSession fetchImplementation, relayFetchImplementation and WebSocket through native bridge", async t => {
  const calls = installMockNativeBridge(t, async (method, params) => {
    if (method === "apiRequest") {
      return { status: 200, body: { signedIn: true, email: "native@medopl.com", relayOrigin: "https://link.medopl.com" } };
    }
    if (method === "relayFetch") {
      return { status: 200, body: { iceServers: [] } };
    }
    if (method === "startOidcLogin") {
      return { status: "signed_in", email: "native@medopl.com" };
    }
    if (method === "wsOpen") {
      const { id } = params as { id: string };
      queueMicrotask(() => {
        dispatchNativeEvent("ws:open", JSON.stringify({ id }));
        dispatchNativeEvent("ws:message", JSON.stringify({ id, kind: "text", data: "{\"type\":\"pong\"}" }));
        dispatchNativeEvent("ws:message", JSON.stringify({ id, kind: "binary", data: "AQID" }));
      });
      return { ok: true };
    }
    return { ok: true };
  });

  assert.equal(isNativeShell(), true);
  assert.equal(getNativePlatform(), "android");
  assert.equal(getNativeCapabilities().appUpdate, true);

  const opts = createNativeSessionOptions();
  assert.equal(opts.platform, "android");
  assert.equal(opts.clientVersion, "0.5.0-beta.1");
  assert.equal(opts.deviceName, "Pixel Test");
  assert.equal(opts.allowWebRTC, true);
  assert.equal(opts.skipPagehideRevocation, true);

  const apiRes = await opts.fetchImplementation!("/api/auth/me", { method: "GET" });
  assert.equal(apiRes.status, 200);
  assert.deepEqual(await apiRes.json(), { signedIn: true, email: "native@medopl.com", relayOrigin: "https://link.medopl.com" });

  const relayRes = await opts.relayFetchImplementation!("https://link.medopl.com/api/v1/turn/credentials", {
    headers: { Authorization: "Bearer tok" },
  });
  assert.equal(relayRes.status, 200);
  assert.deepEqual(await relayRes.json(), { iceServers: [] });

  assert.deepEqual(await startNativeOidcLogin(), { status: "signed_in", email: "native@medopl.com" });

  await openExternalUrl("https://cloud.medopl.com");
  assert.equal(calls.some(c => c.method === "openExternalUrl"), true);

  assert.equal(await shareNativeFile("report.md", new Uint8Array([35, 32, 79, 80, 76]), "text/markdown"), true);
  const shareCall = calls.find(c => c.method === "shareFile");
  assert.deepEqual(shareCall?.params, {
    filename: "report.md",
    mimeType: "text/markdown",
    base64: "IyBPUEw=",
  });

  const ws = opts.socketFactory!("wss://link.medopl.com/ws/v1/connect", ["opl-relay-v1"]);
  const received: unknown[] = [];
  await new Promise<void>(resolve => {
    ws.addEventListener("open", () => {
      assert.equal(ws.readyState, 1);
      ws.send(new Uint8Array([9, 8, 7]));
    });
    ws.addEventListener("message", ev => {
      received.push((ev as MessageEvent).data);
      if (received.length === 2) resolve();
    });
  });

  assert.equal(received[0], "{\"type\":\"pong\"}");
  assert.ok(received[1] instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(received[1] as ArrayBuffer)], [1, 2, 3]);
  const binSend = calls.find(c => c.method === "wsSend");
  assert.deepEqual(binSend?.params, { id: "ws-1", kind: "binary", data: "CQgH" });

  ws.close(1000, "done");
  assert.equal(ws.readyState, 3);

  await checkAppUpdate({ install: false });
  const silentUpdateCall = calls.find(c => c.method === "checkAppUpdate");
  assert.deepEqual(silentUpdateCall?.params, { install: false });
});
