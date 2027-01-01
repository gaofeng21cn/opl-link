import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, lstatSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { Gateway } from '../vendor/dsh-remote/apps/server/src/gateway.js';
import { Store, ApiError, hash } from '../vendor/dsh-remote/apps/server/src/store.js';
import { Logger } from '../vendor/dsh-remote/apps/server/src/logger.js';
import { buildIceServers, parseIceConfig, type IceConfig } from '../vendor/dsh-remote/apps/server/src/ice.js';
import { requireHostGrant, type TransportPolicy } from './grant-control.js';
import { CLIENT_OWNER_QUIET_MS, disconnectExpiredPeers } from './role-heartbeat.js';
import { CloudGrantVerifier, type CloudGrantConfig } from './cloud-grant.js';
import { hostDeviceDescriptorSchema, clientDeviceDescriptorSchema, deviceRegistrationRequestSchema, deviceRefreshRequestSchema, parseWireJson, type AccountDeviceDescriptor } from '../vendor/dsh-remote/packages/protocol/src/index.js';
import { createPushForwarder, pushRequestSchema, type APNsConfig, type APNsSender } from './push.js';
import { UsageTelemetryReporter } from './usage-telemetry.js';

const SCOPE = /^[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 16 * 1024;
const MAX_GATEWAY_BODY = 1024 * 1024;
const INVITATION_TTL = 120_000;
const pushTokenBindingSchema = z.object({
  clientDeviceId: z.string().min(1).max(64),
  hostDeviceId: z.string().min(1).max(64),
  sandbox: z.boolean().optional(),
  updatedAt: z.number().int().positive(),
}).strict();
const metaSchema = z.object({
  version: z.literal(1),
  grants: z.record(z.string(), z.string()),
  invitations: z.record(z.string(), z.object({
    id: z.string().uuid(),
    hostDeviceId: z.string(),
    expiresAt: z.number().int().positive(),
    usedBy: z.string().optional(),
    usedSignature: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  })),
  pushTokens: z.record(z.string(), pushTokenBindingSchema).optional(),
}).strict();
const accountAccessSchema = z.object({
  version: z.literal(1),
  hosts: z.record(z.string(), z.literal(true)),
  grants: z.record(z.string(), z.object({ hostDeviceId: z.string(), active: z.boolean() }).strict()),
}).strict();
const transportPolicySchema = z.object({
  version: z.literal(1),
  relayDataEnabled: z.boolean(),
  turnEnabled: z.boolean(),
}).strict();
const accountEnrollmentSchema = z.object({
  hostDeviceId: z.string().min(1).max(36).regex(/^[0-9A-Za-z-]+$/),
  device: clientDeviceDescriptorSchema,
}).strict();
type Meta = z.infer<typeof metaSchema>;
type AccountAccess = z.infer<typeof accountAccessSchema>;
type StoredTransportPolicy = z.infer<typeof transportPolicySchema>;
type Credentials = ReturnType<Store['register']>;
type EnrollmentResponse = Credentials & { serverUrl: string; accountScope: string; hostDeviceId: string };
interface CachedEnrollment { signature: string; expiresAt: number; response: EnrollmentResponse }
interface Hub {
  scope: string; store: Store; gateway: Gateway; transport: Server;
  meta: Meta; metaFile: string; sockets: Set<Duplex>; lastUsed: number;
  accountAccess: AccountAccess; accountAccessFile: string;
  transportPolicy: StoredTransportPolicy; transportPolicyFile: string;
  enrollmentResponses: Map<string, CachedEnrollment>;
}

export interface RelayConfig {
  publicOrigin: string;
  dataDir: string;
  serverSecret: Uint8Array;
  gatewayOrigin?: string;
  gatewayFetch?: (url: string, init: RequestInit) => Promise<Response>;
  cloudGrant?: CloudGrantConfig;
  maxAccounts?: number;
  maxConnections?: number;
  maxConnectionsPerAccount?: number;
  logLevel?: 'info' | 'warn' | 'error' | 'silent';
  ice?: IceConfig;
  allowedWebOrigins?: string[];
  /** Programmatic test harness only. The production executable never enables it. */
  allowInsecureLoopbackForTests?: boolean;
  push?: { config?: APNsConfig; sender?: APNsSender; now?: () => number };
  telemetry?: { url: string; token: string; serviceId?: string; reporterId?: string; flushIntervalMs?: number; fetch?: typeof fetch; now?: () => number };
}

function origin(value: string, allowLoopback = false): string {
  const u = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !(allowLoopback && loopback && u.protocol === 'http:')) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('A trusted HTTPS origin is required.');
  return u.origin;
}
function limit(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error('Invalid service limit.');
  return value;
}
function json(res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(value));
}
function apiError(code: string, status = 400): ApiError { return new ApiError(code, status); }
function rejectSocket(socket: Duplex, status = 403): void { socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); }
function atomicJson(file: string, value: unknown): void {
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
}
function noDuplicateHeaders(req: IncomingMessage): void {
  const seen = new Set<string>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!.toLowerCase();
    if (!['authorization', 'x-opl-account', 'origin', 'content-length', 'sec-websocket-protocol'].includes(name)) continue;
    if (seen.has(name)) throw apiError('INVALID_MESSAGE');
    seen.add(name);
  }
}
function bearer(req: IncomingMessage): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer [^\s]{16,8192}$/.test(header)) throw apiError('AUTH_REQUIRED', 401);
  return header.slice(7);
}
async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let total = 0;
  for await (const chunk of req) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += value.byteLength;
    if (total > MAX_BODY) throw apiError('PAYLOAD_TOO_LARGE', 413);
    chunks.push(value);
  }
  try { return parseWireJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw apiError('INVALID_MESSAGE'); }
}
async function boundedResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw apiError('IDENTITY_UNAVAILABLE', 503);
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_GATEWAY_BODY) throw apiError('IDENTITY_UNAVAILABLE', 503);
      chunks.push(next.value);
    }
    return parseWireJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { throw apiError('IDENTITY_UNAVAILABLE', 503); }
  finally { await reader.cancel().catch(() => {}); }
}

/** One unchanged upstream Gateway/Store per account; no shared cross-account peer map. */
export function createRelayService(config: RelayConfig) {
  const publicOrigin = origin(config.publicOrigin, config.allowInsecureLoopbackForTests);
  const gatewayOrigin = origin(config.gatewayOrigin ?? 'https://gateway.medopl.com', config.allowInsecureLoopbackForTests);
  const allowedWebOrigins = new Set((config.allowedWebOrigins ?? []).map(value => origin(value, config.allowInsecureLoopbackForTests)));
  const cloudGrantVerifier = config.cloudGrant
    ? new CloudGrantVerifier({
        ...config.cloudGrant,
        allowInsecureLoopbackForTests: config.allowInsecureLoopbackForTests,
      })
    : null;
  const cloudGrantScopeOrigin = cloudGrantVerifier
    ? origin(config.cloudGrant?.scopeOrigin ?? gatewayOrigin, config.allowInsecureLoopbackForTests)
    : undefined;
  if (config.ice?.turnUsername !== undefined || config.ice?.turnPassword !== undefined) throw new Error('Static TURN credentials are not supported.');
  const ice = parseIceConfig({
    DSH_SERVER_STUN_URLS: (config.ice?.stunUrls ?? ['stun:stun.cloudflare.com:3478']).join(','),
    DSH_SERVER_TURN_URLS: config.ice?.turnUrls.join(','),
    DSH_SERVER_TURN_SECRET: config.ice?.turnSecret,
    DSH_SERVER_TURN_TTL_SECONDS: config.ice?.turnTtlSeconds.toString(),
  });
  if (ice.turnSecret !== undefined && Buffer.byteLength(ice.turnSecret) < 32) throw new Error('A TURN shared secret of at least 32 bytes is required.');
  if (config.serverSecret.byteLength < 32) throw new Error('A persistent server secret of at least 32 bytes is required.');
  const secret = Buffer.from(config.serverSecret);
  const maxAccounts = limit(config.maxAccounts, 256, 4096);
  const maxConnections = limit(config.maxConnections, 128, 16384);
  const perAccount = limit(config.maxConnectionsPerAccount, 16, 256);
  const dataDir = path.resolve(config.dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dataDir).isDirectory() || lstatSync(dataDir).isSymbolicLink()) throw new Error('Invalid data directory.');
  const accountDir = path.join(dataDir, 'accounts');
  mkdirSync(accountDir, { recursive: true, mode: 0o700 });
  if (lstatSync(accountDir).isSymbolicLink()) throw new Error('Invalid account directory.');
  const knownScopes = new Set(readdirSync(accountDir, { withFileTypes: true }).filter(x => x.isDirectory() && SCOPE.test(x.name)).map(x => x.name));
  if (knownScopes.size > maxAccounts) throw new Error('Stored account count exceeds service capacity.');
  const hubs = new Map<string, Hub>();
  const sockets = new Set<Duplex>();
  const requests = new Map<string, { count: number; until: number }>();
  let activeGatewayRequests = 0;
  let closed = false;
  const lifetime = new AbortController();
  const logger = new Logger('opl-link-relay', config.logLevel ?? 'info');
  const push = createPushForwarder(config.push);
  const scopeToActorId = new Map<string, string>();
  const usageTelemetry = config.telemetry
    ? new UsageTelemetryReporter({ ...config.telemetry, allowInsecureLoopbackForTests: config.allowInsecureLoopbackForTests }, scopeToActorId, logger)
    : undefined;
  const fetchIdentity = config.gatewayFetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 }, (req, res) => {
    void route(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return;
      const e = error instanceof ApiError ? error : error instanceof z.ZodError ? apiError('INVALID_MESSAGE') : apiError('INTERNAL_ERROR', 500);
      if (e.status === 429) res.setHeader('Retry-After', '60');
      json(res, e.status, { error: { code: e.code, message: e.code, retryable: e.status === 429 || e.status >= 500 } }, corsHeaders(req));
    });
  });
  function currentOrigin(): string {
    if (config.allowInsecureLoopbackForTests && new URL(publicOrigin).port === '0') {
      const address = server.address();
      if (address && typeof address === 'object') { const u = new URL(publicOrigin); u.port = String(address.port); return u.origin; }
    }
    return publicOrigin;
  }
  function corsHeaders(req: IncomingMessage): Record<string, string> {
    const requestOrigin = req.headers.origin;
    return typeof requestOrigin === 'string' && allowedWebOrigins.has(requestOrigin)
      ? { 'Access-Control-Allow-Origin': requestOrigin, Vary: 'Origin' }
      : {};
  }
  function rate(req: IncomingMessage, prefix: string, maximum: number): void {
    const now = Date.now();
    for (const [key, entry] of requests) if (entry.until <= now) requests.delete(key);
    const key = `${prefix}:${req.socket.remoteAddress ?? 'unknown'}`;
    let entry = requests.get(key);
    if (!entry) { if (requests.size >= 4096) throw apiError('RATE_LIMITED', 429); entry = { count: 0, until: now + 60_000 }; requests.set(key, entry); }
    if (++entry.count > maximum) throw apiError('RATE_LIMITED', 429);
  }
  function common(req: IncomingMessage): void {
    noDuplicateHeaders(req);
    if (closed) throw apiError('SERVICE_UNAVAILABLE', 503);
    const requestOrigin = req.headers.origin;
    const allowed = typeof requestOrigin === 'string' && allowedWebOrigins.has(requestOrigin);
    if (requestOrigin !== undefined && !allowed && requestOrigin !== currentOrigin()) throw apiError('AUTH_INVALID', 403);
    if (req.headers['sec-fetch-site'] === 'cross-site' && !allowed) throw apiError('AUTH_INVALID', 403);
  }
  function writeMeta(hub: Hub): void { atomicJson(hub.metaFile, hub.meta); }
  function saveAccountAccess(hub: Hub, next: AccountAccess): void {
    atomicJson(hub.accountAccessFile, next);
    hub.accountAccess = next;
  }
  function saveTransportPolicy(hub: Hub, next: TransportPolicy): void {
    if (hub.transportPolicy.relayDataEnabled === next.relayDataEnabled && hub.transportPolicy.turnEnabled === next.turnEnabled) return;
    const stored: StoredTransportPolicy = {
      version: 1,
      relayDataEnabled: next.relayDataEnabled,
      turnEnabled: next.turnEnabled,
    };
    atomicJson(hub.transportPolicyFile, stored);
    hub.transportPolicy = stored;
  }
  function cleanInvitations(hub: Hub): void {
    const now = Date.now(); let changed = false;
    for (const [key, item] of Object.entries(hub.meta.invitations)) if (item.expiresAt <= now) { delete hub.meta.invitations[key]; changed = true; }
    for (const [key, item] of hub.enrollmentResponses) if (item.expiresAt <= now) hub.enrollmentResponses.delete(key);
    if (changed) writeMeta(hub);
  }
  function loadHub(scope: string, create = false): Hub {
    if (!SCOPE.test(scope)) throw apiError('ACCOUNT_SCOPE_REQUIRED', 401);
    let hub = hubs.get(scope);
    if (hub) { hub.lastUsed = Date.now(); return hub; }
    if (!knownScopes.has(scope)) {
      if (!create) throw apiError('AUTH_INVALID', 401);
      if (knownScopes.size >= maxAccounts) throw apiError('CAPACITY_REACHED', 429);
    }
    const directory = path.join(accountDir, scope);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw apiError('STORE_UNAVAILABLE', 503);
    const stateFile = path.join(directory, 'state.json');
    const metaFile = path.join(directory, 'grants.json');
    const accountAccessFile = path.join(directory, 'account-access.json');
    const transportPolicyFile = path.join(directory, 'transport-policy.json');
    for (const file of [stateFile, metaFile, accountAccessFile, transportPolicyFile]) if (existsSync(file) && (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile())) throw apiError('STORE_UNAVAILABLE', 503);
    const meta = existsSync(metaFile) ? metaSchema.parse(JSON.parse(readFileSync(metaFile, 'utf8'))) : { version: 1 as const, grants: {}, invitations: {} };
    const accountAccess = existsSync(accountAccessFile) ? accountAccessSchema.parse(JSON.parse(readFileSync(accountAccessFile, 'utf8'))) : { version: 1 as const, hosts: {}, grants: {} };
    const transportPolicy = existsSync(transportPolicyFile) ? transportPolicySchema.parse(JSON.parse(readFileSync(transportPolicyFile, 'utf8'))) : { version: 1 as const, relayDataEnabled: true, turnEnabled: true };
    const password = createHmac('sha256', secret).update(`opl-link-store\0${scope}`).digest('base64url');
    const store = new Store(stateFile, scope, password);
    const transport = createServer(); // Mounted through public HTTP upgrade events; never listens on a port.
    const gatewayLogger = new Logger('gateway', config.logLevel ?? 'info', (_line, entry) => {
      const { remoteAddress: _address, ...meta } = entry.meta;
      const line = JSON.stringify({ ...entry, meta });
      if (entry.level === 'error') console.error(line);
      else if (entry.level === 'warn') console.warn(line);
      else console.info(line);
    });
    const gateway = new Gateway(transport, store, currentOrigin(), {
      logger: gatewayLogger, turnEnabled: ice.turnUrls.length > 0, heartbeatDisconnectMs: CLIENT_OWNER_QUIET_MS,
    });
    hub = { scope, store, gateway, transport, meta, metaFile, accountAccess, accountAccessFile, transportPolicy, transportPolicyFile, sockets: new Set(), lastUsed: Date.now(), enrollmentResponses: new Map() };
    const accountHub = hub;
    if (usageTelemetry) {
      const peers = gateway.peers;
      const originalSet = peers.set.bind(peers);
      const originalDelete = peers.delete.bind(peers);
      peers.set = ((deviceId, peer) => {
        const result = originalSet(deviceId, peer);
        usageTelemetry.trackPeer(scope, peer);
        return result;
      }) as typeof peers.set;
      peers.delete = ((deviceId: string) => {
        const peer = peers.get(deviceId);
        if (peer) usageTelemetry.finishPeer(peer);
        return originalDelete(deviceId);
      }) as typeof peers.delete;
      const closeGateway = gateway.close.bind(gateway);
      gateway.close = () => { usageTelemetry.finishScope(scope); closeGateway(); };
    }
    requireHostGrant(gateway, (clientId, hostId) => grantedHost(accountHub, clientId) === hostId, () => accountHub.transportPolicy);
    writeMeta(hub);
    knownScopes.add(scope); hubs.set(scope, hub);
    return hub;
  }
  function scopeFrom(req: IncomingMessage): string {
    const scope = req.headers['x-opl-account'];
    if (typeof scope !== 'string' || !SCOPE.test(scope)) throw apiError('ACCOUNT_SCOPE_REQUIRED', 401);
    return scope;
  }
  function upgradeScopeFrom(req: IncomingMessage): string {
    const accountScope = req.headers['x-opl-account'];
    const protocolHeader = req.headers['sec-websocket-protocol'];
    const prefix = 'opl-account.';
    const protocols = typeof protocolHeader === 'string' ? protocolHeader.split(',') : [];
    const protocolScopes = new Set(protocols.map(token => token.trim())
      .filter(token => token.startsWith(prefix)).map(token => token.slice(prefix.length)));
    if (protocolScopes.size > 1) throw apiError('AUTH_INVALID', 403);
    const [subprotocolScope] = protocolScopes;
    if (accountScope !== undefined && subprotocolScope !== undefined && accountScope !== subprotocolScope) throw apiError('AUTH_INVALID', 403);
    const scope = accountScope ?? subprotocolScope;
    if (scope === undefined) throw apiError('ACCOUNT_SCOPE_REQUIRED', 401);
    if (typeof scope !== 'string' || !SCOPE.test(scope)) throw apiError('AUTH_INVALID', 403);
    return scope;
  }
  function authenticated(req: IncomingMessage): { hub: Hub; device: ReturnType<Store['get']> } {
    const hub = loadHub(scopeFrom(req));
    const device = hub.store.authenticate(bearer(req));
    if (device.descriptor.role === 'client' && !grantedHost(hub, device.descriptor.deviceId)) throw apiError('AUTH_INVALID', 401);
    return { hub, device };
  }
  function describe(hub: Hub, value: ReturnType<Store['get']>) {
    return { ...value.descriptor, membershipId: `account:${hub.scope}`, online: hub.gateway.peers.has(value.descriptor.deviceId), lastSeenAt: value.lastSeenAt };
  }
  function grantedHost(hub: Hub, clientId: string): string | undefined {
    const accountGrant = hub.accountAccess.grants[clientId];
    if (!accountGrant) return hub.meta.grants[clientId];
    if (accountGrant.active && Object.hasOwn(hub.accountAccess.hosts, accountGrant.hostDeviceId)) return accountGrant.hostDeviceId;
    return undefined;
  }
  function peerAllowed(hub: Hub, source: AccountDeviceDescriptor, target: AccountDeviceDescriptor): boolean {
    if (source.role === target.role) return false;
    const host = source.role === 'host' ? source : target;
    const client = source.role === 'client' ? source : target;
    return grantedHost(hub, client.deviceId) === host.deviceId;
  }
  function setAccountHost(hub: Hub, hostId: string, enabled: boolean): void {
    if (Object.hasOwn(hub.accountAccess.hosts, hostId) === enabled) return;
    const hosts = { ...hub.accountAccess.hosts };
    if (enabled) {
      hosts[hostId] = true;
      saveAccountAccess(hub, { ...hub.accountAccess, hosts });
      return;
    }
    delete hosts[hostId];
    const grants = { ...hub.accountAccess.grants };
    const clients = Object.entries(grants).filter(([, grant]) => grant.hostDeviceId === hostId && grant.active);
    for (const [clientId, grant] of clients) grants[clientId] = { ...grant, active: false };
    saveAccountAccess(hub, { ...hub.accountAccess, hosts, grants });
    // Close every logical connection before an individual token-store write can fail.
    for (const [clientId] of clients) hub.gateway.disconnect(clientId, 'AUTH_INVALID');
    for (const [clientId] of clients) hub.store.invalidate(clientId);
  }
  function revokeClient(hub: Hub, clientId: string): void {
    let metaChanged = false;
    if (Object.hasOwn(hub.accountAccess.grants, clientId)) {
      const grants = { ...hub.accountAccess.grants };
      delete grants[clientId];
      saveAccountAccess(hub, { ...hub.accountAccess, grants });
    } else if (Object.hasOwn(hub.meta.grants, clientId)) {
      delete hub.meta.grants[clientId];
      metaChanged = true;
    }
    if (hub.meta.pushTokens) {
      for (const [token, binding] of Object.entries(hub.meta.pushTokens)) {
        if (binding.clientDeviceId === clientId) {
          delete hub.meta.pushTokens[token];
          metaChanged = true;
        }
      }
      if (Object.keys(hub.meta.pushTokens).length === 0) delete hub.meta.pushTokens;
    }
    if (metaChanged) writeMeta(hub);
    // Terminate live control/relay tunnels before token-store mutation can throw.
    hub.gateway.disconnect(clientId, 'AUTH_INVALID');
    try {
      hub.store.revoke(clientId);
    } catch (error) {
      if (!(error instanceof ApiError) || (error.code !== 'DEVICE_REVOKED' && error.code !== 'DEVICE_NOT_FOUND')) throw error;
    }
  }
  async function verifyGateway(req: IncomingMessage): Promise<{ scope: string; policy?: TransportPolicy }> {
    rate(req, 'identity', 60);
    const token = bearer(req);
    if (cloudGrantVerifier) {
      if (token.split('.').length === 3) {
        const verified = await cloudGrantVerifier.verify(token);
        if (verified) {
          const scope = createHmac('sha256', secret)
            .update(`opl-link-account\0${cloudGrantScopeOrigin}\0${verified.actorId}`)
            .digest('base64url');
          scopeToActorId.set(scope, verified.actorId);
          return {
            scope,
            policy: {
              relayDataEnabled: verified.relayDataEnabled,
              turnEnabled: verified.turnEnabled,
            },
          };
        }
      }
      if (config.cloudGrant?.allowGatewayFallback === false) {
        throw apiError('AUTH_INVALID', 401);
      }
    }
    if (activeGatewayRequests >= 16) throw apiError('RATE_LIMITED', 429);
    activeGatewayRequests++;
    try {
      const response = await fetchIdentity(`${gatewayOrigin}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]) });
      if (response.status === 401 || response.status === 403) throw apiError('AUTH_INVALID', 401);
      if (response.status !== 200) throw apiError('IDENTITY_UNAVAILABLE', 503);
      const value = await boundedResponse(response);
      if (closed) throw apiError('SERVICE_UNAVAILABLE', 503);
      const envelope = z.object({ code: z.literal(0), data: z.object({ id: z.number().int().positive().safe(), email: z.string().email().max(320), status: z.literal('active'), role: z.enum(['user', 'admin']) }) }).safeParse(value);
      if (!envelope.success) throw apiError('AUTH_INVALID', 401);
      const actorId = String(envelope.data.data.id);
      const scope = createHmac('sha256', secret).update(`opl-link-account\0${gatewayOrigin}\0${actorId}`).digest('base64url');
      scopeToActorId.set(scope, actorId);
      return {
        scope,
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw apiError('IDENTITY_UNAVAILABLE', 503);
    } finally { activeGatewayRequests--; }
  }
  async function verifiedAccountScope(req: IncomingMessage): Promise<{ scope: string; policy?: TransportPolicy }> {
    const verified = await verifyGateway(req);
    if (req.headers['x-opl-account'] !== undefined && req.headers['x-opl-account'] !== verified.scope) throw apiError('AUTH_INVALID', 403);
    return verified;
  }
  function enrollAccountClient(hub: Hub, enrollment: z.infer<typeof accountEnrollmentSchema>): EnrollmentResponse {
    const { hostDeviceId, device } = enrollment;
    if (!Object.hasOwn(hub.accountAccess.hosts, hostDeviceId)) throw apiError('DEVICE_NOT_FOUND', 404);
    if (!hub.gateway.peers.has(hostDeviceId)) throw apiError('HOST_OFFLINE', 409);
    const host = hub.store.get(hostDeviceId);
    if (host.descriptor.role !== 'host') throw apiError('DEVICE_NOT_FOUND', 404);
    const oldGrant = hub.accountAccess.grants[device.deviceId];
    if (Object.hasOwn(hub.meta.grants, device.deviceId) || (oldGrant && oldGrant.hostDeviceId !== hostDeviceId)) throw apiError('DEVICE_SCOPE_REQUIRED', 409);
    const before = hub.accountAccess;
    if (!oldGrant?.active) {
      const grant = { hostDeviceId, active: true };
      saveAccountAccess(hub, { ...before, grants: { ...before.grants, [device.deviceId]: grant } });
    }
    let tokens: Credentials;
    try { tokens = hub.store.register(device); }
    catch (error) {
      if (!oldGrant?.active) saveAccountAccess(hub, before);
      throw error;
    }
    return { ...tokens, serverUrl: currentOrigin(), accountScope: hub.scope, hostDeviceId };
  }
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    common(req);
    const headers = corsHeaders(req);
    if (req.method === 'OPTIONS') {
      const requestOrigin = req.headers.origin;
      if (typeof requestOrigin !== 'string' || !allowedWebOrigins.has(requestOrigin)) throw apiError('AUTH_INVALID', 403);
      res.writeHead(204, {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-OPL-Account',
        'Access-Control-Max-Age': '600',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }
    const reply = (status: number, value: unknown): void => json(res, status, value, headers);
    const url = new URL(req.url ?? '/', 'http://relay.invalid');
    const method = req.method;
    if (method === 'GET' && ['/healthz', '/readyz'].includes(url.pathname) && !url.search) { reply(200, { status: 'ok' }); return; }
    rate(req, 'api', 1200);
    if (method === 'POST' && url.pathname === '/api/v1/devices/register' && !url.search) {
      const body = deviceRegistrationRequestSchema.parse(await readBody(req));
      if (body.device.role !== 'host') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      const { scope, policy } = await verifiedAccountScope(req);
      const hub = loadHub(scope, true);
      if (policy) saveTransportPolicy(hub, policy);
      reply(200, { ...hub.store.register(hostDeviceDescriptorSchema.parse(body.device)), serverUrl: currentOrigin(), accountScope: scope }); return;
    }
    if (method === 'GET' && url.pathname === '/api/v1/link/account/hosts' && !url.search) {
      const { scope: accountScope, policy } = await verifiedAccountScope(req);
      const hub = knownScopes.has(accountScope) ? loadHub(accountScope) : undefined;
      if (hub && policy) saveTransportPolicy(hub, policy);
      const offlineSince = Date.now() - 24 * 60 * 60_000;
      const items = hub?.store.list().filter(({ descriptor, lastSeenAt }) => descriptor.role === 'host' && Object.hasOwn(hub.accountAccess.hosts, descriptor.deviceId)
        && (lastSeenAt >= offlineSince || hub.gateway.peers.has(descriptor.deviceId))).map(host => {
        const { deviceId, name, platform, identityKey, lastSeenAt, online } = describe(hub, host);
        return { deviceId, name, platform, identityKey, lastSeenAt, online };
      }) ?? [];
      reply(200, { accountScope, items }); return;
    }
    if (method === 'POST' && url.pathname === '/api/v1/link/account/enroll' && !url.search) {
      const enrollment = accountEnrollmentSchema.parse(await readBody(req));
      const { scope, policy } = await verifiedAccountScope(req);
      if (!knownScopes.has(scope)) throw apiError('DEVICE_NOT_FOUND', 404);
      const hub = loadHub(scope);
      if (policy) saveTransportPolicy(hub, policy);
      reply(200, enrollAccountClient(hub, enrollment)); return;
    }
    if (method === 'POST' && url.pathname === '/api/v1/auth/refresh' && !url.search) {
      const hub = loadHub(scopeFrom(req));
      const body = deviceRefreshRequestSchema.parse(await readBody(req));
      const device = hub.store.get(body.deviceId);
      if (device.descriptor.role === 'client' && !grantedHost(hub, body.deviceId)) throw apiError('AUTH_INVALID', 401);
      reply(200, hub.store.refresh(body.deviceId, body.refreshToken)); return;
    }
    if (method === 'POST' && url.pathname === '/api/v1/link/enroll' && !url.search) {
      const hub = loadHub(scopeFrom(req)); cleanInvitations(hub);
      const body = z.object({ enrollmentToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/), device: clientDeviceDescriptorSchema }).strict().parse(await readBody(req));
      const key = hash(body.enrollmentToken);
      const invite = hub.meta.invitations[key];
      if (!invite || invite.expiresAt <= Date.now()) throw apiError('PAIRING_EXPIRED', 410);
      const signature = createHash('sha256').update(JSON.stringify(body.device)).digest('hex');
      if (invite.usedBy) {
        if (invite.usedBy !== body.device.deviceId) throw apiError('PAIRING_USED', 409);
        const cached = hub.enrollmentResponses.get(key);
        if (cached) {
          if (cached.signature !== signature) throw apiError('PAIRING_USED', 409);
          hub.store.authenticate(cached.response.accessToken);
          reply(200, cached.response); return;
        }
        if (invite.usedSignature !== signature || hub.gateway.peers.has(body.device.deviceId) || hub.meta.grants[body.device.deviceId] !== invite.hostDeviceId) {
          throw apiError('PAIRING_USED', 409);
        }
        const existing = hub.store.get(body.device.deviceId);
        if (existing.descriptor.identityKey !== body.device.identityKey || existing.descriptor.role !== 'client' || existing.lastSeenAt > 0) {
          throw apiError('PAIRING_USED', 409);
        }
        hub.store.get(invite.hostDeviceId);
        const recovered = { ...hub.store.register(body.device), serverUrl: currentOrigin(), accountScope: hub.scope, hostDeviceId: invite.hostDeviceId };
        hub.enrollmentResponses.set(key, { signature, expiresAt: invite.expiresAt, response: recovered });
        reply(200, recovered); return;
      }
      const oldGrant = hub.meta.grants[body.device.deviceId];
      if (Object.hasOwn(hub.accountAccess.grants, body.device.deviceId) || (oldGrant && oldGrant !== invite.hostDeviceId)) throw apiError('DEVICE_SCOPE_REQUIRED', 409);
      try { const old = hub.store.get(body.device.deviceId); if (old.descriptor.identityKey !== body.device.identityKey || old.descriptor.role !== 'client') throw apiError('PEER_IDENTITY_MISMATCH', 409); }
      catch (error) { if (!(error instanceof ApiError) || error.code !== 'DEVICE_NOT_FOUND') throw error; }
      hub.store.get(invite.hostDeviceId);
      const before = structuredClone(hub.meta);
      hub.meta.grants[body.device.deviceId] = invite.hostDeviceId; invite.usedBy = body.device.deviceId; invite.usedSignature = signature;
      writeMeta(hub);
      let tokens: Credentials;
      try { tokens = hub.store.register(body.device); }
      catch (error) { hub.meta = before; writeMeta(hub); throw error; }
      const response = { ...tokens, serverUrl: currentOrigin(), accountScope: hub.scope, hostDeviceId: invite.hostDeviceId };
      hub.enrollmentResponses.set(key, { signature, expiresAt: invite.expiresAt, response });
      reply(200, response); return;
    }
    const { hub, device } = authenticated(req);
    if ((method === 'PUT' || method === 'DELETE') && url.pathname === '/api/v1/link/push/register' && !url.search) {
      if (device.descriptor.role !== 'client') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      const tokenBodySchema = z.object({
        apnsToken: z.string().regex(/^(?:[0-9a-fA-F]{2}){1,256}$/),
        sandbox: z.boolean().optional(),
      }).strict();
      const body = tokenBodySchema.parse(await readBody(req));
      const current = authenticated(req);
      if (current.device.descriptor.role !== 'client') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      const hostDeviceId = grantedHost(current.hub, current.device.descriptor.deviceId);
      if (!hostDeviceId) throw apiError('MEMBERSHIP_REQUIRED', 403);
      const normToken = Buffer.from(body.apnsToken, 'hex').toString('hex');
      if (method === 'DELETE') {
        const existing = current.hub.meta.pushTokens?.[normToken];
        if (existing && existing.clientDeviceId === current.device.descriptor.deviceId && current.hub.meta.pushTokens) {
          delete current.hub.meta.pushTokens[normToken];
          if (Object.keys(current.hub.meta.pushTokens).length === 0) delete current.hub.meta.pushTokens;
          writeMeta(current.hub);
        }
        reply(200, { registered: false }); return;
      }
      const existing = current.hub.meta.pushTokens?.[normToken];
      if (existing && existing.clientDeviceId !== current.device.descriptor.deviceId) {
        throw apiError('PUSH_TOKEN_CONFLICT', 409);
      }
      const nextTokens = { ...(current.hub.meta.pushTokens ?? {}) };
      for (const [tok, binding] of Object.entries(nextTokens)) {
        if (tok !== normToken && binding.clientDeviceId === current.device.descriptor.deviceId) {
          delete nextTokens[tok];
        }
      }
      if (Object.keys(nextTokens).length >= 256 && !existing) throw apiError('RATE_LIMITED', 429);
      nextTokens[normToken] = {
        clientDeviceId: current.device.descriptor.deviceId,
        hostDeviceId,
        ...(body.sandbox !== undefined ? { sandbox: body.sandbox } : {}),
        updatedAt: Date.now(),
      };
      current.hub.meta.pushTokens = nextTokens;
      writeMeta(current.hub);
      reply(200, { registered: true, hostDeviceId }); return;
    }
    if (method === 'POST' && url.pathname === '/api/v1/link/push/send' && !url.search) {
      if (device.descriptor.role !== 'host') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      if (!push.isPushConfigured()) { reply(503, { error: 'PUSH_UNCONFIGURED' }); return; }
      const body = pushRequestSchema.parse(await readBody(req));
      const current = authenticated(req);
      if (current.device.descriptor.role !== 'host') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      rate(req, `push:${current.hub.scope}`, 60);
      const normToken = Buffer.from(body.apnsToken, 'hex').toString('hex');
      const binding = current.hub.meta.pushTokens?.[normToken];
      if (
        !binding ||
        binding.hostDeviceId !== current.device.descriptor.deviceId ||
        grantedHost(current.hub, binding.clientDeviceId) !== current.device.descriptor.deviceId
      ) {
        throw apiError('PUSH_TARGET_NOT_AUTHORIZED', 403);
      }
      const effectiveRequest = binding.sandbox !== undefined ? { ...body, apnsToken: normToken, sandbox: binding.sandbox } : { ...body, apnsToken: normToken };
      const status = await push.forward(effectiveRequest);
      if (status === 413) { reply(413, { error: 'PUSH_PAYLOAD_TOO_LARGE' }); return; }
      if (status < 200 || status >= 300) throw apiError('PUSH_APNS_REJECTED', 503);
      reply(200, { delivered: true }); return;
    }
    if (method === 'PUT' && url.pathname === '/api/v1/link/account/host' && !url.search) {
      if (device.descriptor.role !== 'host') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(await readBody(req));
      // Reading the body can outlive credential revocation or replacement.
      const current = authenticated(req);
      setAccountHost(current.hub, current.device.descriptor.deviceId, enabled);
      reply(200, { enabled }); return;
    }
    const accountGrant = /^\/api\/v1\/link\/account\/grants\/([0-9A-Za-z-]{1,36})$/.exec(url.pathname);
    if (method === 'GET' && accountGrant && !url.search) {
      const clientId = accountGrant[1]!;
      if (device.descriptor.role !== 'host' || !Object.hasOwn(hub.accountAccess.grants, clientId) || grantedHost(hub, clientId) !== device.descriptor.deviceId) throw apiError('MEMBERSHIP_REQUIRED', 403);
      const client = hub.store.get(clientId);
      reply(200, { authorized: true, identityKey: client.descriptor.identityKey }); return;
    }
    const accountSession = /^\/api\/v1\/link\/account\/session\/([0-9A-Za-z-]{1,36})$/.exec(url.pathname);
    if (method === 'DELETE' && accountSession && !url.search) {
      const clientId = accountSession[1]!;
      const grant = hub.accountAccess.grants[clientId];
      if (device.descriptor.role !== 'client' || device.descriptor.deviceId !== clientId || !grant) throw apiError('MEMBERSHIP_REQUIRED', 403);
      saveAccountAccess(hub, { ...hub.accountAccess, grants: { ...hub.accountAccess.grants, [clientId]: { ...grant, active: false } } });
      hub.gateway.disconnect(clientId, 'AUTH_INVALID');
      hub.store.invalidate(clientId);
      reply(200, { status: 'disconnected' }); return;
    }
    if (method === 'GET' && url.pathname === '/api/v1/turn/credentials') {
      const entries = [...url.searchParams];
      const connectionId = url.searchParams.get('connection_id') ?? '';
      if (entries.length !== 1 || entries[0]![0] !== 'connection_id' || !connectionId || connectionId.length > 128) throw apiError('INVALID_MESSAGE');
      if (!hub.gateway.authorizeIce(device.descriptor.deviceId, connectionId)) throw apiError('CONNECTION_NOT_FOUND', 404);
      const participants = device.descriptor.role === 'client'
        ? [grantedHost(hub, device.descriptor.deviceId)].filter((id): id is string => id !== undefined)
        : Object.keys({ ...hub.meta.grants, ...hub.accountAccess.grants }).filter(clientId => grantedHost(hub, clientId) === device.descriptor.deviceId);
      const granted = participants.some(id => {
        if (!hub.gateway.authorizeIce(id, connectionId)) return false;
        try { return peerAllowed(hub, device.descriptor, hub.store.get(id).descriptor); } catch { return false; }
      });
      if (!granted) throw apiError('CONNECTION_NOT_FOUND', 404);
      const effectiveIce = hub.transportPolicy.turnEnabled
        ? ice
        : { ...ice, turnUrls: [], turnSecret: undefined, turnUsername: undefined, turnPassword: undefined };
      reply(200, { iceServers: buildIceServers(effectiveIce, device.descriptor.deviceId) }); return;
    }
    if (method === 'GET' && url.pathname === '/api/v1/me' && !url.search) { reply(200, describe(hub, device)); return; }
    if (method === 'POST' && url.pathname === '/api/v1/link/invitations' && !url.search) {
      if (device.descriptor.role !== 'host') throw apiError('DEVICE_SCOPE_REQUIRED', 403);
      z.object({ ttlSeconds: z.literal(120) }).strict().parse(await readBody(req));
      cleanInvitations(hub);
      if (!hub.gateway.peers.has(device.descriptor.deviceId)) throw apiError('HOST_OFFLINE', 409);
      if (Object.keys(hub.meta.invitations).length >= 64) throw apiError('RATE_LIMITED', 429);
      const enrollmentToken = randomBytes(32).toString('base64url');
      const value = { id: randomUUID(), hostDeviceId: device.descriptor.deviceId, expiresAt: Date.now() + INVITATION_TTL };
      hub.meta.invitations[hash(enrollmentToken)] = value; writeMeta(hub);
      reply(200, { invitationId: value.id, enrollmentToken, expiresAt: value.expiresAt }); return;
    }
    if (method === 'GET' && url.pathname === '/api/v1/devices') {
      if (device.descriptor.role !== 'client') throw apiError('MEMBERSHIP_REQUIRED', 403);
      const allowed = new Set(['limit']);
      if ([...url.searchParams.keys()].some(key => !allowed.has(key))) throw apiError('INVALID_MESSAGE');
      const items = hub.store.list().filter(target => target.descriptor.role === 'host' && peerAllowed(hub, device.descriptor, target.descriptor)).map(target => {
        const { identityKey: _key, ...description } = describe(hub, target); return description;
      });
      reply(200, { items, nextCursor: null }); return;
    }
    const peer = /^\/api\/v1\/devices\/([0-9A-Za-z-]+)(\/presence)?$/.exec(url.pathname);
    if (method === 'GET' && peer && !url.search) {
      const target = hub.store.get(peer[1]!);
      if (!peerAllowed(hub, device.descriptor, target.descriptor)) throw apiError('MEMBERSHIP_REQUIRED', 403);
      const value = describe(hub, target);
      reply(200, peer[2] ? { deviceId: value.deviceId, online: value.online, lastSeenAt: value.lastSeenAt } : value); return;
    }
    const revoke = /^\/api\/v1\/link\/devices\/([0-9A-Za-z-]+)$/.exec(url.pathname);
    if (method === 'DELETE' && revoke && !url.search) {
      const id = revoke[1]!;
      const clientSelf = device.descriptor.role === 'client' && device.descriptor.deviceId === id;
      const ownClient = device.descriptor.role === 'host' && (hub.accountAccess.grants[id]?.hostDeviceId ?? hub.meta.grants[id]) === device.descriptor.deviceId;
      if (!clientSelf && !ownClient) throw apiError('MEMBERSHIP_REQUIRED', 403);
      revokeClient(hub, id);
      reply(200, { status: 'revoked' }); return;
    }
    if (method === 'DELETE' && url.pathname === '/api/v1/devices/self' && !url.search) {
      if (device.descriptor.role === 'host') {
        setAccountHost(hub, device.descriptor.deviceId, false);
        hub.store.invalidate(device.descriptor.deviceId);
      } else revokeClient(hub, device.descriptor.deviceId);
      reply(200, { status: 'disconnected' }); return;
    }
    throw apiError('METHOD_NOT_FOUND', 404);
  }
  server.on('upgrade', (req, socket, head) => {
    // HTTP stops owning an upgraded socket before account admission. Rejected
    // upgrades never reach ws's error listener, so a peer reset must be handled
    // for the entire raw socket lifetime, including while sending a rejection.
    socket.on('error', () => { logger.warn('upgrade_socket_error'); socket.destroy(); });
    try {
      common(req); rate(req, 'upgrade', 60);
      if (req.url !== '/ws/v1/connect') throw apiError('INVALID_MESSAGE', 403);
      if (sockets.size >= maxConnections) throw apiError('RATE_LIMITED', 429);
      const hub = loadHub(upgradeScopeFrom(req));
      if (hub.sockets.size >= perAccount) throw apiError('RATE_LIMITED', 429);
      sockets.add(socket); hub.sockets.add(socket);
      socket.once('close', () => { sockets.delete(socket); hub.sockets.delete(socket); hub.lastUsed = Date.now(); });
      const requestOrigin = req.headers.origin;
      const relayOrigin = currentOrigin();
      // The Relay admits configured web origins above. The pinned Gateway expects its own origin.
      const isCrossOriginWebClient = typeof requestOrigin === 'string' && requestOrigin !== relayOrigin && allowedWebOrigins.has(requestOrigin);
      const gatewayRequest: IncomingMessage = isCrossOriginWebClient
        ? Object.create(req, { headers: { value: { ...req.headers, origin: relayOrigin } } })
        : req;
      hub.transport.emit('upgrade', gatewayRequest, socket, head);
    } catch (error) { rejectSocket(socket, error instanceof ApiError && error.status === 429 ? 429 : 403); }
  });
  const cleanup = setInterval(() => {
    if (closed) return;
    for (const [scope, hub] of hubs) {
      try { cleanInvitations(hub); } catch { logger.error('store_cleanup_failed', { scope }); }
      if (hub.sockets.size === 0 && Date.now() - hub.lastUsed > 10 * 60_000) { hub.gateway.close(); hubs.delete(scope); }
    }
  }, 30_000); cleanup.unref();
  const peerHeartbeat = setInterval(() => {
    const now = Date.now();
    for (const hub of hubs.values()) disconnectExpiredPeers(hub.gateway, now);
  }, 5_000);
  peerHeartbeat.unref();
  return {
    server,
    async close(): Promise<void> {
      if (closed) return; closed = true; clearInterval(cleanup); clearInterval(peerHeartbeat); lifetime.abort();
      usageTelemetry?.finishAll();
      for (const hub of hubs.values()) hub.gateway.close();
      const force = setTimeout(() => { for (const socket of sockets) socket.destroy(); }, 1200); force.unref();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve()));
      if (sockets.size === 0) clearTimeout(force);
      await usageTelemetry?.close();
      secret.fill(0);
    },
  };
}
