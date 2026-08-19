import {
  DELTA_BATCH_MAX_DELAY_MS,
  DELTA_BATCH_MIN_DELAY_MS,
  MAX_DELTA_BATCH_BYTES,
} from './constants.js';
import type { CanonicalConversationEvent, JsonObject } from './types.js';

function eventBytes(event: CanonicalConversationEvent): number {
  return Buffer.byteLength(JSON.stringify(event), 'utf8');
}

function isDelta(event: CanonicalConversationEvent): boolean {
  return event.event_type === 'turn.delta' && typeof event.payload.delta === 'string';
}

export class DeltaBatcher {
  private pending: CanonicalConversationEvent | null = null;
  private minTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly emit: (event: CanonicalConversationEvent) => void | Promise<void>) {}

  enqueue(event: CanonicalConversationEvent): void {
    if (!isDelta(event)) {
      this.flush();
      this.emitNow(event);
      return;
    }
    if (!this.pending) {
      this.pending = this.cloneEvent(event);
      this.startTimers();
      this.flushIfOversized();
      return;
    }
    if (
      this.pending.payload.thread_id !== event.payload.thread_id
      || this.pending.payload.turn_id !== event.payload.turn_id
    ) {
      this.flush();
      this.pending = this.cloneEvent(event);
      this.startTimers();
      this.flushIfOversized();
      return;
    }
    const combined = `${String(this.pending.payload.delta)}${String(event.payload.delta)}`;
    const candidate: CanonicalConversationEvent = {
      ...this.pending,
      request_id: event.request_id ?? this.pending.request_id,
      canonical_revision: event.canonical_revision ?? this.pending.canonical_revision,
      payload: { ...this.pending.payload, delta: combined },
    };
    if (eventBytes(candidate) > MAX_DELTA_BATCH_BYTES) {
      this.flush();
      this.pending = this.cloneEvent(event);
      this.startTimers();
      this.flushIfOversized();
      return;
    }
    this.pending = candidate;
  }

  flush(): void {
    this.clearTimers();
    const event = this.pending;
    this.pending = null;
    if (!event) return;
    this.emitNow(event);
  }

  close(): void {
    this.flush();
  }

  private startTimers(): void {
    if (!this.minTimer) {
      this.minTimer = setTimeout(() => {
        this.minTimer = null;
        this.flush();
      }, DELTA_BATCH_MIN_DELAY_MS);
    }
    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => {
        this.maxTimer = null;
        this.flush();
      }, DELTA_BATCH_MAX_DELAY_MS);
    }
  }

  private clearTimers(): void {
    if (this.minTimer) clearTimeout(this.minTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.minTimer = null;
    this.maxTimer = null;
  }

  private flushIfOversized(): void {
    if (!this.pending || eventBytes(this.pending) <= MAX_DELTA_BATCH_BYTES) return;
    const baseEvent = this.pending;
    const payload = baseEvent.payload;
    const delta = String(payload.delta);
    this.pending = null;
    this.clearTimers();
    let offset = 0;
    while (offset < delta.length) {
      let end = Math.min(delta.length, offset + 1024);
      let chunk: CanonicalConversationEvent = {
        ...baseEvent,
        payload: { ...payload, delta: delta.slice(offset, end) },
      };
      while (end > offset && eventBytes(chunk) > MAX_DELTA_BATCH_BYTES) {
        end -= 1;
        chunk = {
          ...chunk,
          payload: { ...payload, delta: delta.slice(offset, end) },
        };
      }
      if (end === offset) throw new Error('Unable to fit a delta event within the wire size limit.');
      this.emitNow(chunk);
      offset = end;
    }
  }

  private cloneEvent(event: CanonicalConversationEvent): CanonicalConversationEvent {
    return {
      event_type: event.event_type,
      request_id: event.request_id ?? null,
      canonical_revision: event.canonical_revision ?? null,
      payload: { ...event.payload },
    };
  }

  private emitNow(event: CanonicalConversationEvent): void {
    void Promise.resolve(this.emit(event)).catch(() => undefined);
  }
}
