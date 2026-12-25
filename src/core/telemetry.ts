import { CacheStats } from './cache.js';
import type { SystemDisk } from './systemDisk.js';
import type { SystemMemory } from './systemMemory.js';

export type HealthStatus = 'ok' | 'degraded' | 'error';
export type CircuitState = 'closed' | 'open' | 'half-open';

export interface ProviderMetrics {
  id: string;
  state: CircuitState;
  calls: number;
  ok: number;
  responded: number;
  empty: number;
  errors: number;
  timeouts: number;
  skipped: number;
  responseRate: number | null;
  yieldRate: number | null;
  avgMs: number | null;
  lastMs: number | null;
  maxMs?: number | null;
  lastError: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures?: number;
}

export interface WorkerSnapshot {
  sha: string | null;
  fetchedAt: string | null;
  ageMs: number | null;
  refreshing: boolean;
  lastError: string | null;
  stale?: boolean;
  upstreamUrl?: string | null;
}

export interface WorkerHealth {
  fleet: 'sa7' | 'nuvio' | 'vega';
  ok: boolean;
  status: HealthStatus;
  startedAt: string;
  uptimeSec: number;
  snapshot: WorkerSnapshot;
  providers: {
    total: number;
    circuits: { open: number; halfOpen: number };
    stats: ProviderMetrics[];
  };
  metrics: {
    requests: number;
    cacheHits: number;
    cacheMisses: number;
    emptyResults: number;
    deadlineHits: number;
    settleHits: number;
    providerFailures: number;
  };
}

export interface ComponentHealthInfo {
  name: string;
  displayName: string;
  ok: boolean;
  status?: 'ok' | 'degraded' | 'error';
  latencyMs: number | null;
  health: unknown;
  process: {
    running: boolean;
    uptimeSec: number;
    restarts?: number;
  };
  updater?: WorkerSnapshot;
  upstreamUrl?: string | null;
  error?: string;
}

export interface AggregateProviderMetric {
  component: string;
  id: string;
  state: CircuitState | string;
  calls: number;
  ok: number;
  responded: number;
  empty: number;
  errors: number;
  timeouts: number;
  skipped: number;
  responseRate: number | null;
  yieldRate: number | null;
  avgMs: number | null;
  lastError: string | null;
}

export interface AggregateProvidersReport {
  total: number;
  circuits: {
    open: number;
    halfOpen: number;
  };
  stats: AggregateProviderMetric[];
}

export interface GatewayHealth {
  ok: boolean;
  status: HealthStatus;
  addon: string;
  version: string;
  commit: string;
  policyVersion: string;
  startedAt: string;
  uptimeSec: number;
  checkedAt: string;
  cache: {
    stream: CacheStats;
    metadata: {
      hits: number;
      misses: number;
      size: number;
      maxEntries: number;
    };
  };
  fleets: Record<string, WorkerHealth | { error: string }>;
  providers?: AggregateProvidersReport;
  components?: ComponentHealthInfo[];
  updater: Record<string, WorkerSnapshot>;
  sink: {
    queueDepth: number;
    dropped: number;
    batchesSent: number;
    batchesFailed: number;
  };
  metrics: {
    requests: number;
    cacheHits: number;
    cacheMisses: number;
    emptyResults: number;
    deadlineHits: number;
  };
  memory: {
    rssBytes: number;
    heapTotalBytes: number;
    heapUsedBytes: number;
    externalBytes: number;
    arrayBuffersBytes: number;
    heapLimitBytes: number;
    peakRssBytes: number | null;
    system: SystemMemory;
  };
  disk: SystemDisk;
}

export function computeRates(
  ok: number,
  empty: number,
  errors: number,
  timeouts: number,
): { responseRate: number; yieldRate: number; failureRate: number } {
  const attempts = ok + errors + timeouts;
  if (attempts === 0) {
    return { responseRate: 0, yieldRate: 0, failureRate: 0 };
  }
  const responded = Math.max(0, ok - empty);
  const failures = errors + timeouts;
  return {
    responseRate: Math.round((ok / attempts) * 1000) / 1000,
    yieldRate: Math.round((responded / attempts) * 1000) / 1000,
    failureRate: Math.round((failures / attempts) * 1000) / 1000,
  };
}
