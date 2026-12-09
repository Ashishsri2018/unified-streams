import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAppToken } from '../../src/core/env.js';
import { hostMatchesSuffix, proxyUrlWithCredentials } from '../../src/core/outboundProxy.js';
import { CloudflareSink } from '../../src/core/logging/cloudflareSink.js';
import { LogQueue } from '../../src/core/logging/queue.js';
import type { LogEvent } from '../../src/core/logging/events.js';
import type { LogSink } from '../../src/core/logging/sink.js';

const requireCjs = createRequire(import.meta.url);
const sa7Proxy = requireCjs('../../src/fleets/sa7/lib/outbound-proxy.js') as typeof import('../../src/core/outboundProxy.js');
const { createLru } = requireCjs('../../src/fleets/sa7/lib/lru.js') as {
  createLru: (opts?: Record<string, unknown>) => {
    get: (k: string) => unknown;
    set: (k: string, v: unknown, e?: number | null) => void;
    size: () => number;
    stats: () => Record<string, number>;
  };
};

function event(overrides: Partial<LogEvent> = {}): LogEvent {
  return {
    ts: new Date().toISOString(),
    level: 'info',
    service: 'gateway',
    event: 'cache.hit',
    ...overrides,
  } as LogEvent;
}

describe('improvements: sinks, parity, SA7 lru', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('derive-secret.mjs stays in parity with deriveAppToken', () => {
    const script = path.resolve(process.cwd(), 'scripts/derive-secret.mjs');
    for (const role of ['admin', 'internal', 'manifest'] as const) {
      const out = execFileSync('node', [script, role], {
        env: { ...process.env, APP_SECRET: 'parity-secret' },
        encoding: 'utf-8',
      }).trim();
      expect(out).toBe(deriveAppToken('parity-secret', role));
    }
  });

  it('SA7 outbound-proxy helpers stay in parity with core', () => {
    const cases: Array<[string, string]> = [
      ['cdn.example.com', 'example.com'],
      ['example.com', 'example.com'],
      ['badexample.com', 'example.com'],
      ['a.b.co.uk', 'b.co.uk'],
    ];
    for (const [host, suffix] of cases) {
      expect(sa7Proxy.hostMatchesSuffix(host, suffix)).toBe(hostMatchesSuffix(host, suffix));
    }
    expect(sa7Proxy.proxyUrlWithCredentials('http://proxy.test:8080', 'u', 'p'))
      .toBe(proxyUrlWithCredentials('http://proxy.test:8080', 'u', 'p'));
  });

  it('SA7 lru evicts oldest and expires entries', () => {
    let now = 1000;
    const lru = createLru({ maxEntries: 2, now: () => now });
    lru.set('a', 1);
    lru.set('b', 2);
    lru.set('c', 3);
    expect(lru.get('a')).toBeUndefined();
    expect(lru.get('c')).toBe(3);
    lru.set('d', 4, now + 10);
    now += 20;
    expect(lru.get('d')).toBeUndefined();
    expect(lru.size()).toBeLessThanOrEqual(2);
  });

  it('log queue isolates a throwing sink from the others', async () => {
    const good: LogSink = { name: 'good', write: vi.fn(), writeBatch: vi.fn().mockResolvedValue(undefined) };
    const bad: LogSink = { name: 'bad', write: vi.fn(), writeBatch: vi.fn().mockRejectedValue(new Error('down')) };
    const queue = new LogQueue([bad, good], { maxSize: 100, batchSize: 10, flushIntervalMs: 60000 });
    queue.enqueue(event());
    await queue.flush();
    expect(good.writeBatch).toHaveBeenCalledTimes(1);
    expect(queue.getMetrics().batchesFailed).toBe(1);
    queue.dispose();
  });

  it('cloudflare sink chunks batches over 500 and lifts meta.status', async () => {
    const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as never);
      return { ok: true, status: 200 };
    }));
    const sink = new CloudflareSink({ endpoint: 'https://ingest.test', token: 't' });
    const events = Array.from({ length: 501 }, () => event({ meta: { status: 418, uiToken: 'leak' } }));
    await sink.writeBatch(events);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.events).toHaveLength(500);
    expect(bodies[1]?.events).toHaveLength(1);
    expect(bodies[0]?.events[0]?.status).toBe(418);
    expect((bodies[0]?.events[0]?.meta as Record<string, unknown>)?.uiToken).toBe('[REDACTED]');
  });
});
