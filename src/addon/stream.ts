import { Request, Response } from 'express';
import { canonicalIdSuffix, parseContentId } from '../core/contentId.js';
import { decodeUserConfig, toFilterConfig } from './userConfig.js';
import { GatewayStreamCache } from '../core/cache.js';
import { WorkerClient } from '../core/workerClient.js';
import { mergeAndFilterStreamsWithReport, FleetStreamsInput } from './merge.js';
import { buildFilteredOutStreams } from './filterNotice.js';
import { StremioStream } from './filters.js';
import { getPublicBaseUrl } from './configure.js';
import type { ManifestProxyRuntime } from './manifestProxy.js';
import {
  GRAMCINEMA_REFRESH_TOKEN_TTL_MS,
  rewriteGramCinemaStreamUrl,
  type GramCinemaRefreshRuntime,
} from './gramCinemaRefresh.js';
import { logger } from '../core/logger.js';
import type { WorkerSnapshot } from '../core/telemetry.js';
import type { MetadataResolver } from '../core/metadata.js';
import type { ForwardedMetadata } from '../core/contract.js';
import type { ProviderOverridesStore } from '../core/providerOverrides.js';
import type {
  ProviderCredentialsStatus,
  ProviderCredentialsStore,
} from '../core/providerCredentials.js';
import type {
  RuntimeConfigStatus,
  RuntimeConfigStore,
  RuntimeConfigValues,
} from '../core/runtimeConfig.js';
import type { RemoteSettingsClient } from '../core/remoteSettings.js';
import type { StatsBase } from '../core/statsStore.js';

export interface FleetReportEntry {
  fleet: string;
  outcome?: string;
  streams: number;
}

export interface AdminRuntimeSettings {
  instanceProfile: string;
  backendTimeoutMs: number;
  globalDeadlineMs: number;
  searchTimeoutMs: number;
  httpTimeoutMs?: number;
  scraperConcurrency: number;
  sa7Concurrency: number;
  searchConcurrency: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
}

export interface StreamHandlerContext {
  cache: GatewayStreamCache<{ streams: StremioStream[]; fleets?: FleetReportEntry[] }>;
  workers: Record<'sa7' | 'nuvio' | 'vega', WorkerClient>;
  addonVersion: string;
  policyVersion: string;
  getPolicyVersion?: () => string;
  gitCommit?: string;
  publicBaseUrl?: string;
  dataDir?: string;
  statsBase?: StatsBase;
  maxStreams: number;
  globalDeadlineMs: number;
  workerTimeoutMs: number;
  metadataResolver?: MetadataResolver;
  scheduler?: {
    getStatus(fleet: 'sa7' | 'nuvio' | 'vega'): WorkerSnapshot;
    checkFleet(fleet: 'sa7' | 'nuvio' | 'vega'): Promise<boolean>;
  };
  adminToken?: string;
  overridesStore?: ProviderOverridesStore;
  credentialsStore?: ProviderCredentialsStore;
  getCredentialStatus?: () => ProviderCredentialsStatus;
  runtimeConfigStore?: RuntimeConfigStore;
  getRuntimeConfigStatus?: () => RuntimeConfigStatus;
  getRuntimeConfigValues?: () => RuntimeConfigValues;
  resetAllCircuits?: () => Record<string, number>;
  remoteSettings?: RemoteSettingsClient;
  adminSettings?: AdminRuntimeSettings;
  manifestProxy?: ManifestProxyRuntime;
  gramCinemaRefresh?: GramCinemaRefreshRuntime;
}

function sanitizeRequestId(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  if (/^[A-Za-z0-9._:-]{1,128}$/.test(raw)) return raw;
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// Stream responses must not be cached by Cloudflare or browsers. Cloudflare is
// used for log delivery only; caching stays in the gateway.
function setStreamCacheHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
}

export async function handleStreamRoute(
  req: Request,
  res: Response,
  ctx: StreamHandlerContext,
): Promise<void> {
  const rawType = req.params.type;
  const rawId = req.params.id;
  const requestId = sanitizeRequestId(req.headers['x-request-id']);
  const startedAt = Date.now();
  const route = '/stream/:type/:id.json';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Request-Id', requestId);

  // Handle HEAD requests without provider fan-out (before id validation so
  // valid and invalid HEAD probes get the same empty 200 shape).
  if (req.method === 'HEAD') {
    setStreamCacheHeaders(res);
    res.setHeader('X-Cache', 'bypass');
    res.status(200).end();
    return;
  }

  // Validate type
  if (rawType !== 'movie' && rawType !== 'series') {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ streams: [] });
    return;
  }

  // Parse content ID
  const parsedId = parseContentId(rawType, rawId);
  if (!parsedId) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ streams: [] });
    return;
  }

  const rawConfig = req.params.config || '';
  const userConfig = decodeUserConfig(rawConfig);
  const filterConfig = toFilterConfig(userConfig);

  const requestController = new AbortController();
  const deadlineAt = Date.now() + Math.max(1, ctx.globalDeadlineMs);
  res.on('close', () => {
    if (!res.writableEnded) requestController.abort(new Error('client disconnected'));
  });

  const requiresCanonicalRewrite =
    parsedId.family === 'mal' || parsedId.family === 'kitsu' || parsedId.family === 'tvdb';

  // Resolve canonical metadata once before the cache lookup so equivalent
  // IMDb/TMDB/MAL/Kitsu/TVDB requests share a single cache entry and every
  // worker receives both ids when they are available.
  let forwardedMeta: ForwardedMetadata | undefined;
  let forwardId = rawId;
  if (parsedId.family === 'tmdb') {
    const numericTmdb = Number(parsedId.cleanId.slice('tmdb:'.length));
    if (Number.isSafeInteger(numericTmdb) && numericTmdb > 0) {
      forwardedMeta = { tmdbId: numericTmdb };
    }
  } else if (parsedId.family === 'tt') {
    forwardedMeta = { imdbId: parsedId.cleanId };
  }

  if (ctx.metadataResolver) {
    try {
      const resolved = await ctx.metadataResolver.resolveContent(
        rawType,
        parsedId,
        requestController.signal,
      );
      if (resolved) {
        forwardedMeta = {
          title: resolved.title,
          year: resolved.year,
          tmdbId: resolved.tmdbId ?? forwardedMeta?.tmdbId,
          imdbId: resolved.imdbId ?? forwardedMeta?.imdbId,
        };
        if (requiresCanonicalRewrite) {
          const suffix = canonicalIdSuffix(parsedId);
          if (resolved.imdbId) {
            forwardId = `${resolved.imdbId}${suffix}`;
          } else if (resolved.tmdbId && resolved.tmdbId > 0) {
            forwardId = `tmdb:${resolved.tmdbId}${suffix}`;
          }
        }
      }
    } catch {
      // Proceed with existing metadata on resolver error
    }
  }

  if (requestController.signal.aborted) {
    setStreamCacheHeaders(res);
    res.setHeader('X-Cache', 'bypass');
    res.status(200).json({ streams: [] });
    return;
  }

  if (requiresCanonicalRewrite && forwardId === rawId) {
    setStreamCacheHeaders(res);
    res.setHeader('X-Cache', 'bypass');
    res.status(200).json({ streams: [] });
    return;
  }

  const idSuffix = canonicalIdSuffix(parsedId);
  const canonicalId = forwardedMeta?.imdbId
    ? `${forwardedMeta.imdbId}${idSuffix}`
    : forwardedMeta?.tmdbId && forwardedMeta.tmdbId > 0
      ? `tmdb:${forwardedMeta.tmdbId}${idSuffix}`
      : rawId;
  const policyVersion = ctx.getPolicyVersion?.() ?? ctx.policyVersion;
  const canShowFilterNotice =
    filterConfig.minRes !== null ||
    filterConfig.maxRes !== null ||
    filterConfig.maxSizeGB !== null ||
    (filterConfig.excludeQualities?.length ?? 0) > 0;
  const requestBaseUrl =
    ctx.manifestProxy || ctx.gramCinemaRefresh || canShowFilterNotice
      ? getPublicBaseUrl(req, ctx.publicBaseUrl)
      : undefined;
  const proxyBaseUrl = ctx.manifestProxy || ctx.gramCinemaRefresh ? requestBaseUrl : undefined;
  const proxyCachePart = ctx.manifestProxy
    ? `:${proxyBaseUrl}:${ctx.manifestProxy.store.getVersion()}`
    : ctx.gramCinemaRefresh
      ? `:${proxyBaseUrl}:gc`
      : '';
  const filterNoticeCachePart =
    canShowFilterNotice && requestBaseUrl ? `:${requestBaseUrl}` : '';
  const cacheKey = `${rawConfig}:${rawType}:${canonicalId}:${policyVersion}:${ctx.addonVersion}${proxyCachePart}${filterNoticeCachePart}`;

  logger.log({
    level: 'info',
    event: 'stream.request.started',
    requestId,
    route,
    type: rawType,
    contentId: canonicalId,
  });

  try {
    const { value, hit, coalesced, isPartial } = await ctx.cache.coalesce(
      cacheKey,
      async (signal) => {
        const selectedFleets = userConfig.backends.filter((b) => ctx.workers[b]);
        const remainingMs = Math.max(1, deadlineAt - Date.now());
        const workerTimeoutMs = Math.min(ctx.workerTimeoutMs, remainingMs);
        const fleetPromises = selectedFleets.map(async (fleetName) => {
          const worker = ctx.workers[fleetName];
          const resStream = await worker.fetchStream(
            rawType,
            forwardId,
            rawConfig,
            workerTimeoutMs,
            requestId,
            forwardedMeta,
            signal,
          );
          return { fleet: fleetName, streams: resStream.streams, outcome: resStream.outcome };
        });

        const results = await Promise.all(fleetPromises);
        const fleetReport: FleetReportEntry[] = results.map((r) => ({
          fleet: r.fleet,
          outcome: r.outcome,
          streams: r.streams.length,
        }));
        const isAnyPartial = results.some((r) => r.outcome === 'timeout' || r.outcome === 'error');

        const inputs: FleetStreamsInput[] = results.map((r) => ({ fleet: r.fleet, streams: r.streams }));
        const merged = mergeAndFilterStreamsWithReport(
          inputs,
          filterConfig,
          ctx.maxStreams,
          ctx.manifestProxy && proxyBaseUrl
            ? {
                baseUrl: proxyBaseUrl,
                secret: ctx.manifestProxy.secret,
                ttlMs: ctx.manifestProxy.ttlMs,
                store: ctx.manifestProxy.store,
                now: ctx.manifestProxy.now,
                ...(ctx.manifestProxy.keyAccessEnabled
                  ? { keyAccessEnabled: ctx.manifestProxy.keyAccessEnabled }
                  : {}),
              }
            : undefined,
          parsedId.season !== undefined && parsedId.episode !== undefined
            ? { season: parsedId.season, episode: parsedId.episode }
            : undefined,
        );
        const gramCinemaRefresh = ctx.gramCinemaRefresh;
        const survivingStreams =
          gramCinemaRefresh && proxyBaseUrl
            ? merged.streams.map((stream) =>
                rewriteGramCinemaStreamUrl(stream, {
                  baseUrl: proxyBaseUrl,
                  secret: gramCinemaRefresh.secret,
                  ttlMs: GRAMCINEMA_REFRESH_TOKEN_TTL_MS,
                  now: gramCinemaRefresh.now?.(),
                }),
              )
            : merged.streams;
        const streams =
          survivingStreams.length === 0 && merged.filteredByFleet.length > 0
            ? buildFilteredOutStreams(
                merged.filteredByFleet,
                filterConfig,
                `${requestBaseUrl ?? getPublicBaseUrl(req, ctx.publicBaseUrl)}/#filters`,
              )
            : survivingStreams;

        return {
          // fleets rides along in the cache entry so hit/coalesced logs keep
          // their per-fleet report; it is stripped before responding.
          value: { streams, fleets: fleetReport },
          isPartial: isAnyPartial && streams.length > 0,
        };
      },
      { signal: requestController.signal },
    );

    const cacheStatus = coalesced ? 'coalesced' : hit ? 'hit' : 'miss';
    setStreamCacheHeaders(res);
    res.setHeader('X-Cache', cacheStatus);
    res.status(200).json({ streams: value.streams });

    logger.log({
      level: 'info',
      event: 'stream.request.completed',
      requestId,
      route,
      type: rawType,
      contentId: canonicalId,
      outcome: value.streams.length > 0 ? 'ok' : 'empty',
      durationMs: Date.now() - startedAt,
      streams: value.streams.length,
      meta: { cache: cacheStatus, partial: isPartial, fleets: value.fleets },
    });
    logger.log({
      level: 'debug',
      event:
        cacheStatus === 'coalesced'
          ? 'cache.coalesced'
          : cacheStatus === 'hit'
            ? 'cache.hit'
            : 'cache.miss',
      requestId,
      route,
      type: rawType,
      contentId: canonicalId,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (!requestController.signal.aborted) {
      logger.log({
        level: 'error',
        event: 'stream.request.failed',
        requestId,
        route,
        type: rawType,
        contentId: canonicalId,
        durationMs,
        error:
          err instanceof Error
            ? { name: err.name, message: err.message, stack: err.stack }
            : { name: 'Error', message: String(err) },
      });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ streams: [] });
  }
}
