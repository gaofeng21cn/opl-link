import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { supervise, turnConfiguration } from '../src/container-runtime.js';

test('bundled configuration requires the same REST key and explicit listener', t => {
  const dir = mkdtempSync(join(tmpdir(), 'link-container-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'turn.conf'), secret = join(dir, 'rest-secret');
  const key = 'task-only-key-of-at-least-thirty-two-bytes';
  writeFileSync(secret, key);
  writeFileSync(config, `listening-ip=127.0.0.1\nlistening-port=3478\nuse-auth-secret\nstatic-auth-secret=${key}\n`);
  const env = { OPL_LINK_TURN_CONFIG_FILE: config, OPL_LINK_TURN_SECRET_FILE: secret, OPL_LINK_TURN_URLS: 'turn:fixture.invalid:3478' };
  assert.deepEqual(turnConfiguration(env), { file: config, host: '127.0.0.1', port: 3478 });
  assert.equal(turnConfiguration({}), undefined);
  assert.throws(() => turnConfiguration({ OPL_LINK_TURN_URLS: env.OPL_LINK_TURN_URLS }), /configuration_required/);
  writeFileSync(secret, 'different');
  assert.throws(() => turnConfiguration(env), /configuration_invalid/);
  writeFileSync(config, 'listening-ip=127.0.0.1\nlistening-port=3478\nlistening-port=3479\n');
  assert.throws(() => turnConfiguration(env), /configuration_invalid/);
});

test('unexpected child exit, including zero, stops its sibling', { timeout: 5000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'link-supervisor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const code of [0, 2]) {
    const stopped = join(dir, `stopped-${code}`);
    const peer = `import{writeFileSync}from'node:fs';process.on('SIGTERM',()=>{writeFileSync(${JSON.stringify(stopped)},'stopped');process.exit(0)});setInterval(()=>{},1000)`;
    assert.equal(await supervise([
      { name: 'peer', file: process.execPath, args: ['--input-type=module', '-e', peer], quiet: true },
      { name: 'failure', file: process.execPath, args: ['-e', `setTimeout(()=>process.exit(${code}),250)`], quiet: true },
    ], 1000), 1);
    assert.equal((await import('node:fs')).readFileSync(stopped, 'utf8'), 'stopped');
  }
});

test('spawn failure is nonzero and reaps already started children', { timeout: 5000 }, async () => {
  assert.equal(await supervise([
    { name: 'peer', file: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], quiet: true },
    { name: 'missing', file: '/nonexistent/opl-link-test-binary', args: [], quiet: true },
  ], 100), 1);
});
