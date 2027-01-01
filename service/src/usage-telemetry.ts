import type { Logger } from '../vendor/dsh-remote/apps/server/src/logger.js';

const DEFAULT_FLUSH_INTERVAL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const FINAL_REQUEST_TIMEOUT_MS = 3_000;

export interface UsageTelemetryConfig {
  url: string;
  token: string;
  serviceId?: string;
  reporterId?: string;
  flushIntervalMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
  allowInsecureLoopbackForTests?: boolean;
}

export interface UsageTelemetryPeer {
  id: string;
  role: 'host' | 'client';
  ws: { once(event: 'close', listener: () => void): unknown };
}

interface UsageBucket {
  sessionCount: number;
  clientActiveMs: number;
  hostOnlineMs: number;
  lastUsedAtMs: number;
}

interface TrackedPeer {
  scope: string;
  peer: UsageTelemetryPeer;
  openedAtMs: number;
  checkpointMs: number;
  sessionRecorded: boolean;
}

export interface UsageReportRecord {
  actor_id: string;
  session_count: number;
  client_active_seconds: number;
  host_online_seconds: number;
  last_used_at: string;
}

export interface UsageReport {
  service_id: string;
  reporter_id: string;
  window_start: string;
  window_end: string;
  records: UsageReportRecord[];
}

function integer(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > 24 * 60 * 60_000) throw new Error('Invalid telemetry flush interval.');
  return value;
}

function endpoint(value: string, allowInsecureLoopbackForTests: boolean): string {
  const parsed = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !(allowInsecureLoopbackForTests && parsed.protocol === 'http:' && loopback)) || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname === '') {
    throw new Error('A trusted HTTPS telemetry URL is required.');
  }
  return parsed.toString();
}

function floorWindow(nowMs: number, intervalMs: number): number {
  return Math.floor(nowMs / intervalMs) * intervalMs;
}

export class UsageTelemetryReporter {
  private readonly url: string;
  private readonly token: string;
  private readonly serviceId: string;
  private readonly reporterId: string;
  private readonly intervalMs: number;
  private readonly send: typeof fetch;
  private readonly now: () => number;
  private readonly scopeToActorId: ReadonlyMap<string, string>;
  private readonly logger: Logger;
  private readonly peers = new Map<UsageTelemetryPeer, TrackedPeer>();
  private readonly buckets = new Map<number, Map<string, UsageBucket>>();
  private readonly pendingReports: UsageReport[] = [];
  private readonly maxPendingReports = 96;
  private droppedCount = 0;
  private windowStartMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private flushing: Promise<void> | undefined;

  constructor(config: UsageTelemetryConfig, scopeToActorId: ReadonlyMap<string, string>, logger: Logger) {
    if (!config.token) throw new Error('A telemetry token is required.');
    this.url = endpoint(config.url, config.allowInsecureLoopbackForTests === true);
    this.token = config.token;
    this.serviceId = config.serviceId ?? 'link_relay';
    this.reporterId = config.reporterId ?? 'relay';
    this.intervalMs = integer(config.flushIntervalMs, DEFAULT_FLUSH_INTERVAL_MS);
    this.send = config.fetch ?? fetch;
    this.now = config.now ?? Date.now;
    this.scopeToActorId = scopeToActorId;
    this.logger = logger;
    this.windowStartMs = floorWindow(this.now(), this.intervalMs);
    this.timer = setInterval(() => { void this.flush(); }, this.intervalMs);
    this.timer.unref();
  }

  trackPeer(scope: string, peer: UsageTelemetryPeer): void {
    if (this.peers.has(peer)) return;
    const now = this.now();
    const tracked: TrackedPeer = { scope, peer, openedAtMs: now, checkpointMs: now, sessionRecorded: false };
    this.peers.set(peer, tracked);
    peer.ws.once('close', () => this.finishPeer(peer));
  }

  finishPeer(peer: UsageTelemetryPeer, atMs = this.now()): void {
    const tracked = this.peers.get(peer);
    if (!tracked) return;
    this.settle(tracked, Math.max(atMs, tracked.checkpointMs));
    this.peers.delete(peer);
  }

  finishScope(scope: string, atMs = this.now()): void {
    for (const tracked of [...this.peers.values()]) if (tracked.scope === scope) this.finishPeer(tracked.peer, atMs);
  }

  finishAll(atMs = this.now()): void {
    for (const tracked of [...this.peers.values()]) this.finishPeer(tracked.peer, atMs);
  }

  async flush(final = false): Promise<void> {
    const previous = this.flushing;
    if (previous && !final) return previous;
    const next = (async () => {
      if (previous) await previous;
      await this.flushInternal(final);
    })();
    const queued = next.finally(() => { if (this.flushing === queued) this.flushing = undefined; });
    this.flushing = queued;
    return queued;
  }

  async close(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.finishAll();
    await this.flush(true);
  }

  private actorId(scope: string): string | undefined {
    const value = this.scopeToActorId.get(scope);
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  private bucket(windowStartMs: number, actorId: string): UsageBucket {
    let records = this.buckets.get(windowStartMs);
    if (!records) { records = new Map(); this.buckets.set(windowStartMs, records); }
    let record = records.get(actorId);
    if (!record) { record = { sessionCount: 0, clientActiveMs: 0, hostOnlineMs: 0, lastUsedAtMs: 0 }; records.set(actorId, record); }
    return record;
  }

  private settle(tracked: TrackedPeer, endMs: number): void {
    let cursor = tracked.checkpointMs;
    while (cursor < endMs) {
      const currentWindowStart = floorWindow(cursor, this.intervalMs);
      const currentWindowEnd = currentWindowStart + this.intervalMs;
      const sliceEnd = Math.min(endMs, currentWindowEnd);
      const actorId = this.actorId(tracked.scope);
      if (actorId) {
        const record = this.bucket(currentWindowStart, actorId);
        if (tracked.peer.role === 'client') {
          record.clientActiveMs += Math.max(0, sliceEnd - cursor);
          if (!tracked.sessionRecorded) {
            record.sessionCount += 1;
            tracked.sessionRecorded = true;
          }
        } else {
          record.hostOnlineMs += Math.max(0, sliceEnd - cursor);
        }
        record.lastUsedAtMs = Math.max(record.lastUsedAtMs, sliceEnd);
      }
      cursor = sliceEnd;
    }
    tracked.checkpointMs = endMs;
  }

  private report(windowStartMs: number, windowEndMs: number): UsageReport | undefined {
    const records = this.buckets.get(windowStartMs);
    if (!records || records.size === 0) return undefined;
    const output = [...records.entries()].map(([actorId, value]) => ({
      actor_id: actorId,
      session_count: value.sessionCount,
      client_active_seconds: Math.max(0, Math.floor(value.clientActiveMs / 1000)),
      host_online_seconds: Math.max(0, Math.floor(value.hostOnlineMs / 1000)),
      last_used_at: new Date(value.lastUsedAtMs || windowEndMs).toISOString(),
    })).filter(value => value.session_count > 0 || value.client_active_seconds > 0 || value.host_online_seconds > 0)
      .sort((left, right) => left.actor_id.localeCompare(right.actor_id));
    if (records.size > 0) this.buckets.delete(windowStartMs);
    if (output.length === 0) return undefined;
    return {
      service_id: this.serviceId,
      reporter_id: this.reporterId,
      window_start: new Date(windowStartMs).toISOString(),
      window_end: new Date(windowEndMs).toISOString(),
      records: output,
    };
  }

  getPendingCount(): number { return this.pendingReports.length; }
  getDroppedCount(): number { return this.droppedCount; }

  private enqueueReport(report: UsageReport): void {
    this.pendingReports.push(report);
    if (this.pendingReports.length > this.maxPendingReports) {
      this.pendingReports.shift();
      this.droppedCount += 1;
      this.logger.warn('usage_telemetry_report_dropped', { dropped: this.droppedCount, max_pending: this.maxPendingReports });
    }
  }

  private async flushInternal(final: boolean): Promise<void> {
    const nowMs = Math.max(this.now(), this.windowStartMs);
    if (final) this.finishAll(nowMs);
    const fullWindowEnd = floorWindow(nowMs, this.intervalMs);
    while (this.windowStartMs < fullWindowEnd) {
      for (const tracked of this.peers.values()) this.settle(tracked, this.windowStartMs + this.intervalMs);
      const report = this.report(this.windowStartMs, this.windowStartMs + this.intervalMs);
      this.windowStartMs += this.intervalMs;
      if (report) this.enqueueReport(report);
    }
    if (final && this.windowStartMs < nowMs) {
      const windowEndMs = nowMs;
      for (const tracked of this.peers.values()) this.settle(tracked, windowEndMs);
      const report = this.report(this.windowStartMs, windowEndMs);
      this.windowStartMs = windowEndMs;
      if (report) this.enqueueReport(report);
    }
    const remaining: UsageReport[] = [];
    for (const report of this.pendingReports.splice(0)) {
      const delivered = await this.sendReport(report, final);
      if (!delivered) remaining.push(report);
    }
    this.pendingReports.unshift(...remaining);
    while (this.pendingReports.length > this.maxPendingReports) {
      this.pendingReports.shift();
      this.droppedCount += 1;
      this.logger.warn('usage_telemetry_report_dropped', { dropped: this.droppedCount, max_pending: this.maxPendingReports });
    }
  }

  private async sendReport(report: UsageReport | undefined, final: boolean): Promise<boolean> {
    if (!report) return true;
    try {
      const response = await this.send(this.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
        redirect: 'error',
        signal: AbortSignal.timeout(final ? FINAL_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP_${response.status}`);
      return true;
    } catch (error) {
      this.logger.warn('usage_telemetry_flush_failed', { status: error instanceof Error && /^HTTP_\d+$/.test(error.message) ? error.message.slice(5) : 'error' });
      return false;
    }
  }
}
