#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer as http, type Server } from "node:http";
import { createServer as https } from "node:https";
import { hostname, homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { AntigravityCliAdapter } from "./adapters/antigravity-cli.js";
import { AntigravityDesktopAdapter } from "./adapters/antigravity-desktop.js";
import { CodexAdapter } from "./adapters/codex.js";
import { DshAdapter } from "./adapters/dsh.js";
import { createLinkCompanion, readDeviceState } from "./companion.js";
import { createControlServer, invokeControl } from "./control.js";
import { CREDENTIAL_FILE, createLinkInternet, LINK_SERVICE_ORIGIN, relayOrigin } from "./internet.js";
import type { LinkHandler } from "./loopback.js";
import { MultiHarnessRouter } from "./router.js";
import { errorCode } from "./runtime.js";
import { manageService, type ServiceAction } from "./service-manager.js";
import { fields, LinkError, required } from "./types.js";

const HARNESS_IDS = ["codex", "antigravity-cli", "antigravity-desktop", "dsh"];
const SERVICE_ACTIONS = ["install", "uninstall", "start", "stop", "restart", "status"];
const isOffline = (error: unknown) => ["ENOENT", "ECONNREFUSED"].includes(errorCode(error) ?? "");

const help = [
  "Usage: opl-link-host <command> [options]",
  "",
  "  start [--data-dir PATH] [--harnesses IDS] [--relay ORIGIN] [--local-only] [--direct-port PORT]",
  "  status [--data-dir PATH] [--json] [--live]",
  "  pair [--data-dir PATH] [--json]",
  "  devices [--data-dir PATH] [--json]",
  "  revoke DEVICE_ID [--data-dir PATH]",
  "  service <install|uninstall|start|stop|restart|status> [start options]",
  "",
  "Harness IDs: " + HARNESS_IDS.join(", "),
  "Default data directory: ~/.opl-link-host",
  "With --local-only, --direct-port binds debug HTTP to 127.0.0.1.",
  "For direct HTTPS, set OPL_LINK_DIRECT_CERT, OPL_LINK_DIRECT_KEY and OPL_LINK_DIRECT_ORIGIN."
].join("\n");

function chooseHarnesses(value: string | undefined) {
  const ids = value ? value.split(",").map(id => id.trim()) : HARNESS_IDS;
  if (ids.some(id => !HARNESS_IDS.includes(id))) throw new LinkError("invalid_link_harness", "Choose supported Harness IDs");
  return [...new Set(ids)];
}
function makeHarnesses(ids: string[], cwd: string) {
  return ids.map(id => {
    if (id === "codex") return new CodexAdapter({ cwd });
    if (id === "antigravity-cli") return new AntigravityCliAdapter({ cwd });
    if (id === "antigravity-desktop") return new AntigravityDesktopAdapter();
    return new DshAdapter({ cwd });
  });
}
async function detectors(adapters: ReturnType<typeof makeHarnesses>) {
  return Promise.all(adapters.map(async adapter => {
    const detected = await adapter.detect();
    const descriptor = adapter.descriptor();
    const statusDetail = descriptor.id === "antigravity-desktop" && "found" in detected && detected.found
      ? "Desktop transcript directory detected" : descriptor.statusDetail;
    return { ...descriptor, ...detected, statusDetail };
  }));
}
function portNumber(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new LinkError("invalid_link_port", "Choose a valid direct port");
  return Number(value);
}

async function directListener(port: number | undefined, localOnly: boolean, handle: LinkHandler) {
  if (port === undefined) return;
  const key = process.env.OPL_LINK_DIRECT_KEY;
  const cert = process.env.OPL_LINK_DIRECT_CERT;
  const origin = process.env.OPL_LINK_DIRECT_ORIGIN;
  const listener: Parameters<typeof http>[1] = (req, res) => {
    void handle(req, res).catch(() => res.destroy());
  };
  let server: Server;
  let endpoint: string;
  let debugLoopback = false;
  let bind: string;
  if (key && cert && origin) {
    endpoint = relayOrigin(origin) + "/";
    server = https({ key: await readFile(key), cert: await readFile(cert) }, listener);
    bind = process.env.OPL_LINK_DIRECT_BIND || "0.0.0.0";
  } else {
    if (!localOnly || key || cert || origin) throw new LinkError("link_https_required", "Configure a trusted certificate, key and HTTPS origin for direct access");
    endpoint = "http://127.0.0.1:" + port + "/";
    bind = "127.0.0.1";
    debugLoopback = true;
    server = http(listener);
  }
  return { endpoint, debugLoopback,
    listen: () => new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, bind, () => { server.off("error", reject); resolve(); });
    }),
    close: async () => {
      const finished = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await finished;
    }
  };
}

interface Config { directory: string; ids: string[]; origin: string; localOnly: boolean; port?: number }
async function start(config: Config) {
  const cwd = process.cwd();
  const adapters = makeHarnesses(config.ids, cwd);
  const router = new MultiHarnessRouter(adapters, cwd);
  let companion: Awaited<ReturnType<typeof createLinkCompanion>> | undefined;
  let direct: Awaited<ReturnType<typeof directListener>>;
  let internet: Awaited<ReturnType<typeof createLinkInternet>> | undefined;
  let stopping = false;
  let live = false;
  let wake!: () => void;
  const finished = new Promise<void>(resolve => { wake = resolve; });
  const signal = () => { stopping = true; wake(); };
  process.once("SIGTERM", signal);
  process.once("SIGINT", signal);
  const handle: LinkHandler = async (req, res, peer) => {
    if (!companion || stopping) { res.writeHead(503); res.end(); return; }
    await companion.handle(req, res, peer);
  };
  let control: Awaited<ReturnType<typeof createControlServer>> | undefined;
  try {
    control = await createControlServer(config.directory, async request => {
      if (!companion || stopping) throw new LinkError("link_control_starting", "Host control is starting", 503);
      if (request.command === "status") {
        const found = await detectors(adapters);
        return { running: true, ready: live, pid: process.pid, dataDir: config.directory, cwd,
          direct: direct?.endpoint ?? null, relay: { origin: config.origin, ...(internet?.status() ?? { status: "disabled" }) },
          pairedDevices: companion.readDevices().devices.length, harnesses: found };
      }
      if (request.command === "pair") return companion.createPairing();
      if (request.command === "devices") return companion.readDevices();
      if (request.command === "revoke") return companion.revokeDevice(required(request.id, "deviceId"));
      throw new LinkError("invalid_link_control", "Unknown control command");
    });
    direct = await directListener(config.port, config.localOnly, handle);
    if (!config.localOnly) internet = await createLinkInternet({ dataDir: config.directory, origin: config.origin, handle,
      hostName: process.env.OPL_LINK_HOST_NAME || hostname() });
    companion = await createLinkCompanion({ hostCore: router, dataDir: config.directory, direct,
      internet, hostName: process.env.OPL_LINK_HOST_NAME || hostname() });
    if (stopping) return;
    await direct?.listen();
    void internet?.start();
    await router.start();
    live = true;
    if (!stopping) console.log("OPL Link Host is running. Owner control socket: " + control.path);
    await finished;
  } finally {
    stopping = true;
    process.off("SIGTERM", signal);
    process.off("SIGINT", signal);
    const results = await Promise.allSettled([control?.close(), direct?.close(), companion?.close(), internet?.close(), router.stop()]);
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
}

async function status(config: Config, live: boolean) {
  for (let attempt = 0; attempt < (live ? 10 : 1); attempt++) {
    try { return await invokeControl(config.directory, { command: "status" }); }
    catch (error) {
      if (!isOffline(error) && !["link_control_starting", "link_control_socket_invalid"].includes(errorCode(error) ?? "")) throw error;
      if (live && attempt < 9) { await delay(100); continue; }
      if (live) throw new LinkError("link_daemon_not_running", "No running Host daemon was found", 503);
    }
  }
  const state = await readDeviceState(config.directory);
  const found = await detectors(makeHarnesses(config.ids, process.cwd()));
  const credential = await stat(join(config.directory, CREDENTIAL_FILE)).catch(() => undefined);
  return { running: false, dataDir: config.directory, relay: { origin: config.origin,
    status: config.localOnly ? "disabled" : "stopped", credentialFilePresent: credential?.isFile() === true },
  pairedDevices: state?.devices.filter(device => !device.revokedAt && Date.parse(device.expiresAt) > Date.now()).length ?? 0,
  harnesses: found.map(item => ({ ...item, online: false })) };
}

export async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    help: { type: "boolean", short: "h" }, json: { type: "boolean" }, live: { type: "boolean" },
    "data-dir": { type: "string" }, harnesses: { type: "string" }, relay: { type: "string" },
    "local-only": { type: "boolean" }, "direct-port": { type: "string" }
  } });
  const [command, argument, ...extra] = positionals;
  if (!command || command === "help" || values.help) { console.log(help); return; }
  if (extra.length || (argument && command !== "service" && command !== "revoke")) throw new LinkError("invalid_link_cli", "Unexpected argument");
  const config: Config = {
    directory: resolve(values["data-dir"] ?? process.env.OPL_LINK_HOST_DATA_DIR ?? join(homedir(), ".opl-link-host")),
    ids: chooseHarnesses(values.harnesses), origin: relayOrigin(values.relay ?? LINK_SERVICE_ORIGIN),
    localOnly: Boolean(values["local-only"]), port: portNumber(values["direct-port"])
  };
  const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  const control = (command: string, data = {}) => invokeControl(config.directory, { command, ...data }).catch(error => {
    if (isOffline(error)) throw new LinkError("link_daemon_not_running", "Start the OPL Link Host daemon first", 503);
    throw error;
  });
  switch (command) {
    case "start": await start(config); return;
    case "status": {
      const result = fields(await status(config, Boolean(values.live)));
      if (values.json) json(result);
      else {
        console.log("OPL Link Host " + (result.running ? "running" : "stopped"));
        console.log("Relay " + fields(result.relay).status + " · paired devices " + result.pairedDevices);
        for (const item of Array.isArray(result.harnesses) ? result.harnesses : []) {
          console.log(item.id + "  " + item.mode + "  " + (item.statusDetail ?? item.binary ?? item.home));
        }
      }
      return;
    }
    case "pair": {
      const pairing = fields(await control("pair"));
      if (values.json) json(pairing);
      else {
        console.log(String(pairing.pairingURL));
        console.log("Host fingerprint " + pairing.hostFingerprint);
        console.log("Expires " + pairing.expiresAt);
      }
      return;
    }
    case "devices": {
      const value = fields(await control("devices"));
      if (values.json) json(value);
      else for (const device of Array.isArray(value.devices) ? value.devices : []) console.log(device.id + "\t" + device.name);
      return;
    }
    case "revoke": json(await control("revoke", { id: required(argument, "deviceId") })); return;
    case "service": {
      if (!argument || !SERVICE_ACTIONS.includes(argument)) throw new LinkError("invalid_link_cli", "Choose a service action");
      const serviceArgs = [
        ...(values.harnesses ? ["--harnesses", config.ids.join(",")] : []),
        ...(values.relay ? ["--relay", config.origin] : []),
        ...(config.localOnly ? ["--local-only"] : []),
        ...(config.port === undefined ? [] : ["--direct-port", String(config.port)])
      ];
      json(await manageService(argument as ServiceAction, { node: process.execPath, cli: fileURLToPath(import.meta.url),
        dataDir: config.directory, cwd: process.cwd(), path: process.env.PATH, args: serviceArgs }));
      return;
    }
    default: throw new LinkError("invalid_link_cli", "Unknown command. Use --help.");
  }
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => "") === fileURLToPath(import.meta.url)) {
  try { await main(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : "OPL Link Host failed");
    process.exitCode = 1;
  }
}
