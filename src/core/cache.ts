/**
 * Gateway response cache with LRU eviction, request coalescing (singleflight),
 * and separate complete (180s) vs partial (30s) TTLs. Never caches empty streams.
 */

export interface CacheOptions {
  fullTtlMs: number;
  partialTtlMs: number;
  maxEntries: number;
}

export interface CacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  sets: number;
  evictions: number;
  expired: number;
  partialSets: number;
  emptySkips: number;
  size: number;
  maxEntries: number;
  fullTtlMs: number;
  partialTtlMs: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  isPartial: boolean;
}

interface InFlight<T> {
  promise: Promise<{ value: T; isPartial: boolean }>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
}

export interface CoalesceResult<T> {
  value: T;
  isPartial: boolean;
  hit: boolean;
  coalesced: boolean;
}

export interface CoalesceOptions {
  signal?: AbortSignal;
}

export class GatewayStreamCache<T extends { streams: unknown[] }> {
  private map = new Map<string, CacheEntry<T>>();
  private inFlight = new Map<string, InFlight<T>>();
  private generation = 0;
  private stats: CacheStats;
  private readonly fullTtlMs: number;
  private readonly partialTtlMs: number;
  private readonly maxEntries: number;

  constructor(options?: Partial<CacheOptions>) {
    this.fullTtlMs = options?.fullTtlMs ?? 180000;
    this.partialTtlMs = options?.partialTtlMs ?? 30000;
    this.maxEntries = options?.maxEntries ?? 5000;

    this.stats = {
      hits: 0,
      misses: 0,
      coalesced: 0,
      sets: 0,
      evictions: 0,
      expired: 0,
      partialSets: 0,
      emptySkips: 0,
      size: 0,
      maxEntries: this.maxEntries,
      fullTtlMs: this.fullTtlMs,
      partialTtlMs: this.partialTtlMs,
    };
  }

  get(key: string): { hit: true; value: T; isPartial: boolean } | { hit: false } {
    const entry = this.map.get(key);
    if (!entry) {
      this.stats.misses++;
      return { hit: false };
    }

    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      this.stats.expired++;
      this.stats.misses++;
      this.stats.size = this.map.size;
      return { hit: false };
    }

    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    this.stats.hits++;
    return { hit: true, value: entry.value, isPartial: entry.isPartial };
  }

  set(key: string, value: T, isPartial: boolean): boolean {
    // Rule: Never cache empty stream results!
    if (!value || !Array.isArray(value.streams) || value.streams.length === 0) {
      this.stats.emptySkips++;
      return false;
    }

    const ttl = isPartial ? this.partialTtlMs : this.fullTtlMs;
    const expiresAt = Date.now() + ttl;

    // Refresh LRU order on overwrite, otherwise evict the oldest entry.
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
        this.stats.evictions++;
      }
    }

    this.map.set(key, { value, expiresAt, isPartial });
    this.stats.sets++;
    if (isPartial) this.stats.partialSets++;
    this.stats.size = this.map.size;
    return true;
  }

  /**
   * Share one upstream run between concurrent callers. The run is aborted only
   * when every waiter has disconnected, so one canceled Stremio request cannot
   * fail the others that are still waiting on the same key.
   */
  async coalesce(
    key: string,
    fn: (signal: AbortSignal) => Promise<{ value: T; isPartial: boolean }>,
    options: CoalesceOptions = {},
  ): Promise<CoalesceResult<T>> {
    const cached = this.get(key);
    if (cached.hit) {
      return { value: cached.value, isPartial: cached.isPartial, hit: true, coalesced: false };
    }

    const signal = options.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new Error('client disconnected');
    }

    const coalesced = this.inFlight.has(key);
    let entry = this.inFlight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const generation = this.generation;
      const created: InFlight<T> = {
        controller,
        waiters: 0,
        settled: false,
        promise: undefined as unknown as Promise<{ value: T; isPartial: boolean }>,
      };
      created.promise = (async () => {
        try {
          const result = await fn(controller.signal);
          if (generation === this.generation) {
            this.set(key, result.value, result.isPartial);
          }
          return result;
        } finally {
          created.settled = true;
          if (this.inFlight.get(key) === created) this.inFlight.delete(key);
        }
      })();
      this.inFlight.set(key, created);
      entry = created;
    }

    const active = entry;
    active.waiters += 1;
    let released = false;
    let rejectOnAbort: ((reason: unknown) => void) | undefined;
    const aborted = signal
      ? new Promise<never>((_resolve, reject) => {
          rejectOnAbort = reject;
        })
      : undefined;
    const release = (abort: boolean): void => {
      if (released) return;
      released = true;
      active.waiters -= 1;
      if (abort && active.waiters === 0 && !active.settled) {
        active.controller.abort(signal?.reason ?? new Error('all clients disconnected'));
      }
    };
    const onAbort = (): void => {
      release(true);
      rejectOnAbort?.(signal?.reason ?? new Error('client disconnected'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      // Close the race where the signal aborts between the initial check and
      // listener registration.
      if (signal.aborted) onAbort();
    }

    if (coalesced) this.stats.coalesced++;
    try {
      const result = aborted
        ? await Promise.race([active.promise, aborted])
        : await active.promise;
      return {
        value: result.value,
        isPartial: result.isPartial,
        hit: coalesced,
        coalesced,
      };
    } finally {
      release(false);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  getStats(): CacheStats {
    return { ...this.stats, size: this.map.size };
  }

  clear(): void {
    this.generation += 1;
    for (const entry of this.inFlight.values()) {
      if (!entry.settled) {
        entry.controller.abort(new Error('cache cleared'));
      }
    }
    this.map.clear();
    this.inFlight.clear();
    this.stats.size = 0;
  }
}
