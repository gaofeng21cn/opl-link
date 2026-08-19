import { strict as assert } from 'node:assert';
import test from 'node:test';
import { DeltaBatcher } from '../dist/index.js';

test('batches same-turn deltas after the bounded delay', async () => {
  const events: any[] = [];
  const started = Date.now();
  const batcher = new DeltaBatcher((event) => events.push({ event, at: Date.now() }));
  batcher.enqueue({ event_type: 'turn.delta', request_id: 'r1', canonical_revision: '1', payload: { thread_id: 't', turn_id: 'u', delta: 'hello ' } });
  batcher.enqueue({ event_type: 'turn.delta', request_id: 'r1', canonical_revision: '2', payload: { thread_id: 't', turn_id: 'u', delta: 'world' } });
  await new Promise((resolve) => setTimeout(resolve, 125));
  assert.equal(events.length, 1);
  assert.equal(events[0].event.payload.delta, 'hello world');
  assert.ok(events[0].at - started >= 90);
  assert.ok(events[0].at - started <= 250);
  batcher.close();
});

test('flushes before a delta batch exceeds 4 KiB', () => {
  const events: any[] = [];
  const batcher = new DeltaBatcher((event) => events.push(event));
  const delta = 'x'.repeat(3_000);
  batcher.enqueue({ event_type: 'turn.delta', payload: { thread_id: 't', turn_id: 'u', delta } });
  batcher.enqueue({ event_type: 'turn.delta', payload: { thread_id: 't', turn_id: 'u', delta } });
  batcher.close();
  assert.equal(events.length, 2);
  assert.ok(events.every((event) => Buffer.byteLength(JSON.stringify(event), 'utf8') <= 4 * 1024));
  assert.equal(events.map((event) => event.payload.delta).join(''), delta + delta);
});
