import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { createRelayService } from './relay.js';
import { parseIceConfig } from '../vendor/dsh-remote/apps/server/src/ice.js';

const secretFile = process.env.OPL_LINK_SERVER_SECRET_FILE;
if (!secretFile) throw new Error('OPL_LINK_SERVER_SECRET_FILE is required.');
const secret = readFileSync(secretFile);
const port = Number(process.env.PORT ?? 8788);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid listen port.');
const number = (key: string): number | undefined => process.env[key] === undefined ? undefined : Number(process.env[key]);
const ice = parseIceConfig({
  DSH_SERVER_STUN_URLS: process.env.OPL_LINK_STUN_URLS ?? 'stun:stun.cloudflare.com:3478',
  DSH_SERVER_TURN_URLS: process.env.OPL_LINK_TURN_URLS,
  DSH_SERVER_TURN_SECRET: process.env.OPL_LINK_TURN_SECRET_FILE ? readFileSync(process.env.OPL_LINK_TURN_SECRET_FILE, 'utf8').trim() : undefined,
  DSH_SERVER_TURN_TTL_SECONDS: process.env.OPL_LINK_TURN_TTL_SECONDS,
});
const cloudOrigin = process.env.OPL_CLOUD_ORIGIN?.trim().replace(/\/+$/, '');
const telemetryToken = process.env.OPL_CLOUD_TELEMETRY_TOKEN?.trim()
  || (process.env.OPL_CLOUD_TELEMETRY_TOKEN_FILE?.trim() ? readFileSync(process.env.OPL_CLOUD_TELEMETRY_TOKEN_FILE.trim(), 'utf8').trim() : undefined);
const telemetryUrl = process.env.OPL_CLOUD_TELEMETRY_URL?.trim()
  || (cloudOrigin && telemetryToken ? `${cloudOrigin}/api/v2/companion/usage-reports` : undefined);
const grantPublicKeyRaw = process.env.OPL_CLOUD_GRANT_PUBLIC_KEY?.trim();
const grantPublicKeyFile = process.env.OPL_CLOUD_GRANT_PUBLIC_KEY_FILE?.trim();
const jwksUrl = process.env.OPL_CLOUD_JWKS_URL?.trim() || (cloudOrigin ? `${cloudOrigin}/.well-known/opl-grant-jwks.json` : undefined);
const grantIssuer = process.env.OPL_CLOUD_ISSUER?.trim() || cloudOrigin;
const requireCloudGrant = process.env.OPL_LINK_REQUIRE_CLOUD_GRANT === '1' || process.env.OPL_LINK_REQUIRE_CLOUD_GRANT === 'true';
if (requireCloudGrant && !grantIssuer && !grantPublicKeyRaw && !grantPublicKeyFile && !jwksUrl) {
  throw new Error('OPL_LINK_REQUIRE_CLOUD_GRANT requires Cloud issuer/JWKS or static public key configuration.');
}
const cloudGrant = (cloudOrigin || grantPublicKeyRaw || grantPublicKeyFile || jwksUrl)
  ? {
      issuer: grantIssuer,
      audience: process.env.OPL_CLOUD_AUDIENCE?.trim() || 'opl-link-relay',
      service: process.env.OPL_CLOUD_SERVICE_ID?.trim() || 'link_relay',
      publicKeyRaw: grantPublicKeyRaw,
      publicKeyFile: grantPublicKeyFile,
      jwksUrl,
      scopeOrigin: process.env.OPL_CLOUD_SCOPE_ORIGIN?.trim() || undefined,
      allowGatewayFallback: !requireCloudGrant,
    }
  : undefined;
const app = createRelayService({
  publicOrigin: process.env.OPL_LINK_PUBLIC_ORIGIN ?? 'https://link.medopl.com',
  allowedWebOrigins: (process.env.OPL_LINK_ALLOWED_WEB_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
  gatewayOrigin: process.env.OPL_LINK_GATEWAY_ORIGIN ?? 'https://gateway.medopl.com',
  dataDir: process.env.OPL_LINK_DATA_DIR ?? '/data', serverSecret: secret,
  ice,
  cloudGrant,
  maxAccounts: number('OPL_LINK_MAX_ACCOUNTS'), maxConnections: number('OPL_LINK_MAX_CONNECTIONS'),
  maxConnectionsPerAccount: number('OPL_LINK_MAX_CONNECTIONS_PER_ACCOUNT'),
  telemetry: telemetryToken && telemetryUrl ? {
    url: telemetryUrl,
    token: telemetryToken,
    serviceId: process.env.OPL_CLOUD_SERVICE_ID?.trim() || 'link_relay',
    reporterId: process.env.OPL_CLOUD_REPORTER_ID?.trim() || hostname(),
  } : undefined,
});
secret.fill(0);
const host = process.env.OPL_LINK_LISTEN_HOST ?? '0.0.0.0';
if (!isIP(host)) throw new Error('Invalid listen address.');
app.server.listen(port, host, () => console.log(JSON.stringify({ event: 'listening', port })));
let stopping = false;
async function stop(): Promise<void> { if (stopping) return; stopping = true; await app.close(); }
process.on('SIGTERM', () => { void stop(); });
process.on('SIGINT', () => { void stop(); });
