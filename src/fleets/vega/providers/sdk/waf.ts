import type { WebViewOpener, WebViewResult } from "../../../../core/browser.js";
import type { LoggerLike } from "../../types.js";

export const DEFAULT_WAF_SOLVE_TIMEOUT_MS = 30_000;
export const WAF_MIN_BUDGET_MS = 3_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_MAX_CACHE_ENTRIES = 64;

export class WafDeadlineError extends Error {
  readonly code = "WAF_DEADLINE";

  constructor() {
    super("WAF deadline reached before solve");
    this.name = "TimeoutError";
  }
}

export interface WafSolveOptions extends Record<string, unknown> {
  deadlineAt?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface WafStats {
  solves: number;
  cacheHits: number;
  failures: number;
  active: number;
}

export interface WafSolver {
  open(url: string, options?: WafSolveOptions): Promise<WebViewResult>;
  stats(): WafStats;
}

interface CachedSolve {
  result: WebViewResult;
  expiresAt: number;
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error("WAF solve aborted") as Error & { code?: string };
  error.name = "AbortError";
  error.code = "ABORT_ERR";
  return error;
}

function isAbortLike(error: unknown): boolean {
  const candidate = error as { name?: string; code?: string } | null;
  return (
    candidate?.name === "AbortError" ||
    candidate?.code === "ABORT_ERR" ||
    candidate?.code === "ERR_CANCELED"
  );
}

function isDeadlineFailure(error: unknown): boolean {
  const candidate = error as { name?: string; code?: string } | null;
  return (
    candidate?.code === "WAF_DEADLINE" ||
    candidate?.name === "WebViewDeadlineError" ||
    candidate?.name === "TimeoutError"
  );
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function createWafSolver(options: {
  openWebView: WebViewOpener;
  logger: LoggerLike;
  now?: () => number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
}): WafSolver {
  const now = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  const cache = new Map<string, CachedSolve>();
  const inflightByOrigin = new Map<string, Promise<WebViewResult>>();
  // Shared-solve failures are cached briefly per origin so a burst of
  // concurrent callers does not hammer the browser for a currently
  // unreachable host. Caller-signal aborts and deadline/timeout failures
  // never reach this map, so deadline pressure cannot poison it.
  const FAILURE_CACHE_TTL_MS = 30_000;
  const failuresByOrigin = new Map<string, { error: unknown; expiresAt: number }>();
  const stats: WafStats = { solves: 0, cacheHits: 0, failures: 0, active: 0 };

  const cached = (url: string): CachedSolve | undefined => {
    const key = normalizeUrl(url);
    const entry = cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt > now()) return entry;
    cache.delete(key);
    return undefined;
  };

  const trimCache = (): void => {
    while (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value as string | undefined;
      if (!oldest) return;
      cache.delete(oldest);
    }
  };

  const solve = async (
    url: string,
    solveOptions: WafSolveOptions = {},
  ): Promise<WebViewResult> => {
    const force = solveOptions.force === true;
    const hit = force ? undefined : cached(url);
    if (hit) {
      stats.cacheHits += 1;
      options.logger.debug("waf.solve_cached", {
        host: hostOf(url),
        cacheHits: stats.cacheHits,
      });
      return hit.result;
    }

    const deadlineAt = solveOptions.deadlineAt;
    if (deadlineAt !== undefined && deadlineAt - now() < WAF_MIN_BUDGET_MS) {
      throw new WafDeadlineError();
    }

    const origin = originOf(url);
    const existing = inflightByOrigin.get(origin);
    if (existing) {
      // Attach to the shared solve without tying it to any one caller: if
      // this caller's signal aborts, only this caller rejects; the shared
      // solve continues and its result is cached for the next caller.
      await raceAbort(existing, solveOptions.signal);
      if (!force) {
        const afterWait = cached(url);
        if (afterWait) {
          stats.cacheHits += 1;
          options.logger.debug("waf.solve_cached", {
            host: hostOf(url),
            cacheHits: stats.cacheHits,
          });
          return afterWait.result;
        }
      }
    } else if (!force) {
      const failure = failuresByOrigin.get(origin);
      if (failure) {
        if (failure.expiresAt > now()) throw failure.error;
        failuresByOrigin.delete(origin);
      }
    }

    // Recompute the budget after waiting on any shared solve: a follower may
    // have spent most of its deadline waiting, and must not start a browser
    // solve with the stale pre-wait remaining budget.
    const remaining = deadlineAt === undefined ? Infinity : deadlineAt - now();
    if (remaining < WAF_MIN_BUDGET_MS) throw new WafDeadlineError();

    const webViewOptions: Record<string, unknown> = { ...solveOptions };
    delete webViewOptions.deadlineAt;
    delete webViewOptions.signal;
    let deadlineLimited = false;
    if (deadlineAt !== undefined || solveOptions.timeoutMs !== undefined) {
      const requested = solveOptions.timeoutMs ?? DEFAULT_WAF_SOLVE_TIMEOUT_MS;
      const budget =
        remaining === Infinity ? requested : Math.max(1_000, remaining - 500);
      deadlineLimited = remaining !== Infinity && budget < requested;
      webViewOptions.timeoutMs = Math.min(requested, budget);
    }

    const startedAt = now();
    stats.solves += 1;
    stats.active += 1;
    const promise = options.openWebView(url, webViewOptions)
      .then((result) => {
        failuresByOrigin.delete(origin);
        cache.set(normalizeUrl(url), {
          result,
          expiresAt: now() + cacheTtlMs,
        });
        trimCache();
        options.logger.info("waf.solve", {
          host: hostOf(url),
          durationMs: now() - startedAt,
          cookieFound: Boolean(result.cookies),
          dataBytes: result.data.length,
          finalHost: hostOf(result.url),
          solved: stats.solves,
          cached: stats.cacheHits,
          failed: stats.failures,
          active: stats.active,
        });
        return result;
      })
      .catch((error: unknown) => {
        stats.failures += 1;
        if (!deadlineLimited && !isAbortLike(error) && !isDeadlineFailure(error)) {
          failuresByOrigin.set(origin, {
            error,
            expiresAt: now() + FAILURE_CACHE_TTL_MS,
          });
        }
        options.logger.warn("waf.solve_failed", {
          host: hostOf(url),
          durationMs: now() - startedAt,
          aborted: isAbortLike(error),
          error: error instanceof Error ? error.name : typeof error,
          solved: stats.solves,
          cached: stats.cacheHits,
          failed: stats.failures,
          active: stats.active,
        });
        throw error;
      })
      .finally(() => {
        stats.active -= 1;
        if (inflightByOrigin.get(origin) === promise) {
          inflightByOrigin.delete(origin);
        }
      });

    inflightByOrigin.set(origin, promise);
    return raceAbort(promise, solveOptions.signal);
  };

  return {
    open: solve,
    stats: () => ({ ...stats }),
  };
}
