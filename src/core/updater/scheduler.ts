import { UpdaterStateStore } from './state.js';
import {
  fetchGitHubHead,
  fetchCodebergHead,
  fetchGitHubDefaultBranch,
  fetchCodebergDefaultBranch,
} from './fetchers.js';
import { updateSa7Providers } from './sa7.js';
import { FORK_PATCH_EPOCH } from './forkPatches.js';
import {
  BRANCH_FALLBACK_TTL_MS,
  BRANCH_RESOLUTION_TTL_MS,
  DEFAULT_BRANCH,
  sourceRepoUrl,
} from './sources.js';
import { WorkerClient } from '../workerClient.js';
import { WorkerSnapshot } from '../telemetry.js';
import { logger } from '../logger.js';

const RETRY_DELAY_MS = 5 * 60 * 1000;
const MAX_RETRIES = 3;
const WORKER_READY_TIMEOUT_MS = 30_000;
const WORKER_READY_POLL_MS = 1_000;

type Fleet = 'sa7' | 'nuvio' | 'vega';
type CheckOutcome = 'ok' | 'failed' | 'skipped';

export interface SchedulerOptions {
  dataDir: string;
  /** Ephemeral root for the SA7 snapshot install; defaults to dataDir. */
  snapshotDir?: string;
  minHours: number;
  maxHours: number;
  githubToken?: string;
  updateOnStart: boolean;
  /** SA7 upstream owner/repo used for head checks and the raw/archive downloads. */
  sa7Source: string;
  /** Nuvio upstream owner/repo; must match the worker's NUVIO_SOURCE. */
  nuvioSource: string;
  /** Vega upstream owner/repo; must match the worker's PROVIDER_SOURCE. */
  vegaSource: string;
  /** Explicit branches; when unset each repo's default branch is resolved. */
  sa7Branch?: string | null;
  nuvioBranch?: string | null;
  vegaBranch?: string | null;
  /** SA7 archive/download tuning shared with the other fleets' env knobs. */
  archiveEnabled?: boolean;
  archiveTimeoutMs?: number;
  downloadTimeoutMs?: number;
  updateConcurrency?: number;
}

export class UpdaterScheduler {
  private readonly options: SchedulerOptions;
  private readonly workers: Record<'sa7' | 'nuvio' | 'vega', WorkerClient>;
  private readonly stateStores: Record<'sa7' | 'nuvio' | 'vega', UpdaterStateStore>;
  private readonly timers = new Map<Fleet, NodeJS.Timeout>();
  private readonly refreshing = new Set<Fleet>();
  private readonly retryCounts = new Map<Fleet, number>();
  private readonly resolvedBranches = new Map<
    Fleet,
    { branch: string; expiresAt: number }
  >();

  constructor(
    workers: Record<'sa7' | 'nuvio' | 'vega', WorkerClient>,
    options: SchedulerOptions,
  ) {
    this.workers = workers;
    this.options = options;
    this.stateStores = {
      sa7: new UpdaterStateStore(options.dataDir, 'sa7'),
      nuvio: new UpdaterStateStore(options.dataDir, 'nuvio'),
      vega: new UpdaterStateStore(options.dataDir, 'vega'),
    };
  }

  private calculateJitterMs(): number {
    const minMs = this.options.minHours * 3600 * 1000;
    const maxMs = this.options.maxHours * 3600 * 1000;
    return Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
  }

  start(): void {
    const fleets: Array<'sa7' | 'nuvio' | 'vega'> = ['sa7', 'nuvio', 'vega'];
    for (const fleet of fleets) {
      if (this.options.updateOnStart) {
        this.setTimer(fleet, 0, true);
      } else {
        this.scheduleNext(fleet);
      }
    }
  }

  private setTimer(
    fleet: 'sa7' | 'nuvio' | 'vega',
    delayMs: number,
    waitForReady: boolean,
  ): void {
    const existing = this.timers.get(fleet);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.timers.delete(fleet);
      void this.runScheduledCheck(fleet, waitForReady);
    }, delayMs);

    if (timer.unref) timer.unref();
    this.timers.set(fleet, timer);
  }

  private async runScheduledCheck(
    fleet: Fleet,
    waitForReady: boolean,
  ): Promise<void> {
    if (waitForReady && !(await this.waitForWorker(fleet))) {
      this.stateStores[fleet].update({
        lastCheck: Date.now(),
        lastError: 'Worker was not ready for the initial update',
      });
      logger.warn('updater.failed', { fleet, error: 'worker_not_ready' });
      this.recordFailure(fleet);
      return;
    }

    const outcome = await this.runCheck(fleet);
    if (outcome === 'skipped') return;
    if (outcome === 'ok') {
      this.scheduleNext(fleet);
      return;
    }
    this.recordFailure(fleet);
  }

  private recordFailure(fleet: Fleet): void {
    const attempts = (this.retryCounts.get(fleet) ?? 0) + 1;
    if (attempts > MAX_RETRIES) {
      logger.warn('updater.retry.exhausted', { fleet, attempts: attempts - 1 });
      this.scheduleNext(fleet);
      return;
    }
    this.retryCounts.set(fleet, attempts);
    logger.info('updater.retry', {
      fleet,
      attempt: attempts,
      maxAttempts: MAX_RETRIES,
    });
    this.scheduleRetry(fleet);
  }

  private async waitForWorker(fleet: 'sa7' | 'nuvio' | 'vega'): Promise<boolean> {
    const deadline = Date.now() + WORKER_READY_TIMEOUT_MS;

    while (Date.now() < deadline) {
      const health = await this.workers[fleet].getHealth(2000);
      if (!('error' in health) && health.ok) return true;
      await new Promise((resolve) => setTimeout(resolve, WORKER_READY_POLL_MS));
    }

    return false;
  }

  private scheduleNext(fleet: Fleet): void {
    this.retryCounts.delete(fleet);
    const delayMs = this.calculateJitterMs();
    this.stateStores[fleet].update({ nextRun: Date.now() + delayMs });
    this.setTimer(fleet, delayMs, false);
  }

  private scheduleRetry(fleet: 'sa7' | 'nuvio' | 'vega'): void {
    this.stateStores[fleet].update({ nextRun: Date.now() + RETRY_DELAY_MS });
    this.setTimer(fleet, RETRY_DELAY_MS, false);
  }

  async checkFleet(fleet: Fleet): Promise<boolean> {
    const outcome = await this.runCheck(fleet);
    return outcome === 'ok';
  }

  private async runCheck(fleet: Fleet): Promise<CheckOutcome> {
    if (this.refreshing.has(fleet)) return 'skipped';
    this.refreshing.add(fleet);

    logger.info('updater.started', { fleet });
    try {
      const current = this.stateStores[fleet].get();
      const cached = { etag: current.etag, sha: current.sha };
      let remoteHead: { sha: string; etag?: string } | null = null;
      if (fleet === 'sa7') {
        const branch = await this.resolveBranch('sa7');
        remoteHead = await fetchGitHubHead(
          this.options.sa7Source,
          branch,
          this.options.githubToken,
          undefined,
          cached,
        );
      } else if (fleet === 'nuvio') {
        const branch = await this.resolveBranch('nuvio');
        remoteHead = await fetchCodebergHead(
          this.options.nuvioSource,
          branch,
          undefined,
          cached,
        );
      } else {
        const branch = await this.resolveBranch('vega');
        remoteHead = await fetchGitHubHead(
          this.options.vegaSource,
          branch,
          this.options.githubToken,
          undefined,
          cached,
        );
      }

      if (!remoteHead) {
        this.stateStores[fleet].update({ lastCheck: Date.now(), lastError: 'Remote head fetch failed' });
        logger.warn('updater.failed', { fleet, error: 'Remote head fetch failed' });
        return 'failed';
      }

      // SA7 fork patches apply at install time, so an unchanged upstream SHA
      // must not skip the install when the recorded patch epoch is stale
      // (e.g. first boot after the patch epoch was introduced).
      const patchEpochStale = fleet === 'sa7' && current.forkPatchEpoch !== FORK_PATCH_EPOCH;

      if (current.sha && current.sha === remoteHead.sha && !patchEpochStale) {
        this.stateStores[fleet].update({
          lastCheck: Date.now(),
          etag: remoteHead.etag ?? current.etag,
          lastError: null,
        });
        logger.info('updater.head.resolved', { fleet, sha: remoteHead.sha, status: 'unchanged' });
        return 'ok';
      }

      await this.installUpdate(fleet, remoteHead.sha, patchEpochStale);

      this.stateStores[fleet].update({
        sha: remoteHead.sha,
        etag: remoteHead.etag ?? null,
        fetchedAt: Date.now(),
        lastCheck: Date.now(),
        lastSuccess: Date.now(),
        lastError: null,
        ...(fleet === 'sa7' ? { forkPatchEpoch: FORK_PATCH_EPOCH } : {}),
      });

      logger.info('updater.installed', { fleet, sha: remoteHead.sha });
      return 'ok';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.stateStores[fleet].update({ lastCheck: Date.now(), lastError: msg });
      logger.error('updater.failed', err, { fleet });
      return 'failed';
    } finally {
      this.refreshing.delete(fleet);
    }
  }

  private repoFor(fleet: Fleet): string {
    if (fleet === 'sa7') return this.options.sa7Source;
    if (fleet === 'nuvio') return this.options.nuvioSource;
    return this.options.vegaSource;
  }

  private configuredBranchFor(fleet: Fleet): string | undefined {
    const configured =
      fleet === 'sa7'
        ? this.options.sa7Branch
        : fleet === 'nuvio'
          ? this.options.nuvioBranch
          : this.options.vegaBranch;
    const trimmed = configured?.trim();
    return trimmed ? trimmed : undefined;
  }

  private async resolveBranch(fleet: Fleet): Promise<string> {
    const configured = this.configuredBranchFor(fleet);
    if (configured) return configured;

    const now = Date.now();
    const cached = this.resolvedBranches.get(fleet);
    if (cached && cached.expiresAt > now) return cached.branch;

    const repo = this.repoFor(fleet);
    const resolved =
      fleet === 'nuvio'
        ? await fetchCodebergDefaultBranch(repo)
        : await fetchGitHubDefaultBranch(repo, this.options.githubToken);

    // Cache successful lookups briefly so a branch rename is picked up by a
    // later update cycle; only hold the fallback for a short retry window.
    if (!resolved) {
      logger.warn('updater.branch.fallback', {
        fleet,
        repo,
        branch: DEFAULT_BRANCH,
      });
      this.resolvedBranches.set(fleet, {
        branch: DEFAULT_BRANCH,
        expiresAt: now + BRANCH_FALLBACK_TTL_MS,
      });
      return DEFAULT_BRANCH;
    }
    this.resolvedBranches.set(fleet, {
      branch: resolved,
      expiresAt: now + BRANCH_RESOLUTION_TTL_MS,
    });
    return resolved;
  }

  private async installUpdate(
    fleet: 'sa7' | 'nuvio' | 'vega',
    sha: string,
    forcePatchReinstall = false,
  ): Promise<void> {
    if (fleet === 'sa7') {
      const result = await updateSa7Providers({
        dataDir: this.options.snapshotDir ?? this.options.dataDir,
        sha,
        source: this.options.sa7Source,
        githubToken: this.options.githubToken,
        archiveEnabled: this.options.archiveEnabled,
        archiveTimeoutMs: this.options.archiveTimeoutMs,
        timeoutMs: this.options.downloadTimeoutMs,
        concurrency: this.options.updateConcurrency,
        force: forcePatchReinstall,
      });
      logger.info('updater.download.completed', {
        fleet,
        sha,
        changed: result.changed,
        providers: result.providerCount,
      });
    }

    const reloaded = await this.workers[fleet].reload();
    if (!reloaded) {
      throw new Error(`${fleet} worker reload failed`);
    }

    // Poll instead of a single immediate check: a worker that is briefly
    // unhealthy (still reloading) must not discard an otherwise installed
    // update or the recorded sha/etag never converge.
    const deadline = Date.now() + WORKER_READY_TIMEOUT_MS;
    let lastReason = 'worker did not become healthy after reload';
    for (;;) {
      const health = await this.workers[fleet].getHealth(2000);
      if ('error' in health) {
        lastReason = `worker health check failed: ${health.error}`;
      } else if (!health.ok) {
        lastReason = 'worker reported unhealthy after reload';
      } else if (health.snapshot?.sha && health.snapshot.sha !== sha) {
        lastReason = `worker still reports snapshot ${health.snapshot.sha}, expected ${sha}`;
        // Authoritative mismatch (worker finished, different snapshot):
        // fail fast instead of polling a settled state.
        if (!health.snapshot.refreshing) throw new Error(`${fleet} ${lastReason}`);
      } else if (health.snapshot?.lastError && health.snapshot.sha !== sha) {
        // Provider-level pending failures can leave lastError set even after
        // the expected snapshot is active; the SHA match above is authoritative.
        lastReason = `worker reported snapshot error: ${health.snapshot.lastError}`;
        if (!health.snapshot.refreshing) throw new Error(`${fleet} ${lastReason}`);
      } else {
        break;
      }
      if (Date.now() >= deadline) {
        throw new Error(`${fleet} ${lastReason}`);
      }
      await new Promise((resolve) => setTimeout(resolve, WORKER_READY_POLL_MS));
    }

    logger.info('updater.reload.completed', { fleet, sha });
  }

  getStatus(fleet: 'sa7' | 'nuvio' | 'vega'): WorkerSnapshot {
    const sourceByFleet = {
      sa7: this.options.sa7Source,
      nuvio: this.options.nuvioSource,
      vega: this.options.vegaSource,
    };
    return {
      ...this.stateStores[fleet].toSnapshot(this.refreshing.has(fleet)),
      upstreamUrl: sourceRepoUrl(fleet, sourceByFleet[fleet]),
    };
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
