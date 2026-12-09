import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/updater/fetchers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/updater/fetchers.js')>();
  return {
    ...actual,
    fetchGitHubHead: vi.fn(),
    fetchCodebergHead: vi.fn(),
    fetchGitHubDefaultBranch: vi.fn(),
    fetchCodebergDefaultBranch: vi.fn(),
  };
});

vi.mock('../../src/core/updater/sa7.js', () => ({
  updateSa7Providers: vi.fn(),
}));

import { UpdaterScheduler } from '../../src/core/updater/scheduler.js';
import { fetchGitHubHead } from '../../src/core/updater/fetchers.js';
import { retryAfterMs } from '../../src/core/updater/fetchers.js';
import { updateSa7Providers } from '../../src/core/updater/sa7.js';
import { deriveFleetEnv, loadAppEnv } from '../../src/core/env.js';
import { ProviderSelectionController } from '../../src/fleets/vega/providers/selection.js';
import type { WorkerClient } from '../../src/core/workerClient.js';

const requireCjs = createRequire(import.meta.url);
const { createBreaker } = requireCjs('../../src/fleets/sa7/lib/breaker.js') as {
  createBreaker: (opts?: Record<string, unknown>) => {
    attempt: (id: string) => boolean;
    record: (id: string, outcome: string, opts?: Record<string, unknown>) => void;
    snapshot: () => Array<Record<string, unknown>>;
  };
};

describe('improvements: updater + breaker + env forwarding', () => {
  const tmpDir = path.join(process.cwd(), '.data-test-improvements-updater');
  const sha = 'd'.repeat(40);

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('records sha when post-reload health is briefly unhealthy (polls)', async () => {
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    vi.mocked(updateSa7Providers).mockResolvedValue({
      changed: true, sha, providerCount: 1, root: tmpDir,
    } as never);
    const getHealth = vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValue({ ok: true, snapshot: { sha } });
    const worker = {
      fleet: 'sa7',
      reload: vi.fn().mockResolvedValue(true),
      getHealth,
    } as unknown as WorkerClient;
    const scheduler = new UpdaterScheduler(
      { sa7: worker, nuvio: worker, vega: worker },
      {
        dataDir: tmpDir, minHours: 20, maxHours: 24,
        sa7Source: 'SA7ANI/cb-providers', nuvioSource: 'eclipsia/nuvio-plugin',
        vegaSource: 'Zenda-Cross/vega-providers', updateOnStart: false,
      },
    );
    expect(await scheduler.checkFleet('sa7')).toBe(true);
    expect(scheduler.getStatus('sa7').sha).toBe(sha);
    expect(scheduler.getStatus('sa7').lastError).toBeNull();
    scheduler.stop();
  });

  it('SA7 breaker probe lease expires and lastError is a string', () => {
    let now = 1000000;
    const breaker = createBreaker({ threshold: 1, cooldownMs: 100, now: () => now });
    expect(breaker.attempt('p')).toBe(true);
    breaker.record('p', 'error', { error: new Error('boom') });
    now += 200;
    expect(breaker.attempt('p')).toBe(true); // half-open probe
    expect(breaker.attempt('p')).toBe(false); // lease active
    now += 121000;
    expect(breaker.attempt('p')).toBe(true); // lease expired, new probe allowed
    const snap = breaker.snapshot()[0] as Record<string, unknown>;
    expect(typeof snap.lastError).toBe('string');
  });

  it('forwards updater tuning env to nuvio/vega workers', () => {
    const env = loadAppEnv({
      NUVIO_SHA: 'abc1234',
      VEGA_SHA: 'def5678',
      PROVIDER_ARCHIVE_ENABLED: 'false',
      PROVIDER_ARCHIVE_TIMEOUT_MS: '30000',
      UPDATE_CONCURRENCY: '4',
      INCLUDE_MAGNETS: 'true',
      UPDATE_INTERVAL_MIN_HOURS: '12',
      UPDATE_INTERVAL_MAX_HOURS: '18',
    });
    const nuvio = deriveFleetEnv(env, 'nuvio', 7002);
    expect(nuvio.NUVIO_SHA).toBe('abc1234');
    expect(nuvio.UPDATE_ON_START).toBe('true');
    expect(nuvio.NUVIO_UPDATE_INTERVAL_HOURS).toBe('12');
    expect(nuvio.NUVIO_ARCHIVE_ENABLED).toBe('false');
    expect(nuvio.NUVIO_ARCHIVE_TIMEOUT_MS).toBe('30000');

    const vega = deriveFleetEnv(env, 'vega', 7003);
    expect(vega.PROVIDER_SHA).toBe('def5678');
    expect(vega.UPDATE_INTERVAL_MIN_HOURS).toBe('12');
    expect(vega.UPDATE_INTERVAL_MAX_HOURS).toBe('18');
    expect(vega.UPDATE_CONCURRENCY).toBe('4');
    expect(vega.INCLUDE_MAGNETS).toBe('true');
    expect(vega.PROVIDER_ARCHIVE_ENABLED).toBe('false');
  });

  it('parses Retry-After capped at 10s', () => {
    const headers = (v: string | null) => ({ get: () => v });
    expect(retryAfterMs(headers('2'))).toBe(2000);
    expect(retryAfterMs(headers('999'))).toBe(10000);
    expect(retryAfterMs(headers(null))).toBeNull();
    const future = new Date(Date.now() + 3000).toUTCString();
    const ms = retryAfterMs(headers(future));
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(3000);
  });

  it('maps Vega upstream catalog types to movie/tv', () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => logger } as never;
    const config = {
      enabledProviders: [], disabledProviders: [], runtimeOverrides: {},
      hardDisabledProviders: [], adoptUpstreamDisabled: [], selectionVersion: 1,
    } as never;
    const controller = new ProviderSelectionController(config, logger);
    const snapshot = {
      entries: [
        { value: 'glob', display_name: 'Glob', type: 'global', disabled: false, version: '1' },
        { value: 'anim', display_name: 'Anim', type: 'anime', disabled: false, version: '1' },
      ],
      bundles: new Map(),
      changes: {},
      reconciliation: undefined,
    } as never;
    const catalog = controller.getCatalog(snapshot);
    const byId = Object.fromEntries(catalog.providers.map((p) => [p.id, p.types]));
    expect(byId.glob).toEqual(['movie', 'tv']);
    expect(byId.anim).toEqual(['anime']);
  });
});
