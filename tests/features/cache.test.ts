import { describe, it, expect } from 'vitest';
import { GatewayStreamCache } from '../../src/core/cache.js';

describe('gateway stream cache', () => {
  it('does NOT cache empty stream results', () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    const res = cache.set('movie:tt0111161', { streams: [] }, false);
    expect(res).toBe(false);

    const lookup = cache.get('movie:tt0111161');
    expect(lookup.hit).toBe(false);

    const stats = cache.getStats();
    expect(stats.emptySkips).toBe(1);
    expect(stats.size).toBe(0);
  });

  it('caches non-empty stream results and tracks hit/miss stats', () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    const res = cache.set('movie:tt0111161', { streams: [{ url: 'https://test/1.mp4' }] }, false);
    expect(res).toBe(true);

    const lookup = cache.get('movie:tt0111161');
    expect(lookup.hit).toBe(true);
    if (lookup.hit) {
      expect(lookup.value.streams).toHaveLength(1);
      expect(lookup.isPartial).toBe(false);
    }

    const stats = cache.getStats();
    expect(stats.hits).toBe(1);
    expect(stats.sets).toBe(1);
    expect(stats.size).toBe(1);
  });

  it('coalesces concurrent requests to the same key', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    let invocationCount = 0;

    const fetcher = async () => {
      invocationCount++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { value: { streams: [{ url: 'https://test/coalesced.mp4' }] }, isPartial: false };
    };

    const [res1, res2, res3] = await Promise.all([
      cache.coalesce('key1', fetcher),
      cache.coalesce('key1', fetcher),
      cache.coalesce('key1', fetcher),
    ]);

    expect(invocationCount).toBe(1);
    expect(res1.value.streams).toHaveLength(1);
    expect(res2.value.streams).toHaveLength(1);
    expect(res3.value.streams).toHaveLength(1);

    const stats = cache.getStats();
    expect(stats.coalesced).toBe(2);
  });

  it('keeps coalesced followers running when the leader disconnects', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    const leader = new AbortController();
    const follower = new AbortController();
    let upstreamAborted = false;
    let release!: () => void;

    const fetcher = (signal: AbortSignal) =>
      new Promise<{ value: { streams: unknown[] }; isPartial: boolean }>((resolve) => {
        signal.addEventListener('abort', () => {
          upstreamAborted = true;
        });
        release = () =>
          resolve({ value: { streams: [{ url: 'https://test/shared.mp4' }] }, isPartial: false });
      });

    const first = cache.coalesce('abort-key', fetcher, { signal: leader.signal });
    const second = cache.coalesce('abort-key', fetcher, { signal: follower.signal });

    leader.abort();
    await expect(first).rejects.toBeTruthy();
    expect(upstreamAborted).toBe(false);

    release();
    const result = await second;
    expect(result.value.streams).toHaveLength(1);
    expect(result.coalesced).toBe(true);
    expect(upstreamAborted).toBe(false);
  });

  it('aborts the shared upstream run only after every waiter disconnects', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    const firstClient = new AbortController();
    const secondClient = new AbortController();
    let upstreamSignal: AbortSignal | undefined;

    const fetcher = (signal: AbortSignal) =>
      new Promise<{ value: { streams: unknown[] }; isPartial: boolean }>((_resolve, reject) => {
        upstreamSignal = signal;
        signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), {
          once: true,
        });
      });

    const first = cache.coalesce('abort-all', fetcher, { signal: firstClient.signal });
    const second = cache.coalesce('abort-all', fetcher, { signal: secondClient.signal });

    firstClient.abort();
    expect(upstreamSignal?.aborted).toBe(false);

    secondClient.abort();
    expect(upstreamSignal?.aborted).toBe(true);
    await expect(first).rejects.toBeTruthy();
    await expect(second).rejects.toBeTruthy();
  });

  it('rejects an already-aborted caller without starting upstream work', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    const caller = new AbortController();
    let invoked = false;
    caller.abort(new Error('client disconnected'));

    await expect(
      cache.coalesce(
        'already-aborted',
        async () => {
          invoked = true;
          return { value: { streams: [] }, isPartial: false };
        },
        { signal: caller.signal },
      ),
    ).rejects.toThrow('client disconnected');
    expect(invoked).toBe(false);
  });

  it('preserves the partial flag on fresh and coalesced responses', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    const fetcher = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { value: { streams: [{ url: 'https://test/partial.mp4' }] }, isPartial: true };
    };

    const [fresh, coalesced] = await Promise.all([
      cache.coalesce('key2', fetcher),
      cache.coalesce('key2', fetcher),
    ]);

    expect(fresh.isPartial).toBe(true);
    expect(coalesced.isPartial).toBe(true);

    const cached = cache.get('key2');
    expect(cached.hit).toBe(true);
    if (cached.hit) expect(cached.isPartial).toBe(true);
  });

  it('aborts in-flight work when the cache is cleared', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    let upstreamSignal: AbortSignal | undefined;
    const pending = cache.coalesce(
      'clear-abort',
      (signal) =>
        new Promise((_resolve, reject) => {
          upstreamSignal = signal;
          signal.addEventListener(
            'abort',
            () => reject(signal.reason ?? new Error('aborted')),
            { once: true },
          );
        }),
    );
    await Promise.resolve();

    cache.clear();

    expect(upstreamSignal?.aborted).toBe(true);
    await expect(pending).rejects.toThrow('cache cleared');
  });

  it('does not let in-flight work repopulate a cleared cache', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    let release!: (value: { value: { streams: unknown[] }; isPartial: boolean }) => void;
    const pending = cache.coalesce(
      'clear-inflight',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();

    cache.clear();
    release({ value: { streams: [{ url: 'https://test/old.mp4' }] }, isPartial: false });
    await pending;

    expect(cache.get('clear-inflight').hit).toBe(false);
  });

  it('does not let pre-clear in-flight work overwrite a fresh entry', async () => {
    const cache = new GatewayStreamCache<{ streams: unknown[] }>();
    let release!: (value: { value: { streams: unknown[] }; isPartial: boolean }) => void;
    const pending = cache.coalesce(
      'clear-overwrite',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();

    cache.clear();
    await cache.coalesce('clear-overwrite', async () => ({
      value: { streams: [{ url: 'https://test/fresh.mp4' }] },
      isPartial: false,
    }));
    release({ value: { streams: [{ url: 'https://test/old.mp4' }] }, isPartial: false });
    await pending;

    const cached = cache.get('clear-overwrite');
    expect(cached.hit).toBe(true);
    if (cached.hit) {
      expect(cached.value.streams).toEqual([{ url: 'https://test/fresh.mp4' }]);
    }
  });
});
