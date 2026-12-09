import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createGatewayApp } from '../../src/addon/app.js';
import { resetCatalogCache } from '../../src/addon/catalog.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import type { WorkerClient } from '../../src/core/workerClient.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';
import { decodeUserConfig, encodeUserConfig } from '../../src/addon/userConfig.js';

function worker(overrides: Record<string, unknown> = {}) {
  return {
    fleet: 'sa7',
    baseUrl: 'http://127.0.0.1:7001',
    getProviders: vi.fn().mockResolvedValue({ fleet: 'sa7', version: 1, providers: [] }),
    getHealth: vi.fn().mockResolvedValue({ ok: true, fleet: 'sa7' }),
    fetchStream: vi.fn().mockResolvedValue({ streams: [], outcome: 'ok' }),
    reload: vi.fn(),
    ...overrides,
  } as unknown as WorkerClient;
}

function makeApp(w = worker()) {
  const ctx: StreamHandlerContext = {
    cache: new GatewayStreamCache(),
    workers: { sa7: w, nuvio: w, vega: w },
    addonVersion: '1.0.0',
    policyVersion: 'policy-1',
    maxStreams: 100,
    globalDeadlineMs: 12000,
    workerTimeoutMs: 10000,
  };
  return { app: createGatewayApp(ctx, Date.now()), ctx, w };
}

describe('improvements: gateway', () => {
  beforeEach(() => resetCatalogCache());

  it('TRACE returns 405 with Allow', async () => {
    const { app } = makeApp();
    const res = await request(app).trace('/manifest.json');
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET, HEAD, OPTIONS');
  });

  it('HEAD on an invalid stream id returns empty 200 without fan-out', async () => {
    const w = worker();
    const { app } = makeApp(w);
    const res = await request(app).head('/stream/bogus/tt123.json');
    expect(res.status).toBe(200);
    expect(res.headers['x-cache']).toBe('bypass');
    expect(w.fetchStream).not.toHaveBeenCalled();
  });

  it('duplicate backends are deduped at decode time', () => {
    const encoded = encodeUserConfig({ backends: ['sa7', 'sa7', 'vega', 'sa7'] as never });
    expect(decodeUserConfig(encoded).backends).toEqual(['sa7', 'vega']);
    const bogus = Buffer.from(JSON.stringify({ v: 2, backends: ['sa7', 'bogus', 'vega', 'vega'] })).toString('base64url');
    expect(decodeUserConfig(bogus).backends).toEqual(['sa7', 'vega']);
  });

  it('concurrent cold catalog requests share one fan-out (singleflight)', async () => {
    const slow = worker({
      getProviders: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 50));
        return { fleet: 'sa7', version: 1, providers: [] };
      }),
    });
    const { app } = makeApp(slow);
    const [a, b, c] = await Promise.all([
      request(app).get('/api/providers/catalog'),
      request(app).get('/api/providers/catalog'),
      request(app).get('/api/providers/catalog'),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(200);
    // One build fans out to 3 fleets; the same mock serves all three.
    // Without singleflight this would be 9 calls.
    expect(slow.getProviders).toHaveBeenCalledTimes(3);
  });
});
