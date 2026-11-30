import { chmod, lstat, realpath, unlink } from "node:fs/promises";
import { lstatSync, unlinkSync } from "node:fs";
import { createServer, connect, type Socket } from "node:net";
import { join } from "node:path";
import { errorCode, privateDirectory } from "./runtime.js";
import { fields, LinkError, string, type Fields } from "./types.js";

type Handler = (request: Fields) => Promise<unknown>;
export const CONTROL_SOCKET = "control.sock";
const START_CONFLICT = () => new LinkError("link_daemon_running", "Host daemon already owns this data directory", 409);

async function socketPath(directory: string) {
  if (process.platform === "win32") throw new LinkError("link_platform_unsupported", "Owner control sockets are available on macOS and Linux");
  const physical = await realpath(directory);
  return join(physical, CONTROL_SOCKET);
}

export async function invokeControl(directory: string, request: Fields, timeout = 12_000): Promise<unknown> {
  const path = await socketPath(directory);
  const info = await lstat(path);
  if (!info.isSocket() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600) {
    throw new LinkError("link_control_socket_invalid", "Private daemon control socket is unavailable", 503);
  }
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    let data = "";
    const timer = setTimeout(() => socket.destroy(new LinkError("link_control_timeout", "Host control request timed out", 504)), timeout);
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      data += chunk;
      if (data.length > 1024 * 1024) socket.destroy(new Error("Control response exceeds limit"));
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      if (!data) { reject(new LinkError("link_control_unavailable", "Host control socket closed", 503)); return; }
      try {
        const reply = fields(JSON.parse(data));
        if (reply.ok === true) resolve(reply.value);
        else reject(new LinkError(string(reply.code) || "link_control_failed", string(reply.message) || "Host control request failed"));
      } catch (error) { reject(error); }
    });
  });
}

async function canConnect(path: string) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = connect(path);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", error => {
      if (["ECONNREFUSED", "ENOENT"].includes(errorCode(error) ?? "")) resolve(false);
      else reject(error);
    });
    socket.setTimeout(1000, () => { socket.destroy(); reject(START_CONFLICT()); });
  });
}

export async function createControlServer(directory: string, handle: Handler) {
  await privateDirectory(directory);
  const path = await socketPath(directory);
  let ready = false;
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.setEncoding("utf8");
    socket.setTimeout(20_000, () => socket.destroy());
    socket.on("error", () => {});
    socket.once("close", () => clients.delete(socket));
    let data = "";
    const read = (chunk: string) => {
      data += chunk;
      if (data.length > 16 * 1024) { socket.destroy(); return; }
      const newline = data.indexOf("\n");
      if (newline < 0) return;
      socket.off("data", read);
      void Promise.resolve().then(() => {
        if (!ready) throw new LinkError("link_control_starting", "Host control is starting", 503);
        return handle(fields(JSON.parse(data.slice(0, newline))));
      }).then(value => socket.end(JSON.stringify({ ok: true, value })))
        .catch(error => socket.end(JSON.stringify({ ok: false,
          code: error instanceof LinkError ? error.code : "link_control_failed",
          message: error instanceof LinkError ? error.message : "Host control request failed" })));
    };
    socket.on("data", read);
  });
  const listen = () => new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => reject(error);
    server.once("error", fail);
    server.listen(path, () => { server.off("error", fail); resolve(); });
  });
  try { await listen(); }
  catch (error) {
    if (errorCode(error) !== "EADDRINUSE") throw error;
    const old = await lstat(path).catch(() => undefined);
    if (old && (!old.isSocket() || old.uid !== process.getuid?.() || await canConnect(path))) throw START_CONFLICT();
    if (old) {
      try {
        const present = lstatSync(path);
        if (present.ino !== old.ino || present.dev !== old.dev) throw START_CONFLICT();
        unlinkSync(path);
      } catch (failure) { if (errorCode(failure) !== "ENOENT") throw failure; }
    }
    try { await listen(); }
    catch (failure) { if (errorCode(failure) === "EADDRINUSE") throw START_CONFLICT(); throw failure; }
  }
  try { await chmod(path, 0o600); ready = true; }
  catch (error) { server.close(); await unlink(path).catch(() => {}); throw error; }
  return {
    path,
    async close() {
      ready = false;
      for (const socket of clients) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

