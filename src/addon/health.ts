import { Request, Response } from 'express';
import v8 from 'node:v8';
import {
  GatewayHealth,
  HealthStatus,
  WorkerHealth,
  AggregateProvidersReport,
  AggregateProviderMetric,
  ComponentHealthInfo,
  WorkerSnapshot,
  computeRates,
} from '../core/telemetry.js';
import {
  baseStatsFor,
  mergeProviderStats,
  type PersistedProviderStats,
  type StatsBase,
} from '../core/statsStore.js';
import { StreamHandlerContext } from './stream.js';
import { logger } from '../core/logger.js';
import { readDataDirUsage, readSystemDisk, type SystemDisk } from '../core/systemDisk.js';
import { readSystemMemory } from '../core/systemMemory.js';

function normalizeLastError(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value.slice(0, 300);
  if (value instanceof Error) return (value.message || String(value)).slice(0, 300);
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message) return record.message.slice(0, 300);
    if (typeof record.outcome === 'string' && record.outcome) return record.outcome.slice(0, 300);
    try {
      return JSON.stringify(value).slice(0, 300);
    } catch {
      return '[unserializable error]';
    }
  }
  return String(value).slice(0, 300);
}

export function aggregateFleetProviders(
  fleets: Record<string, WorkerHealth | { error: string }>,
  startedAt: number,
  latencies?: Record<string, number>,
  updater?: Record<string, WorkerSnapshot>,
  statsBase?: StatsBase,
): {
  providers: AggregateProvidersReport;
  components: ComponentHealthInfo[];
} {
  const components: ComponentHealthInfo[] = [];
  const stats: AggregateProviderMetric[] = [];
  let totalProviders = 0;
  let open = 0;
  let halfOpen = 0;

  for (const [name, fleetHealth] of Object.entries(fleets)) {
    const isError = 'error' in fleetHealth;
    const workerOk = !isError && Boolean(fleetHealth.ok);
    const uptimeSec = !isError && typeof fleetHealth.uptimeSec === 'number'
      ? fleetHealth.uptimeSec
      : Math.floor((Date.now() - startedAt) / 1000);

    const providerTotal = !isError && fleetHealth.providers ? (fleetHealth.providers.total || 0) : 0;
    const snapshotError = !isError && fleetHealth.snapshot ? normalizeLastError(fleetHealth.snapshot.lastError) : null;
    const fleetUpdater = updater ? updater[name] : undefined;
    const updaterError = fleetUpdater ? normalizeLastError(fleetUpdater.lastError) : null;
    const circuitsOpen = !isError && fleetHealth.providers?.circuits ? fleetHealth.providers.circuits.open : 0;
    const snapshotUpstream = !isError ? fleetHealth.snapshot?.upstreamUrl : undefined;

    let status: 'ok' | 'degraded' | 'error';
    let errorMessage: string | undefined;

    if (isError || !workerOk || providerTotal === 0) {
      status = 'error';
      errorMessage = isError
        ? fleetHealth.error
        : providerTotal === 0
          ? 'No providers available'
          : 'Worker reported error';
    } else if (updaterError || snapshotError || fleetHealth.status === 'degraded' || (circuitsOpen > 0 && circuitsOpen >= providerTotal)) {
      status = 'degraded';
      errorMessage = updaterError
        ? `Updater: ${updaterError}`
        : snapshotError
          ? `Snapshot: ${snapshotError}`
          : fleetHealth.status === 'degraded'
            ? 'Fleet degraded'
            : 'All provider circuits open';
    } else {
      status = 'ok';
    }

    components.push({
      name,
      displayName: name.toUpperCase(),
      ok: status === 'ok' || status === 'degraded',
      status,
      latencyMs: latencies ? (latencies[name] ?? null) : null,
      health: fleetHealth,
      process: {
        running: !isError && workerOk,
        uptimeSec,
        restarts: 0,
      },
      updater: fleetUpdater,
      upstreamUrl: fleetUpdater?.upstreamUrl ?? snapshotUpstream ?? null,
      error: errorMessage,
    });

    if (!isError && fleetHealth.providers) {
      totalProviders += fleetHealth.providers.total || 0;
      open += fleetHealth.providers.circuits?.open || 0;
      halfOpen += fleetHealth.providers.circuits?.halfOpen || 0;

      if (Array.isArray(fleetHealth.providers.stats)) {
        // Merge persisted cumulative counters over this process's live ones
        // so provider rates survive restarts (see core/statsStore.ts). The
        // health payload is freshly parsed per request, so mutating the
        // stat rows here only affects this report.
        if (statsBase) {
          for (const stat of fleetHealth.providers.stats) {
            const persisted = baseStatsFor(statsBase, name, stat.id);
            if (!persisted) continue;
            const live: PersistedProviderStats = {
              calls: stat.calls ?? 0,
              ok: stat.ok ?? 0,
              responded: stat.responded ?? Math.max(0, (stat.ok ?? 0) - (stat.empty ?? 0)),
              empty: stat.empty ?? 0,
              errors: stat.errors ?? 0,
              timeouts: stat.timeouts ?? 0,
              skipped: stat.skipped ?? 0,
              lastError: stat.lastError ?? null,
              lastSuccessAt: stat.lastSuccessAt ?? null,
            };
            const merged = mergeProviderStats(persisted, live);
            const rates = computeRates(merged.ok, merged.empty, merged.errors, merged.timeouts);
            stat.calls = merged.calls;
            stat.ok = merged.ok;
            stat.responded = merged.responded;
            stat.empty = merged.empty;
            stat.errors = merged.errors;
            stat.timeouts = merged.timeouts;
            stat.skipped = merged.skipped;
            stat.responseRate = rates.responseRate;
            stat.yieldRate = rates.yieldRate;
            stat.lastError = merged.lastError;
            stat.lastSuccessAt = merged.lastSuccessAt;
          }
        }

        for (const stat of fleetHealth.providers.stats) {
          const calls = stat.calls ?? 0;
          const ok = stat.ok ?? 0;
          const empty = stat.empty ?? 0;
          const responded = stat.responded ?? Math.max(0, ok - empty);
          stats.push({
            component: name,
            id: stat.id,
            state: stat.state || 'closed',
            calls,
            ok,
            responded,
            empty,
            errors: stat.errors ?? 0,
            timeouts: stat.timeouts ?? 0,
            skipped: stat.skipped ?? 0,
            responseRate:
              stat.responseRate ??
              (calls > 0 ? Math.round((ok / calls) * 1000) / 1000 : null),
            yieldRate:
              stat.yieldRate ??
              (calls > 0
                ? Math.round((responded / calls) * 1000) / 1000
                : null),
            avgMs: stat.avgMs ?? null,
            lastError: normalizeLastError(stat.lastError),
          });
        }
      }
    }
  }

  stats.sort((a, b) => {
    const comp = a.component.localeCompare(b.component);
    return comp !== 0 ? comp : a.id.localeCompare(b.id);
  });

  return {
    providers: {
      total: totalProviders,
      circuits: { open, halfOpen },
      stats,
    },
    components,
  };
}

async function readDisk(dataDir?: string): Promise<SystemDisk> {
  const candidates = [dataDir, process.env.DATA_DIR, process.cwd()].filter(
    (value): value is string => Boolean(value),
  );
  let disk: SystemDisk | null = null;
  for (const candidate of candidates) {
    const result = readSystemDisk(candidate);
    if (result.totalBytes !== null) {
      disk = result;
      break;
    }
  }
  disk ??= readSystemDisk(candidates[0] ?? process.cwd());
  const usagePath = dataDir ?? process.env.DATA_DIR ?? disk.path;
  return { ...disk, usedBytes: await readDataDirUsage(usagePath) };
}

export async function buildHealthReport(ctx: StreamHandlerContext, startedAt: number): Promise<GatewayHealth> {
  const fleetHealthPromises = (['sa7', 'nuvio', 'vega'] as const).map(async (fleet) => {
    const worker = ctx.workers[fleet];
    const start = Date.now();
    const res = await worker.getHealth(2000);
    const latencyMs = Date.now() - start;
    return [fleet, res, latencyMs] as const;
  });

  const fleetEntries = await Promise.all(fleetHealthPromises);
  const fleets: Record<string, WorkerHealth | { error: string }> = {};
  const latencies: Record<string, number> = {};
  for (const [fleet, res, latencyMs] of fleetEntries) {
    fleets[fleet] = res;
    latencies[fleet] = latencyMs;
  }

  const updater: Record<string, WorkerSnapshot> | undefined = ctx.scheduler
    ? {
        sa7: ctx.scheduler.getStatus('sa7'),
        nuvio: ctx.scheduler.getStatus('nuvio'),
        vega: ctx.scheduler.getStatus('vega'),
      }
    : undefined;

  const { providers, components } = aggregateFleetProviders(fleets, startedAt, latencies, updater, ctx.statsBase);
  const deadlineHits = Object.values(fleets).reduce((total, fleetHealth) => {
    if ('error' in fleetHealth) return total;
    return total + (fleetHealth.metrics?.deadlineHits ?? 0);
  }, 0);

  const hasError = components.length > 0 && components.every((c) => c.status === 'error');
  const isDegraded = components.some((c) => c.status !== 'ok');
  const status: HealthStatus = hasError ? 'error' : isDegraded ? 'degraded' : 'ok';

  const cacheStats = ctx.cache.getStats();
  const queueMetrics = logger.getQueueMetrics();
  const mem = process.memoryUsage();
  const heapLimitBytes = v8.getHeapStatistics().heap_size_limit;
  const maxRssKb = process.resourceUsage().maxRSS;

  return {
    ok: status === 'ok',
    status,
    addon: 'Unified Streams',
    version: ctx.addonVersion,
    commit: ctx.gitCommit || 'development',
    policyVersion: ctx.getPolicyVersion?.() ?? ctx.policyVersion,
    startedAt: new Date(startedAt).toISOString(),
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    checkedAt: new Date().toISOString(),
    cache: {
      stream: cacheStats,
      metadata: ctx.metadataResolver
        ? ctx.metadataResolver.getStats()
        : { hits: 0, misses: 0, size: 0, maxEntries: 5000 },
    },
    fleets,
    providers,
    components,
    updater: updater ?? {},
    sink: {
      queueDepth: logger.getQueueDepth(),
      dropped: queueMetrics.dropped,
      batchesSent: queueMetrics.batchesSent,
      batchesFailed: queueMetrics.batchesFailed,
    },
    metrics: {
      requests: cacheStats.hits + cacheStats.misses,
      cacheHits: cacheStats.hits,
      cacheMisses: cacheStats.misses,
      emptyResults: cacheStats.emptySkips,
      deadlineHits,
    },
    memory: {
      rssBytes: mem.rss,
      heapTotalBytes: mem.heapTotal,
      heapUsedBytes: mem.heapUsed,
      externalBytes: mem.external,
      arrayBuffersBytes: mem.arrayBuffers,
      heapLimitBytes,
      peakRssBytes: maxRssKb > 0 ? maxRssKb * 1024 : null,
      system: readSystemMemory(),
    },
    disk: await readDisk(ctx.dataDir),
  };
}

export async function handleHealth(
  req: Request,
  res: Response,
  ctx: StreamHandlerContext,
  startedAt: number,
): Promise<void> {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }

  const report = await buildHealthReport(ctx, startedAt);
  const httpStatus = report.status === 'error' ? 503 : 200;
  res.status(httpStatus).json(report);
}

export async function handleStats(
  req: Request,
  res: Response,
  ctx: StreamHandlerContext,
  startedAt: number,
): Promise<void> {
  // Stats returns the same canonical telemetry as health
  await handleHealth(req, res, ctx, startedAt);
}
