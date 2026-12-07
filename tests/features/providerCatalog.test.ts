import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createGatewayApp } from '../../src/addon/app.js';
import { resetCatalogCache } from '../../src/addon/catalog.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import type { WorkerClient } from '../../src/core/workerClient.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';

function catalogWorker(fleet: string, providers: unknown[]) {
  return {
    fleet,
    baseUrl: 'http://127.0.0.1:7001',
    getProviders: vi.fn().mockResolvedValue({ fleet, version: 3, providers }),
    getHealth: vi.fn(),
    fetchStream: vi.fn(),
    reload: vi.fn(),
  } as unknown as WorkerClient;
}

const provider = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Provider ${id}`,
  types: ['movie', 'series'],
  enabled: true,
  upstreamEnabled: true,
  adopted: false,
  loaded: true,
  locked: false,
  missing: false,
  lastError: 'secret upstream detail',
  version: 'v1.0.0',
  isNew: false,
  updated: false,
  previousVersion: null,
  ...overrides,
});

function makeApp(workers: Record<string, WorkerClient>) {
  const ctx: StreamHandlerContext = {
    cache: new GatewayStreamCache(),
    workers: workers as StreamHandlerContext['workers'],
    addonVersion: '1.0.0',
    policyVersion: 'policy-1',
    maxStreams: 1000,
    globalDeadlineMs: 12000,
    workerTimeoutMs: 10000,
  };
  return createGatewayApp(ctx, Date.now());
}

describe('GET /api/providers/catalog', () => {
  beforeEach(() => {
    resetCatalogCache();
  });

  it('returns a sanitized, grouped-by-fleet catalog', async () => {
    const sa7 = catalogWorker('sa7', [
      provider('a'),
      provider('locked', { locked: true }),
      provider('b', { types: ['anime'], upstreamEnabled: false }),
    ]);
    const app = makeApp({
      sa7,
      nuvio: catalogWorker('nuvio', [provider('c')]),
      vega: catalogWorker('vega', []),
    });

    const res = await request(app).get('/api/providers/catalog');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.body;
    expect(body.ok).toBe(true);
    expect(body.checkedAt).toBeTruthy();
    expect(body.fleets).toHaveLength(3);
    const sa7Fleet = body.fleets.find((fleet: { fleet: string }) => fleet.fleet === 'sa7');
    expect(sa7Fleet.providers.map((entry: { id: string }) => entry.id)).toEqual(['a', 'b']);
    expect(JSON.stringify(body)).not.toContain('secret upstream detail');
    expect(JSON.stringify(body)).not.toContain('v1.0.0');
    expect(JSON.stringify(body)).not.toContain('previousVersion');
  });

  it('fails open when workers reject', async () => {
    const failing = catalogWorker('sa7', []);
    failing.getProviders = vi.fn().mockRejectedValue(new Error('worker down')) as WorkerClient['getProviders'];
    const app = makeApp({
      sa7: failing,
      nuvio: catalogWorker('nuvio', []),
      vega: catalogWorker('vega', []),
    });
    const res = await request(app).get('/api/providers/catalog');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const sa7 = res.body.fleets.find((fleet: { fleet: string }) => fleet.fleet === 'sa7');
    expect(sa7.ok).toBe(false);
    expect(sa7.error).toBeTruthy();
    expect(sa7.providers).toEqual([]);
  });

  it('returns 200 unavailable when every fleet fails', async () => {
    const failing = {
      fleet: 'sa7',
      baseUrl: 'http://127.0.0.1:7001',
      getProviders: vi.fn().mockRejectedValue(new Error('down')),
      getHealth: vi.fn(),
      fetchStream: vi.fn(),
      reload: vi.fn(),
    } as unknown as WorkerClient;
    const app = makeApp({ sa7: failing, nuvio: failing, vega: failing });
    const res = await request(app).get('/api/providers/catalog');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, error: 'unavailable', fleets: [] });
  });

  it('caches an all-fleet failure briefly instead of refanning out per request', async () => {
    const failing = {
      fleet: 'sa7',
      baseUrl: 'http://127.0.0.1:7001',
      getProviders: vi.fn().mockRejectedValue(new Error('down')),
      getHealth: vi.fn(),
      fetchStream: vi.fn(),
      reload: vi.fn(),
    } as unknown as WorkerClient;
    const app = makeApp({ sa7: failing, nuvio: failing, vega: failing });

    expect((await request(app).get('/api/providers/catalog')).body.ok).toBe(false);
    expect((await request(app).get('/api/providers/catalog')).body.ok).toBe(false);
    expect(failing.getProviders).toHaveBeenCalledTimes(3);
  });

  it('supports HEAD without worker fan-out and caches GET results', async () => {
    const sa7 = catalogWorker('sa7', [provider('a')]);
    const app = makeApp({ sa7, nuvio: catalogWorker('nuvio', []), vega: catalogWorker('vega', []) });

    const head = await request(app).head('/api/providers/catalog');
    expect(head.status).toBe(200);
    expect(head.text).toBeFalsy();
    expect(sa7.getProviders).not.toHaveBeenCalled();

    await request(app).get('/api/providers/catalog');
    await request(app).get('/api/providers/catalog');
    expect(sa7.getProviders).toHaveBeenCalledTimes(1);
    expect(sa7.getProviders).toHaveBeenCalledWith(1500);
  });

  it('supports OPTIONS and rejects unsupported methods', async () => {
    const app = makeApp({
      sa7: catalogWorker('sa7', []),
      nuvio: catalogWorker('nuvio', []),
      vega: catalogWorker('vega', []),
    });
    const options = await request(app).options('/api/providers/catalog');
    expect(options.status).toBe(204);
    expect(options.headers['allow']).toBe('GET, HEAD, OPTIONS');
    const post = await request(app).post('/api/providers/catalog');
    expect(post.status).toBe(405);
    expect(post.headers['allow']).toBe('GET, HEAD, OPTIONS');
  });
});
