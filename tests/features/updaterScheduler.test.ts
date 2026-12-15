import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../src/core/updater/fetchers.js', () => ({
  fetchGitHubHead: vi.fn(),
  fetchCodebergHead: vi.fn(),
  fetchGitHubDefaultBranch: vi.fn(),
  fetchCodebergDefaultBranch: vi.fn(),
}));

vi.mock('../../src/core/updater/sa7.js', () => ({
  updateSa7Providers: vi.fn(),
}));

import { UpdaterScheduler } from '../../src/core/updater/scheduler.js';
import {
  fetchGitHubHead,
  fetchCodebergHead,
  fetchCodebergDefaultBranch,
  fetchGitHubDefaultBranch,
} from '../../src/core/updater/fetchers.js';
import { updateSa7Providers } from '../../src/core/updater/sa7.js';
import { FORK_PATCH_EPOCH } from '../../src/core/updater/forkPatches.js';
import {
  BRANCH_FALLBACK_TTL_MS,
  BRANCH_RESOLUTION_TTL_MS,
} from '../../src/core/updater/sources.js';
import { WorkerClient } from '../../src/core/workerClient.js';

describe('updater scheduler fleet updates', () => {
  const tmpDir = path.join(process.cwd(), '.data-test-updater-scheduler');
  const sha = 'c'.repeat(40);
  const SA7_SOURCE = 'SA7ANI/cb-providers';
  const NUVIO_SOURCE = 'eclipsia/nuvio-plugin';
  const VEGA_SOURCE = 'Zenda-Cross/vega-providers';

  function makeWorkers(reloadResult: boolean, health = vi.fn().mockResolvedValue({ ok: true })) {
    const reload = vi.fn().mockResolvedValue(reloadResult);
    const worker = {
      fleet: 'sa7',
      reload,
      getHealth: health,
    } as unknown as WorkerClient;
    return {
      workers: { sa7: worker, nuvio: worker, vega: worker },
      reload,
      health,
    };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('installs SA7 providers before reloading and records the SHA only on success', async () => {
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    vi.mocked(updateSa7Providers).mockResolvedValue({
      changed: true,
      sha,
      providerCount: 2,
      root: path.join(tmpDir, 'sa7', 'cb-providers'),
    });

    const { workers, reload } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('sa7')).toBe(true);
    // First-ever install has a stale fork-patch epoch (0), so it is forced.
    expect(updateSa7Providers).toHaveBeenCalledWith({
      dataDir: tmpDir,
      sha,
      source: SA7_SOURCE,
      githubToken: undefined,
      force: true,
    });
    expect(reload).toHaveBeenCalledTimes(1);

    const installOrder = vi.mocked(updateSa7Providers).mock.invocationCallOrder[0];
    const reloadOrder = reload.mock.invocationCallOrder[0];
    expect(installOrder).toBeLessThan(reloadOrder);

    const status = scheduler.getStatus('sa7');
    expect(status.sha).toBe(sha);
    expect(status.fetchedAt).not.toBeNull();
    expect(status.lastError).toBeNull();

    vi.mocked(updateSa7Providers).mockClear();
    reload.mockClear();

    expect(await scheduler.checkFleet('sa7')).toBe(true);
    expect(updateSa7Providers).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    scheduler.stop();
  });

  it('force-reinstalls SA7 once when the recorded fork-patch epoch is stale', async () => {
    // Pre-patch state file: SHA already current, no forkPatchEpoch field.
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'sa7-updater-state.json'),
      JSON.stringify({ sha, etag: null, fetchedAt: Date.now(), forkPatchEpoch: 0 }),
    );
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    vi.mocked(updateSa7Providers).mockResolvedValue({
      changed: true,
      sha,
      providerCount: 2,
      root: path.join(tmpDir, 'sa7', 'cb-providers'),
    });

    const { workers, reload } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    // Same SHA, stale epoch: must reinstall (forced) so patches land.
    expect(await scheduler.checkFleet('sa7')).toBe(true);
    expect(updateSa7Providers).toHaveBeenCalledWith({
      dataDir: tmpDir,
      sha,
      source: SA7_SOURCE,
      githubToken: undefined,
      force: true,
    });
    expect(reload).toHaveBeenCalledTimes(1);

    const state = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'sa7-updater-state.json'), 'utf-8'),
    ) as { forkPatchEpoch?: number };
    expect(state.forkPatchEpoch).toBe(FORK_PATCH_EPOCH);

    vi.mocked(updateSa7Providers).mockClear();
    reload.mockClear();

    // Epoch now current: unchanged SHA skips again.
    expect(await scheduler.checkFleet('sa7')).toBe(true);
    expect(updateSa7Providers).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    scheduler.stop();
  });

  it('does not advance the SHA when the worker reload fails', async () => {
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    vi.mocked(updateSa7Providers).mockResolvedValue({
      changed: true,
      sha,
      providerCount: 2,
      root: path.join(tmpDir, 'sa7', 'cb-providers'),
    });

    const { workers } = makeWorkers(false);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('sa7')).toBe(false);

    const status = scheduler.getStatus('sa7');
    expect(status.sha).toBeNull();
    expect(status.fetchedAt).toBeNull();
    expect(status.lastError).toContain('reload failed');

    scheduler.stop();
  });

  it('accepts a matching snapshot when provider installs leave a recoverable error', async () => {
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    const health = vi.fn().mockResolvedValue({
      ok: true,
      snapshot: {
        sha,
        fetchedAt: new Date().toISOString(),
        ageMs: 0,
        refreshing: false,
        lastError: '1/43 provider(s) failed to install',
      },
    });
    const { workers } = makeWorkers(true, health);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('vega')).toBe(true);

    const status = scheduler.getStatus('vega');
    expect(status.sha).toBe(sha);
    expect(status.lastError).toBeNull();

    scheduler.stop();
  });

  it('keeps the snapshot error when the worker did not advance to the expected SHA', async () => {
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    const health = vi.fn().mockResolvedValue({
      ok: true,
      snapshot: {
        sha: 'd'.repeat(40),
        fetchedAt: new Date().toISOString(),
        ageMs: 0,
        refreshing: false,
        lastError: '1/43 provider(s) failed to install',
      },
    });
    const { workers } = makeWorkers(true, health);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('vega')).toBe(false);

    const status = scheduler.getStatus('vega');
    expect(status.sha).toBeNull();
    expect(status.lastError).toContain('still reports snapshot');

    scheduler.stop();
  });

  it('resolves the repository default branch for nuvio head checks', async () => {
    vi.mocked(fetchCodebergDefaultBranch).mockResolvedValue('pages');
    vi.mocked(fetchCodebergHead).mockResolvedValue({ sha });

    const { workers } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(fetchCodebergDefaultBranch).toHaveBeenCalledWith(NUVIO_SOURCE);
    expect(fetchCodebergHead).toHaveBeenCalledWith(NUVIO_SOURCE, 'pages', undefined, {
      etag: null,
      sha: null,
    });

    // The resolved default branch is cached for later checks.
    await scheduler.checkFleet('nuvio');
    expect(fetchCodebergDefaultBranch).toHaveBeenCalledTimes(1);

    scheduler.stop();
  });

  it('resolves default branches for SA7 and Vega head checks', async () => {
    vi.mocked(fetchGitHubDefaultBranch).mockResolvedValue('trunk');
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    vi.mocked(updateSa7Providers).mockResolvedValue({
      changed: true,
      sha,
      providerCount: 2,
      root: path.join(tmpDir, 'sa7', 'cb-providers'),
    });

    const { workers } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('sa7')).toBe(true);
    expect(fetchGitHubDefaultBranch).toHaveBeenCalledWith(SA7_SOURCE, undefined);
    expect(fetchGitHubHead).toHaveBeenCalledWith(
      SA7_SOURCE,
      'trunk',
      undefined,
      undefined,
      { etag: null, sha: null },
    );

    vi.mocked(fetchGitHubDefaultBranch).mockClear();
    expect(await scheduler.checkFleet('vega')).toBe(true);
    expect(fetchGitHubDefaultBranch).toHaveBeenCalledWith(VEGA_SOURCE, undefined);
    expect(fetchGitHubHead).toHaveBeenLastCalledWith(
      VEGA_SOURCE,
      'trunk',
      undefined,
      undefined,
      { etag: null, sha: null },
    );

    scheduler.stop();
  });

  it('uses an explicit NUVIO_BRANCH without resolving the default branch', async () => {
    vi.mocked(fetchCodebergHead).mockResolvedValue({ sha });

    const { workers } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      nuvioBranch: 'main',
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(fetchCodebergDefaultBranch).not.toHaveBeenCalled();
    expect(fetchCodebergHead).toHaveBeenCalledWith(NUVIO_SOURCE, 'main', undefined, {
      etag: null,
      sha: null,
    });

    scheduler.stop();
  });

  it('retries branch resolution after a fallback instead of pinning main', async () => {
    const now = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.mocked(fetchCodebergDefaultBranch)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('pages');
    vi.mocked(fetchCodebergHead).mockResolvedValue({ sha });

    const { workers } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(fetchCodebergHead).toHaveBeenLastCalledWith(
      NUVIO_SOURCE,
      'main',
      undefined,
      { etag: null, sha: null },
    );

    nowSpy.mockReturnValue(now + BRANCH_FALLBACK_TTL_MS + 1);
    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(fetchCodebergDefaultBranch).toHaveBeenCalledTimes(2);
    expect(fetchCodebergHead).toHaveBeenLastCalledWith(
      NUVIO_SOURCE,
      'pages',
      undefined,
      { etag: null, sha },
    );

    scheduler.stop();
  });

  it('re-resolves a successful branch after the cache TTL', async () => {
    const now = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.mocked(fetchCodebergDefaultBranch).mockResolvedValue('pages');
    vi.mocked(fetchCodebergHead).mockResolvedValue({ sha });

    const { workers } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });

    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(fetchCodebergDefaultBranch).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(now + BRANCH_RESOLUTION_TTL_MS + 1);
    expect(await scheduler.checkFleet('nuvio')).toBe(true);
    expect(fetchCodebergDefaultBranch).toHaveBeenCalledTimes(2);

    scheduler.stop();
  });

  it('reschedules a scheduled check that was skipped by a concurrent refresh', async () => {
    vi.useFakeTimers();
    const { workers } = makeWorkers(true);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: false,
    });
    const internals = scheduler as unknown as {
      refreshing: Set<string>;
      timers: Map<string, NodeJS.Timeout>;
      runScheduledCheck(fleet: 'vega', waitForReady: boolean): Promise<void>;
    };
    internals.refreshing.add('vega');

    await internals.runScheduledCheck('vega', false);

    expect(internals.timers.has('vega')).toBe(true);
    const state = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'vega-updater-state.json'), 'utf-8'),
    ) as { nextRun: number | null; lastError: string | null };
    expect(state.nextRun).not.toBeNull();
    expect(state.lastError).toBeNull();
    expect(fetchGitHubHead).not.toHaveBeenCalled();

    scheduler.stop();
  });

  it('waits for a ready worker before running the initial update', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchGitHubHead).mockResolvedValue({ sha });
    vi.mocked(fetchCodebergHead).mockResolvedValue({ sha });
    vi.mocked(updateSa7Providers).mockResolvedValue({
      changed: true,
      sha,
      providerCount: 2,
      root: path.join(tmpDir, 'sa7', 'cb-providers'),
    });

    let ready = false;
    const health = vi.fn(async () => (ready ? { ok: true } : { error: 'not ready' }));
    const { workers } = makeWorkers(true, health);
    const scheduler = new UpdaterScheduler(workers, {
      dataDir: tmpDir,
      minHours: 20,
      maxHours: 24,
      nuvioSource: NUVIO_SOURCE,
      sa7Source: SA7_SOURCE,
      vegaSource: VEGA_SOURCE,
      updateOnStart: true,
    });

    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchGitHubHead).not.toHaveBeenCalled();

    ready = true;
    await vi.advanceTimersByTimeAsync(1_000);
    // First-ever install has a stale fork-patch epoch (0), so it is forced.
    expect(updateSa7Providers).toHaveBeenCalledWith({
      dataDir: tmpDir,
      sha,
      source: SA7_SOURCE,
      githubToken: undefined,
      force: true,
    });

    scheduler.stop();
  });
});
