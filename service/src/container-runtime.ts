import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';

export interface ManagedCommand { name: string; file: string; args: string[]; quiet?: boolean }

// Both services remain upstream implementations. This entrypoint only owns
// their shared container lifecycle; it never restarts a child behind its peer.
export function supervise(commands: ManagedCommand[], graceMs = 8000): Promise<number> {
  return new Promise(resolve => {
    const children = new Set<ChildProcess>();
    let stopping = false, result = 0, timer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (!stopping || children.size) return;
      clearTimeout(timer);
      process.off('SIGTERM', requestedStop); process.off('SIGINT', requestedStop);
      resolve(result);
    };
    const stop = (code: number) => {
      if (stopping) return;
      stopping = true; result = code;
      for (const child of children) child.kill('SIGTERM');
      timer = setTimeout(() => { for (const child of children) child.kill('SIGKILL'); }, graceMs);
      finish();
    };
    const requestedStop = () => stop(0);
    process.on('SIGTERM', requestedStop); process.on('SIGINT', requestedStop);
    for (const command of commands) {
      if (stopping) break;
      const child = spawn(command.file, command.args, { stdio: command.quiet ? 'ignore' : ['ignore', 'inherit', 'inherit'] });
      children.add(child);
      child.once('error', () => {
        console.error(JSON.stringify({ event: 'service_process_start_failed', component: command.name }));
        stop(1);
      });
      child.once('close', (code, signal) => {
        children.delete(child);
        if (!stopping) {
          console.error(JSON.stringify({ event: 'service_process_exited', component: command.name, code, signal }));
          stop(1);
        }
        finish();
      });
    }
    if (!commands.length) stop(1);
  });
}

export function turnConfiguration(env: NodeJS.ProcessEnv = process.env): { file: string; host: string; port: number } | undefined {
  const file = env.OPL_LINK_TURN_CONFIG_FILE;
  if (!file) {
    if (env.OPL_LINK_TURN_URLS || env.OPL_LINK_TURN_SECRET_FILE) throw Error('bundled_turn_configuration_required');
    return;
  }
  const config = readFileSync(file, 'utf8');
  const field = (key: string) => {
    const values = config.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith(`${key}=`));
    if (values.length !== 1) throw Error('bundled_turn_configuration_invalid');
    return values[0].slice(key.length + 1);
  };
  const host = field('listening-ip'), port = Number(field('listening-port'));
  if (!isIP(host) || !Number.isInteger(port) || port < 1024 || port > 65535 || !env.OPL_LINK_TURN_URLS || !env.OPL_LINK_TURN_SECRET_FILE ||
      !config.split(/\r?\n/).some(line => line.trim() === 'use-auth-secret') ||
      field('static-auth-secret') !== readFileSync(env.OPL_LINK_TURN_SECRET_FILE, 'utf8').trim()) throw Error('bundled_turn_configuration_invalid');
  return { file, host, port };
}

export async function runContainer(): Promise<number> {
  const turn = turnConfiguration();
  const commands: ManagedCommand[] = [];
  if (turn) commands.push({ name: 'coturn', file: '/usr/local/bin/turnserver', quiet: true,
    args: ['-c', turn.file, '--pidfile=/tmp/coturn.pid', '--userdb=/tmp/turndb', '--relay-threads=1', '--log-file=/dev/null', '--no-stdout-log'] });
  commands.push({ name: 'relay', file: process.execPath, args: [fileURLToPath(new URL('./main.mjs', import.meta.url))] });
  return supervise(commands);
}

