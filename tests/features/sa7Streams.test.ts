import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createCollector } = require('../../src/fleets/sa7/streams.js');
const { createStreamCache } = require('../../src/fleets/sa7/lib/stream-cache.js');
const { createBreaker } = require('../../src/fleets/sa7/lib/breaker.js');
const { sa7NetworkStorage } = require('../../src/fleets/sa7/lib/tracker.js');

function passThroughCache() {
  return {
    getOrLoadResult: async (
      _key: string,
      loader: (signal?: AbortSignal) => Promise<{ value?: unknown; partial?: boolean }>,
      signal?: AbortSignal,
    ) => {
      const result = await loader(signal);
      return { value: result.value, partial: result.partial === true };
    },
    getOrLoad: async (
      _key: string,
      loader: (signal?: AbortSignal) => Promise<{ value?: unknown }>,
    ) => {
      const result = await loader(undefined);
      return result.value;
    },
    stats: () => ({
      enabled: true,
      hits: 0,
      misses: 0,
      coalesced: 0,
      sets: 0,
      evictions: 0,
      expired: 0,
      size: 0,
      maxEntries: 500,
      ttlMs: 180000,
      partialTtlMs: 30000,
    }),
  };
}

function collectorOptions(provider: Record<string, unknown>, logger = { log: () => {}, warn: () => {} }) {
  return {
    providersFor: () => [provider],
    getProviders: () => [provider],
    getMetadataCacheStats: () => null,
    cache: passThroughCache(),
    breaker: createBreaker({ threshold: 3, cooldownMs: 1000 }),
    providerTimeoutMs: 25,
    deadlineMs: 5000,
    logger,
  };
}

describe('SA7 stream collection', () => {
  it('aborts the provider network signal when its per-provider timeout fires', async () => {
    let observedSignal: AbortSignal | undefined;
    let providerRejected = false;
    const provider = {
      id: 'slow',
      name: 'Slow',
      order: 1,
      getStreams: async () => {
        observedSignal = sa7NetworkStorage.getStore()?.signal as AbortSignal | undefined;
        await new Promise<void>((_resolve, reject) => {
          const signal = observedSignal;
          if (!signal) {
            reject(new Error('missing network signal'));
            return;
          }
          if (signal.aborted) {
            providerRejected = true;
            reject(signal.reason ?? new Error('aborted'));
            return;
          }
          signal.addEventListener(
            'abort',
            () => {
              providerRejected = true;
              reject(signal.reason ?? new Error('aborted'));
            },
            { once: true },
          );
        });
        return [];
      },
    };
    const collector = createCollector(collectorOptions(provider));

    const result = await collector.collectStreams('tmdb:123', 'movie', null, null);

    expect(result).toEqual({ streams: [], partial: true });
    expect(observedSignal?.aborted).toBe(true);
    expect(providerRejected).toBe(true);
  });

  it('classifies request aborts as skipped without counting provider failures', async () => {
    const warnings: string[] = [];
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const provider = {
      id: 'slow',
      name: 'Slow',
      order: 1,
      getStreams: async () => {
        markStarted();
        const signal = sa7NetworkStorage.getStore()?.signal as AbortSignal | undefined;
        await new Promise<void>((_resolve, reject) => {
          if (!signal) {
            reject(new Error('missing network signal'));
            return;
          }
          signal.addEventListener(
            'abort',
            () => reject(new Error('fetch aborted')),
            { once: true },
          );
        });
        return [];
      },
    };
    const collector = createCollector(
      collectorOptions(provider, {
        log: () => {},
        warn: (message: string) => warnings.push(message),
      }),
    );
    const controller = new AbortController();
    const pending = collector.collectStreams(
      'tmdb:123',
      'movie',
      null,
      null,
      null,
      controller.signal,
    );
    await started;
    controller.abort(new Error('client disconnected'));

    const result = await pending;

    expect(result).toEqual({ streams: [], partial: true });
    const stats = collector.getRuntimeStats();
    expect(stats.metrics.providerFailures).toBe(0);
    expect(stats.providers.find((entry: { id: string }) => entry.id === 'slow')).toMatchObject({
      skipped: 1,
      errors: 0,
      timeouts: 0,
      state: 'closed',
    });
    expect(warnings.some((line) => line.includes('skipped after request abort'))).toBe(true);
    expect(warnings.some((line) => line.includes('failed'))).toBe(false);
  });
});

describe('SA7 stream cache', () => {
  it('does not abort the shared signal after a normal completion', async () => {
    const cache = createStreamCache({
      ttlMs: 60000,
      partialTtlMs: 30000,
      maxEntries: 10,
    });
    let upstreamSignal: AbortSignal | undefined;
    let resolveLoader!: (value: { value: unknown[]; partial: boolean }) => void;
    const pending = cache.getOrLoadResult('normal', (signal: AbortSignal) => {
      upstreamSignal = signal;
      return new Promise((resolve) => {
        resolveLoader = resolve;
      });
    });
    await Promise.resolve();
    expect(upstreamSignal).toBeDefined();

    resolveLoader({
      value: [{ stream: { url: 'https://cdn.test/normal.mp4' } }],
      partial: false,
    });

    await expect(pending).resolves.toMatchObject({
      value: [{ stream: { url: 'https://cdn.test/normal.mp4' } }],
      partial: false,
    });
    expect(upstreamSignal?.aborted).toBe(false);
  });

  it('keeps an aborted in-flight load shared until it settles', async () => {
    const cache = createStreamCache({
      ttlMs: 60000,
      partialTtlMs: 30000,
      maxEntries: 10,
    });
    const firstClient = new AbortController();
    let upstreamSignal: AbortSignal | undefined;
    let resolveLoader!: (value: { value: unknown[]; partial: boolean }) => void;
    let invocations = 0;
    const loader = (signal: AbortSignal) => {
      invocations += 1;
      upstreamSignal = signal;
      return new Promise<{ value: unknown[]; partial: boolean }>((resolve) => {
        resolveLoader = resolve;
      });
    };

    const first = cache.getOrLoadResult('aborted-shared', loader, firstClient.signal);
    const firstAssertion = expect(first).rejects.toThrow('client gone');
    await Promise.resolve();
    firstClient.abort(new Error('client gone'));
    await firstAssertion;
    expect(upstreamSignal?.aborted).toBe(true);

    const second = cache.getOrLoadResult('aborted-shared', loader);
    await Promise.resolve();
    expect(invocations).toBe(1);
    expect(cache.stats().coalesced).toBe(1);

    resolveLoader({
      value: [{ stream: { url: 'https://cdn.test/shared.mp4' } }],
      partial: false,
    });
    await expect(second).resolves.toMatchObject({
      value: [{ stream: { url: 'https://cdn.test/shared.mp4' } }],
      partial: false,
    });
  });
});
