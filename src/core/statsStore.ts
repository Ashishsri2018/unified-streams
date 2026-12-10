import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from './atomicFile.js';
import type { WorkerHealth } from './telemetry.js';

/**
 * Cumulative provider counters persisted across restarts, scoped to one
 * deployment.
 *
 * Fleet telemetry is in-memory and resets on every restart (Railway sleeps
 * make /stats rates mostly empty), so the gateway keeps a bounded snapshot
 * of per-provider totals in DATA_DIR/stats.json: one row per provider
 * (~70), overwritten atomically, never per-request events. The loaded
 * snapshot is the immutable base for this process; each record() writes
 * base + current live counters (idempotent, no double counting) and
 * /health + /stats merge the same base back over the live counters.
 *
 * Scoping: the snapshot carries a scopeId (Railway deployment ID, or the
 * image build ID where that is unavailable). Sleep/wake restarts keep the
 * scope, so yield/rate history survives them; a new deployment/build has a
 * new scope and the counters start clean.
 */
export interface PersistedProviderStats {
  calls: number;
  ok: number;
  responded: number;
  empty: number;
  errors: number;
  timeouts: number;
  skipped: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

export type StatsBase = ReadonlyMap<string, PersistedProviderStats>;

const COUNTER_KEYS = ['calls', 'ok', 'responded', 'empty', 'errors', 'timeouts', 'skipped'] as const;

function statKey(fleet: string, id: string): string {
  return `${fleet}:${id}`;
}

function emptyStats(): PersistedProviderStats {
  return {
    calls: 0,
    ok: 0,
    responded: 0,
    empty: 0,
    errors: 0,
    timeouts: 0,
    skipped: 0,
    lastError: null,
    lastSuccessAt: null,
  };
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function parsePersistedStats(value: unknown): PersistedProviderStats | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const stats = emptyStats();
  for (const key of COUNTER_KEYS) {
    stats[key] = nonNegativeInt(record[key]);
  }
  stats.lastError =
    typeof record.lastError === 'string' && record.lastError ? record.lastError.slice(0, 300) : null;
  stats.lastSuccessAt =
    typeof record.lastSuccessAt === 'string' && record.lastSuccessAt ? record.lastSuccessAt : null;
  if (stats.calls === 0 && !stats.lastError && !stats.lastSuccessAt) return null;
  return stats;
}

export function mergeProviderStats(
  base: PersistedProviderStats | undefined,
  live: PersistedProviderStats,
): PersistedProviderStats {
  if (!base) return live;
  const merged = emptyStats();
  for (const key of COUNTER_KEYS) {
    merged[key] = base[key] + live[key];
  }
  merged.lastError = live.lastError ?? base.lastError;
  merged.lastSuccessAt =
    live.lastSuccessAt && base.lastSuccessAt
      ? live.lastSuccessAt > base.lastSuccessAt
        ? live.lastSuccessAt
        : base.lastSuccessAt
      : live.lastSuccessAt ?? base.lastSuccessAt;
  return merged;
}

export interface StatsStore {
  /** Immutable boot-time base; pass to health aggregation for every report. */
  getBase(): StatsBase;
  /** Write base + live counters if changed. Skips the write entirely when a
   * fleet is unreachable so its persisted rows are not dropped. */
  record(fleets: Record<string, WorkerHealth | { error: string }>): void;
}

/**
 * Deployment scope for persisted counters: Railway injects a per-deployment
 * ID (constant across sleep/wake of that deployment, new on every redeploy);
 * elsewhere the image-baked build ID changes per build-deploy and stays
 * constant across container restarts. Undefined = unscoped (local dev).
 */
export function resolveStatsScopeId(deploymentId: string | undefined, cwd = process.cwd()): string | undefined {
  const trimmed = deploymentId?.trim();
  if (trimmed) return trimmed;
  try {
    const buildId = fs.readFileSync(path.join(cwd, 'build-id.txt'), 'utf-8').trim();
    return buildId || undefined;
  } catch {
    return undefined;
  }
}

export function createStatsStore(options: {
  dataDir: string;
  scopeId?: string;
  onWarning?: (message: string) => void;
}): StatsStore {
  const filePath = path.join(options.dataDir, 'stats.json');
  const base = new Map<string, PersistedProviderStats>();
  let storedScopeId: string | undefined;

  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        storedScopeId = typeof record.scopeId === 'string' && record.scopeId ? record.scopeId : undefined;
        // A snapshot from another deployment/build starts clean — including
        // legacy unscoped files (no scopeId) when a scope is configured:
        // installing scoped stats is itself a redeployment.
        if (options.scopeId && storedScopeId !== options.scopeId) {
          options.onWarning?.(
            `stats.json scoped to ${storedScopeId}, clearing counters for ${options.scopeId}`,
          );
        } else {
          for (const [key, value] of Object.entries(record)) {
            if (key === 'version' || key === 'updatedAt' || key === 'scopeId') continue;
            const stats = parsePersistedStats(value);
            if (stats && /^[a-z0-9]+:[^\s:]+$/i.test(key)) base.set(key, stats);
          }
        }
      }
    }
  } catch (error) {
    options.onWarning?.(`stats.json unreadable, starting from zero counters: ${String(error)}`);
    base.clear();
    storedScopeId = undefined;
  }

  let lastWritten: string | null = null;

  return {
    getBase(): StatsBase {
      return base;
    },

    record(fleets): void {
      const totals = new Map<string, PersistedProviderStats>();
      for (const [fleet, health] of Object.entries(fleets)) {
        if ('error' in health || !health.providers || !Array.isArray(health.providers.stats)) {
          return; // A down fleet would lose its persisted rows; retry next cycle.
        }
        for (const stat of health.providers.stats) {
          const live: PersistedProviderStats = {
            calls: nonNegativeInt(stat.calls),
            ok: nonNegativeInt(stat.ok),
            responded: nonNegativeInt(stat.responded ?? Math.max(0, (stat.ok ?? 0) - (stat.empty ?? 0))),
            empty: nonNegativeInt(stat.empty),
            errors: nonNegativeInt(stat.errors),
            timeouts: nonNegativeInt(stat.timeouts),
            skipped: nonNegativeInt(stat.skipped),
            lastError: stat.lastError ? String(stat.lastError).slice(0, 300) : null,
            lastSuccessAt: stat.lastSuccessAt ?? null,
          };
          const merged = mergeProviderStats(base.get(statKey(fleet, stat.id)), live);
          if (merged.calls > 0 || merged.lastError || merged.lastSuccessAt) {
            totals.set(statKey(fleet, stat.id), merged);
          }
        }
      }

      const payload = `${JSON.stringify(
        {
          version: 1,
          updatedAt: new Date().toISOString(),
          scopeId: options.scopeId ?? storedScopeId ?? null,
          ...Object.fromEntries(totals),
        },
        null,
        2,
      )}\n`;
      // updatedAt changes every write; compare on the counter rows only.
      const signature = JSON.stringify([...totals.entries()].sort());
      if (signature === lastWritten) return;
      lastWritten = signature;
      writeFileAtomicSync(filePath, payload, { mode: 0o600 });
    },
  };
}

export function baseStatsFor(base: StatsBase | undefined, fleet: string, id: string): PersistedProviderStats | undefined {
  return base?.get(statKey(fleet, id));
}
