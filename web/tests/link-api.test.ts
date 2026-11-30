import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { decodeUTF8, utf8 } from "../src/protocol/encoding.ts";
import { LinkAPI } from "../src/protocol/link-api.ts";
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
