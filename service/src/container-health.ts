import { connect } from 'node:net';
import { pathToFileURL } from 'node:url';
import { turnConfiguration } from './container-runtime.js';

export async function containerHealth(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const host = env.OPL_LINK_LISTEN_HOST || '127.0.0.1';
  const response = await fetch(`http://${host.includes(':') ? `[${host}]` : host}:${env.PORT || 8788}/readyz`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  if (response.status !== 200 || (await response.json()).status !== 'ok') throw Error('relay_not_ready');
  const turn = turnConfiguration(env);
  if (turn) await new Promise<void>((resolve, reject) => {
    const socket = connect({ host: turn.host, port: turn.port });
    socket.setTimeout(2000);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('error', () => { socket.destroy(); reject(Error('turn_not_ready')); });
    socket.once('timeout', () => { socket.destroy(); reject(Error('turn_not_ready')); });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  containerHealth().catch(() => { process.exitCode = 1; });
}
