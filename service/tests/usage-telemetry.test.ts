import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { Logger } from '../vendor/dsh-remote/apps/server/src/logger.js';
import { UsageTelemetryReporter, type UsageTelemetryPeer, type UsageReport } from '../src/usage-telemetry.js';

const logger = new Logger('usage-telemetry-test', 'silent');
const scope = 'A'.repeat(43);

function peer(role: 'host' | 'client', id: string = role): UsageTelemetryPeer {
  return { id, role, ws: new EventEmitter() };
}

function responseBody(init: RequestInit | undefined): UsageReport {
  return JSON.parse(String(init?.body)) as UsageReport;
}

test('host and client durations remain separate and the payload uses the usage-report contract', async () => {
  const start = Date.UTC(2026, 11, 7, 4, 0, 0);
  let now = start;
  const actorIds = new Map([[scope, '101']]);
  const reports: UsageReport[] = [];
  const reporter = new UsageTelemetryReporter({
    url: 'https://cloud.example/api/v2/companion/usage-reports',
    token: 'telemetry-token-value', serviceId: 'link_relay', reporterId: 'relay-node-01', now: () => now,
    fetch: async (url, init) => {
      assert.equal(url, 'https://cloud.example/api/v2/companion/usage-reports');
      assert.equal(init?.method, 'POST');
      assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer telemetry-token-value');
      assert.equal((init?.headers as Record<string, string>)['Content-Type'], 'application/json');
      assert.equal(init?.redirect, 'error');
      reports.push(responseBody(init));
      return new Response(null, { status: 204 });
    },
  }, actorIds, logger);
  reporter.trackPeer(scope, peer('host', 'host-1'));
  reporter.trackPeer(scope, peer('client', 'client-1'));
  now += 15 * 60_000;
  await reporter.flush(true);
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0], {
    service_id: 'link_relay', reporter_id: 'relay-node-01',
    window_start: '2026-12-07T04:00:00.000Z', window_end: '2026-12-07T04:15:00.000Z',
    records: [{ actor_id: '101', session_count: 1, client_active_seconds: 900, host_online_seconds: 900, last_used_at: '2026-12-07T04:15:00.000Z' }],
  });
  await reporter.close();
});

test('long-lived connections are sliced at each window and final close flushes the remainder', async () => {
  const start = Date.UTC(2026, 11, 7, 4, 0, 0);
  let now = start;
  const actorIds = new Map([[scope, '101']]);
  const reports: UsageReport[] = [];
  const reporter = new UsageTelemetryReporter({
    url: 'https://cloud.example/api/v2/companion/usage-reports', token: 'telemetry-token-value', flushIntervalMs: 15 * 60_000, now: () => now,
    fetch: async (_url, init) => { reports.push(responseBody(init)); return new Response(null, { status: 204 }); },
  }, actorIds, logger);
  const client = peer('client', 'client-1');
  reporter.trackPeer(scope, client);
  now += 15 * 60_000;
  await reporter.flush();
  now += 15 * 60_000;
  await reporter.flush();
  now += 2 * 60_000;
  reporter.finishPeer(client);
  await reporter.flush(true);
  assert.deepEqual(reports.map(report => [report.window_start, report.window_end, report.records[0]?.client_active_seconds]), [
    ['2026-12-07T04:00:00.000Z', '2026-12-07T04:15:00.000Z', 900],
    ['2026-12-07T04:15:00.000Z', '2026-12-07T04:30:00.000Z', 900],
    ['2026-12-07T04:30:00.000Z', '2026-12-07T04:32:00.000Z', 120],
  ]);
  assert.equal(reports[0]?.records[0]?.session_count, 1);
  assert.equal(reports[1]?.records[0]?.session_count, 0);
  await reporter.close();
});

test('HTTP errors are fail-open and empty windows are not sent', async () => {
  let calls = 0;
  let now = Date.UTC(2026, 11, 7, 4, 0, 0);
  const reporter = new UsageTelemetryReporter({
    url: 'https://cloud.example/api/v2/companion/usage-reports', token: 'telemetry-token-value', now: () => Date.UTC(2026, 11, 7, 4, 15),
    fetch: async () => { calls += 1; return new Response(null, { status: 500 }); },
  }, new Map(), logger);
  await assert.doesNotReject(() => reporter.flush(true));
  assert.equal(calls, 0);
  await reporter.close();

  const actorIds = new Map([[scope, '101']]);
  const failed = new UsageTelemetryReporter({
    url: 'https://cloud.example/api/v2/companion/usage-reports', token: 'telemetry-token-value', now: () => now,
    fetch: async () => { calls += 1; return new Response(null, { status: 500 }); },
  }, actorIds, logger);
  const host = peer('host');
  failed.trackPeer(scope, host);
  now += 1_000;
  await assert.doesNotReject(() => failed.flush(true));
  assert.equal(calls, 1);
  await failed.close();

  const throwing = new UsageTelemetryReporter({
    url: 'https://cloud.example/api/v2/companion/usage-reports', token: 'telemetry-token-value', now: () => now,
    fetch: async () => { throw new Error('network error'); },
  }, actorIds, logger);
  throwing.trackPeer(scope, peer('client'));
  now += 1_000;
  await assert.doesNotReject(() => throwing.flush(true));
  assert.equal(throwing.getPendingCount(), 1);
  assert.equal(throwing.getDroppedCount(), 0);
  await throwing.close();
});

test('failed telemetry window is retained and retried until acknowledged', async () => {
  let now = Date.UTC(2026, 11, 7, 4, 0, 0);
  let attempts = 0;
  const actorIds = new Map([[scope, '101']]);
  const received: UsageReport[] = [];
  const reporter = new UsageTelemetryReporter({
    url: 'https://cloud.example/api/v2/companion/usage-reports',
    token: 'telemetry-token-value',
    flushIntervalMs: 15 * 60_000,
    now: () => now,
    fetch: async (_url, init) => {
      attempts += 1;
      if (attempts === 1) return new Response(null, { status: 503 });
      received.push(responseBody(init));
      return new Response(null, { status: 204 });
    },
  }, actorIds, logger);
  reporter.trackPeer(scope, peer('host', 'host-retry'));
  now += 15 * 60_000;
  await reporter.flush();
  assert.equal(attempts, 1);
  assert.equal(reporter.getPendingCount(), 1);
  assert.equal(received.length, 0);
  await reporter.flush();
  assert.equal(attempts, 2);
  assert.equal(reporter.getPendingCount(), 0);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.window_start, '2026-12-07T04:00:00.000Z');
  assert.equal(reporter.getDroppedCount(), 0);
  await reporter.close();
});

test('telemetry URL rejects insecure non-loopback endpoints', () => {
  assert.throws(() => new UsageTelemetryReporter({ url: 'http://telemetry.example/report', token: 'token' }, new Map(), logger), /trusted HTTPS/);
  assert.doesNotThrow(() => new UsageTelemetryReporter({ url: 'http://127.0.0.1:8787/report', token: 'token', allowInsecureLoopbackForTests: true }, new Map(), logger));
});
