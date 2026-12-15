import path from "node:path";
import { z } from "zod";
import { parseProviderPolicyPayload } from "../../core/providerPolicy.js";
import { DEFAULT_SOURCE_REPOS } from "../../core/updater/sources.js";
import { parseSettingsJson } from "./providers/settings.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AppConfig {
  port: number;
  dataDir: string;
  /** Ephemeral provider-snapshot root; null keeps snapshots under dataDir. */
  providerRootDir: string | null;
  providerSource: string;
  providerBranch: string;
  providerSha: string | null;
  githubToken: string | null;
  updateOnStart: boolean;
  updateIntervalMinHours: number;
  updateIntervalMaxHours: number;
  updateConcurrency: number;
  enabledProviders: string[];
  disabledProviders: string[];
  runtimeOverrides: Record<string, boolean>;
  hardDisabledProviders: string[];
  adoptUpstreamDisabled: string[];
  selectionVersion: number;
  httpTimeoutMs: number;
  archiveEnabled: boolean;
  archiveTimeoutMs: number;
  downloadTimeoutMs: number;
  searchConcurrency: number;
  searchTimeoutMs: number;
  metaTimeoutMs: number;
  streamTimeoutMs: number;
  maxStreamsPerProvider: number;
  maxStreams: number;
  globalDeadlineMs: number;
  settleMs: number;
  emptyFenceMs: number;
  includeMagnets: boolean;
  proxyEnabled: boolean;
  proxySecret: string | null;
  residentialProxyEnabled: boolean;
  residentialProxyUrl: string | null;
  residentialProxyUsername: string | null;
  residentialProxyPassword: string | null;
  residentialProxyHosts: string | null;
  residentialProxyTimeoutMs: number;
  settingsFile: string;
  providerSettingsJson: string | null;
  logLevel: LogLevel;
  cinemetaUrl: string;
  tmdbApiKey: string | null;
  tmdbUrl: string;
  kvFlushMs: number;
  providerCacheTtlMs: number;
  streamCacheTtlMs: number;
  streamPartialCacheTtlMs: number;
  breakerFailureThreshold: number;
  breakerCooldownMs: number;
}

const envBool = (def: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === "") return def;
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (["true", "1", "yes", "on"].includes(normalized)) return true;
      if (["false", "0", "no", "off"].includes(normalized)) return false;
    }
    return value;
  }, z.boolean());

const envInt = (def: number, min: number, max: number) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === "") return def;
      if (typeof value === "number") return value;
      if (typeof value === "string" && value.trim() !== "") return Number(value);
      return value;
    },
    z.number().int().min(min).max(max),
  );

const envNumber = (def: number, min: number, max: number) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === "") return def;
      if (typeof value === "number") return value;
      if (typeof value === "string" && value.trim() !== "") return Number(value);
      return value;
    },
    z.number().min(min).max(max),
  );

const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === undefined || value === "" ? null : value));

const schema = z.object({
  PORT: envInt(7000, 1, 65535),
  DATA_DIR: z.string().trim().min(1).default("/data"),
  PROVIDER_SOURCE: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be owner/repo")
    .default(DEFAULT_SOURCE_REPOS.vega),
  PROVIDER_BRANCH: z.string().trim().default(""),
  PROVIDER_SHA: z
    .string()
    .trim()
    .regex(/^$|^[0-9a-fA-F]{7,40}$/, "must be a git commit sha")
    .default(""),
  GITHUB_TOKEN: optionalString,
  UPDATE_ON_START: envBool(true),
  UPDATE_INTERVAL_MIN_HOURS: envNumber(20, 0.05, 24),
  UPDATE_INTERVAL_MAX_HOURS: envNumber(24, 0.05, 24),
  UPDATE_CONCURRENCY: envInt(8, 1, 32),
  PROVIDER_POLICY_JSON: optionalString,
  HTTP_TIMEOUT_MS: envInt(15000, 1000, 120000),
  PROVIDER_ARCHIVE_ENABLED: envBool(true),
  PROVIDER_ARCHIVE_TIMEOUT_MS: envInt(60000, 1000, 300000),
  PROVIDER_DOWNLOAD_TIMEOUT_MS: envInt(45000, 1000, 300000),
  SEARCH_CONCURRENCY: envInt(30, 1, 1000),
  SEARCH_TIMEOUT_MS: envInt(10000, 1000, 300000),
  META_TIMEOUT_MS: envInt(15000, 1000, 120000),
  STREAM_TIMEOUT_MS: envInt(20000, 1000, 120000),
  GLOBAL_DEADLINE_MS: envInt(45000, 2000, 300000),
  SETTLE_MS: envInt(8000, 0, 120000),
  EMPTY_FENCE_MS: envInt(0, 0, 300000),
  INCLUDE_MAGNETS: envBool(false),
  PROXY_ENABLED: envBool(false),
  PROXY_SECRET: optionalString,
  SETTINGS_FILE: optionalString,
  PROVIDER_ROOT_DIR: optionalString,
  PROVIDER_SETTINGS_JSON: optionalString,
  RESIDENTIAL_PROXY_ENABLED: envBool(false),
  RESIDENTIAL_PROXY_URL: optionalString,
  RESIDENTIAL_PROXY_USERNAME: optionalString,
  RESIDENTIAL_PROXY_PASSWORD: optionalString,
  RESIDENTIAL_PROXY_HOSTS: optionalString,
  RESIDENTIAL_PROXY_TIMEOUT_MS: envInt(10000, 1000, 120000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  CINEMETA_URL: z.string().url().default("https://v3-cinemeta.strem.io"),
  TMDB_API_KEY: optionalString,
  TMDB_URL: z.string().url().default("https://api.themoviedb.org/3"),
  KV_FLUSH_MS: envInt(500, 0, 60000),
  PROVIDER_CACHE_TTL_MS: envInt(21600000, 1000, 604800000),
  STREAM_CACHE_TTL_MS: envInt(60000, 0, 3600000),
  STREAM_PARTIAL_CACHE_TTL_MS: envInt(30000, 0, 3600000),
  MAX_STREAMS_PER_PROVIDER: envInt(100, 1, 100000),
  MAX_STREAMS: envInt(1000, 1, 1000000),
  BREAKER_FAILURE_THRESHOLD: envInt(3, 1, 1000),
  BREAKER_COOLDOWN_MS: envInt(300000, 0, 3600000),
});

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(`Invalid configuration: ${details}`);
  }

  const value = parsed.data;
  const policy = parseProviderPolicyPayload(value.PROVIDER_POLICY_JSON ?? undefined);
  if (value.UPDATE_INTERVAL_MIN_HOURS > value.UPDATE_INTERVAL_MAX_HOURS) {
    throw new ConfigError("UPDATE_INTERVAL_MIN_HOURS must be <= UPDATE_INTERVAL_MAX_HOURS");
  }
  if (value.PROXY_ENABLED && !value.PROXY_SECRET) {
    throw new ConfigError("PROXY_SECRET is required when PROXY_ENABLED=true");
  }
  if (value.SETTLE_MS > value.GLOBAL_DEADLINE_MS) {
    throw new ConfigError("SETTLE_MS must be <= GLOBAL_DEADLINE_MS");
  }
  if (value.EMPTY_FENCE_MS > value.GLOBAL_DEADLINE_MS) {
    throw new ConfigError("EMPTY_FENCE_MS must be <= GLOBAL_DEADLINE_MS");
  }
  if (value.PROVIDER_SETTINGS_JSON) {
    try {
      parseSettingsJson(value.PROVIDER_SETTINGS_JSON, "PROVIDER_SETTINGS_JSON");
    } catch (error) {
      throw new ConfigError(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    port: value.PORT,
    dataDir: path.resolve(value.DATA_DIR),
    providerSource: value.PROVIDER_SOURCE,
    providerBranch: value.PROVIDER_BRANCH,
    providerSha: value.PROVIDER_SHA ? value.PROVIDER_SHA.toLowerCase() : null,
    githubToken: value.GITHUB_TOKEN,
    updateOnStart: value.UPDATE_ON_START,
    updateIntervalMinHours: value.UPDATE_INTERVAL_MIN_HOURS,
    updateIntervalMaxHours: value.UPDATE_INTERVAL_MAX_HOURS,
    updateConcurrency: value.UPDATE_CONCURRENCY,
    enabledProviders: [],
    disabledProviders: policy.disabled.map((provider) => provider.toLowerCase()),
    runtimeOverrides: policy.overrides,
    hardDisabledProviders: policy.locked,
    adoptUpstreamDisabled: policy.adoptUpstreamDisabled,
    selectionVersion: policy.version,
    httpTimeoutMs: value.HTTP_TIMEOUT_MS,
    archiveEnabled: value.PROVIDER_ARCHIVE_ENABLED,
    archiveTimeoutMs: value.PROVIDER_ARCHIVE_TIMEOUT_MS,
    downloadTimeoutMs: value.PROVIDER_DOWNLOAD_TIMEOUT_MS,
    searchConcurrency: value.SEARCH_CONCURRENCY,
    searchTimeoutMs: value.SEARCH_TIMEOUT_MS,
    metaTimeoutMs: value.META_TIMEOUT_MS,
    streamTimeoutMs: value.STREAM_TIMEOUT_MS,
    maxStreamsPerProvider: value.MAX_STREAMS_PER_PROVIDER,
    maxStreams: value.MAX_STREAMS,
    globalDeadlineMs: value.GLOBAL_DEADLINE_MS,
    settleMs: value.SETTLE_MS,
    emptyFenceMs: value.EMPTY_FENCE_MS,
    includeMagnets: value.INCLUDE_MAGNETS,
    proxyEnabled: value.PROXY_ENABLED,
    proxySecret: value.PROXY_SECRET,
    residentialProxyEnabled: value.RESIDENTIAL_PROXY_ENABLED,
    residentialProxyUrl: value.RESIDENTIAL_PROXY_URL,
    residentialProxyUsername: value.RESIDENTIAL_PROXY_USERNAME,
    residentialProxyPassword: value.RESIDENTIAL_PROXY_PASSWORD,
    residentialProxyHosts: value.RESIDENTIAL_PROXY_HOSTS,
    residentialProxyTimeoutMs: value.RESIDENTIAL_PROXY_TIMEOUT_MS,
    settingsFile: path.resolve(
      value.SETTINGS_FILE ?? path.join(value.DATA_DIR, "provider-settings.json"),
    ),
    providerRootDir: value.PROVIDER_ROOT_DIR ? path.resolve(value.PROVIDER_ROOT_DIR) : null,
    providerSettingsJson: value.PROVIDER_SETTINGS_JSON,
    logLevel: value.LOG_LEVEL,
    cinemetaUrl: value.CINEMETA_URL.replace(/\/+$/, ""),
    tmdbApiKey: value.TMDB_API_KEY,
    tmdbUrl: value.TMDB_URL.replace(/\/+$/, ""),
    kvFlushMs: value.KV_FLUSH_MS,
    providerCacheTtlMs: value.PROVIDER_CACHE_TTL_MS,
    streamCacheTtlMs: value.STREAM_CACHE_TTL_MS,
    streamPartialCacheTtlMs: value.STREAM_PARTIAL_CACHE_TTL_MS,
    breakerFailureThreshold: value.BREAKER_FAILURE_THRESHOLD,
    breakerCooldownMs: value.BREAKER_COOLDOWN_MS,
  };
}

export function configWarnings(config: AppConfig): string[] {
  const warnings: string[] = [];
  if (config.globalDeadlineMs > 15_000) {
    warnings.push(
      `GLOBAL_DEADLINE_MS=${config.globalDeadlineMs} exceeds the ~14s Beamup proxy hard limit; responses will be cut off before the worker finishes`,
    );
  }
  return warnings;
}
