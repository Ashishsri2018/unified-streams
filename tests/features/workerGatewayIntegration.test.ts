import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import {
  createInternalServer,
  sendJson,
  type FleetInstance,
} from '../../src/core/internalServer.js';
import { WorkerClient } from '../../src/core/workerClient.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import { createGatewayApp } from '../../src/addon/app.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';
import type { StremioStream } from '../../src/addon/filters.js';
import type { MetadataResolver } from '../../src/core/metadata.js';

type FleetName = 'sa7' | 'nuvio' | 'vega';

interface RecordedCall {
  pathname: string;
  headers: http.IncomingHttpHeaders;
}

interface RunningWorker {
  server: http.Server;
  port: number;
  calls: RecordedCall[];
}

const FLEET_STREAMS: Record<FleetName, StremioStream[]> = {
  sa7: [
    { name: 'SA7 Direct', title: 'SA7 1080p', url: 'https://cdn.sa7.test/movie.mp4' },
    { name: 'SA7 Page', title: 'Watch page', url: 'https://sa7.test/watch/page.html' },
    { name: 'SA7 Pack', title: 'Pack', url: 'https://cdn.sa7.test/pack.zip' },
  ],
  nuvio: [{ name: 'Nuvio', title: 'Nuvio 720p', url: 'https://cdn.shared.test/same.mp4' }],
  vega: [
    { name: 'Vega', title: 'Vega 1080p', url: 'https://cdn.shared.test/same.mp4' },
    { name: 'Vega HLS', title: 'Vega HLS', url: 'https://cdn.vega.test/live.m3u8' },
  ],
};

async function startWorker(fleet: FleetName, internalToken = ''): Promise<RunningWorker> {
  const calls: RecordedCall[] = [];
  const handlers: FleetInstance['handlers'] = {
    health: (_req, res, requestId) =>
      sendJson(res, 200, { fleet, ok: true, status: 'ok' }, requestId),
    stream: (req, res, pathname, requestId) => {
      calls.push({ pathname, headers: req.headers });
      sendJson(res, 200, { streams: FLEET_STREAMS[fleet] }, requestId);
    },
    reload: (_req, res, requestId) =>
      sendJson(res, 200, { ok: true, reloadedAt: new Date().toISOString() }, requestId),
  };
  const server = createInternalServer('127.0.0.1', {
    port: 0,
    internalToken,
    handlers,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('worker did not bind');
  return { server, port: address.port, calls };
}

function closeWorker(worker: RunningWorker): Promise<void> {
  return new Promise((resolve) => worker.server.close(() => resolve()));
}

describe('gateway to loopback workers integration', () => {
  let workers: Record<FleetName, RunningWorker>;
  let clients: Record<FleetName, WorkerClient>;

  beforeAll(async () => {
    const sa7 = await startWorker('sa7');
    const nuvio = await startWorker('nuvio');
    const vega = await startWorker('vega');
    workers = { sa7, nuvio, vega };
    const client = (fleet: FleetName): WorkerClient =>
      new WorkerClient({ fleet, baseUrl: `http://127.0.0.1:${workers[fleet].port}` });
    clients = { sa7: client('sa7'), nuvio: client('nuvio'), vega: client('vega') };
  });

  afterAll(async () => {
    await Promise.all(Object.values(workers).map(closeWorker));
  });

  beforeEach(() => {
    for (const worker of Object.values(workers)) worker.calls.length = 0;
  });

  function createApp(metadataResolver?: MetadataResolver): ReturnType<typeof createGatewayApp> {
    const ctx: StreamHandlerContext = {
      cache: new GatewayStreamCache(),
      workers: clients,
      addonVersion: '1.0.0',
      policyVersion: '1.0.0',
      hasTmdb: true,
      maxStreams: 1000,
      globalDeadlineMs: 12000,
      workerTimeoutMs: 10000,
      metadataResolver,
    };
    return createGatewayApp(ctx, Date.now());
  }

  it('fans out over real HTTP workers, forwards metadata, and merges results', async () => {
    const metadataResolver = {
      resolveContent: async () => ({
        title: 'The Matrix',
        year: 1999,
        tmdbId: 603,
        imdbId: 'tt0133093',
      }),
    } as unknown as MetadataResolver;
    const app = createApp(metadataResolver);

    const res = await request(app).get('/stream/movie/tt0111161.json');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-cache']).toBe('miss');

    const streams = res.body.streams as StremioStream[];
    expect(streams).toHaveLength(5);

    const direct = streams.find((stream) => stream.title === 'SA7 1080p');
    expect(direct?.url).toBe('https://cdn.sa7.test/movie.mp4');
    expect(direct?.externalUrl).toBeUndefined();

    const page = streams.find((stream) => stream.title === '🖥️ Watch page');
    expect(page?.externalUrl).toBe('https://sa7.test/watch/page.html');
    expect(page?.url).toBeUndefined();

    const archive = streams.find((stream) => stream.name === '🔲 SA7 Pack');
    expect(archive?.externalUrl).toBe('https://cdn.sa7.test/pack.zip');
    expect(archive?.title).toBe('🖥️ Pack');

    const shared = streams.filter((stream) => stream.url === 'https://cdn.shared.test/same.mp4');
    expect(shared).toHaveLength(1);
    expect(shared[0].title).toBe('Vega 1080p');
    expect(shared[0].behaviorHints?.bingeGroup).toBe('vega:auto');

    const requestId = res.headers['x-request-id'];
    expect(requestId).toMatch(/^req-/);
    for (const worker of Object.values(workers)) {
      expect(worker.calls).toHaveLength(1);
      const call = worker.calls[0];
      expect(call.pathname).toBe('/internal/stream/movie/tt0111161.json');
      expect(call.headers['x-request-id']).toBe(requestId);
      expect(call.headers['x-meta-title']).toBe(encodeURIComponent('The Matrix'));
      expect(call.headers['x-meta-year']).toBe('1999');
      expect(call.headers['x-meta-tmdb-id']).toBe('603');
      expect(call.headers['x-meta-imdb-id']).toBe('tt0133093');
      expect(call.headers['x-deadline-ms']).toBeDefined();
    }
  });

  it('serves the second identical request from the gateway cache', async () => {
    const app = createApp();

    const first = await request(app).get('/stream/movie/tt0903747.json');
    expect(first.status).toBe(200);
    expect(first.headers['x-cache']).toBe('miss');
    expect(first.body.streams).toHaveLength(5);

    const callsAfterFirst = Object.values(workers).map((worker) => worker.calls.length);
    const second = await request(app).get('/stream/movie/tt0903747.json');
    expect(second.status).toBe(200);
    expect(second.headers['x-cache']).toBe('hit');
    expect(second.body.streams).toHaveLength(5);
    expect(Object.values(workers).map((worker) => worker.calls.length)).toEqual(callsAfterFirst);
  });

  it('enforces the internal token over real HTTP and fails open at the client', async () => {
    const secured = await startWorker('sa7', 'secret-token');
    try {
      const baseUrl = `http://127.0.0.1:${secured.port}`;
      const authorized = new WorkerClient({ fleet: 'sa7', baseUrl, internalToken: 'secret-token' });
      const health = await authorized.getHealth();
      expect('ok' in health && health.ok).toBe(true);
      const allowed = await authorized.fetchStream('movie', 'tt1', '', 5000);
      expect(allowed.outcome).toBe('ok');
      expect(allowed.streams).toHaveLength(FLEET_STREAMS.sa7.length);

      const denied = new WorkerClient({ fleet: 'sa7', baseUrl });
      const rejected = await denied.fetchStream('movie', 'tt1', '', 5000);
      expect(rejected.outcome).toBe('error');
      expect(rejected.streams).toEqual([]);
      expect(secured.calls).toHaveLength(1);
    } finally {
      await closeWorker(secured);
    }
  });
});
