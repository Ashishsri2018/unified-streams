const fs = require('fs');
const path = require('path');

const bundledRoot = path.join(__dirname, 'vendor', 'cb-providers');

function resolvePath(candidate, fallback) {
  if (typeof candidate === 'string' && candidate.length > 0 && fs.existsSync(candidate)) {
    return candidate;
  }
  return fallback;
}

function envInt(env, name, fallback, min) {
  const raw = env[name];
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  const floored = Math.floor(value);
  return floored >= min ? floored : fallback;
}

function envBool(env, name, fallback) {
  const raw = env[name];
  if (raw == null || raw === '') return fallback;
  const normalized = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parsePolicy(raw) {
  const empty = {
    version: 0,
    locked: [],
    disabled: [],
    overrides: {},
    adoptUpstreamDisabled: [],
  };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const stringList = (value) =>
      Array.isArray(value)
        ? value
            .filter((item) => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean)
        : [];
    const overrides = {};
    if (parsed.overrides && typeof parsed.overrides === 'object' && !Array.isArray(parsed.overrides)) {
      for (const [key, value] of Object.entries(parsed.overrides)) {
        if (typeof value === 'boolean') overrides[String(key).trim().toLowerCase()] = value;
      }
    }
    return {
      version: Number.isFinite(parsed.version) ? Math.max(0, Math.trunc(parsed.version)) : 0,
      locked: stringList(parsed.locked),
      disabled: stringList(parsed.disabled),
      overrides,
      adoptUpstreamDisabled: stringList(parsed.adoptUpstreamDisabled),
    };
  } catch {
    return empty;
  }
}

function parseScraperSettings(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function installScraperSettings(settings) {
  if (typeof globalThis !== 'undefined') {
    globalThis.SCRAPER_SETTINGS = settings;
  }
  return settings;
}

function createConfig(env = process.env) {
  const policy = parsePolicy(env.PROVIDER_POLICY_JSON);
  const scraperSettings = installScraperSettings(
    parseScraperSettings(env.PROVIDER_SETTINGS_JSON),
  );
  return {
    host: env.HOST || '0.0.0.0',
    port: Number(env.PORT || 7000),
    addonName: env.ADDON_NAME || 'CB Providers',
    providerManifest: resolvePath(
      env.PROVIDER_MANIFEST,
      path.join(bundledRoot, 'manifest.json'),
    ),
    providerDir: resolvePath(
      env.PROVIDER_DIR,
      path.join(bundledRoot, 'providers'),
    ),
    snapshotFile: env.SA7_SNAPSHOT_FILE || '',
    providerTimeoutMs: Number(env.PROVIDER_TIMEOUT_MS || 20000),
    deadlineMs: Number(env.ADDON_DEADLINE_MS || 25000),
    breakerFailureThreshold: envInt(env, 'BREAKER_FAILURE_THRESHOLD', 3, 1),
    breakerCooldownMs: envInt(env, 'BREAKER_COOLDOWN_MS', 300000, 0),
    streamCacheTtlMs: envInt(env, 'STREAM_CACHE_TTL_MS', 180000, 0),
    streamPartialCacheTtlMs: envInt(env, 'STREAM_PARTIAL_CACHE_TTL_MS', 30000, 0),
    streamCacheMaxEntries: envInt(env, 'STREAM_CACHE_MAX_ENTRIES', 500, 0),
    tmdbCacheMaxEntries: envInt(env, 'TMDB_CACHE_MAX_ENTRIES', 5000, 1),
    maxPerProviderStreams: envInt(env, 'MAX_PER_PROVIDER_STREAMS', 100, 1),
    maxTotalStreams: envInt(env, 'MAX_TOTAL_STREAMS', 1000, 1),
    providerConcurrency: envInt(env, 'PROVIDER_CONCURRENCY', 30, 1),
    enabledProviders: [],
    disabledProviders: policy.disabled,
    runtimeOverrides: policy.overrides,
    hardDisabledProviders: policy.locked,
    adoptUpstreamDisabled: policy.adoptUpstreamDisabled,
    selectionVersion: policy.version,
    cinemetaUrl: (env.CINEMETA_URL || 'https://v3-cinemeta.strem.io').replace(/\/$/, ''),
    tmdbUrl: (env.TMDB_URL || 'https://api.themoviedb.org/3').replace(/\/$/, ''),
    tmdbApiKey: env.TMDB_API_KEY || '',
    residentialProxyEnabled: envBool(env, 'RESIDENTIAL_PROXY_ENABLED', false),
    residentialProxyUrl: env.RESIDENTIAL_PROXY_URL || '',
    residentialProxyUsername: env.RESIDENTIAL_PROXY_USERNAME || '',
    residentialProxyPassword: env.RESIDENTIAL_PROXY_PASSWORD || '',
    residentialProxyHosts: env.RESIDENTIAL_PROXY_HOSTS || '',
    residentialProxyTimeoutMs: envInt(env, 'RESIDENTIAL_PROXY_TIMEOUT_MS', 10000, 1000),
    scraperSettings,
  };
}

const config = createConfig();

module.exports = config;
module.exports.createConfig = createConfig;
module.exports.apply = function apply(env) {
  const next = createConfig(env);
  for (const key of Object.keys(next)) {
    config[key] = next[key];
  }
  return config;
};
