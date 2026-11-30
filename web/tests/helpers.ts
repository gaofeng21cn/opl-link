import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { TestContext } from "node:test";
import type { Socket } from "node:net";

export async function listen(t: TestContext, server: Server, scheme = "http") {
  const sockets = new Set<Socket>();
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  return scheme + "://127.0.0.1:" + address.port;
}

export function mockUpstream(handler: (req: IncomingMessage, res: ServerResponse, body: any) => Promise<void> | void) {
  return createServer(async (req, res) => {
    try {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(chunk);
      const bytes = Buffer.concat(parts);
      await handler(req, res, bytes.length ? JSON.parse(bytes.toString("utf8")) : undefined);
    } catch (error) {
      respond(res, 500, { error: String(error) });
    }
  });
}

export function respond(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

export async function eventually<T>(fn: () => Promise<T | undefined>, timeout = 7000): Promise<T> {
  const until = Date.now() + timeout;
  do {
    const result = await fn();
    if (result !== undefined) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < until);
  throw new Error("Condition did not become ready");
}
