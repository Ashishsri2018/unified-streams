import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  buildProviderPolicyPayload,
  loadProviderPolicy,
  resolvePolicyProfileName,
  type FleetName,
} from './providerPolicy.js';
import {
  parseProviderSettings,
  parseScraperSettings,
  parseVegaSettings,
} from './fleetSettings.js';
import { DEFAULT_SOURCE_REPOS } from './updater/sources.js';
import { RESIDENTIAL_PROXY_HOST_SUFFIXES } from './residentialProxyHosts.js';

type Fleet = FleetName;

export const DEFAULT_ANIMEAPI_URL = 'https://animeapi.my.id';
export const DEFAULT_KITSU_URL = 'https://kitsu.io/api/edge';
export const DEFAULT_TVMAZE_URL = 'https://api.tvmaze.com';

export const HttpsOriginSchema = z
  .string()
  .url()
  .refine((raw) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return false;
    }
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  }, 'must be an https origin without path, query, fragment, or non-standard port');

const OptionalHttpsOrigin = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed ? trimmed.replace(/\/+$/, '') : undefined;
  },
  HttpsOriginSchema.optional(),
);

export const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(7000),
  DATA_DIR: z.string().default('/data'),
  // Ephemeral root for regenerable provider snapshots (SA7 cb-providers,
  // Nuvio <sha>, Vega providers/). Unset falls back to DATA_DIR (local dev);
  // production profiles pin this to container /tmp so the persistent volume
  // only holds the small JSON stores that cannot be re-derived.
  SNAPSHOT_DIR: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  INSTANCE_PROFILE: z.string().regex(/^[A-Za-z0-9_-]+$/).default('generic'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_FORMAT: z.enum(['json', 'pretty']).default('json'),
  LOG_SINK: z.enum(['stdout', 'cloudflare']).default('stdout'),
  LOG_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),
  LOG_SLOW_MS: z.coerce.number().int().min(100).default(2000),
  LOG_BATCH_SIZE: z.coerce.number().int().min(1).default(200),
  LOG_FLUSH_MS: z.coerce.number().int().min(100).default(5000),
  LOG_QUEUE_MAX: z.coerce.number().int().min(100).default(10000),
  CACHE_TTL_MS: z.coerce.number().int().min(1000).default(180000),
  CACHE_PARTIAL_TTL_MS: z.coerce.number().int().min(1000).default(30000),
  BACKEND_TIMEOUT_MS: z.coerce.number().int().min(500).default(12000),
  HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(20000),
  GLOBAL_DEADLINE_MS: z.coerce.number().int().min(1000).default(13000),
  MAX_STREAMS_PER_PROVIDER: z.coerce.number().int().min(1).default(100),
  MAX_STREAMS: z.coerce.number().int().min(1).default(1000),
  SEARCH_CONCURRENCY: z.coerce.number().int().min(1).default(30),
  SEARCH_TIMEOUT_MS: z.coerce.number().int().min(1000).default(10000),
  SCRAPER_CONCURRENCY: z.coerce.number().int().min(1).default(30),
  SA7_CONCURRENCY: z.coerce.number().int().min(1).default(30),
  CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(3),
  CIRCUIT_COOLDOWN_MS: z.coerce.number().int().min(1000).default(300000),
  UPDATE_ON_START: z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (typeof val === 'boolean') return val;
    const normalized = String(val).trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }, z.boolean()).default(true),
  UPDATE_INTERVAL_MIN_HOURS: z.coerce.number().int().min(1).default(20),
  UPDATE_INTERVAL_MAX_HOURS: z.coerce.number().int().min(1).default(24),
  CINEMETA_URL: z.string().url().default('https://v3-cinemeta.strem.io'),
  TMDB_URL: z.string().url().default('https://api.themoviedb.org/3'),
  ANIMEAPI_URL: z.string().url().default(DEFAULT_ANIMEAPI_URL),
  KITSU_URL: z.string().url().default(DEFAULT_KITSU_URL),
  TVMAZE_URL: z.string().url().default(DEFAULT_TVMAZE_URL),
  JIKAN_URL: z.string().url().default('https://api.jikan.moe/v4'),
  JIKAN_MAX_RPS: z.coerce.number().int().min(1).default(3),
  JIKAN_MAX_RPM: z.coerce.number().int().min(1).default(60),
  SA7_INTERNAL_URL: z.string().default('http://127.0.0.1:7001'),
  NUVIO_INTERNAL_URL: z.string().default('http://127.0.0.1:7002'),
  VEGA_INTERNAL_URL: z.string().default('http://127.0.0.1:7003'),
  APP_SECRET: z.string().optional(),
  TMDB_API_KEY: z.string().optional(),
  PROVIDER_SETTINGS_JSON: z.string().optional(),
  SCRAPER_SETTINGS_JSON: z.string().optional(),
  FEBBOX_UI_COOKIE: z.string().optional(),
  GRAMCINEMA_TOKEN: z.string().optional(),
  KARTOONS_TOKEN: z.string().optional(),
  GITHUB_TOKEN: z.string().optional(),
  NUVIO_SOURCE: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'must be owner/repo')
    .optional(),
  // Empty string means "resolve the repo's default branch automatically".
  NUVIO_BRANCH: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().min(1).optional(),
  ),
  SA7_SOURCE: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'must be owner/repo')
    .optional(),
  SA7_BRANCH: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().min(1).optional(),
  ),
  VEGA_SOURCE: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'must be owner/repo')
    .optional(),
  VEGA_BRANCH: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().min(1).optional(),
  ),
  CLOUDFLARE_WORKER_URL: OptionalHttpsOrigin,
  CLOUDFLARE_TOKEN: z.string().optional(),
  MANIFEST_PROXY_SECRET: z.string().optional(),
  MANIFEST_PROXY_TOKEN_TTL_MS: z.coerce.number().int().min(60000).default(21600000),
  MANIFEST_PROXY_KEY_ACCESS: z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (typeof val === 'boolean') return val;
    const normalized = String(val).trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }, z.boolean().optional()),
  SEGMENT_PROXY_BASE_URL: OptionalHttpsOrigin,
  SEGMENT_PROXY_TOKEN_TTL_MS: z.coerce.number().int().min(60000).default(3600000),
  RESIDENTIAL_PROXY_ENABLED: z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (typeof val === 'boolean') return val;
    const normalized = String(val).trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }, z.boolean().optional()),
  RESIDENTIAL_PROXY_URL: z.string().optional(),
  RESIDENTIAL_PROXY_USERNAME: z.string().optional(),
  RESIDENTIAL_PROXY_PASSWORD: z.string().optional(),
  RESIDENTIAL_PROXY_HOSTS: z.string().optional(),
  RESIDENTIAL_PROXY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(10000),
  // Injected by Railway per deployment (constant across sleep/wake of that
  // deployment, new on every redeploy); scopes persisted stats history.
  RAILWAY_DEPLOYMENT_ID: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  ADDON_VERSION: z.string().default('1.0.0'),
  GIT_COMMIT: z.string().default('development'),
  // Updater tuning forwarded to fleet workers (omitted = worker defaults).
  NUVIO_SHA: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().regex(/^[0-9a-fA-F]{7,64}$/, 'must be a git commit sha').optional(),
  ),
  VEGA_SHA: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().regex(/^[0-9a-fA-F]{7,40}$/, 'must be a git commit sha').optional(),
  ),
  PROVIDER_ARCHIVE_ENABLED: z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (typeof val === 'boolean') return val;
      const normalized = String(val).trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
      return val;
    },
    z.boolean().optional(),
  ),
  PROVIDER_ARCHIVE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).optional(),
  PROVIDER_DOWNLOAD_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).optional(),
  UPDATE_CONCURRENCY: z.coerce.number().int().min(1).max(32).optional(),
  INCLUDE_MAGNETS: z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (typeof val === 'boolean') return val;
      const normalized = String(val).trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
      return val;
    },
    z.boolean().optional(),
  ),
  VEGA_PROXY_ENABLED: z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (typeof val === 'boolean') return val;
      const normalized = String(val).trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
      return val;
    },
    z.boolean().optional(),
  ),
  VEGA_PROXY_SECRET: z.string().optional(),
  // When set, pins public base URL (manifest/proxy links) instead of trusting
  // request Host/X-Forwarded-Host headers.
  PUBLIC_BASE_URL: z.preprocess(
    (val) => {
      if (typeof val !== 'string') return val;
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().url().optional(),
  ),
});

type ParsedEnv = z.infer<typeof EnvSchema>;
export type AppEnv = ParsedEnv & {
  ADMIN_TOKEN?: string;
  INTERNAL_TOKEN?: string;
};
export type AppSecretRole = 'admin' | 'internal' | 'manifest';

/** Derive a role-scoped token so one APP_SECRET can replace three secrets. */
export function deriveAppToken(appSecret: string, role: AppSecretRole): string {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(appSecret.trim(), 'utf8'),
      Buffer.from('unified-streams', 'utf8'),
      Buffer.from(role, 'utf8'),
      32,
    ),
  ).toString('hex');
}

/**
 * Root for regenerable provider snapshots. Production pins SNAPSHOT_DIR to
 * ephemeral container disk (/tmp) so the billed persistent volume (DATA_DIR)
 * only holds the small JSON stores; unset keeps the historical DATA_DIR
 * layout for local development.
 */
export function resolveSnapshotDir(env: Pick<AppEnv, 'DATA_DIR' | 'SNAPSHOT_DIR'>): string {
  const raw = env.SNAPSHOT_DIR?.trim();
  return raw ? path.resolve(raw) : path.resolve(env.DATA_DIR);
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function applyDerivedSecrets(env: AppEnv): AppEnv {
  const appSecret = nonEmpty(env.APP_SECRET);
  env.ADMIN_TOKEN = appSecret ? deriveAppToken(appSecret, 'admin') : undefined;
  env.INTERNAL_TOKEN = appSecret ? deriveAppToken(appSecret, 'internal') : undefined;

  if (appSecret) {
    // Segment tokens leave the gateway, so require an explicit
    // MANIFEST_PROXY_SECRET whenever segment rewriting is enabled.
    if (!env.SEGMENT_PROXY_BASE_URL || nonEmpty(env.MANIFEST_PROXY_SECRET)) {
      env.MANIFEST_PROXY_SECRET =
        nonEmpty(env.MANIFEST_PROXY_SECRET) ?? deriveAppToken(appSecret, 'manifest');
    }
  }

  return env;
}

export function parseDefaultsEnv(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, 'utf-8');
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx !== -1) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      result[key] = val;
    }
  }
  return result;
}

function loadProfileEnv(profile: string): Record<string, string> {
  if (!/^[A-Za-z0-9_-]+$/.test(profile)) return {};
  const profilePath = path.resolve(process.cwd(), 'config', 'instances', `${profile}.env`);
  return parseDefaultsEnv(profilePath);
}

export function loadAppEnv(customEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const defaultsPath = path.resolve(process.cwd(), 'config', 'defaults.env');
  const defaults = parseDefaultsEnv(defaultsPath);
  const requestedProfile =
    (customEnv.INSTANCE_PROFILE && customEnv.INSTANCE_PROFILE.trim()) ||
    defaults.INSTANCE_PROFILE ||
    'generic';
  const profileDefaults = loadProfileEnv(requestedProfile);
  const merged: Record<string, unknown> = { ...defaults, ...profileDefaults };

  for (const [key, value] of Object.entries(customEnv)) {
    if (value !== undefined && value !== '') {
      merged[key] = value;
    }
  }

  return applyDerivedSecrets(EnvSchema.parse(merged));
}

export const WORKER_DEADLINE_MARGIN_MS = 1000;

export const RESOLVE_MIN_MS = 250;
export const METADATA_RESOLVE_MAX_MS = 5000;
export const MAL_RESOLVE_MIN_MS = 500;
export const MAL_RESOLVE_MAX_MS = 2000;

function deriveResolveBudgetMs(env: AppEnv, minMs: number, maxMs: number): number {
  const headroom = env.GLOBAL_DEADLINE_MS - env.BACKEND_TIMEOUT_MS;
  return Math.max(minMs, Math.min(maxMs, headroom));
}

export function deriveMetadataResolveBudgetMs(env: AppEnv): number {
  return deriveResolveBudgetMs(env, RESOLVE_MIN_MS, METADATA_RESOLVE_MAX_MS);
}

export function deriveMalResolveBudgetMs(env: AppEnv): number {
  return deriveResolveBudgetMs(env, MAL_RESOLVE_MIN_MS, MAL_RESOLVE_MAX_MS);
}

export function normalizeGramCinemaToken(raw: string | undefined): string {
  let token = (raw ?? '').trim();
  if (token.startsWith('gc_session=')) {
    token = token.slice('gc_session='.length).trim();
  }
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim();
  }
  return token;
}

/**
 * The gateway needs the same GramCinema token as the Nuvio worker to refresh
 * expiring LinkerX CDN links. Credential keys inside settings JSON are ignored.
 */
export function resolveGramCinemaToken(env: Pick<AppEnv, 'GRAMCINEMA_TOKEN'>): string {
  return normalizeGramCinemaToken(env.GRAMCINEMA_TOKEN);
}

export function normalizeFebBoxUiCookie(raw: string | undefined): string {
  const cookie = (raw ?? '').trim();
  if (!cookie || cookie.startsWith('ui=')) return cookie;
  return `ui=${cookie}`;
}

function stripLegacyScraperCredentials(
  settings: Record<string, Record<string, unknown>>,
): void {
  const fjoral = settings.fjoral;
  if (fjoral && typeof fjoral === 'object' && !Array.isArray(fjoral)) {
    delete (fjoral as Record<string, unknown>).cinemaTvToken;
  }
  const pynvix = settings.pynvix;
  if (pynvix && typeof pynvix === 'object' && !Array.isArray(pynvix)) {
    delete (pynvix as Record<string, unknown>).uiToken;
    delete (pynvix as Record<string, unknown>).uiTokens;
  }
}

export function deriveFleetEnv(
  env: AppEnv,
  fleet: Fleet,
  port: number,
  runtimeOverrides: Record<string, boolean> = {},
  selectionVersion = 0,
): Record<string, string> {
  // The gateway aborts a worker fetch at BACKEND_TIMEOUT_MS. Workers must finish
  // (and return partial results) before that hard cutoff, so keep a safety margin.
  const workerDeadlineMs = Math.max(2000, env.BACKEND_TIMEOUT_MS - WORKER_DEADLINE_MARGIN_MS);
  const providerSettings = parseProviderSettings(env.PROVIDER_SETTINGS_JSON);
  let fleetSettings = '{}';
  if (Object.prototype.hasOwnProperty.call(providerSettings, fleet)) {
    fleetSettings = JSON.stringify(providerSettings[fleet]);
  } else if (
    fleet === 'vega' &&
    (providerSettings.kv || providerSettings.skipTimings !== undefined)
  ) {
    fleetSettings = JSON.stringify(providerSettings);
  }

  const fleetDataDir = path.join(env.DATA_DIR, fleet);
  const snapshotDir = resolveSnapshotDir(env);
  const policyConfig = loadProviderPolicy();
  const profileName = resolvePolicyProfileName(policyConfig, env.INSTANCE_PROFILE);
  const policyPayload = buildProviderPolicyPayload(
    policyConfig,
    profileName,
    fleet,
    runtimeOverrides,
    selectionVersion,
  );

  const outEnv: Record<string, string> = {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    FLEET: fleet,
    DATA_DIR: fleetDataDir,
    LOG_LEVEL: env.LOG_LEVEL,
    LOG_FORMAT: env.LOG_FORMAT,
    STREAM_CACHE_TTL_MS: '0', // Workers must not cache stream responses
    PROVIDER_TIMEOUT_MS: String(env.BACKEND_TIMEOUT_MS),
    GLOBAL_DEADLINE_MS: String(workerDeadlineMs),
    MAX_STREAMS_PER_PROVIDER: String(env.MAX_STREAMS_PER_PROVIDER),
    MAX_STREAMS: String(env.MAX_STREAMS),
    CIRCUIT_FAILURE_THRESHOLD: String(env.CIRCUIT_FAILURE_THRESHOLD),
    CIRCUIT_COOLDOWN_MS: String(env.CIRCUIT_COOLDOWN_MS),
    BREAKER_FAILURE_THRESHOLD: String(env.CIRCUIT_FAILURE_THRESHOLD),
    BREAKER_COOLDOWN_MS: String(env.CIRCUIT_COOLDOWN_MS),
    INTERNAL_TOKEN: env.INTERNAL_TOKEN || '',
    PROVIDER_SETTINGS_JSON: fleetSettings,
    PROVIDER_POLICY_JSON: JSON.stringify(policyPayload),
  };

  if (env.TMDB_API_KEY) {
    outEnv.TMDB_API_KEY = env.TMDB_API_KEY;
  }
  if (env.CINEMETA_URL) {
    outEnv.CINEMETA_URL = env.CINEMETA_URL;
  }
  if (env.TMDB_URL) {
    outEnv.TMDB_URL = env.TMDB_URL;
  }
  if (env.GITHUB_TOKEN) {
    // Optional: raises GitHub API rate limits for the gateway and Vega updaters.
    outEnv.GITHUB_TOKEN = env.GITHUB_TOKEN;
  }

  outEnv.RESIDENTIAL_PROXY_ENABLED = env.RESIDENTIAL_PROXY_ENABLED ? 'true' : 'false';
  if (env.RESIDENTIAL_PROXY_URL) outEnv.RESIDENTIAL_PROXY_URL = env.RESIDENTIAL_PROXY_URL;
  if (env.RESIDENTIAL_PROXY_USERNAME) outEnv.RESIDENTIAL_PROXY_USERNAME = env.RESIDENTIAL_PROXY_USERNAME;
  if (env.RESIDENTIAL_PROXY_PASSWORD) outEnv.RESIDENTIAL_PROXY_PASSWORD = env.RESIDENTIAL_PROXY_PASSWORD;
  outEnv.RESIDENTIAL_PROXY_HOSTS =
    env.RESIDENTIAL_PROXY_HOSTS || RESIDENTIAL_PROXY_HOST_SUFFIXES.join(',');
  outEnv.RESIDENTIAL_PROXY_TIMEOUT_MS = String(env.RESIDENTIAL_PROXY_TIMEOUT_MS ?? 10_000);

  if (fleet === 'sa7') {
    outEnv.ADDON_DEADLINE_MS = String(workerDeadlineMs);
    outEnv.MAX_PER_PROVIDER_STREAMS = String(env.MAX_STREAMS_PER_PROVIDER);
    outEnv.MAX_TOTAL_STREAMS = String(env.MAX_STREAMS);
    // Forwarded for parity with Nuvio/Vega (same admin-editable knob). SA7
    // providers run under a whole-call cap (PROVIDER_TIMEOUT_MS =
    // BACKEND_TIMEOUT_MS in streams.js), so this is not yet consumed as a
    // per-request timeout inside SA7 — it documents the shared setting and
    // keeps worker env inspection consistent across fleets.
    outEnv.HTTP_TIMEOUT_MS = String(env.HTTP_TIMEOUT_MS);
    outEnv.BREAKER_FAILURE_THRESHOLD = String(env.CIRCUIT_FAILURE_THRESHOLD);
    outEnv.BREAKER_COOLDOWN_MS = String(env.CIRCUIT_COOLDOWN_MS);
    outEnv.PROVIDER_CONCURRENCY = String(env.SA7_CONCURRENCY);

    const sa7Root = path.join(snapshotDir, 'sa7', 'cb-providers');
    const sa7Manifest = path.join(sa7Root, 'manifest.json');
    if (fs.existsSync(sa7Manifest)) {
      outEnv.PROVIDER_MANIFEST = sa7Manifest;
      outEnv.PROVIDER_DIR = path.join(sa7Root, 'providers');
      outEnv.SA7_SNAPSHOT_FILE = path.join(sa7Root, 'UPSTREAM_COMMIT');
    }
  } else if (fleet === 'nuvio') {
    const distBundled = path.resolve(process.cwd(), 'dist/fleets/nuvio/snapshot');
    const srcBundled = path.resolve(process.cwd(), 'src/fleets/nuvio/snapshot');
    outEnv.NUVIO_BUNDLED_DIR = fs.existsSync(distBundled) ? distBundled : srcBundled;
    outEnv.NUVIO_CACHE_DIR = path.join(snapshotDir, 'nuvio');
    // Omitted NUVIO_BRANCH lets the worker resolve the repo's default branch.
    if (env.NUVIO_SOURCE) outEnv.NUVIO_SOURCE = env.NUVIO_SOURCE;
    if (env.NUVIO_BRANCH) outEnv.NUVIO_BRANCH = env.NUVIO_BRANCH;
    outEnv.SCRAPER_CONCURRENCY = String(env.SCRAPER_CONCURRENCY);
    outEnv.SCRAPER_TIMEOUT_MS = String(workerDeadlineMs);
    outEnv.HTTP_TIMEOUT_MS = String(env.HTTP_TIMEOUT_MS);
    if (env.NUVIO_SHA) outEnv.NUVIO_SHA = env.NUVIO_SHA;
    outEnv.UPDATE_ON_START = String(env.UPDATE_ON_START);
    outEnv.NUVIO_UPDATE_INTERVAL_HOURS = String(env.UPDATE_INTERVAL_MIN_HOURS);
    if (env.PROVIDER_ARCHIVE_ENABLED !== undefined) {
      outEnv.NUVIO_ARCHIVE_ENABLED = String(env.PROVIDER_ARCHIVE_ENABLED);
    }
    if (env.PROVIDER_ARCHIVE_TIMEOUT_MS !== undefined) {
      outEnv.NUVIO_ARCHIVE_TIMEOUT_MS = String(env.PROVIDER_ARCHIVE_TIMEOUT_MS);
    }
    if (env.PROVIDER_DOWNLOAD_TIMEOUT_MS !== undefined) {
      outEnv.NUVIO_DOWNLOAD_TIMEOUT_MS = String(env.PROVIDER_DOWNLOAD_TIMEOUT_MS);
    }
    if (env.UPDATE_CONCURRENCY !== undefined) {
      outEnv.NUVIO_CONCURRENCY = String(env.UPDATE_CONCURRENCY);
    }

    let scraperSettings = parseScraperSettings(env.SCRAPER_SETTINGS_JSON);
    const nuvioSettings = providerSettings.nuvio;
    if (nuvioSettings && typeof nuvioSettings === 'object' && !Array.isArray(nuvioSettings)) {
      scraperSettings = {
        ...(nuvioSettings as Record<string, Record<string, unknown>>),
        ...scraperSettings,
      };
    }
    stripLegacyScraperCredentials(scraperSettings);
    const febboxUiCookie = normalizeFebBoxUiCookie(env.FEBBOX_UI_COOKIE);
    if (febboxUiCookie) {
      const existingPynvix = scraperSettings.pynvix;
      scraperSettings.pynvix = {
        ...(existingPynvix && typeof existingPynvix === 'object' && !Array.isArray(existingPynvix)
          ? existingPynvix
          : {}),
        uiToken: febboxUiCookie,
      };
    }
    const gramCinemaToken = resolveGramCinemaToken(env);
    if (gramCinemaToken) {
      const existingFjoral = scraperSettings.fjoral;
      scraperSettings.fjoral = {
        enable720p: true,
        enable1080p: true,
        enable2160p: true,
        ...(existingFjoral && typeof existingFjoral === 'object' && !Array.isArray(existingFjoral)
          ? existingFjoral
          : {}),
        cinemaTvToken: gramCinemaToken,
      };
    }
    if (Object.keys(scraperSettings).length > 0) {
      outEnv.SCRAPER_SETTINGS_JSON = JSON.stringify(scraperSettings);
    }
  } else if (fleet === 'vega') {
    // Provider snapshots (the bulk of Vega's disk) go to the ephemeral
    // snapshot root; kv.json/cookies.json/provider-settings.json stay in
    // fleetDataDir (DATA_DIR) via the worker DATA_DIR above.
    const vegaOwner = (env.VEGA_SOURCE ?? DEFAULT_SOURCE_REPOS.vega).split('/')[0];
    outEnv.PROVIDER_ROOT_DIR = path.join(snapshotDir, 'vega', 'providers', vegaOwner);
    outEnv.SEARCH_CONCURRENCY = String(env.SEARCH_CONCURRENCY);
    outEnv.SEARCH_TIMEOUT_MS = String(Math.min(env.SEARCH_TIMEOUT_MS, workerDeadlineMs));
    outEnv.META_TIMEOUT_MS = String(Math.min(15000, workerDeadlineMs));
    // Stream-call cap follows the shared HTTP timeout (bounded by the worker
    // deadline) so one admin setting moves Vega request and stream bounds together.
    outEnv.STREAM_TIMEOUT_MS = String(Math.min(env.HTTP_TIMEOUT_MS, workerDeadlineMs));
    // Omitted PROVIDER_BRANCH lets the worker resolve the repo's default branch.
    if (env.VEGA_SOURCE) outEnv.PROVIDER_SOURCE = env.VEGA_SOURCE;
    if (env.VEGA_BRANCH) outEnv.PROVIDER_BRANCH = env.VEGA_BRANCH;
    if (env.VEGA_SHA) outEnv.PROVIDER_SHA = env.VEGA_SHA;
    outEnv.UPDATE_ON_START = String(env.UPDATE_ON_START);
    outEnv.UPDATE_INTERVAL_MIN_HOURS = String(env.UPDATE_INTERVAL_MIN_HOURS);
    outEnv.UPDATE_INTERVAL_MAX_HOURS = String(env.UPDATE_INTERVAL_MAX_HOURS);
    if (env.UPDATE_CONCURRENCY !== undefined) outEnv.UPDATE_CONCURRENCY = String(env.UPDATE_CONCURRENCY);
    if (env.INCLUDE_MAGNETS !== undefined) outEnv.INCLUDE_MAGNETS = String(env.INCLUDE_MAGNETS);
    if (env.VEGA_PROXY_ENABLED !== undefined) outEnv.PROXY_ENABLED = String(env.VEGA_PROXY_ENABLED);
    if (env.VEGA_PROXY_SECRET) outEnv.PROXY_SECRET = env.VEGA_PROXY_SECRET;
    if (env.PROVIDER_ARCHIVE_ENABLED !== undefined) {
      outEnv.PROVIDER_ARCHIVE_ENABLED = String(env.PROVIDER_ARCHIVE_ENABLED);
    }
    if (env.PROVIDER_ARCHIVE_TIMEOUT_MS !== undefined) {
      outEnv.PROVIDER_ARCHIVE_TIMEOUT_MS = String(env.PROVIDER_ARCHIVE_TIMEOUT_MS);
    }
    if (env.PROVIDER_DOWNLOAD_TIMEOUT_MS !== undefined) {
      outEnv.PROVIDER_DOWNLOAD_TIMEOUT_MS = String(env.PROVIDER_DOWNLOAD_TIMEOUT_MS);
    }
    // Slow residential-proxy hops need more than the Vega default (15s);
    // forward the gateway value like the Nuvio worker so operators can tune it.
    outEnv.HTTP_TIMEOUT_MS = String(env.HTTP_TIMEOUT_MS);
    outEnv.SETTLE_MS = '0';
    outEnv.EMPTY_FENCE_MS = '0';

    const vegaSettings = parseVegaSettings(fleetSettings);
    if (!vegaSettings.kv) {
      vegaSettings.kv = {};
    }
    const deleteKeys = new Set(vegaSettings.deleteKeys ?? []);
    delete vegaSettings.deleteKeys;
    delete vegaSettings.kv.febboxCookie;
    const legacyKartoonsSession = vegaSettings.kv.kartoons_device_session;
    if (
      legacyKartoonsSession &&
      typeof legacyKartoonsSession === 'object' &&
      !Array.isArray(legacyKartoonsSession)
    ) {
      delete (legacyKartoonsSession as Record<string, unknown>).token;
    }
    const febboxUiCookie = normalizeFebBoxUiCookie(env.FEBBOX_UI_COOKIE);
    if (febboxUiCookie) {
      vegaSettings.kv.febboxCookie = febboxUiCookie;
    } else {
      // The gateway is authoritative for this credential, so drop any copy
      // persisted in the worker's kv.json when the configured value is cleared.
      deleteKeys.add('febboxCookie');
    }
    if (env.KARTOONS_TOKEN) {
      let rawToken = env.KARTOONS_TOKEN.trim();
      if (rawToken.startsWith('token=')) {
        rawToken = rawToken.slice('token='.length).trim();
      }
      if (rawToken.toLowerCase().startsWith('bearer ')) {
        rawToken = rawToken.slice(7).trim();
      }
      if (rawToken) {
        const existing = vegaSettings.kv.kartoons_device_session;
        let session: Record<string, unknown> = {};
        if (typeof existing === 'string') {
          try {
            const parsed = JSON.parse(existing);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              session = parsed as Record<string, unknown>;
            }
          } catch {
            session = {};
          }
        } else if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
          session = { ...(existing as Record<string, unknown>) };
        }
        vegaSettings.kv.kartoons_device_session = { ...session, token: rawToken };
      }
    }
    if (deleteKeys.size > 0) {
      vegaSettings.deleteKeys = Array.from(deleteKeys);
    }
    if (
      Object.keys(vegaSettings.kv).length > 0 ||
      vegaSettings.skipTimings !== undefined ||
      deleteKeys.size > 0
    ) {
      outEnv.PROVIDER_SETTINGS_JSON = JSON.stringify(vegaSettings);
    }
  }

  return outEnv;
}
