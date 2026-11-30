import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { launchAgentPlist, systemdServiceUnit } from "../dist/service-manager.js";
import { temporary } from "./helpers.ts";

const run = promisify(execFile);
const options = { node: process.execPath, cli: "/Applications/Link & Host/dist/cli.js",
  dataDir: "/Users/test/Link <data>", args: ["--local-only", "--harnesses", "codex,dsh"], path: "/usr/bin:/usr/local/bin", cwd: "/Users/test" };

test("launchd plist has correctly escaped arguments and can be parsed by plutil", async t => {
  const target = join(await temporary(t), "test.plist");
  const plist = launchAgentPlist(options);
  assert.match(plist, /com\.onepersonlab\.link-host/);
  assert.match(plist, /\/Applications\/Link &amp; Host\/dist\/cli.js/);
  assert.match(plist, /&lt;data&gt;/);
  assert.match(plist, /ProgramArguments/);
  assert.match(plist, /WorkingDirectory/);
  assert.match(plist, /<key>StandardOutPath<\/key><string>\/Users\/test\/Link &lt;data&gt;\/host.log<\/string>/);
  assert.match(plist, /<key>StandardErrorPath<\/key><string>\/Users\/test\/Link &lt;data&gt;\/host.log<\/string>/);
  await writeFile(target, plist);
  if (process.platform === "darwin") {
    const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", target]);
    const parsed = JSON.parse(stdout);
    assert.deepEqual(parsed.ProgramArguments, [options.node, options.cli, "start", "--data-dir", options.dataDir, ...options.args]);
    assert.equal(parsed.StandardOutPath, join(options.dataDir, "host.log"));
    assert.equal(parsed.StandardErrorPath, parsed.StandardOutPath);
  }
});

test("systemd user unit quotes arguments and escapes expansion syntax", () => {
  const service = systemdServiceUnit({ ...options, dataDir: '/home/user/%n $TEST "host"' });
  assert.ok(service.includes('"/home/user/%%n $$TEST \\"host\\""'));
  assert.match(service, /^ExecStart=.* "--local-only" "--harnesses" "codex,dsh"$/m);
  assert.match(service, /^WorkingDirectory=\/Users\/test$/m);
  assert.match(service, /^Environment="PATH=\/usr\/bin:\/usr\/local\/bin"$/m);
  assert.match(service, /^WantedBy=default\.target$/m);
  assert.match(service, /^UMask=0077$/m);
});

