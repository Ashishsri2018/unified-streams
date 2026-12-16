import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { createRequire } from 'node:module';
import {
  deriveMalResolveBudgetMs,
  deriveMetadataResolveBudgetMs,
  loadAppEnv,
  deriveFleetEnv,
  resolveGramCinemaToken,
  resolveSnapshotDir,
  type AppEnv,
} from './core/env.js';
import { ensureFleetDirs } from './core/fleetBootstrap.js';
import { GatewayStreamCache } from './core/cache.js';
import { createProviderOverridesStore, parseProviderOverrides } from './core/providerOverrides.js';
import {
  applyProviderCredentials,
  createProviderCredentialsStore,
} from './core/providerCredentials.js';
import { createManifestProxyStore } from './core/manifestProxyConfig.js';
import {
  applyRuntimeConfigToEnv,
  createRuntimeConfigStore,
} from './core/runtimeConfig.js';
import { closeManifestProxyAgent, type SegmentProxyRuntime } from './addon/manifestProxy.js';
import { RemoteSettingsClient, type RemoteSettingsBlob } from './core/remoteSettings.js';
import { shouldRestoreFromRemote } from './core/jsonConfigStore.js';
import { createStatsStore, resolveStatsScopeId } from './core/statsStore.js';
import { WorkerClient } from './core/workerClient.js';
import { MetadataResolver } from './core/metadata.js';
import { createGatewayApp } from './addon/app.js';
import { UpdaterScheduler } from './core/updater/scheduler.js';
import { DEFAULT_SOURCE_REPOS } from './core/updater/sources.js';
import {
  closeServer,
  createInternalServer,
  listen,
  type FleetInstance,
} from './core/internalServer.js';
import { createVegaHandlers } from './fleets/vega/worker.js';
import { createNuvioHandlers } from './fleets/nuvio/worker.js';
import { configureLoggerFromEnv, logger } from './core/logger.js';
import { installConsoleGuard } from './core/logging/consoleGuard.js';
import { StremioStream } from './addon/filters.js';

type Fleet = 'sa7' | 'nuvio' | 'vega';
const FLEET_PORTS: Record<Fleet, number> = { sa7: 7001, nuvio: 7002, vega: 7003 };
const nodeRequire = createRequire(import.meta.url);

function portFromUrl(rawUrl: string | undefined, fallback: number): number {
  if (!rawUrl) return fallback;
  try {
    const parsed = new URL(rawUrl);
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : fallback;
  } catch {
    return fallback;
  }
}

function loadSa7Factory(): (env: NodeJS.ProcessEnv) => FleetInstance {
  const distWorker = path.resolve(process.cwd(), 'dist/fleets/sa7/worker.js');
  const srcWorker = path.resolve(process.cwd(), 'src/fleets/sa7/worker.js');
  const runningFromSource = import.meta.url.endsWith('.ts');
  const modulePath =
    runningFromSource && fs.existsSync(srcWorker)
      ? srcWorker
      : fs.existsSync(distWorker)
        ? distWorker
        : srcWorker;
  const sa7 = nodeRequire(modulePath) as {
    createSa7Handlers: (env: NodeJS.ProcessEnv) => FleetInstance;
  };
  return sa7.createSa7Handlers;
}

async function startFleets(
  env: AppEnv,
  overrides: { getFleet(fleet: Fleet): Record<string, boolean>; getVersion(): number },
): Promise<{ stop: () => Promise<void>; instances: Map<Fleet, FleetInstance> }> {
  const createSa7 = loadSa7Factory();
  const servers: http.Server[] = [];
  const disposers: Array<() => Promise<void>> = [];
  const instances = new Map<Fleet, FleetInstance>();

  for (const fleet of Object.keys(FLEET_PORTS) as Fleet[]) {
    const configuredUrl =
      fleet === 'sa7'
        ? env.SA7_INTERNAL_URL
        : fleet === 'nuvio'
          ? env.NUVIO_INTERNAL_URL
          : env.VEGA_INTERNAL_URL;
    const port = portFromUrl(configuredUrl, FLEET_PORTS[fleet]);
    const fleetEnv = deriveFleetEnv(
      env,
      fleet,
      port,
      overrides.getFleet(fleet),
      overrides.getVersion(),
    );
    const instance: FleetInstance =
      fleet === 'sa7'
        ? createSa7(fleetEnv)
        : fleet === 'nuvio'
          ? createNuvioHandlers(fleetEnv)
          : await createVegaHandlers(fleetEnv);
    const server = createInternalServer('127.0.0.1', instance);
    await listen(server, port, '127.0.0.1');
    servers.push(server);
    instances.set(fleet, instance);
    if (instance.dispose) disposers.push(instance.dispose);
    logger.info('fleet.internal_listening', { fleet, port });
  }

  return {
    instances,
    stop: async () => {
      for (const dispose of disposers) {
        try {
          await dispose();
        } catch (error) {
          logger.debug('fleet.dispose_failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      await Promise.all(servers.map(closeServer));
    },
  };
}

async function main(): Promise<void> {
  const env = loadAppEnv();
  const startedAt = Date.now();
  const baseAdminSettings = {
    instanceProfile: env.INSTANCE_PROFILE,
    backendTimeoutMs: env.BACKEND_TIMEOUT_MS,
    globalDeadlineMs: env.GLOBAL_DEADLINE_MS,
    searchTimeoutMs: env.SEARCH_TIMEOUT_MS,
    httpTimeoutMs: env.HTTP_TIMEOUT_MS,
    scraperConcurrency: env.SCRAPER_CONCURRENCY,
    sa7Concurrency: env.SA7_CONCURRENCY,
    searchConcurrency: env.SEARCH_CONCURRENCY,
    circuitFailureThreshold: env.CIRCUIT_FAILURE_THRESHOLD,
    circuitCooldownMs: env.CIRCUIT_COOLDOWN_MS,
  };
  const timeoutFallbacks = {
    backendTimeoutMs: baseAdminSettings.backendTimeoutMs,
    searchTimeoutMs: baseAdminSettings.searchTimeoutMs,
    httpTimeoutMs: baseAdminSettings.httpTimeoutMs,
  };
  ensureFleetDirs(env);

  const credentialsStore = createProviderCredentialsStore({
    dataDir: env.DATA_DIR,
    onWarning: (message) => logger.warn('provider_credentials_invalid', { error: message }),
  });
  credentialsStore.load();
  // Captured before env-seeding: a file created by the seed must not shadow
  // the D1 restore below (see shouldRestoreFromRemote).
  const credentialsFileExistedAtLoad = credentialsStore.hasFile();
  const seededCredentialFields = credentialsStore.seedFromEnv(env);
  applyProviderCredentials(env, credentialsStore.resolve(env).values);

  const runtimeConfigStore = createRuntimeConfigStore({
    dataDir: env.DATA_DIR,
    onWarning: (message) => logger.warn('runtime_config_invalid', { error: message }),
  });
  runtimeConfigStore.load();
  const runtimeFileExistedAtLoad = runtimeConfigStore.hasFile();
  const seededRuntimeConfigFields = runtimeConfigStore.seedFromEnv(env);
  applyRuntimeConfigToEnv(env, runtimeConfigStore.resolve(env));

  await configureLoggerFromEnv(env);

  if (seededCredentialFields.length > 0) {
    logger.info('provider_credentials.seeded', { fields: seededCredentialFields });
  }
  if (seededRuntimeConfigFields.length > 0) {
    logger.info('runtime_config.seeded', { fields: seededRuntimeConfigFields });
  }

  const uninstallConsoleGuard = installConsoleGuard({
    onSuppressed: (count) => logger.warn('console.suppressed', { count }),
  });

  logger.info('gateway.starting', {
    port: env.PORT,
    version: env.ADDON_VERSION,
    dataDir: env.DATA_DIR,
    heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / (1024 * 1024)),
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('process.unhandled_rejection', reason);
  });
  process.on('uncaughtException', (error) => {
    logger.error('process.uncaught_exception', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });

  const cache = new GatewayStreamCache<{ streams: StremioStream[]; fleets?: Array<{ fleet: string; outcome?: string; streams: number }> }>({
    fullTtlMs: env.CACHE_TTL_MS,
    partialTtlMs: env.CACHE_PARTIAL_TTL_MS,
    maxEntries: 100,
  });

  const workers = {
    sa7: new WorkerClient({ fleet: 'sa7', baseUrl: env.SA7_INTERNAL_URL, internalToken: env.INTERNAL_TOKEN }),
    nuvio: new WorkerClient({ fleet: 'nuvio', baseUrl: env.NUVIO_INTERNAL_URL, internalToken: env.INTERNAL_TOKEN }),
    vega: new WorkerClient({ fleet: 'vega', baseUrl: env.VEGA_INTERNAL_URL, internalToken: env.INTERNAL_TOKEN }),
  };

  const scheduler = new UpdaterScheduler(workers, {
    dataDir: env.DATA_DIR,
    snapshotDir: resolveSnapshotDir(env),
    minHours: env.UPDATE_INTERVAL_MIN_HOURS,
    maxHours: env.UPDATE_INTERVAL_MAX_HOURS,
    githubToken: env.GITHUB_TOKEN,
    updateOnStart: env.UPDATE_ON_START,
    nuvioSource: env.NUVIO_SOURCE ?? DEFAULT_SOURCE_REPOS.nuvio,
    nuvioBranch: env.NUVIO_BRANCH ?? null,
    sa7Source: env.SA7_SOURCE ?? DEFAULT_SOURCE_REPOS.sa7,
    sa7Branch: env.SA7_BRANCH ?? null,
    vegaSource: env.VEGA_SOURCE ?? DEFAULT_SOURCE_REPOS.vega,
    vegaBranch: env.VEGA_BRANCH ?? null,
    archiveEnabled: env.PROVIDER_ARCHIVE_ENABLED,
    archiveTimeoutMs: env.PROVIDER_ARCHIVE_TIMEOUT_MS,
    downloadTimeoutMs: env.PROVIDER_DOWNLOAD_TIMEOUT_MS,
    updateConcurrency: env.UPDATE_CONCURRENCY,
  });

  const overridesStore = createProviderOverridesStore({
    dataDir: env.DATA_DIR,
    onWarning: (message) => logger.warn('provider_overrides_invalid', { error: message }),
  });
  overridesStore.load();
  const overridesFileExistedAtLoad = fs.existsSync(overridesStore.getFilePath());

  // Cumulative provider counters survive restarts via DATA_DIR/stats.json
  // (bounded: one row per provider, overwritten atomically every minute).
  const statsStore = createStatsStore({
    dataDir: env.DATA_DIR,
    scopeId: resolveStatsScopeId(env.RAILWAY_DEPLOYMENT_ID),
    onWarning: (message) => logger.warn('stats_store_warning', { error: message }),
  });

  const manifestProxyStore = createManifestProxyStore({
    dataDir: env.DATA_DIR,
    onWarning: (message) => logger.warn('manifest_proxy_config_invalid', { error: message }),
  });
  manifestProxyStore.load();
  const manifestProxyFileExistedAtLoad = fs.existsSync(manifestProxyStore.getFilePath());

  // Each deploy profile keeps its own D1 row. The sharing of one row made
  // Beamup and Railway overwrite each other's provider/proxy settings.
  const settingsKey = `provider_overrides:${env.INSTANCE_PROFILE}`;
  const remoteSettings = new RemoteSettingsClient({
    endpoint: env.CLOUDFLARE_WORKER_URL,
    token: env.CLOUDFLARE_TOKEN,
    key: settingsKey,
  });
  if (remoteSettings.isConfigured()) {
    try {
      let remote = await remoteSettings.load();
      let migratedFromLegacy = false;
      if (!remote) {
        const legacyRemote = new RemoteSettingsClient({
          endpoint: env.CLOUDFLARE_WORKER_URL,
          token: env.CLOUDFLARE_TOKEN,
        });
        remote = await legacyRemote.load();
        migratedFromLegacy = Boolean(remote);
      }
      if (remote) {
        // Disk > D1 > defaults for every section (see runtime restore below).
        if (shouldRestoreFromRemote({ fileExistedAtLoad: overridesFileExistedAtLoad })) {
          const remoteOverrides = parseProviderOverrides(remote);
          overridesStore.replace(remoteOverrides);
          logger.info('provider_overrides.remote_loaded', {
            key: settingsKey,
            version: remoteOverrides.version,
          });
        }
        const proxySection =
          typeof remote === 'object' && !Array.isArray(remote)
            ? (remote as Record<string, unknown>).manifestProxy
            : undefined;
        if (
          proxySection &&
          shouldRestoreFromRemote({ fileExistedAtLoad: manifestProxyFileExistedAtLoad })
        ) {
          const proxyConfig = manifestProxyStore.replace(proxySection);
          logger.info('manifest_proxy_config.remote_loaded', { version: proxyConfig.version });
        }
        // Runtime config and provider credentials travel in the same D1 row
        // alongside the overrides, so admin saves (proxy settings, disabled
        // providers, credentials) survive wake and volumeless redeploys.
        // Precedence disk > D1 > env/defaults: a pre-existing volume file
        // always wins; D1 restores only when no file existed at load (which
        // also beats this boot's env-seed); env/defaults seed the rest.
        const remoteRecord =
          typeof remote === 'object' && !Array.isArray(remote)
            ? (remote as Record<string, unknown>)
            : undefined;
        const remoteRuntimeConfig = remoteRecord?.runtimeConfig;
        if (
          remoteRuntimeConfig &&
          typeof remoteRuntimeConfig === 'object' &&
          !Array.isArray(remoteRuntimeConfig) &&
          shouldRestoreFromRemote({ fileExistedAtLoad: runtimeFileExistedAtLoad })
        ) {
          const remoteRuntimeConfigRecord = remoteRuntimeConfig as Record<string, unknown>;
          const restored = runtimeConfigStore.replaceFromRemote(
            remoteRuntimeConfigRecord,
            timeoutFallbacks,
          );
          // The env was derived before this restore, so re-apply it here;
          // otherwise workers on a fresh container start without the restored
          // proxy/Cloudflare settings until the next restart.
          applyRuntimeConfigToEnv(env, runtimeConfigStore.resolve(env));
          logger.info('runtime_config.remote_loaded', {
            key: settingsKey,
            version: restored.version,
            fields: Object.keys(remoteRuntimeConfigRecord).filter(
              (key) => key !== 'version' && key !== 'updatedAt',
            ),
          });
        }
        const remoteCredentials = remoteRecord?.providerCredentials;
        if (
          remoteCredentials &&
          typeof remoteCredentials === 'object' &&
          !Array.isArray(remoteCredentials) &&
          shouldRestoreFromRemote({ fileExistedAtLoad: credentialsFileExistedAtLoad })
        ) {
          const remoteCredentialsRecord = remoteCredentials as Record<string, unknown>;
          const restored = credentialsStore.replaceFromRemote(remoteCredentialsRecord);
          applyProviderCredentials(env, credentialsStore.resolve(env).values);
          logger.info('provider_credentials.remote_loaded', {
            key: settingsKey,
            version: restored.version,
            fields: Object.keys(remoteCredentialsRecord).filter(
              (key) => key !== 'version' && key !== 'updatedAt',
            ),
          });
        }
        if (migratedFromLegacy) {
          try {
            await remoteSettings.save(remote as RemoteSettingsBlob);
            logger.info('provider_overrides.remote_migrated', { key: settingsKey });
          } catch (error) {
            logger.warn('provider_overrides.remote_migrate_failed', {
              key: settingsKey,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    } catch (error) {
      logger.warn('provider_overrides.remote_load_failed', {
        key: settingsKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Capture proxy/GramCinema runtime after D1 restore has re-applied runtime
  // config and provider credentials to env.
  const manifestProxySecret = env.MANIFEST_PROXY_SECRET;
  if (!manifestProxySecret) {
    logger.warn('manifest_proxy.disabled_missing_secret', {
      message: 'MANIFEST_PROXY_SECRET is unset; manifest proxying is disabled',
    });
  }

  // Segment tokens travel to a public Cloudflare Worker, so only use an
  // explicit manifest proxy secret.
  let segmentProxy: SegmentProxyRuntime | undefined;
  if (env.SEGMENT_PROXY_BASE_URL) {
    if (env.MANIFEST_PROXY_SECRET) {
      segmentProxy = {
        baseUrl: env.SEGMENT_PROXY_BASE_URL,
        ttlMs: env.SEGMENT_PROXY_TOKEN_TTL_MS,
      };
    } else {
      logger.warn('segment_proxy.disabled_missing_secret', {
        message:
          'SEGMENT_PROXY_BASE_URL is set but MANIFEST_PROXY_SECRET is not; segment rewriting is disabled',
      });
    }
  }

  const gramCinemaToken = resolveGramCinemaToken(env);
  const gramCinemaRefresh = gramCinemaToken && manifestProxySecret
    ? {
        token: gramCinemaToken,
        secret: manifestProxySecret,
        cache: new Map<string, { url: string; expiresAt: number }>(),
      }
    : undefined;

  const { stop: stopFleets, instances: fleetInstances } = await startFleets(env, overridesStore);
  scheduler.start();

  async function flushStats(): Promise<void> {
    try {
      const entries = await Promise.all(
        (Object.keys(workers) as Array<keyof typeof workers>).map(
          async (fleet) => [fleet, await workers[fleet].getHealth(2000)] as const,
        ),
      );
      statsStore.record(Object.fromEntries(entries));
    } catch (error) {
      logger.warn('stats.persist_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const statsTimer = setInterval(() => void flushStats(), 60_000);
  if (statsTimer.unref) statsTimer.unref();

  const metadataResolver = new MetadataResolver(env.CINEMETA_URL, env.TMDB_API_KEY, env.JIKAN_URL, {
    tmdbUrl: env.TMDB_URL,
    jikanMaxRps: env.JIKAN_MAX_RPS,
    jikanMaxRpm: env.JIKAN_MAX_RPM,
    animeApiUrl: env.ANIMEAPI_URL,
    kitsuUrl: env.KITSU_URL,
    tvmazeUrl: env.TVMAZE_URL,
    malResolveBudgetMs: deriveMalResolveBudgetMs(env),
    metadataBudgetMs: deriveMetadataResolveBudgetMs(env),
  });

  const ctx = {
    cache,
    workers,
    addonVersion: env.ADDON_VERSION,
    policyVersion: String(overridesStore.getVersion()),
    getPolicyVersion: () => String(overridesStore.getVersion()),
    adminToken: env.ADMIN_TOKEN,
    overridesStore,
    credentialsStore,
    getCredentialStatus: () => credentialsStore.resolve(env).status,
    runtimeConfigStore,
    getRuntimeConfigStatus: () => runtimeConfigStore.resolve(env).status,
    getRuntimeConfigValues: () => runtimeConfigStore.resolve(env).values,
    resetAllCircuits: () => {
      const counts: Record<string, number> = {};
      for (const fleet of Object.keys(FLEET_PORTS) as Fleet[]) {
        counts[fleet] = fleetInstances.get(fleet)?.resetCircuits?.() ?? 0;
      }
      return counts;
    },
    remoteSettings,
    ...(manifestProxySecret
      ? {
          manifestProxy: {
            secret: manifestProxySecret,
            ttlMs: env.MANIFEST_PROXY_TOKEN_TTL_MS,
            store: manifestProxyStore,
            keyAccessEnabled: () =>
              runtimeConfigStore.resolve(env).values.manifestProxyKeyAccess !== false,
            ...(segmentProxy ? { segmentProxy } : {}),
          },
        }
      : {}),
    gramCinemaRefresh,
    adminSettings: baseAdminSettings,
    gitCommit: env.GIT_COMMIT,
    publicBaseUrl: env.PUBLIC_BASE_URL,
    dataDir: env.DATA_DIR,
    statsBase: statsStore.getBase(),
    maxStreams: env.MAX_STREAMS,
    globalDeadlineMs: env.GLOBAL_DEADLINE_MS,
    workerTimeoutMs: env.BACKEND_TIMEOUT_MS,
    metadataResolver,
    scheduler,
  };

  const app = createGatewayApp(ctx, startedAt);
  const server = http.createServer(app);

  server.listen(env.PORT, () => {
    logger.info('gateway.ready', { port: env.PORT, url: `http://localhost:${env.PORT}` });
  });

  let shuttingDown = false;
  const withTimeout = async (work: Promise<void>, timeoutMs: number): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        work,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('gateway.shutting_down', { signal });
    scheduler.stop();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        server.closeAllConnections();
        resolve();
      }, 5000);
      timer.unref();
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      server.closeIdleConnections();
    });
    clearInterval(statsTimer);
    await withTimeout(flushStats(), 5000);
    await withTimeout(stopFleets(), 5000);
    if (ctx.manifestProxy) {
      await withTimeout(closeManifestProxyAgent(ctx.manifestProxy), 2000);
    }
    uninstallConsoleGuard();
    await withTimeout(logger.close(), 2000);
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[fatal] Startup failed:', err);
  process.exit(1);
});
