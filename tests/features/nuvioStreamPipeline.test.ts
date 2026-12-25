import { describe, expect, it, vi } from 'vitest';
import { StreamPipeline } from '../../src/fleets/nuvio/nuvio/pipeline.js';
import { scraperNetworkStorage } from '../../src/fleets/nuvio/nuvio/loader.js';
import type {
  AppConfig,
  LoadedScraper,
  NuvioScraperEntry,
  NuvioSnapshot,
} from '../../src/fleets/nuvio/types.js';

function config(): AppConfig {
  return {
    scraperTimeoutMs: 25,
    globalDeadlineMs: 5000,
    scraperConcurrency: 1,
    maxStreamsPerProvider: 10,
    maxStreams: 10,
    streamCacheTtlMs: 0,
    streamPartialCacheTtlMs: 0,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 60000,
    proxyEnabled: false,
  } as unknown as AppConfig;
}

function logger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const entry: NuvioScraperEntry = {
  id: 'slow',
  name: 'Slow',
  description: null,
  version: '1.0.0',
  author: null,
  supportedTypes: ['movie', 'tv'],
  filename: 'providers/slow.js',
  enabled: true,
  formats: [],
  contentLanguage: [],
  hasSettings: false,
  disabledPlatforms: [],
};

describe('Nuvio stream pipeline', () => {
  it('aborts the scraper network context when its timeout fires', async () => {
    let observedSignal: AbortSignal | undefined;
    let providerRejected = false;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const scraper: LoadedScraper = {
      entry,
      settings: {},
      hasSettings: false,
      getStreams: vi.fn(async () => {
        markStarted();
        observedSignal = scraperNetworkStorage.getStore()?.signal;
        await new Promise<void>((_resolve, reject) => {
          const signal = observedSignal;
          if (!signal) {
            reject(new Error('missing scraper signal'));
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
      }),
    };
    const snapshot: NuvioSnapshot = {
      sha: 'a'.repeat(40),
      fetchedAt: Date.now(),
      scrapers: [scraper],
      entries: [entry],
      dir: '/tmp/nuvio-pipeline-test',
      providerIds: [entry.id],
    };
    const pipeline = new StreamPipeline({
      config: config(),
      logger: logger(),
      snapshots: { ensure: vi.fn(async () => snapshot) } as never,
      cinemeta: {} as never,
    });

    const result = await pipeline.handleResult({
      type: 'movie',
      tmdbId: 123,
    });

    await started;
    expect(result).toEqual({ streams: [], partial: true });
    expect(observedSignal?.aborted).toBe(true);
    expect(providerRejected).toBe(true);
    expect(pipeline.getProviderStats().slow).toMatchObject({
      timeouts: 1,
      errors: 0,
    });
  });
});
