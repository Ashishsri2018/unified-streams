import type { Request, Response } from 'express';
import type { ProviderCatalogResponse } from '../core/contract.js';
import type { StreamHandlerContext } from './stream.js';
import {
  FLEETS,
  PublicCatalogSchema,
  sanitizeCatalogEntry,
  type FleetCatalog,
  type PublicCatalog,
} from './ui/shared.js';

const CATALOG_TTL_MS = 15000;
const CATALOG_FAILURE_TTL_MS = 5000;
const WORKER_TIMEOUT_MS = 1500;

let cached: { key: string; at: number; ttlMs: number; payload: PublicCatalog } | null = null;
let inFlight: { key: string; promise: Promise<PublicCatalog> } | null = null;

export function resetCatalogCache(): void {
  cached = null;
  inFlight = null;
}

function buildFailure(checkedAt: string): PublicCatalog {
  return { ok: false, checkedAt, error: 'unavailable', fleets: [] };
}

function sanitizeFleet(fleet: string, response: ProviderCatalogResponse): FleetCatalog {
  const providers = Array.isArray(response.providers)
    ? response.providers
        .map(sanitizeCatalogEntry)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    : [];
  return {
    fleet: fleet as FleetCatalog['fleet'],
    ok: true,
    error: null,
    providers,
  };
}

async function buildCatalog(ctx: StreamHandlerContext): Promise<PublicCatalog> {
  const checkedAt = new Date().toISOString();
  const results = await Promise.allSettled(
    FLEETS.map(async (fleet) => {
      const response = await ctx.workers[fleet].getProviders(WORKER_TIMEOUT_MS);
      if (!response || typeof response !== 'object' || !Array.isArray((response as ProviderCatalogResponse).providers)) {
        throw new Error('unavailable');
      }
      return sanitizeFleet(fleet, response as ProviderCatalogResponse);
    }),
  );

  const fleets: FleetCatalog[] = [];
  let successes = 0;
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      fleets.push(result.value);
      successes += 1;
    } else {
      fleets.push({
        fleet: FLEETS[index],
        ok: false,
        error: 'unavailable',
        providers: [],
      });
    }
  });

  if (successes === 0) return buildFailure(checkedAt);

  const payload: PublicCatalog = {
    ok: true,
    checkedAt,
    fleets,
  };
  const validated = PublicCatalogSchema.safeParse(payload);
  if (!validated.success) return buildFailure(checkedAt);
  return validated.data;
}

export async function handleProviderCatalog(req: Request, res: Response, ctx: StreamHandlerContext): Promise<void> {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }

  const key = ctx.getPolicyVersion?.() ?? ctx.policyVersion;
  if (cached && cached.key === key && Date.now() - cached.at < cached.ttlMs) {
    res.status(200).json(cached.payload);
    return;
  }

  // Singleflight: concurrent cold misses share one fan-out for this policy key.
  if (!inFlight || inFlight.key !== key) {
    const promise = (async (): Promise<PublicCatalog> => {
      try {
        return await buildCatalog(ctx);
      } catch {
        return buildFailure(new Date().toISOString());
      }
    })();
    inFlight = { key, promise };
    void promise.finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
  }
  const payload = await inFlight.promise;
  // Cache failures briefly too: without this an outage turns every public
  // request into another full 3 x 1500 ms worker fan-out.
  cached = {
    key,
    at: Date.now(),
    ttlMs: payload.ok ? CATALOG_TTL_MS : CATALOG_FAILURE_TTL_MS,
    payload,
  };
  res.status(200).json(payload);
}
