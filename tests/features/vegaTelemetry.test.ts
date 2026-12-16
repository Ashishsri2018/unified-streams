import { describe, it, expect, vi } from 'vitest';
import { loadConfig } from '../../src/fleets/vega/config.js';
import { StreamPipeline } from '../../src/fleets/vega/pipeline/streamHandler.js';
import type {
  CinemetaApi,
  LoggerLike,
  Post,
  ProviderBundle,
  ProviderContextLike,
  ProviderRegistryApi,
  ProviderSnapshot,
} from '../../src/fleets/vega/types.js';

function logger(): LoggerLike {
  const value: LoggerLike = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    child: () => value,
  };
  return value;
}

describe('vega provider telemetry', () => {
  it('records deadline-truncated providers as skipped, not empty', async () => {
    vi.useFakeTimers();
    const config = loadConfig({
      PORT: '7003',
      DATA_DIR: '/tmp/vega-telemetry-test',
      UPDATE_ON_START: 'false',
      GLOBAL_DEADLINE_MS: '2000',
      SEARCH_TIMEOUT_MS: '10000',
      SETTLE_MS: '0',
      EMPTY_FENCE_MS: '0',
      STREAM_CACHE_TTL_MS: '0',
      PROVIDER_CACHE_TTL_MS: '1000',
    });

    const bundle: ProviderBundle = {
      entry: {
        display_name: 'Slow Provider',
        value: 'slow',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/slow',
      modules: {
        posts: {
          getSearchPosts: () => new Promise(() => {}),
        },
        meta: {
          getMeta: () => ({}),
        },
        stream: {
          getStreams: () => [],
        },
      },
    };

    const snapshot: ProviderSnapshot = {
      sha: 'test',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['slow', bundle]]),
      createdAt: Date.now(),
    };

    const registry: ProviderRegistryApi = {
      context: {} as ProviderContextLike,
      listProviders: () => [bundle],
      getActiveSnapshot: () => snapshot,
      acquire: () => ({ snapshot, release: () => {} }),
      onActivate: () => () => {},
    };

    const cinemeta: CinemetaApi = {
      getMeta: async () => ({
        id: 'tt1234567',
        type: 'movie',
        name: 'Test Movie',
        year: '2020',
      }),
    };

    const pipeline = new StreamPipeline({
      config,
      logger: logger(),
      registry,
      cinemeta,
    });

    try {
      const pending = pipeline.handle({ type: 'movie', imdbId: 'tt1234567' });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2000);
      await pending;

      const stat = pipeline.getMetrics().providerStats.find((entry) => entry.id === 'slow');
      expect(stat).toBeDefined();
      expect(stat?.skipped).toBe(1);
      expect(stat?.calls).toBe(0);
      expect(stat?.empty).toBe(0);
      expect(stat?.errors).toBe(0);
      expect(stat?.timeouts).toBe(0);
    } finally {
      pipeline.dispose();
      vi.useRealTimers();
    }
  }, 10000);

  it('treats providers that resolve no streams as empty, not errors', async () => {
    const config = loadConfig({
      PORT: '7003',
      DATA_DIR: '/tmp/vega-telemetry-test',
      UPDATE_ON_START: 'false',
      GLOBAL_DEADLINE_MS: '2000',
      SEARCH_TIMEOUT_MS: '10000',
      SETTLE_MS: '0',
      EMPTY_FENCE_MS: '0',
      STREAM_CACHE_TTL_MS: '0',
      PROVIDER_CACHE_TTL_MS: '1000',
    });

    const bundle: ProviderBundle = {
      entry: {
        display_name: 'Empty Provider',
        value: 'empty-provider',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/empty-provider',
      modules: {
        posts: {
          getSearchPosts: async () => [
            { title: 'Test Movie', link: 'https://example.test/movie' },
          ],
        },
        meta: {
          getMeta: async () => ({
            imdbId: 'tt1234567',
            type: 'movie',
            title: 'Test Movie',
            year: '2020',
            linkList: [
              {
                directLinks: [
                  { link: 'https://example.test/1.mp4', type: 'movie' },
                ],
              },
            ],
          }),
        },
        stream: {
          getStream: async () => [],
        },
      },
    };

    const snapshot: ProviderSnapshot = {
      sha: 'test',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['empty-provider', bundle]]),
      createdAt: Date.now(),
    };

    const registry: ProviderRegistryApi = {
      context: {} as ProviderContextLike,
      listProviders: () => [bundle],
      getActiveSnapshot: () => snapshot,
      acquire: () => ({ snapshot, release: () => {} }),
      onActivate: () => () => {},
    };

    const cinemeta: CinemetaApi = {
      getMeta: async () => ({
        id: 'tt1234567',
        type: 'movie',
        name: 'Test Movie',
        year: '2020',
      }),
    };

    const pipeline = new StreamPipeline({
      config,
      logger: logger(),
      registry,
      cinemeta,
    });

    await pipeline.handle({ type: 'movie', imdbId: 'tt1234567' });

    const stat = pipeline
      .getMetrics()
      .providerStats?.find((entry) => entry.id === 'empty-provider');

    expect(stat).toBeDefined();
    expect(stat?.state).toBe('closed');
    expect(stat?.calls).toBe(1);
    expect(stat?.ok).toBe(1);
    expect(stat?.empty).toBe(1);
    expect(stat?.errors).toBe(0);
    expect(stat?.timeouts).toBe(0);
    expect(stat?.responseRate).toBe(1);
    expect(stat?.responded).toBe(0);
    expect(stat?.yieldRate).toBe(0);
    expect(stat?.lastError).toBeNull();

    pipeline.dispose();
  }, 10000);

  it('preserves provider telemetry when the registry reactivates after a selection change', async () => {
    const config = loadConfig({
      PORT: '7003',
      DATA_DIR: '/tmp/vega-telemetry-test',
      UPDATE_ON_START: 'false',
      GLOBAL_DEADLINE_MS: '2000',
      SEARCH_TIMEOUT_MS: '10000',
      SETTLE_MS: '0',
      EMPTY_FENCE_MS: '0',
      STREAM_CACHE_TTL_MS: '0',
      PROVIDER_CACHE_TTL_MS: '1000',
    });

    const bundle: ProviderBundle = {
      entry: {
        display_name: 'Selected Provider',
        value: 'selected-provider',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/selected-provider',
      modules: {
        posts: {
          getSearchPosts: async () => [
            { title: 'Test Movie', link: 'https://example.test/movie' },
          ],
        },
        meta: {
          getMeta: async () => ({
            imdbId: 'tt1234567',
            type: 'movie',
            title: 'Test Movie',
            year: '2020',
            linkList: [
              {
                directLinks: [
                  { link: 'https://example.test/1.mp4', type: 'movie' },
                ],
              },
            ],
          }),
        },
        stream: {
          getStream: async () => [
            { link: 'https://cdn.test/1080p.mp4', quality: '1080p' },
          ],
        },
      },
    };

    const snapshot: ProviderSnapshot = {
      sha: 'test',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['selected-provider', bundle]]),
      createdAt: Date.now(),
    };

    let activate: ((next: ProviderSnapshot) => void) | null = null;
    const registry: ProviderRegistryApi = {
      context: {} as ProviderContextLike,
      listProviders: () => [bundle],
      getActiveSnapshot: () => snapshot,
      acquire: () => ({ snapshot, release: () => {} }),
      onActivate: (listener) => {
        activate = listener;
        return () => {
          activate = null;
        };
      },
    };

    const cinemeta: CinemetaApi = {
      getMeta: async () => ({
        id: 'tt1234567',
        type: 'movie',
        name: 'Test Movie',
        year: '2020',
      }),
    };

    const pipeline = new StreamPipeline({
      config,
      logger: logger(),
      registry,
      cinemeta,
    });

    await pipeline.handle({ type: 'movie', imdbId: 'tt1234567' });

    const first = pipeline
      .getMetrics()
      .providerStats.find((entry) => entry.id === 'selected-provider');
    expect(first?.calls).toBe(1);
    expect(first?.ok).toBe(1);

    activate?.({ ...snapshot, createdAt: Date.now() });

    const afterSelection = pipeline
      .getMetrics()
      .providerStats.find((entry) => entry.id === 'selected-provider');
    expect(afterSelection?.calls).toBe(1);
    expect(afterSelection?.ok).toBe(1);

    pipeline.dispose();
  }, 10000);

  it('does not join pre-activation in-flight requests after registry activation', async () => {
    const config = loadConfig({
      PORT: '7003',
      DATA_DIR: '/tmp/vega-telemetry-test',
      UPDATE_ON_START: 'false',
      GLOBAL_DEADLINE_MS: '5000',
      SEARCH_TIMEOUT_MS: '10000',
      SETTLE_MS: '0',
      EMPTY_FENCE_MS: '0',
      STREAM_CACHE_TTL_MS: '0',
      PROVIDER_CACHE_TTL_MS: '1000',
    });

    let releaseOldSearch: ((posts: Post[]) => void) | undefined;
    let markOldSearchStarted: (() => void) | undefined;
    const oldSearchStarted = new Promise<void>((resolve) => {
      markOldSearchStarted = resolve;
    });
    let oldSearches = 0;
    let newSearches = 0;

    const oldBundle: ProviderBundle = {
      entry: {
        display_name: 'Old Provider',
        value: 'old-provider',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/old-provider',
      modules: {
        posts: {
          getSearchPosts: () => {
            oldSearches += 1;
            const pending = new Promise<Post[]>((resolve) => {
              releaseOldSearch = resolve;
            });
            markOldSearchStarted?.();
            return pending;
          },
        },
        meta: {
          getMeta: () => ({
            imdbId: 'tt1234567',
            type: 'movie',
            title: 'Test Movie',
            year: '2020',
            linkList: [
              {
                directLinks: [{ link: 'https://cdn.test/old.mp4', type: 'movie' }],
              },
            ],
          }),
        },
        stream: {
          getStream: () => [{ link: 'https://cdn.test/old.mp4', quality: '1080p' }],
        },
      },
    };

    const newBundle: ProviderBundle = {
      entry: {
        display_name: 'New Provider',
        value: 'new-provider',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/new-provider',
      modules: {
        posts: {
          getSearchPosts: () => {
            newSearches += 1;
            return [{ title: 'Test Movie', link: 'https://example.test/movie' }];
          },
        },
        meta: {
          getMeta: () => ({
            imdbId: 'tt1234567',
            type: 'movie',
            title: 'Test Movie',
            year: '2020',
            linkList: [
              {
                directLinks: [{ link: 'https://cdn.test/new.mp4', type: 'movie' }],
              },
            ],
          }),
        },
        stream: {
          getStream: () => [{ link: 'https://cdn.test/new.mp4', quality: '1080p' }],
        },
      },
    };

    const oldSnapshot: ProviderSnapshot = {
      sha: 'old',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['old-provider', oldBundle]]),
      createdAt: Date.now(),
    };
    const newSnapshot: ProviderSnapshot = {
      sha: 'new',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['new-provider', newBundle]]),
      createdAt: Date.now(),
    };

    let activeSnapshot = oldSnapshot;
    let activate: ((next: ProviderSnapshot) => void) | undefined;
    const registry: ProviderRegistryApi = {
      context: {} as ProviderContextLike,
      listProviders: () => Array.from(activeSnapshot.bundles.values()),
      getActiveSnapshot: () => activeSnapshot,
      acquire: () => ({ snapshot: activeSnapshot, release: () => {} }),
      onActivate: (listener) => {
        activate = listener;
        return () => {
          if (activate === listener) activate = undefined;
        };
      },
    };

    const cinemeta: CinemetaApi = {
      getMeta: async () => ({
        id: 'tt1234567',
        type: 'movie',
        name: 'Test Movie',
        year: '2020',
      }),
    };

    const pipeline = new StreamPipeline({
      config,
      logger: logger(),
      registry,
      cinemeta,
    });

    try {
      const first = pipeline.handle({ type: 'movie', imdbId: 'tt1234567' });
      await oldSearchStarted;

      activeSnapshot = newSnapshot;
      activate?.(newSnapshot);

      const second = await pipeline.handle({ type: 'movie', imdbId: 'tt1234567' });
      expect(oldSearches).toBe(1);
      expect(newSearches).toBe(1);
      expect(second.map((stream) => stream.url)).toEqual(['https://cdn.test/new.mp4']);

      releaseOldSearch?.([{ title: 'Test Movie', link: 'https://example.test/movie' }]);
      const firstStreams = await first;
      expect(firstStreams.map((stream) => stream.url)).toEqual(['https://cdn.test/old.mp4']);
    } finally {
      pipeline.dispose();
    }
  }, 10000);

  it('classifies abort/cancel errors as timeouts, not provider errors', async () => {
    const config = loadConfig({
      PORT: '7003',
      DATA_DIR: '/tmp/vega-telemetry-test',
      UPDATE_ON_START: 'false',
      GLOBAL_DEADLINE_MS: '2000',
      SEARCH_TIMEOUT_MS: '10000',
      SETTLE_MS: '0',
      EMPTY_FENCE_MS: '0',
      STREAM_CACHE_TTL_MS: '0',
      PROVIDER_CACHE_TTL_MS: '1000',
    });

    const canceled = new Error('canceled') as Error & { code?: string };
    canceled.name = 'CanceledError';
    canceled.code = 'ERR_CANCELED';

    const bundle: ProviderBundle = {
      entry: {
        display_name: 'Canceled Provider',
        value: 'canceled-provider',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/canceled-provider',
      modules: {
        posts: {
          getSearchPosts: async () => {
            throw canceled;
          },
        },
        meta: {
          getMeta: () => ({}),
        },
        stream: {
          getStreams: () => [],
        },
      },
    };

    const snapshot: ProviderSnapshot = {
      sha: 'test',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['canceled-provider', bundle]]),
      createdAt: Date.now(),
    };

    const registry: ProviderRegistryApi = {
      context: {} as ProviderContextLike,
      listProviders: () => [bundle],
      getActiveSnapshot: () => snapshot,
      acquire: () => ({ snapshot, release: () => {} }),
      onActivate: () => () => {},
    };

    const cinemeta: CinemetaApi = {
      getMeta: async () => ({
        id: 'tt1234567',
        type: 'movie',
        name: 'Test Movie',
        year: '2020',
      }),
    };

    const pipeline = new StreamPipeline({
      config,
      logger: logger(),
      registry,
      cinemeta,
    });

    await pipeline.handle({ type: 'movie', imdbId: 'tt1234567' });

    const stat = pipeline
      .getMetrics()
      .providerStats.find((entry) => entry.id === 'canceled-provider');

    expect(stat).toBeDefined();
    expect(stat?.calls).toBe(1);
    expect(stat?.timeouts).toBe(1);
    expect(stat?.errors).toBe(0);
    expect(stat?.lastError).toBe('canceled');

    pipeline.dispose();
  }, 10000);

  it('accepts and processes stream request with both imdbId and tmdbId', async () => {
    const config = loadConfig({
      PORT: '7003',
      DATA_DIR: '/tmp/vega-telemetry-test',
      UPDATE_ON_START: 'false',
      GLOBAL_DEADLINE_MS: '2000',
      SEARCH_TIMEOUT_MS: '10000',
      SETTLE_MS: '0',
      EMPTY_FENCE_MS: '0',
      STREAM_CACHE_TTL_MS: '0',
      PROVIDER_CACHE_TTL_MS: '1000',
    });

    const bundle: ProviderBundle = {
      entry: {
        display_name: 'Fast Provider',
        value: 'fast-provider',
        version: '1.0.0',
        disabled: false,
      },
      dir: '/tmp/vega-telemetry-test/fast',
      modules: {
        posts: {
          getSearchPosts: () => [{ title: 'Love, Death & Robots', link: 'https://test/1' }],
        },
        meta: {
          getMeta: () => ({
            title: 'Love, Death & Robots',
            imdbId: 'tt9561862',
            linkList: [
              {
                title: 'S01E01',
                directLinks: [{ link: 'https://test/ep1', type: 'series' }],
              },
            ],
          }),
        },
        stream: {
          getStream: () => [{ link: 'https://cdn.test/1080p.mp4', quality: '1080p' }],
        },
      },
    };

    const snapshot: ProviderSnapshot = {
      sha: 'test',
      rootDir: '/tmp/vega-telemetry-test',
      urls: {},
      bundles: new Map([['fast-provider', bundle]]),
      createdAt: Date.now(),
    };

    const registry: ProviderRegistryApi = {
      context: {} as ProviderContextLike,
      listProviders: () => [bundle],
      getActiveSnapshot: () => snapshot,
      acquire: () => ({ snapshot, release: () => {} }),
      onActivate: () => () => {},
    };

    const cinemeta: CinemetaApi = {
      getMeta: async () => ({
        id: 'tt9561862',
        type: 'series',
        name: 'Love, Death & Robots',
        year: '2019',
      }),
    };

    const pipeline = new StreamPipeline({
      config,
      logger: logger(),
      registry,
      cinemeta,
    });

    const streams = await pipeline.handle({
      type: 'series',
      imdbId: 'tt9561862',
      tmdbId: 86831,
      season: 1,
      episode: 1,
    });

    expect(pipeline.getMetrics().requests).toBe(1);
    expect(streams.length).toBeGreaterThan(0);
    expect(streams[0].url).toBe('https://cdn.test/1080p.mp4');

    pipeline.dispose();
  });
});
