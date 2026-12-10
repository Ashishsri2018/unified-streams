import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStatsStore, resolveStatsScopeId } from '../../src/core/statsStore.js';
import { aggregateFleetProviders } from '../../src/addon/health.js';
import type { WorkerHealth } from '../../src/core/telemetry.js';

function fleetHealth(id: string, overrides: Record<string, unknown> = {}): WorkerHealth {
  return {
    fleet: 'nuvio',
    ok: true,
    status: 'ok',
    startedAt: new Date().toISOString(),
    uptimeSec: 100,
    snapshot: { sha: 'abc', fetchedAt: new Date().toISOString(), ageMs: 1000, refreshing: false, lastError: null },
    providers: {
      total: 1,
      circuits: { open: 0, halfOpen: 0 },
      stats: [
        {
          id,
          state: 'closed',
          calls: 10,
          ok: 6,
          responded: 4,
          empty: 2,
          errors: 3,
          timeouts: 1,
          skipped: 0,
          responseRate: 0.6,
          yieldRate: 0.4,
          avgMs: 120,
          lastMs: 200,
          lastError: 'HTTP 403',
          lastSuccessAt: '2026-12-01T00:00:00.000Z',
          ...overrides,
        },
      ],
    },
    metrics: { requests: 10, cacheHits: 0, cacheMisses: 10, emptyResults: 0, deadlineHits: 0, settleHits: 0, providerFailures: 0 },
  } as unknown as WorkerHealth;
}

describe('statsStore', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-store-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips cumulative counters through stats.json', () => {
    const store = createStatsStore({ dataDir: dir });
    store.record({ nuvio: fleetHealth('prov-a') });

    const file = path.join(dir, 'stats.json');
    expect(fs.existsSync(file)).toBe(true);
    const size = fs.statSync(file).size;
    expect(size).toBeLessThan(4096);

    const reloaded = createStatsStore({ dataDir: dir });
    expect(reloaded.getBase().get('nuvio:prov-a')).toMatchObject({
      calls: 10,
      ok: 6,
      responded: 4,
      empty: 2,
      errors: 3,
      timeouts: 1,
      lastError: 'HTTP 403',
    });
  });

  it('does not double-count live counters across repeated records', () => {
    const store = createStatsStore({ dataDir: dir });
    store.record({ nuvio: fleetHealth('prov-a') });
    store.record({ nuvio: fleetHealth('prov-a') });

    const reloaded = createStatsStore({ dataDir: dir });
    expect(reloaded.getBase().get('nuvio:prov-a')?.calls).toBe(10);
  });

  it('adds the boot base to new live counters on the next record', () => {
    const first = createStatsStore({ dataDir: dir });
    first.record({ nuvio: fleetHealth('prov-a') });

    const second = createStatsStore({ dataDir: dir });
    second.record({ nuvio: fleetHealth('prov-a', { calls: 5, ok: 5, responded: 5, empty: 0, errors: 0, timeouts: 0, lastError: null }) });

    const reloaded = createStatsStore({ dataDir: dir });
    expect(reloaded.getBase().get('nuvio:prov-a')).toMatchObject({ calls: 15, ok: 11, errors: 3 });
    // Live lastError is null, so the persisted error is retained.
    expect(reloaded.getBase().get('nuvio:prov-a')?.lastError).toBe('HTTP 403');
  });

  it('skips the write entirely when a fleet is unreachable', () => {
    const store = createStatsStore({ dataDir: dir });
    store.record({ nuvio: fleetHealth('prov-a'), sa7: { error: 'ECONNREFUSED' } });
    expect(fs.existsSync(path.join(dir, 'stats.json'))).toBe(false);
  });

  it('starts from zero counters on a corrupt file', () => {
    fs.writeFileSync(path.join(dir, 'stats.json'), '{not json');
    const warnings: string[] = [];
    const store = createStatsStore({ dataDir: dir, onWarning: (message) => warnings.push(message) });
    expect(store.getBase().size).toBe(0);
    expect(warnings).toHaveLength(1);
  });

  it('keeps counters for the same deployment scope (sleep/wake)', () => {
    const first = createStatsStore({ dataDir: dir, scopeId: 'deployment-a' });
    first.record({ nuvio: fleetHealth('prov-a') });

    const woken = createStatsStore({ dataDir: dir, scopeId: 'deployment-a' });
    expect(woken.getBase().get('nuvio:prov-a')?.calls).toBe(10);
  });

  it('clears counters when the deployment scope changes (redeploy)', () => {
    const first = createStatsStore({ dataDir: dir, scopeId: 'deployment-a' });
    first.record({ nuvio: fleetHealth('prov-a') });

    const warnings: string[] = [];
    const redeployed = createStatsStore({
      dataDir: dir,
      scopeId: 'deployment-b',
      onWarning: (message) => warnings.push(message),
    });
    expect(redeployed.getBase().size).toBe(0);
    expect(warnings[0]).toContain('clearing counters');
  });

  it('clears legacy unscoped snapshots when a scope is configured', () => {
    const first = createStatsStore({ dataDir: dir });
    first.record({ nuvio: fleetHealth('prov-a') });

    const scoped = createStatsStore({ dataDir: dir, scopeId: 'deployment-a' });
    expect(scoped.getBase().size).toBe(0);

    // Without a configured scope (local dev) counters are never cleared.
    const unscoped = createStatsStore({ dataDir: dir });
    expect(unscoped.getBase().get('nuvio:prov-a')?.calls).toBe(10);
  });

  it('resolves scope from deployment ID first, then the baked build ID', () => {
    expect(resolveStatsScopeId('dep-123', dir)).toBe('dep-123');
    expect(resolveStatsScopeId(undefined, dir)).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'build-id.txt'), 'build-xyz\n');
    expect(resolveStatsScopeId(undefined, dir)).toBe('build-xyz');
    expect(resolveStatsScopeId('  ', dir)).toBe('build-xyz');
  });

  it('merges persisted counters into aggregate health stats', () => {
    const store = createStatsStore({ dataDir: dir });
    store.record({ nuvio: fleetHealth('prov-a') });
    // getBase() is the immutable boot-time base; reload to see persisted totals.
    const base = createStatsStore({ dataDir: dir }).getBase();

    const live = fleetHealth('prov-a', { calls: 5, ok: 5, responded: 5, empty: 0, errors: 0, timeouts: 0, lastError: null });
    const result = aggregateFleetProviders({ nuvio: live }, Date.now(), undefined, undefined, base);
    const stat = result.providers.stats.find((entry) => entry.id === 'prov-a');

    expect(stat?.calls).toBe(15);
    expect(stat?.ok).toBe(11);
    expect(stat?.errors).toBe(3);
    expect(stat?.responseRate).toBeCloseTo(11 / 15, 3);
    expect(stat?.lastError).toBe('HTTP 403');

    // The per-fleet rows are merged too, so /health fleets agree.
    const fleetStat = (live.providers?.stats ?? []).find((entry) => entry.id === 'prov-a');
    expect(fleetStat?.calls).toBe(15);
  });
});
