import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { temporary } from "./helpers.ts";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

test("compiled daemon exposes owner-only IPC and a loopback pairing lifecycle", { timeout: 10_000 }, async t => {
  const directory = await temporary(t);
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));

  const args = ["start", "--data-dir", directory, "--harnesses", "antigravity-desktop", "--local-only", "--direct-port", String(port)];
  const options = { cwd: directory, env: { ...process.env, ANTIGRAVITY_HOME: directory }, timeout: 5000 };
  const daemon = spawn(process.execPath, [cli, ...args], options);
  const exit = once(daemon, "close");
  t.after(async () => {
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill();
    await exit;
  });
  daemon.stderr.resume();
  await Promise.race([
    once(daemon.stdout, "data"),
    exit.then(([code]) => { throw new Error("Host stopped before starting: " + code); })
  ]);
  async function command(...args: string[]) {
    const result = await run(process.execPath, [cli, ...args, "--data-dir", directory, "--json"], options);
    return JSON.parse(result.stdout);
  }
  const socket = await stat(join(directory, "control.sock"));
  assert.ok(socket.isSocket());
  assert.equal(socket.mode & 0o777, 0o600);
  const status = await command("status", "--live");
  assert.equal(status.running, true);
  assert.equal(status.relay.status, "disabled");
  assert.equal(status.harnesses[0].id, "antigravity-desktop");
  await assert.rejects(run(process.execPath, [cli, ...args], options), /already owns this data directory/);

  const pairing = await command("pair");
  const endpoint = new URL(pairing.endpoint);
  assert.equal(endpoint.hostname, "127.0.0.1");
  const response = await fetch(new URL("/api/link/claim", endpoint), { method: "POST", body: JSON.stringify({ code: pairing.code, deviceName: "Fixture phone" }) });
  assert.equal(response.status, 200);
  const claim = await response.json();
  const before = await command("devices");
  assert.equal(before.devices[0].id, claim.device.id);
  assert.equal(before.devices[0].tokenHash, undefined);
  await command("revoke", claim.device.id);
  assert.equal((await command("devices")).devices.length, 0);
  const bootstrap = await fetch(new URL("/api/link/bootstrap", endpoint), { headers: { authorization: "Bearer " + claim.token } });
  assert.equal(bootstrap.status, 401);
  await bootstrap.body?.cancel();
  daemon.kill();
  assert.deepEqual(await exit, [0, null]);
  assert.equal((await command("status")).running, false);
});

