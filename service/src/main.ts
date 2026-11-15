import { readFileSync } from 'node:fs';
import { createRelayService } from './relay.js';

const secretFile = process.env.OPL_LINK_SERVER_SECRET_FILE;
if (!secretFile) throw new Error('OPL_LINK_SERVER_SECRET_FILE is required.');
const secret = readFileSync(secretFile);
const port = Number(process.env.PORT ?? 8788);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid listen port.');
const number = (key: string): number | undefined => process.env[key] === undefined ? undefined : Number(process.env[key]);
const app = createRelayService({
  publicOrigin: process.env.OPL_LINK_PUBLIC_ORIGIN ?? 'https://link.medopl.com',
  gatewayOrigin: process.env.OPL_LINK_GATEWAY_ORIGIN ?? 'https://gateway.medopl.com',
  dataDir: process.env.OPL_LINK_DATA_DIR ?? '/data', serverSecret: secret,
  maxAccounts: number('OPL_LINK_MAX_ACCOUNTS'), maxConnections: number('OPL_LINK_MAX_CONNECTIONS'),
  maxConnectionsPerAccount: number('OPL_LINK_MAX_CONNECTIONS_PER_ACCOUNT'),
});
secret.fill(0);
app.server.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ event: 'listening', port })));
let stopping = false;
async function stop(): Promise<void> { if (stopping) return; stopping = true; await app.close(); }
process.on('SIGTERM', () => { void stop(); });
process.on('SIGINT', () => { void stop(); });
