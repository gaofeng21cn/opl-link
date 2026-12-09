import assert from "node:assert/strict";
import test from "node:test";
import { encode } from "uqr";
import {
  buildDeskLaunchUrl,
  buildQrSvgPath,
  buildRustDeskQrPayload,
  decodeRustDeskConfigString,
  isTrustedOriginWithFallback,
  resolveRustDeskServerFields,
} from "../src/protocol/rustdesk-config.ts";

const REAL_KEY = "ywZMxqwxIDZqwf18QM3L2gb2Xtb6yA83UVpjO7pL52I=";
const REAL_ENCODED =
  "0nI9kkM1wEc38kawZVVzgTQ5ZjY0hlMidmMMNTTRhTMmdXcaRUS4dXc41kW3lnI6ISeltmIsISbvNmLsB3bkVWbus2clR2LvozcwRHdoJiOikGchJCLi02bj5Cbw9GZl1mLrNXZkJiOikXYsVmciwiIt92YuwGcvRWZt5yazVGZiojI0N3boJye";

test("decodeRustDeskConfigString round-trips reversed unpadded base64 payload", () => {
  const decoded = decodeRustDeskConfigString(REAL_ENCODED);
  assert.deepEqual(decoded, {
    host: "desk.medopl.com",
    relay: "desk.medopl.com",
    api: "https://desk.medopl.com",
    key: REAL_KEY,
  });
  assert.equal(decodeRustDeskConfigString("not-valid-base64!!!"), null);
  assert.equal(decodeRustDeskConfigString(""), null);
});

test("resolveRustDeskServerFields extracts serverKey from configString when serverKey is omitted", () => {
  const fields = resolveRustDeskServerFields({
    serverHost: "desk.medopl.com",
    configString: REAL_ENCODED,
  });
  assert.deepEqual(fields, {
    host: "desk.medopl.com",
    relay: "desk.medopl.com",
    api: "https://desk.medopl.com",
    key: REAL_KEY,
  });

  const explicit = resolveRustDeskServerFields({
    serverHost: "custom.example",
    relayHost: "relay.example",
    apiServer: "https://custom.example",
    serverKey: "EXPLICIT_KEY",
    configString: REAL_ENCODED,
  });
  assert.equal(explicit.host, "custom.example");
  assert.equal(explicit.relay, "relay.example");
  assert.equal(explicit.key, "EXPLICIT_KEY");
});

test("buildRustDeskQrPayload and buildQrSvgPath generate valid RustDesk QR matrix", () => {
  const payload = buildRustDeskQrPayload({
    host: "desk.medopl.com",
    relay: "desk.medopl.com",
    api: "https://desk.medopl.com",
    key: REAL_KEY,
  });
  assert.ok(payload && payload.startsWith("config={"));
  assert.deepEqual(JSON.parse(payload.slice("config=".length)), {
    host: "desk.medopl.com",
    relay: "desk.medopl.com",
    api: "https://desk.medopl.com",
    key: REAL_KEY,
  });
  assert.equal(buildRustDeskQrPayload({ host: "desk.medopl.com" }), null);

  const matrix = encode(payload, { ecc: "M", border: 2 });
  assert.equal(matrix.size, matrix.data.length);
  assert.ok(matrix.size >= 25);
  const path = buildQrSvgPath(matrix.data);
  assert.ok(path.startsWith("M"));
  assert.ok(path.includes("h"));
});

test("buildDeskLaunchUrl encodes host metadata without secrets and isTrustedOriginWithFallback enforces exact origin", () => {
  const url = new URL(buildDeskLaunchUrl({
    deskUrl: "https://desk.medopl.com/ignored-path?x=1",
    linkHostId: "host-uuid-1",
    alias: "M5 Pro Mac mini",
    hostname: "Gaofeng-Mini",
    platform: "darwin",
    crossdeskDeviceId: "504739572",
    rustdeskDeviceId: "113359853",
    syncOnly: true,
  }));
  assert.equal(url.origin, "https://desk.medopl.com");
  assert.equal(url.pathname, "/launch");
  assert.equal(url.searchParams.get("host_id"), "host-uuid-1");
  assert.equal(url.searchParams.get("crossdesk_id"), "504739572");
  assert.equal(url.searchParams.get("rustdesk_id"), "113359853");
  assert.equal(url.searchParams.get("sync_only"), "1");
  assert.equal(url.searchParams.has("password"), false);

  assert.equal(isTrustedOriginWithFallback("https://desk.medopl.com", "https://desk.medopl.com"), true);
  assert.equal(isTrustedOriginWithFallback("https://desk.medopl.com:443/launch", "https://desk.medopl.com"), true);
  assert.equal(isTrustedOriginWithFallback("https://desk.medopl.com.evil.com", "https://desk.medopl.com"), false);
  assert.equal(isTrustedOriginWithFallback("http://desk.medopl.com", "https://desk.medopl.com"), false);
  assert.equal(isTrustedOriginWithFallback("null", "https://desk.medopl.com"), false);
});
