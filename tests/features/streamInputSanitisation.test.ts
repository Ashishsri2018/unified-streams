import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createGatewayApp } from '../../src/addon/app.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import { WorkerClient } from '../../src/core/workerClient.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';

/**
 * Input sanitisation on the public /stream surface: hostile type/id segments,
 * oversized config segments, and malformed X-Request-Id headers must never
 * reach the workers and must never produce non-200 responses.
 */
describe('stream route input sanitisation', () => {
  function makeMockWorker(): WorkerClient {
    return {
      fleet: 'sa7',
      baseUrl: 'http://127.0.0.1:7001',
      getHealth: vi.fn().mockResolvedValue({
        fleet: 'sa7',
        ok: true,
        status: 'ok',
        providers: { total: 0, circuits: { open: 0, halfOpen: 0 }, stats: [] },
      }),
      fetchStream: vi
        .fn()
        .mockResolvedValue({ streams: [{ title: 'Direct', url: 'https://test/1.mp4' }], outcome: 'ok' }),
      reload: vi.fn().mockResolvedValue(true),
    } as unknown as WorkerClient;
  }

  function makeApp(): { app: ReturnType<typeof createGatewayApp>; workers: Record<string, WorkerClient>; ctx: StreamHandlerContext } {
    const mockWorker = makeMockWorker();
    const workers = { sa7: mockWorker, nuvio: mockWorker, vega: mockWorker } as unknown as Record<
      'sa7' | 'nuvio' | 'vega',
      WorkerClient
    >;
    const ctx: StreamHandlerContext = {
      cache: new GatewayStreamCache(),
      workers,
      addonVersion: '1.0.0',
      policyVersion: '1.0.0',
      hasTmdb: true,
      maxStreams: 1000,
      globalDeadlineMs: 12000,
      workerTimeoutMs: 10000,
    };
    return { app: createGatewayApp(ctx, Date.now()), workers, ctx };
  }

  it('rejects invalid content types without fanning out to workers', async () => {
    const { app, workers } = makeApp();
    const fetchMock = workers.sa7.fetchStream as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();

    const res = await request(app).get('/stream/whatever/tt0111161.json');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ streams: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects path-traversal style ids without fanning out', async () => {
    const { app, workers } = makeApp();
    const fetchMock = workers.sa7.fetchStream as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();

    const res = await request(app).get('/stream/movie/tt0111161%2F..%2F.json');
    // Percent-encoded traversal must not resolve into worker fan-out
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects overly long type and id segments without fan-out', async () => {
    const { app, workers } = makeApp();
    const fetchMock = workers.sa7.fetchStream as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();

    const longId = `tt${'1'.repeat(5000)}.json`;
    const res = await request(app).get(`/stream/movie/${longId}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ streams: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to defaults for an oversized config segment and still serves', async () => {
    const { app } = makeApp();
    // Config rides as the leading :config segment; decodeUserConfig caps it
    // at 4096 chars and resets to defaults beyond that.
    const hugeConfig = 'a'.repeat(10000);
    const res = await request(app).get(`/${hugeConfig}/stream/movie/tt0111161.json`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('falls back to defaults for a corrupt config segment', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/!!!!not-base64@@@/stream/movie/tt0111161.json');
    expect(res.status).toBe(200);
  });

  it('echoes a well-formed X-Request-Id back to the client', async () => {
    const { app } = makeApp();
    const res = await request(app)
      .get('/stream/movie/tt0111161.json')
      .set('X-Request-Id', 'req-abc123');
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBe('req-abc123');
  });

  it('replaces a hostile or oversized X-Request-Id with a generated id', async () => {
    const { app } = makeApp();
    // Allowed charset is [A-Za-z0-9._:-] up to 128 chars.
    const res = await request(app)
      .get('/stream/movie/tt0111161.json')
      .set('X-Request-Id', '<script>alert(1)</script>');
    expect(res.status).toBe(200);
    const echoed = res.headers['x-request-id'];
    expect(echoed).toMatch(/^req-\d+-[a-z0-9]{8}$/);
    expect(echoed).not.toContain('<');

    const tooLong = `${'a'.repeat(200)}.json`;
    const res2 = await request(app)
      .get('/stream/movie/tt0111161.json')
      .set('X-Request-Id', tooLong);
    expect(res2.headers['x-request-id']).toMatch(/^req-\d+-[a-z0-9]{8}$/);
  });

  it('generates an id when the header is missing entirely', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/stream/movie/tt0111161.json');
    expect(res.headers['x-request-id']).toMatch(/^req-\d+-[a-z0-9]{8}$/);
  });

  it('returns 200 empty streams for series ids without a season', async () => {
    const { app, workers } = makeApp();
    const fetchMock = workers.sa7.fetchStream as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();

    const res = await request(app).get('/stream/series/tt0944947.json');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ streams: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports unsupported methods being rejected at the route layer', async () => {
    const { app } = makeApp();
    const res = await request(app).post('/stream/movie/tt0111161.json');
    expect(res.status).toBe(405);
  });
});