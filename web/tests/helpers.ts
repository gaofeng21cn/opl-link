import { createHash, generateKeyPairSync, randomBytes, sign as rsaSign } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { TestContext } from "node:test";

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
      const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      const parsed = !bytes.length
        ? undefined
        : contentType === "application/x-www-form-urlencoded"
          ? Object.fromEntries(new URLSearchParams(bytes.toString("utf8")).entries())
          : JSON.parse(bytes.toString("utf8"));
      await handler(req, res, parsed);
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

const testRsaPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const oidcPublicJwk = { ...testRsaPair.publicKey.export({ format: "jwk" }), kid: "fixture-oidc-rs256", alg: "RS256", use: "sig" };

export interface MockOidcCloudOptions {
  relayOrigin: string;
  actorId?: string;
  email?: string;
  omitIdTokenEmail?: boolean;
  clientId?: string;
  expectedSecret?: string;
  accessTokenExpiresInSec?: number;
  grantSoon?: boolean;
  grantStatus?: number;
  deskGrantStatus?: number;
  deskOrigin?: string;
  relayDataEnabled?: boolean;
  grantTokenOverride?: string;
  accountSummaryStatus?: number;
  accountSummaryBody?: Record<string, unknown>;
}

export async function listenMockOidcCloud(t: TestContext, opts: MockOidcCloudOptions) {
  const actorId = opts.actorId ?? "42";
  const email = opts.email ?? "fixture@example.test";
  const clientId = opts.clientId ?? "opl-link-web";
  const expectedSecret = opts.expectedSecret ?? "test-oidc-client-secret";
  const codes = new Map<string, { redirectUri: string; codeChallenge: string; nonce: string }>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  let grants = 0;
  let tokenRefreshes = 0;
  let cloudOrigin = "";

  function buildIdToken(nonce: string) {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: oidcPublicJwk.kid })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
      iss: cloudOrigin,
      sub: actorId,
      aud: clientId,
      iat: nowSec,
      exp: nowSec + 900,
      nonce,
      ...(opts.omitIdTokenEmail ? {} : { email }),
    })).toString("base64url");
    const sig = rsaSign("RSA-SHA256", Buffer.from(`${header}.${payload}`, "ascii"), testRsaPair.privateKey).toString("base64url");
    return `${header}.${payload}.${sig}`;
  }

  cloudOrigin = await listen(t, mockUpstream((req, res, body) => {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && parsedUrl.pathname === "/.well-known/jwks.json") {
      return respond(res, 200, { keys: [oidcPublicJwk] });
    }
    if (req.method === "POST" && parsedUrl.pathname === "/oauth2/token") {
      if (body?.client_id !== clientId || body?.client_secret !== expectedSecret) {
        return respond(res, 401, { error: "invalid_client" });
      }
      if (body.grant_type === "authorization_code") {
        const record = codes.get(body.code);
        codes.delete(body.code);
        if (!record || record.redirectUri !== body.redirect_uri) {
          return respond(res, 400, { error: "invalid_grant" });
        }
        const computed = createHash("sha256").update(String(body.code_verifier ?? ""), "utf8").digest("base64url");
        if (computed !== record.codeChallenge) {
          return respond(res, 400, { error: "invalid_grant" });
        }
        const at = "fixture-oidc-access-" + randomBytes(8).toString("hex");
        const rt = "fixture-oidc-refresh-" + randomBytes(8).toString("hex");
        accessTokens.add(at);
        refreshTokens.add(rt);
        return respond(res, 200, {
          token_type: "Bearer",
          access_token: at,
          refresh_token: rt,
          id_token: buildIdToken(record.nonce),
          expires_in: opts.accessTokenExpiresInSec ?? 900,
        });
      }
      if (body.grant_type === "refresh_token") {
        if (!refreshTokens.has(body.refresh_token)) {
          return respond(res, 400, { error: "invalid_grant" });
        }
        refreshTokens.delete(body.refresh_token);
        tokenRefreshes++;
        const at = "fixture-oidc-renewed-" + randomBytes(8).toString("hex");
        const rt = "fixture-oidc-rotated-" + randomBytes(8).toString("hex");
        accessTokens.add(at);
        refreshTokens.add(rt);
        return respond(res, 200, {
          token_type: "Bearer",
          access_token: at,
          refresh_token: rt,
          expires_in: 900,
        });
      }
      return respond(res, 400, { error: "unsupported_grant_type" });
    }
    if (req.method === "GET" && parsedUrl.pathname === "/oauth2/userinfo") {
      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!accessTokens.has(token)) return respond(res, 401, { error: "invalid_token" });
      return respond(res, 200, { sub: actorId, email });
    }
    if (req.method === "GET" && parsedUrl.pathname === "/api/v2/client/account-summary") {
      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!accessTokens.has(token)) return respond(res, 401, { error: "invalid_token" });
      if (opts.accountSummaryStatus && opts.accountSummaryStatus !== 200) {
        return respond(res, opts.accountSummaryStatus, { error: "account_summary_unavailable" });
      }
      return respond(res, 200, opts.accountSummaryBody ?? {
        account: { actorId, email, emailVerified: true, name: "Owner", role: "owner" },
        oplLimits: { relay_data_enabled: opts.relayDataEnabled ?? true },
        origins: {
          cloud: "https://cloud.medopl.com",
          gateway: "https://gateway.medopl.com",
          link: "https://link.medopl.com",
          status: "https://status.medopl.com",
        },
        entitlements: {
          linkRemote: { available: true, enabled: true, origin: opts.relayOrigin },
          linkRelay: { available: true, enabled: opts.relayDataEnabled ?? true, turnEnabled: true },
        },
        gateway: { available: false, reasonCode: "session_required_for_gateway_wallet" },
        cloudWorkspaces: { available: false, reasonCode: "session_required_for_workspaces", items: [] },
      });
    }
    if (req.method === "POST" && parsedUrl.pathname === "/api/v2/client/service-grant") {
      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!accessTokens.has(token)) return respond(res, 401, { error: "unauthorized" });
      if (body?.service === "opl_desk" && body?.scope === "device:sync") {
        if (opts.deskGrantStatus) {
          return respond(res, opts.deskGrantStatus, { error: opts.deskGrantStatus >= 500 ? "unavailable" : "service_not_entitled" });
        }
        grants++;
        return respond(res, 200, {
          service: "opl_desk",
          enabled: true,
          actor_id: actorId,
          origin: opts.deskOrigin ?? "https://desk.medopl.com",
          grant_token: "fixture-desk-grant-" + grants,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (body?.service !== "link_relay" || body?.scope !== "device:enroll") {
        return respond(res, 400, { error: "invalid_request" });
      }
      if (opts.grantStatus) {
        return respond(res, opts.grantStatus, { error: opts.grantStatus >= 500 ? "unavailable" : "service_not_entitled" });
      }
      grants++;
      return respond(res, 200, {
        service: "link_relay",
        enabled: true,
        actor_id: actorId,
        origin: opts.relayOrigin,
        grant_token: opts.grantTokenOverride ?? ("fixture-grant-" + grants),
        ...(opts.relayDataEnabled !== undefined
          ? { limits: { relay_data_enabled: opts.relayDataEnabled, turn_enabled: opts.relayDataEnabled } }
          : {}),
        expires_at: new Date(Date.now() + (opts.grantSoon && grants === 1 ? 15_000 : 60_000)).toISOString(),
      });
    }
    respond(res, 404, {});
  }));

  function issueAuthCode(authorizeLocation: string): { code: string; state: string; redirectUri: string } {
    const authUrl = new URL(authorizeLocation);
    if (authUrl.origin !== cloudOrigin || authUrl.pathname !== "/oauth2/authorize") {
      throw new Error(`Unexpected authorize URL: ${authorizeLocation}`);
    }
    const redirectUri = authUrl.searchParams.get("redirect_uri") ?? "";
    const state = authUrl.searchParams.get("state") ?? "";
    const nonce = authUrl.searchParams.get("nonce") ?? "";
    const codeChallenge = authUrl.searchParams.get("code_challenge") ?? "";
    const method = authUrl.searchParams.get("code_challenge_method") ?? "";
    const scope = authUrl.searchParams.get("scope") ?? "";
    if (method !== "S256" || !scope.includes("offline_access") || !redirectUri || !state || !nonce || !codeChallenge) {
      throw new Error("Invalid OIDC authorize query parameters");
    }
    const code = "fixture-code-" + randomBytes(8).toString("hex");
    codes.set(code, { redirectUri, codeChallenge, nonce });
    return { code, state, redirectUri };
  }

  return {
    cloudOrigin,
    issueAuthCode,
    stats: () => ({ grants, tokenRefreshes }),
  };
}
