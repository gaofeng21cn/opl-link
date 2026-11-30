import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { authorizeLinkHost, CREDENTIAL_FILE, createLinkInternet, relayOrigin } from "../dist/internet.js";
import { remoteRtc } from "../dist/vendor.js";
import { mockBinary, temporary } from "./helpers.ts";

test("Framework authorization uses private-file output and the expected identity request", async t => {
  const directory = await temporary(t);
  const fixture = await mockBinary(directory, "opl", [
    'const fs=require("node:fs");',
    'const args=process.argv.slice(2);',
    'if(args.slice(0,5).join(" ")!=="connect gateway authorize-companion --request-stdin --credential-file" || args[6]!=="--json") process.exit(1);',
    'const request=JSON.parse(fs.readFileSync(0,"utf8"));',
    'if(request.service!=="opl_link" || request.device.role!=="host" || !request.device.identityKey) process.exit(2);',
    'if ((fs.statSync(require("node:path").dirname(args[5])).mode&511)!==448) process.exit(3);',
    'fs.writeFileSync(args[5], JSON.stringify({ fixture: request.device.deviceId }), {flag:"wx", mode:384});'
  ].join("\n"));
  const result = await authorizeLinkHost({ deviceId: "fixture-id", name: "Fixture", publicKey: "fixture-key" },
    { ...process.env, OPL_LINK_OPL_BIN: fixture });
  assert.deepEqual(result, { fixture: "fixture-id" });
});

test("Relay credentials stay bound to the requested identity, private directory and HTTPS origin", async t => {
  const directory = await temporary(t);
  assert.throws(() => relayOrigin("http://relay.example"), { code: "invalid_link_relay" });
  assert.throws(() => relayOrigin("https://relay.example/base"), { code: "invalid_link_relay" });
  await writeFile(join(directory, CREDENTIAL_FILE), JSON.stringify({
    schema: "opl_link_remote_credentials.v1", serverUrl: "https://wrong.example", role: "host",
    accountScope: randomBytes(32).toString("base64url"), deviceId: "another-device", identityKey: "different"
  }), { mode: 0o600 });
  let attempted = false;
  const internet = await createLinkInternet({ dataDir: directory, origin: "https://relay.example", hostName: "Fixture",
    handle: async () => {}, fetchImplementation: async () => { attempted = true; throw Error("unexpected network"); } });
  t.after(() => internet.close());
  await internet.start();
  assert.deepEqual(internet.status(), { status: "error", reasonCode: "link_credentials_invalid" });
  assert.equal(internet.isRemoteAccessEnabled(), false);
  assert.equal(attempted, false);
  const key = join(directory, "remote", "device.key");
  assert.equal((await stat(key)).mode & 0o777, 0o600);
  assert.ok((await readFile(key)).length > 0);
  const rtc = await remoteRtc();
  const factory = await rtc.loadNodeRtcFactory({ routeTargets: [] });
  assert.equal(typeof factory?.create, "function");
});

