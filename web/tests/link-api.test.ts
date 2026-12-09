import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { base64, decodeUTF8, utf8 } from "../src/protocol/encoding.ts";
import { HostError, LinkAPI, SSEParser } from "../src/protocol/link-api.ts";
import { RelayError, type LoopbackRequest } from "../src/protocol/relay-transport.ts";

test("legacy gzip rejection is retried only before invocation and remembered per epoch", async () => {
  const opens: LoopbackRequest[] = [];
  let epoch = 1;
  let gzip = false;
  const api = new LinkAPI({
    transportMode: "relay", get epoch() { return epoch; }, connect: async () => epoch,
    httpOpen: async request => {
      opens.push(request);
      if (epoch === 1 && request.headers?.["accept-encoding"]) {
        throw new RelayError("INVALID_MESSAGE", "Unsupported or duplicate request header.");
      }
      gzip = request.headers?.["accept-encoding"] === "gzip";
      return { status: 200, headers: gzip ? { "content-encoding": "gzip" } : {} };
    },
    httpRead: async () => {
      const data = utf8('{"result":{"id":"a","revision":"v","turns":[]}}');
      return { data: gzip ? gzipSync(data) : data, done: true };
    },
    httpClose: async () => {}, close() {},
  });
  assert.equal((await api.readThread("a", { slim: true })).id, "a");
  assert.equal(opens.length, 2);
  assert.equal(opens[0].id, opens[1].id);
  assert.equal(decodeUTF8(opens[0].body!), decodeUTF8(opens[1].body!));
  assert.deepEqual(JSON.parse(decodeUTF8(opens[0].body!)).payload, { slim: true, threadId: "a" });
  await api.readThread("a");
  assert.equal(opens.length, 3);
  assert.equal(opens[2].headers?.["accept-encoding"], undefined);
  epoch++;
  assert.equal((await api.readThread("a")).id, "a");
  assert.equal(opens[3].headers?.["accept-encoding"], "gzip");
});

test("LinkAPI discards a response if the Relay epoch changes during stream cleanup", async () => {
  let epoch = 1;
  const api = new LinkAPI({
    transportMode: "relay", get epoch() { return epoch; }, connect: async () => epoch,
    httpOpen: async () => ({ status: 200, headers: {} }),
    httpRead: async () => ({ data: utf8('{"result":{"data":[]}}'), done: true }),
    httpClose: async () => { epoch++; }, close() {},
  });
  await assert.rejects(() => api.listThreads(), { code: "TRANSPORT_CLOSED" });
});

test("an ambiguous mutation failure does not open a second loopback request", async () => {
  let opens = 0;
  const api = new LinkAPI({
    transportMode: "relay", epoch: 1, connect: async () => 1,
    httpOpen: async () => { opens++; throw new RelayError("RPC_TIMEOUT", "Response timed out"); },
    httpRead: async () => assert.fail("unexpected read"),
    httpClose: async () => {}, close() {},
  });
  await assert.rejects(() => api.startTurn("fixture", { prompt: "hello" }), { code: "RPC_TIMEOUT" });
  assert.equal(opens, 1);
});

test("openEvents automatically reconnects across transient transport failures until aborted", async () => {
  let epoch = 1;
  let reads = 0;
  const states: string[] = [];
  const errors: unknown[] = [];
  const events: string[] = [];
  const controller = new AbortController();

  const api = new LinkAPI({
    transportMode: "relay",
    get epoch() { return epoch; },
    connect: async () => ++epoch,
    httpOpen: async () => ({ status: 200, headers: { "content-type": "text/event-stream" } }),
    httpRead: async () => {
      reads++;
      if (reads === 1) throw new RelayError("TRANSPORT_CLOSED", "Relay dropped");
      if (reads === 2) {
        return { data: utf8('data: {"method":"host/ready","params":{}}\n\n'), done: true };
      }
      controller.abort();
      return { data: new Uint8Array(), done: true };
    },
    httpClose: async () => {},
    close() {},
  });

  await api.openEvents(
    event => { events.push(event.method); },
    error => { errors.push(error); },
    controller.signal,
    { onStateChange: state => { states.push(state); } },
  );

  assert.equal(errors.length, 1);
  assert.ok(states.includes("reconnecting"));
  assert.ok(states.includes("connected"));
  assert.deepEqual(events, ["host/ready"]);
});

test("SSE keeps numeric seq, ignores id lines, and reconnects with partial cursor", async () => {
  const parser = new SSEParser();
  assert.deepEqual([...parser.push(utf8('id: 7\ndata: {"seq":7,"method":"host/ready","params":{}}\n\n'))], [
    { seq: 7, method: "host/ready", params: {} },
  ]);

  const paths: string[] = [];
  let reads = 0;
  const controller = new AbortController();
  const api = new LinkAPI({
    transportMode: "relay", epoch: 1, connect: async () => 1,
    httpOpen: async request => { paths.push(request.path); return { status: 200, headers: { "content-type": "text/event-stream" } }; },
    httpRead: async () => {
      reads++;
      if (reads === 1) return { data: utf8('id: 5\ndata: {"seq":5,"method":"turn/started","params":{}}\n\n'), done: true };
      controller.abort();
      return { data: utf8('data: {"method":"host/ready","params":{}}\n\n'), done: true };
    },
    httpClose: async () => {}, close() {},
  });
  await api.openEvents(() => {}, () => {}, controller.signal, { partial: true, initialAfterSeq: 4 });
  assert.equal(paths[0], "/api/link/events?partial=1&afterSeq=4");
  assert.equal(paths[1], "/api/link/events?partial=1&afterSeq=5");

  const legacyPaths: string[] = [];
  const legacyController = new AbortController();
  const legacy = new LinkAPI({
    transportMode: "relay", epoch: 1, connect: async () => 1,
    httpOpen: async request => { legacyPaths.push(request.path); return { status: 200, headers: { "content-type": "text/event-stream" } }; },
    httpRead: async () => { legacyController.abort(); return { data: new Uint8Array(), done: true }; },
    httpClose: async () => {}, close() {},
  });
  await legacy.openEvents(() => {}, () => {}, legacyController.signal, { initialAfterSeq: 0 });
  assert.deepEqual(legacyPaths, ["/api/link/events"]);
});

test("renameThread, uploadAttachment chunks+SHA256, deleteUpload and downloadWorkspaceFile ranged chunks", async () => {
  const calls: LoopbackRequest[] = [];
  const uploads: Array<{ offset: number; length: number }> = [];
  let createdSha256 = "";
  const bigUpload = new Uint8Array(260 * 1024);
  for (let i = 0; i < bigUpload.length; i++) bigUpload[i] = i & 0xff;
  const expectedSha256 = createHash("sha256").update(bigUpload).digest("hex");
  const downloadPart1 = utf8("hello-");
  const downloadPart2 = utf8("world!");

  const api = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async request => {
      calls.push(request);
      if (request.path === "/api/link/uploads" && request.method === "POST") {
        const body = JSON.parse(decodeUTF8(request.body!));
        createdSha256 = body.sha256;
        return { status: 200, headers: {} };
      }
      if (request.path.startsWith("/api/link/uploads/") && request.method === "PUT") {
        const body = JSON.parse(decodeUTF8(request.body!));
        uploads.push({ offset: body.offset, length: Buffer.from(body.base64, "base64").length });
        return { status: 200, headers: {} };
      }
      if (request.path.startsWith("/api/link/download?")) {
        const qs = new URLSearchParams(request.path.split("?")[1]);
        if (qs.get("offset") === "0") {
          return {
            status: 200,
            headers: {
              etag: '"etag-1"',
              "x-opl-file-size": String(downloadPart1.length + downloadPart2.length),
              "x-opl-file-eof": "false",
            },
          };
        }
        assert.equal(request.headers?.["if-match"], '"etag-1"');
        return {
          status: 200,
          headers: {
            etag: '"etag-1"',
            "x-opl-file-size": String(downloadPart1.length + downloadPart2.length),
            "x-opl-file-eof": "true",
          },
        };
      }
      return { status: 200, headers: {} };
    },
    httpRead: async id => {
      const req = calls.find(entry => entry.id === id)!;
      if (req.path === "/api/link/invoke") {
        const body = JSON.parse(decodeUTF8(req.body!));
        if (body.method === "renameThread") {
          assert.deepEqual(body.payload, { threadId: "t1", name: "Renamed", harnessId: "codex" });
          return { data: utf8('{"result":{"threadId":"t1","name":"Renamed"}}'), done: true };
        }
      }
      if (req.path === "/api/link/uploads" && req.method === "POST") {
        return { data: utf8('{"id":"up-1","size":266240}'), done: true };
      }
      if (req.path === "/api/link/uploads/up-1" && req.method === "PUT") {
        return { data: utf8('{"id":"up-1"}'), done: true };
      }
      if (req.path === "/api/link/uploads/up-1" && req.method === "DELETE") {
        return { data: utf8('{"id":"up-1","removed":true}'), done: true };
      }
      if (req.path.startsWith("/api/link/download?")) {
        const qs = new URLSearchParams(req.path.split("?")[1]);
        return { data: qs.get("offset") === "0" ? downloadPart1 : downloadPart2, done: true };
      }
      return { data: utf8("{}"), done: true };
    },
    httpClose: async () => {},
    close() {},
  });

  const renamed = await api.renameThread("t1", "Renamed", "codex");
  assert.equal(renamed.name, "Renamed");

  const uploaded = await api.uploadAttachment(new Blob([bigUpload], { type: "application/octet-stream" }), {
    name: "big.bin",
    cwd: "/repo",
    harnessId: "codex",
  });
  assert.equal(createdSha256, expectedSha256);
  assert.deepEqual(uploads, [
    { offset: 0, length: 256 * 1024 },
    { offset: 256 * 1024, length: 4 * 1024 },
  ]);
  assert.equal(uploaded.uploadId, "up-1");

  const removed = await api.deleteUpload("up-1");
  assert.equal(removed.removed, true);

  const downloaded = await api.downloadWorkspaceFile("t1", "hello.txt", "codex");
  assert.equal(decodeUTF8(downloaded.bytes), "hello-world!");
  assert.equal(downloaded.sizeBytes, 12);
});

test("LinkAPI re-claims once on Host 401 and stops openEvents cleanly on fatal SessionError", async () => {
  const requests: LoopbackRequest[] = [];
  const bodies = new Map<string, string>();
  let claimCount = 0;
  let listAttempts = 0;

  const api = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async req => {
      requests.push(req);
      if (req.path === "/api/link/account/claim") {
        claimCount++;
        bodies.set(req.id, JSON.stringify({ schema: "opl_link_studio_wire.v2", token: `tok-${claimCount}` }));
        return { status: 200, headers: {} };
      }
      if (req.path === "/api/link/invoke") {
        listAttempts++;
        if (listAttempts === 1) {
          bodies.set(req.id, JSON.stringify({ error: { code: "unauthorized", message: "expired" } }));
          return { status: 401, headers: {} };
        }
        assert.equal(req.headers?.authorization, "Bearer tok-2");
        bodies.set(req.id, JSON.stringify({ result: { data: [{ id: "t-recovered" }] } }));
        return { status: 200, headers: {} };
      }
      if (req.path === "/api/link/events") {
        if (req.headers?.authorization === "Bearer tok-2") {
          bodies.set(req.id, JSON.stringify({ error: { code: "unauthorized", message: "pruned" } }));
          return { status: 401, headers: {} };
        }
        assert.equal(req.headers?.authorization, "Bearer tok-3");
        return { status: 200, headers: { "content-type": "text/event-stream" } };
      }
      return { status: 404, headers: {} };
    },
    httpRead: async id => {
      if (bodies.has(id)) {
        const data = utf8(bodies.get(id)!);
        bodies.delete(id);
        return { data, done: true };
      }
      return { data: utf8('data: {"method":"host/ready","params":{}}\n\n'), done: true };
    },
    httpClose: async () => {},
    close() {},
  });

  await api.claimAccount("Web Device");
  const threads = await api.listThreads();
  assert.equal(threads.data[0].id, "t-recovered");
  assert.equal(claimCount, 2);

  const events: string[] = [];
  const errors: unknown[] = [];
  const controller = new AbortController();
  await api.openEvents(
    event => {
      events.push(event.method);
      controller.abort();
    },
    error => { errors.push(error); },
    controller.signal,
  );
  assert.equal(claimCount, 3);
  assert.deepEqual(events, ["host/ready"]);
  assert.equal(errors.length, 0);

  // Fatal SessionError 401 stops openEvents immediately without calling claimAccount again.
  let sessionClaims = 0;
  const sessionErrors: unknown[] = [];
  const authError = Object.assign(new Error("Relay authentication expired"), { name: "SessionError", status: 401 });
  const fatalApi = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => {
      if (sessionClaims > 0) throw authError;
      return 1;
    },
    httpOpen: async req => {
      if (req.path === "/api/link/account/claim") {
        sessionClaims++;
        return { status: 200, headers: {} };
      }
      throw authError;
    },
    httpRead: async () => ({ data: utf8(JSON.stringify({ schema: "opl_link_studio_wire.v2", token: "t1" })), done: true }),
    httpClose: async () => {},
    close() {},
  });
  await fatalApi.claimAccount("Web Device");
  await fatalApi.openEvents(
    () => assert.fail("unexpected event"),
    error => { sessionErrors.push(error); },
    new AbortController().signal,
  );
  assert.equal(sessionClaims, 1);
  assert.equal(sessionErrors.length, 1);
  assert.ok(base64(utf8("x")).length > 0 && HostError.name === "HostError");
});

test("LinkAPI supports releaseThread, forkThread, and maps 409 link_thread_locked conflicts", async () => {
  const invoked: Array<{ method: string; payload: Record<string, unknown> }> = [];
  let failLocked = true;
  const api = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async req => {
      const body = JSON.parse(decodeUTF8(req.body!));
      invoked.push({ method: body.method, payload: body.payload });
      if (body.method === "startTurn" && body.payload.threadId === "locked-1" && failLocked) {
        return { status: 409, headers: {} };
      }
      return { status: 200, headers: {} };
    },
    httpRead: async () => {
      const last = invoked.at(-1)!;
      if (last.method === "startTurn" && last.payload.threadId === "locked-1" && failLocked) {
        return {
          data: utf8(JSON.stringify({
            error: { code: "link_thread_locked", message: "当前对话正在被桌面端或其他客户端占用" },
          })),
          done: true,
        };
      }
      if (last.method === "releaseThread") {
        return { data: utf8(JSON.stringify({ result: { released: ["locked-1"] } })), done: true };
      }
      return {
        data: utf8(JSON.stringify({ result: { accepted: true, threadId: "forked-2", turnId: "turn-2" } })),
        done: true,
      };
    },
    httpClose: async () => {},
    close() {},
  });

  await assert.rejects(
    () => api.startTurn("locked-1", { prompt: "hello", harnessId: "codex" }),
    (err: unknown) => err instanceof HostError && err.status === 409 && err.code === "link_thread_locked",
  );

  const forked = await api.forkThread("locked-1", { prompt: "hello", harnessId: "codex" });
  assert.equal(forked.threadId, "forked-2");
  assert.deepEqual(invoked[1], {
    method: "startTurn",
    payload: { forkFromThreadId: "locked-1", prompt: "hello", harnessId: "codex" },
  });

  failLocked = false;
  const released = await api.releaseThread("locked-1", "codex");
  assert.deepEqual(released.released, ["locked-1"]);
  assert.deepEqual(invoked[2], {
    method: "releaseThread",
    payload: { threadId: "locked-1", harnessId: "codex" },
  });
});

test("LinkAPI reads desktop connection metadata over Noise invoke", async () => {
  const invoked: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const api = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async req => {
      const body = JSON.parse(decodeUTF8(req.body!));
      invoked.push({ method: body.method, payload: body.payload });
      return { status: 200, headers: {} };
    },
    httpRead: async () => {
      const last = invoked.at(-1)!;
      const includeSecret = last.payload.includeSecret === true;
      return {
        data: utf8(JSON.stringify({
          result: {
            available: true,
            protocol: "rustdesk",
            deviceId: "123456789",
            hostname: "studio",
            platform: "darwin",
            serverHost: "desk.medopl.com",
            deskUrl: "https://desk.medopl.com",
            hasManagedPassword: true,
            crossdesk: {
              installed: true,
              selfHosted: true,
              managed: true,
              running: true,
              connected: true,
              deviceId: "801122334",
              serverHost: "desk.medopl.com",
              serverPort: 443,
              hasManagedPassword: true,
              permissions: { screenRecording: true, accessibility: true },
              ...(includeSecret ? { password: "Cd99Ab" } : {}),
            },
            ...(includeSecret ? { password: "secret-pass" } : {}),
          },
        })),
        done: true,
      };
    },
    httpClose: async () => {},
    close() {},
  });

  const redacted = await api.readDesktopInfo();
  assert.deepEqual(invoked[0], { method: "readDesktopInfo", payload: {} });
  assert.equal(redacted.available, true);
  assert.equal(redacted.deviceId, "123456789");
  assert.equal(redacted.password, undefined);
  assert.equal(redacted.crossdesk?.deviceId, "801122334");
  assert.equal(redacted.crossdesk?.password, undefined);

  const revealed = await api.readDesktopInfo({ includeSecret: true });
  assert.deepEqual(invoked[1], { method: "readDesktopInfo", payload: { includeSecret: true } });
  assert.equal(revealed.password, "secret-pass");
  assert.equal(revealed.crossdesk?.password, "Cd99Ab");
});

test("LinkAPI triggers configureDesktop mutation with requestId and returns updated DesktopInfo", async () => {
  const requests: Array<{ method: string; requestId?: string; payload: Record<string, unknown> }> = [];
  const api = new LinkAPI({
    transportMode: "relay",
    epoch: 1,
    connect: async () => 1,
    httpOpen: async req => {
      const body = JSON.parse(decodeUTF8(req.body!));
      requests.push({ method: body.method, requestId: body.requestId, payload: body.payload });
      return { status: 200, headers: {} };
    },
    httpRead: async () => ({
      data: utf8(JSON.stringify({
        result: {
          configured: true,
          installed: false,
          protocol: "rustdesk",
          tomlApplied: true,
          configApplied: true,
          deviceId: "113359853",
          info: {
            available: true,
            protocol: "rustdesk",
            deviceId: "113359853",
            hostname: "Gaofeng-Mini",
            platform: "darwin",
            serverHost: "desk.medopl.com",
            deskUrl: "https://desk.medopl.com",
            hasManagedPassword: true,
            configApplied: true,
            tomlApplied: true,
            passwordApplied: false,
          },
        },
      })),
      done: true,
    }),
    httpClose: async () => {},
    close() {},
  });

  const configured = await api.configureDesktop({ installIfMissing: true });
  assert.equal(requests[0].method, "configureDesktop");
  assert.ok(requests[0].requestId && requests[0].requestId.length >= 16);
  assert.deepEqual(requests[0].payload, { installIfMissing: true });
  assert.equal(configured.configured, true);
  assert.equal(configured.tomlApplied, true);
  assert.equal(configured.info?.deviceId, "113359853");
});
