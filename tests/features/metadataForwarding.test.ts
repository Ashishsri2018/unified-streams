import { afterEach, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createGatewayApp } from '../../src/addon/app.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import { WorkerClient } from '../../src/core/workerClient.js';
import { INTERNAL_HEADERS } from '../../src/core/contract.js';
import { MetadataResolver, parseCanonicalYear } from '../../src/core/metadata.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Metadata Forwarding between Gateway and Loopback Workers', () => {
  it('attaches metadata headers in WorkerClient.fetchStream', async () => {
    let capturedHeaders: Headers | undefined;

    const mockFetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers);
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ streams: [] }),
      });
    });

    vi.stubGlobal('fetch', mockFetch);

    const client = new WorkerClient({
      fleet: 'nuvio',
      baseUrl: 'http://127.0.0.1:7002',
      internalToken: 'secret',
    });

    await client.fetchStream(
      'movie',
      'tt1375666',
      '',
      5000,
      'req-test',
      {
        title: 'Inception',
        year: 2010,
        tmdbId: 27205,
        imdbId: 'tt1375666',
      },
    );

    expect(capturedHeaders).toBeDefined();
    expect(capturedHeaders?.get(INTERNAL_HEADERS.REQUEST_ID)).toBe('req-test');
    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_TITLE)).toBe(encodeURIComponent('Inception'));
    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_YEAR)).toBe('2010');
    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_TMDB_ID)).toBe('27205');
    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_IMDB_ID)).toBe('tt1375666');

    vi.unstubAllGlobals();
  });

  it('sanitizes string year containing non-ASCII en-dash (e.g. 2019–) to valid ASCII year', async () => {
    let capturedHeaders: Headers | undefined;

    const mockFetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers);
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ streams: [] }),
      });
    });

    vi.stubGlobal('fetch', mockFetch);

    const client = new WorkerClient({
      fleet: 'nuvio',
      baseUrl: 'http://127.0.0.1:7002',
    });

    await client.fetchStream(
      'series',
      'tt9561862:1:1',
      '',
      5000,
      'req-test-dash',
      {
        title: 'Love, Death & Robots',
        year: '2019–' as unknown as number,
        tmdbId: 86831,
        imdbId: 'tt9561862',
      },
    );

    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_YEAR)).toBe('2019');
    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_TMDB_ID)).toBe('86831');
    expect(capturedHeaders?.get(INTERNAL_HEADERS.META_TITLE)).toBe(encodeURIComponent('Love, Death & Robots'));

    vi.unstubAllGlobals();
  });

  it('correctly parses various year formats with parseCanonicalYear', () => {
    expect(parseCanonicalYear(2019)).toBe(2019);
    expect(parseCanonicalYear('2019–')).toBe(2019);
    expect(parseCanonicalYear('2008–2013')).toBe(2008);
    expect(parseCanonicalYear('2019-2022')).toBe(2019);
    expect(parseCanonicalYear('invalid')).toBeUndefined();
    expect(parseCanonicalYear(null)).toBeUndefined();
    expect(parseCanonicalYear(undefined)).toBeUndefined();
  });

  it('forwards resolved IMDb metadata for TMDB series stream requests', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/tv/1399')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            name: 'Game of Thrones',
            first_air_date: '2011-04-17',
            external_ids: { imdb_id: 'tt0944947' },
          }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        json: async () => ({}),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const fetchStream = vi.fn().mockResolvedValue({ streams: [], outcome: 'ok' });
    const worker = { fetchStream } as unknown as WorkerClient;
    const ctx: StreamHandlerContext = {
      cache: new GatewayStreamCache(),
      workers: { sa7: worker, nuvio: worker, vega: worker },
      addonVersion: '1.0.0',
      policyVersion: '1.0.0',
      maxStreams: 100,
      globalDeadlineMs: 13000,
      workerTimeoutMs: 12000,
      metadataResolver: new MetadataResolver(
        'https://cinemeta.test',
        'tmdb-key',
        undefined,
        { tmdbUrl: 'https://tmdb.test/3' },
      ),
    };
    const app = createGatewayApp(ctx, Date.now());

    const res = await request(app).get('/stream/series/tmdb:1399:1:1.json');

    expect(res.status).toBe(200);
    expect(fetchStream).toHaveBeenCalled();
    const call = fetchStream.mock.calls[0];
    expect(call?.[0]).toBe('series');
    expect(call?.[1]).toBe('tmdb:1399:1:1');
    expect(call?.[5]).toMatchObject({
      title: 'Game of Thrones',
      year: 2011,
      tmdbId: 1399,
      imdbId: 'tt0944947',
    });
  });

  it('resolves a TMDB id from IMDb via TMDB /find when Cinemeta has no mapping', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('cinemeta.test/meta/series/tt0409591.json')) {
        return Promise.resolve({ ok: true, json: async () => ({ meta: { name: 'Naruto' } }) });
      }
      if (url.includes('tmdb.test/3/find/tt0409591')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ movie_results: [], tv_results: [{ id: 46260 }] }),
        });
      }
      if (url.includes('tmdb.test/3/tv/46260')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            name: 'Naruto',
            first_air_date: '2002-10-03',
            external_ids: { imdb_id: 'tt0409591' },
          }),
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const resolver = new MetadataResolver('https://cinemeta.test', 'tmdb-key', undefined, {
      tmdbUrl: 'https://tmdb.test/3',
    });
    const meta = await resolver.resolveImdb('series', 'tt0409591');

    expect(meta?.title).toBe('Naruto');
    expect(meta?.year).toBe(2002);
    expect(meta?.tmdbId).toBe(46260);
    expect(meta?.imdbId).toBe('tt0409591');
  });

  it('prefers TMDB detail title/year when Cinemeta carries a wrong title for the IMDb id', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('cinemeta.test/meta/series/tt0903743.json')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            meta: { name: '2000 UEFA European Football Championship', year: '2000' },
          }),
        });
      }
      if (url.includes('tmdb.test/3/find/tt0903743')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ movie_results: [], tv_results: [{ id: 1396 }] }),
        });
      }
      if (url.includes('tmdb.test/3/tv/1396')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            name: 'Breaking Bad',
            first_air_date: '2008-01-20',
            external_ids: { imdb_id: 'tt0903743' },
          }),
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const resolver = new MetadataResolver('https://cinemeta.test', 'tmdb-key', undefined, {
      tmdbUrl: 'https://tmdb.test/3',
    });
    const meta = await resolver.resolveImdb('series', 'tt0903743');

    expect(meta?.title).toBe('Breaking Bad');
    expect(meta?.year).toBe(2008);
    expect(meta?.tmdbId).toBe(1396);
    expect(meta?.imdbId).toBe('tt0903743');
  });

  it('treats an empty Cinemeta payload as a miss and falls back to TMDB /find', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('cinemeta.test/meta/series/tt9999999.json')) {
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }
      if (url.includes('tmdb.test/3/find/tt9999999')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ movie_results: [], tv_results: [{ id: 424242 }] }),
        });
      }
      if (url.includes('tmdb.test/3/tv/424242')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            name: 'Live Only Show',
            first_air_date: '2024-01-01',
            external_ids: { imdb_id: 'tt9999999' },
          }),
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const resolver = new MetadataResolver('https://cinemeta.test', 'tmdb-key', undefined, {
      tmdbUrl: 'https://tmdb.test/3',
    });
    const meta = await resolver.resolveImdb('series', 'tt9999999');

    expect(meta).toMatchObject({
      title: 'Live Only Show',
      year: 2024,
      type: 'series',
      imdbId: 'tt9999999',
      tmdbId: 424242,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://cinemeta.test/meta/series/tt9999999.json',
    );
  });

  it('caches upstream failures briefly instead of as a 60s not-found', async () => {
    vi.useFakeTimers();
    let cinemetaCalls = 0;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('cinemeta.test')) {
        cinemetaCalls += 1;
        return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
      }
      return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);

    const resolver = new MetadataResolver('https://cinemeta.test', 'tmdb-key', undefined, {
      tmdbUrl: 'https://tmdb.test/3',
    });
    expect(await resolver.resolveImdb('series', 'tt5005005')).toBeNull();
    expect(cinemetaCalls).toBe(1);

    vi.advanceTimersByTime(6000);
    expect(await resolver.resolveImdb('series', 'tt5005005')).toBeNull();
    expect(cinemetaCalls).toBe(2);
  });

  it('keeps a definitive Cinemeta 404 cached for the not-found TTL', async () => {
    vi.useFakeTimers();
    let cinemetaCalls = 0;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('cinemeta.test')) {
        cinemetaCalls += 1;
        return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ movie_results: [], tv_results: [] }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const resolver = new MetadataResolver('https://cinemeta.test', 'tmdb-key', undefined, {
      tmdbUrl: 'https://tmdb.test/3',
    });
    expect(await resolver.resolveImdb('series', 'tt4044044')).toBeNull();
    expect(cinemetaCalls).toBe(1);

    vi.advanceTimersByTime(6000);
    expect(await resolver.resolveImdb('series', 'tt4044044')).toBeNull();
    expect(cinemetaCalls).toBe(1);
  });

  it('forwards both IMDb and TMDB ids and shares the cache between them', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('cinemeta.test/meta/movie/tt1375666.json')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ meta: { name: 'Inception', year: '2010', moviedb_id: 27205 } }),
        });
      }
      if (url.includes('tmdb.test/3/movie/27205')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            title: 'Inception',
            release_date: '2010-07-16',
            external_ids: { imdb_id: 'tt1375666' },
          }),
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const fetchStream = vi.fn().mockResolvedValue({
      streams: [{ title: 'Inception', url: 'https://test/1.mp4' }],
      outcome: 'ok',
    });
    const worker = { fetchStream } as unknown as WorkerClient;
    const ctx: StreamHandlerContext = {
      cache: new GatewayStreamCache(),
      workers: { sa7: worker, nuvio: worker, vega: worker },
      addonVersion: '1.0.0',
      policyVersion: '1.0.0',
      maxStreams: 100,
      globalDeadlineMs: 13000,
      workerTimeoutMs: 12000,
      metadataResolver: new MetadataResolver(
        'https://cinemeta.test',
        'tmdb-key',
        undefined,
        { tmdbUrl: 'https://tmdb.test/3' },
      ),
    };
    const app = createGatewayApp(ctx, Date.now());

    const imdbRes = await request(app).get('/stream/movie/tt1375666.json');
    expect(imdbRes.status).toBe(200);
    expect(fetchStream).toHaveBeenCalledTimes(3);
    expect(fetchStream.mock.calls[0]?.[1]).toBe('tt1375666');
    expect(fetchStream.mock.calls[0]?.[5]).toMatchObject({
      title: 'Inception',
      year: 2010,
      tmdbId: 27205,
      imdbId: 'tt1375666',
    });

    fetchStream.mockClear();
    const tmdbRes = await request(app).get('/stream/movie/tmdb:27205.json');
    expect(tmdbRes.status).toBe(200);
    expect(tmdbRes.body.streams.length).toBeGreaterThan(0);
    expect(tmdbRes.headers['x-cache']).toBe('hit');
    expect(fetchStream).not.toHaveBeenCalled();
  });
});
