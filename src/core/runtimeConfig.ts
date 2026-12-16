import path from 'node:path';
import { z } from 'zod';
import type { AppEnv } from './env.js';
import { HttpsOriginSchema, applyDerivedSecrets, deriveAppToken } from './env.js';
import {
  JsonConfigStore,
  hasOwn,
  type JsonConfigFile,
  type JsonConfigValue,
} from './jsonConfigStore.js';

// Re-exported so startup code can serialize the local runtime config for the
// Cloudflare settings backup without reaching into the store internals.
export type RuntimeConfigFileSnapshot = JsonConfigFile<RuntimeConfigField>;

export const DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS = 3_600_000;
export const DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS = 21_600_000;
export const DEFAULT_LOG_SINK = 'stdout';
export const LOG_SINKS = ['stdout', 'cloudflare'] as const;
export type LogSinkName = (typeof LOG_SINKS)[number];

export { RESIDENTIAL_PROXY_HOST_SUFFIXES, type ResidentialProxyHostSuffix } from './residentialProxyHosts.js';

export const RUNTIME_CONFIG_FIELDS = [
  'cloudflareWorkerUrl',
  'cloudflareToken',
  'segmentProxyBaseUrl',
  'segmentProxyTokenTtlMs',
  'manifestProxyTokenTtlMs',
  'manifestProxySecret',
  'manifestProxyKeyAccess',
  'logSink',
  'residentialProxyEnabled',
  'residentialProxyUrl',
  'residentialProxyUsername',
  'residentialProxyPassword',
  'residentialProxyHosts',
  'residentialProxyTimeoutMs',
  'backendTimeoutMs',
  'globalDeadlineMs',
  'searchTimeoutMs',
  'httpTimeoutMs',
  'scraperConcurrency',
  'sa7Concurrency',
  'searchConcurrency',
  'circuitFailureThreshold',
  'circuitCooldownMs',
  'maxStreamsPerProvider',
  'maxStreams',
] as const;

export type RuntimeConfigField = (typeof RUNTIME_CONFIG_FIELDS)[number];
export type RuntimeConfigManagedField = RuntimeConfigField;
type RuntimeConfigFile = JsonConfigFile<RuntimeConfigField>;

export const TIMEOUT_CONFIG_FIELDS = ['backendTimeoutMs', 'searchTimeoutMs', 'httpTimeoutMs'] as const;
export type TimeoutConfigField = (typeof TIMEOUT_CONFIG_FIELDS)[number];
export type TimeoutConfigValues = Partial<Record<TimeoutConfigField, number>>;
export type TimeoutConfigOverrides = Partial<Record<TimeoutConfigField, boolean>>;

const TIMEOUT_CONFIG_FIELD_SET = new Set<RuntimeConfigField>(TIMEOUT_CONFIG_FIELDS);

export function effectiveTimeoutConfig(
  values: Partial<Record<RuntimeConfigField, JsonConfigValue | undefined>>,
  fallbacks?: TimeoutConfigValues,
): { values: TimeoutConfigValues; overridden: TimeoutConfigOverrides } {
  const effective: TimeoutConfigValues = {};
  const overridden: TimeoutConfigOverrides = {};
  for (const field of TIMEOUT_CONFIG_FIELDS) {
    const stored = hasOwn(values, field) ? values[field] : undefined;
    if (typeof stored === 'number') {
      effective[field] = stored;
      overridden[field] = true;
    } else {
      const fallback = fallbacks?.[field];
      if (typeof fallback === 'number') effective[field] = fallback;
    }
  }
  return { values: effective, overridden };
}

export function timeoutConfigError(
  values: TimeoutConfigValues,
  overridden?: TimeoutConfigOverrides,
): string | undefined {
  const isOverridden = (left: TimeoutConfigField, right: TimeoutConfigField) =>
    !overridden || overridden[left] === true || overridden[right] === true;
  const backend = values.backendTimeoutMs;
  const search = values.searchTimeoutMs;
  if (
    typeof backend === 'number' &&
    typeof search === 'number' &&
    search >= backend &&
    isOverridden('backendTimeoutMs', 'searchTimeoutMs')
  ) {
    return 'searchTimeoutMs must be less than backendTimeoutMs';
  }
  const http = values.httpTimeoutMs;
  if (
    typeof backend === 'number' &&
    typeof http === 'number' &&
    http > backend &&
    isOverridden('backendTimeoutMs', 'httpTimeoutMs')
  ) {
    return 'httpTimeoutMs must not exceed backendTimeoutMs';
  }
  return undefined;
}

export interface RuntimeConfigValues {
  cloudflareWorkerUrl: string | undefined;
  cloudflareToken: string | undefined;
  segmentProxyBaseUrl: string | undefined;
  segmentProxyTokenTtlMs: number | undefined;
  manifestProxyTokenTtlMs: number | undefined;
  manifestProxySecret: string | undefined;
  manifestProxyKeyAccess: boolean | undefined;
  logSink: LogSinkName | undefined;
  residentialProxyEnabled: boolean | undefined;
  residentialProxyUrl: string | undefined;
  residentialProxyUsername: string | undefined;
  residentialProxyPassword: string | undefined;
  residentialProxyHosts: string | undefined;
  residentialProxyTimeoutMs: number | undefined;
  backendTimeoutMs: number | undefined;
  globalDeadlineMs: number | undefined;
  searchTimeoutMs: number | undefined;
  httpTimeoutMs: number | undefined;
  scraperConcurrency: number | undefined;
  sa7Concurrency: number | undefined;
  searchConcurrency: number | undefined;
  circuitFailureThreshold: number | undefined;
  circuitCooldownMs: number | undefined;
  maxStreamsPerProvider: number | undefined;
  maxStreams: number | undefined;
}

export interface RuntimeConfigFieldStatus {
  configured: boolean;
  source: 'file' | 'env' | 'cleared' | 'unset';
  value?: number | boolean;
  fallbackValue?: number;
}

export interface RuntimeConfigStatus {
  version: number;
  updatedAt?: string;
  fields: Record<RuntimeConfigField, RuntimeConfigFieldStatus>;
}

export interface RuntimeConfigResolution {
  values: RuntimeConfigValues;
  status: RuntimeConfigStatus;
  managed: RuntimeConfigManagedField[];
}

const MAX_SECRET_LENGTH = 4096;

const NullableStringSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  },
  z.union([
    z
      .string()
      .max(MAX_SECRET_LENGTH)
      .refine((value) => !/[\r\n]/.test(value), 'must not contain line breaks'),
    z.null(),
  ]),
);

const NullableHttpsOriginSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed ? trimmed.replace(/\/+$/, '') : null;
  },
  z.union([HttpsOriginSchema, z.null()]),
);

const NullableTtlSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'string' && value.trim()) return Number(value);
    return value;
  },
  z.union([z.number().int().min(60000), z.null()]),
);

const NullableLogSinkSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  },
  z.union([z.enum(LOG_SINKS), z.null()]),
);

const NullableBoolSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'on') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'off') return false;
    }
    return value;
  },
  z.union([z.boolean(), z.null()]),
);

const ProxyUrlSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  },
  z.union([
    z.string().url().refine(
      (url) => {
        try {
          const u = new URL(url);
          return ['http:', 'https:', 'socks5:', 'socks5h:'].includes(u.protocol) &&
            !u.username && !u.password && !u.pathname.replace(/\/$/, '') && !u.search && !u.hash;
        } catch {
          return false;
        }
      },
      'must be an http/https/socks5 origin without credentials, path, query, or fragment',
    ),
    z.null(),
  ]),
);

const NullableTimeoutMsSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'string' && value.trim()) return Number(value);
    return value;
  },
  z.union([z.number().int().min(1000).max(120000), z.null()]),
);

function nullableIntSchema(min: number, max: number) {
  return z.preprocess(
    (value) => {
      if (value === undefined || value === null || value === '') return null;
      if (typeof value === 'string' && value.trim()) return Number(value);
      return value;
    },
    z.union([z.number().int().min(min).max(max), z.null()]),
  );
}

const BackendTimeoutMsSchema = nullableIntSchema(500, 300000);
const GlobalDeadlineMsSchema = nullableIntSchema(1000, 300000);
const SearchTimeoutMsSchema = nullableIntSchema(1000, 300000);
const HttpTimeoutMsSchema = nullableIntSchema(1000, 120000);
const ConcurrencySchema = nullableIntSchema(1, 1000);
const CircuitFailureThresholdSchema = nullableIntSchema(1, 1000);
const CircuitCooldownMsSchema = nullableIntSchema(1000, 3600000);
const MaxStreamsPerProviderSchema = nullableIntSchema(1, 100000);
const MaxStreamsSchema = nullableIntSchema(1, 1000000);

// Numeric fields with no schema-default fallback: unset/cleared falls back to
// the env/profile value at resolve time (never to a hardcoded default), so
// clearing an admin override restores deploy-time configuration.
const NUMBER_FIELDS = new Set<RuntimeConfigField>([
  'backendTimeoutMs',
  'globalDeadlineMs',
  'searchTimeoutMs',
  'httpTimeoutMs',
  'scraperConcurrency',
  'sa7Concurrency',
  'searchConcurrency',
  'circuitFailureThreshold',
  'circuitCooldownMs',
  'maxStreamsPerProvider',
  'maxStreams',
]);

export const RuntimeConfigPatchSchema = z.object({
  cloudflareWorkerUrl: NullableHttpsOriginSchema.optional(),
  cloudflareToken: NullableStringSchema.optional(),
  segmentProxyBaseUrl: NullableHttpsOriginSchema.optional(),
  segmentProxyTokenTtlMs: NullableTtlSchema.optional(),
  manifestProxyTokenTtlMs: NullableTtlSchema.optional(),
  manifestProxySecret: NullableStringSchema.optional(),
  manifestProxyKeyAccess: NullableBoolSchema.optional(),
  logSink: NullableLogSinkSchema.optional(),
  residentialProxyEnabled: NullableBoolSchema.optional(),
  residentialProxyUrl: ProxyUrlSchema.optional(),
  residentialProxyUsername: NullableStringSchema.optional(),
  residentialProxyPassword: NullableStringSchema.optional(),
  residentialProxyHosts: NullableStringSchema.optional(),
  residentialProxyTimeoutMs: NullableTimeoutMsSchema.optional(),
  backendTimeoutMs: BackendTimeoutMsSchema.optional(),
  globalDeadlineMs: GlobalDeadlineMsSchema.optional(),
  searchTimeoutMs: SearchTimeoutMsSchema.optional(),
  httpTimeoutMs: HttpTimeoutMsSchema.optional(),
  scraperConcurrency: ConcurrencySchema.optional(),
  sa7Concurrency: ConcurrencySchema.optional(),
  searchConcurrency: ConcurrencySchema.optional(),
  circuitFailureThreshold: CircuitFailureThresholdSchema.optional(),
  circuitCooldownMs: CircuitCooldownMsSchema.optional(),
  maxStreamsPerProvider: MaxStreamsPerProviderSchema.optional(),
  maxStreams: MaxStreamsSchema.optional(),
});

const RuntimeConfigFileSchema = RuntimeConfigPatchSchema.extend({
  version: z.number().int().min(0).default(0),
  updatedAt: z.string().optional(),
});

const ENV_KEYS: Record<RuntimeConfigField, keyof AppEnv> = {
  cloudflareWorkerUrl: 'CLOUDFLARE_WORKER_URL',
  cloudflareToken: 'CLOUDFLARE_TOKEN',
  segmentProxyBaseUrl: 'SEGMENT_PROXY_BASE_URL',
  segmentProxyTokenTtlMs: 'SEGMENT_PROXY_TOKEN_TTL_MS',
  manifestProxyTokenTtlMs: 'MANIFEST_PROXY_TOKEN_TTL_MS',
  manifestProxySecret: 'MANIFEST_PROXY_SECRET',
  manifestProxyKeyAccess: 'MANIFEST_PROXY_KEY_ACCESS',
  logSink: 'LOG_SINK',
  residentialProxyEnabled: 'RESIDENTIAL_PROXY_ENABLED',
  residentialProxyUrl: 'RESIDENTIAL_PROXY_URL',
  residentialProxyUsername: 'RESIDENTIAL_PROXY_USERNAME',
  residentialProxyPassword: 'RESIDENTIAL_PROXY_PASSWORD',
  residentialProxyHosts: 'RESIDENTIAL_PROXY_HOSTS',
  residentialProxyTimeoutMs: 'RESIDENTIAL_PROXY_TIMEOUT_MS',
  backendTimeoutMs: 'BACKEND_TIMEOUT_MS',
  globalDeadlineMs: 'GLOBAL_DEADLINE_MS',
  searchTimeoutMs: 'SEARCH_TIMEOUT_MS',
  httpTimeoutMs: 'HTTP_TIMEOUT_MS',
  scraperConcurrency: 'SCRAPER_CONCURRENCY',
  sa7Concurrency: 'SA7_CONCURRENCY',
  searchConcurrency: 'SEARCH_CONCURRENCY',
  circuitFailureThreshold: 'CIRCUIT_FAILURE_THRESHOLD',
  circuitCooldownMs: 'CIRCUIT_COOLDOWN_MS',
  maxStreamsPerProvider: 'MAX_STREAMS_PER_PROVIDER',
  maxStreams: 'MAX_STREAMS',
};

const BOOLEAN_DEFAULTS: Partial<Record<RuntimeConfigField, boolean>> = {
  residentialProxyEnabled: false,
  manifestProxyKeyAccess: true,
};

const NUMBER_DEFAULTS: Partial<Record<RuntimeConfigField, number>> = {
  segmentProxyTokenTtlMs: DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS,
  manifestProxyTokenTtlMs: DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS,
  residentialProxyTimeoutMs: 10_000,
};

function parseFile(raw: unknown): RuntimeConfigFile {
  const parsed = RuntimeConfigFileSchema.parse(raw);
  const values: RuntimeConfigFile['values'] = {};
  for (const field of RUNTIME_CONFIG_FIELDS) {
    if (hasOwn(parsed, field)) values[field] = parsed[field];
  }
  return {
    version: parsed.version,
    ...(parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
    values,
  };
}

function normalizeValue(field: RuntimeConfigField, value: JsonConfigValue | undefined): JsonConfigValue {
  if (NUMBER_FIELDS.has(field)) {
    return typeof value === 'number' ? value : null;
  }
  if (NUMBER_DEFAULTS[field] !== undefined) {
    return typeof value === 'number' ? value : null;
  }
  if (BOOLEAN_DEFAULTS[field] !== undefined) {
    return typeof value === 'boolean' ? value : null;
  }
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : null;
}

function emptyStatus(): RuntimeConfigStatus {
  return {
    version: 0,
    fields: {
      cloudflareWorkerUrl: { configured: false, source: 'unset' },
      cloudflareToken: { configured: false, source: 'unset' },
      segmentProxyBaseUrl: { configured: false, source: 'unset' },
      segmentProxyTokenTtlMs: {
        configured: true,
        source: 'env',
        value: DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS,
      },
      manifestProxyTokenTtlMs: {
        configured: true,
        source: 'env',
        value: DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS,
      },
      manifestProxySecret: { configured: false, source: 'unset' },
      manifestProxyKeyAccess: {
        configured: true,
        source: 'env',
        value: true,
      },
      logSink: { configured: true, source: 'env' },
      residentialProxyEnabled: { configured: false, source: 'unset' },
      residentialProxyUrl: { configured: false, source: 'unset' },
      residentialProxyUsername: { configured: false, source: 'unset' },
      residentialProxyPassword: { configured: false, source: 'unset' },
      residentialProxyHosts: { configured: false, source: 'unset' },
      residentialProxyTimeoutMs: {
        configured: true,
        source: 'env',
        value: 10_000,
      },
      backendTimeoutMs: { configured: false, source: 'unset' },
      globalDeadlineMs: { configured: false, source: 'unset' },
      searchTimeoutMs: { configured: false, source: 'unset' },
      httpTimeoutMs: { configured: false, source: 'unset' },
      scraperConcurrency: { configured: false, source: 'unset' },
      sa7Concurrency: { configured: false, source: 'unset' },
      searchConcurrency: { configured: false, source: 'unset' },
      circuitFailureThreshold: { configured: false, source: 'unset' },
      circuitCooldownMs: { configured: false, source: 'unset' },
      maxStreamsPerProvider: { configured: false, source: 'unset' },
      maxStreams: { configured: false, source: 'unset' },
    },
  };
}

export interface RuntimeConfigStoreOptions {
  filePath: string;
  onWarning?: (message: string) => void;
}

export class RuntimeConfigStore extends JsonConfigStore<RuntimeConfigField> {
  constructor(options: RuntimeConfigStoreOptions) {
    super({
      filePath: options.filePath,
      fields: RUNTIME_CONFIG_FIELDS,
      warningLabel: 'runtime config',
      parse: parseFile,
      normalize: normalizeValue,
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
  }

  /** Replace local state from a remote (Cloudflare) blob during startup.
   * The version is bumped so seedFromEnv does not overwrite it afterwards. */
  replaceFromRemote(
    remote: Record<string, unknown>,
    timeoutFallbacks?: TimeoutConfigValues,
  ): JsonConfigFile<RuntimeConfigField> {
    // Same validation as the admin path: D1-sourced values must pass the
    // field schemas (ranges, URL shape, enums) or they are dropped, never
    // stored verbatim into env.
    const fieldSchemas: Record<RuntimeConfigField, z.ZodType<JsonConfigValue, z.ZodTypeDef, unknown>> = {
      cloudflareWorkerUrl: NullableHttpsOriginSchema,
      cloudflareToken: NullableStringSchema,
      segmentProxyBaseUrl: NullableHttpsOriginSchema,
      segmentProxyTokenTtlMs: NullableTtlSchema,
      manifestProxyTokenTtlMs: NullableTtlSchema,
      manifestProxySecret: NullableStringSchema,
      manifestProxyKeyAccess: NullableBoolSchema,
      logSink: NullableLogSinkSchema,
      residentialProxyEnabled: NullableBoolSchema,
      residentialProxyUrl: ProxyUrlSchema,
      residentialProxyUsername: NullableStringSchema,
      residentialProxyPassword: NullableStringSchema,
      residentialProxyHosts: NullableStringSchema,
      residentialProxyTimeoutMs: NullableTimeoutMsSchema,
      backendTimeoutMs: BackendTimeoutMsSchema,
      globalDeadlineMs: GlobalDeadlineMsSchema,
      searchTimeoutMs: SearchTimeoutMsSchema,
      httpTimeoutMs: HttpTimeoutMsSchema,
      scraperConcurrency: ConcurrencySchema,
      sa7Concurrency: ConcurrencySchema,
      searchConcurrency: ConcurrencySchema,
      circuitFailureThreshold: CircuitFailureThresholdSchema,
      circuitCooldownMs: CircuitCooldownMsSchema,
      maxStreamsPerProvider: MaxStreamsPerProviderSchema,
      maxStreams: MaxStreamsSchema,
    };
    const values: RuntimeConfigFile['values'] = {};
    for (const field of RUNTIME_CONFIG_FIELDS) {
      if (!hasOwn(remote, field)) continue;
      const parsed = fieldSchemas[field].safeParse(remote[field]);
      if (parsed.success) {
        values[field] = parsed.data;
      }
    }
    const { values: effectiveTimeouts, overridden } = effectiveTimeoutConfig(values, timeoutFallbacks);
    if (timeoutConfigError(effectiveTimeouts, overridden)) {
      for (const field of TIMEOUT_CONFIG_FIELDS) {
        delete values[field];
      }
    }
    const state: JsonConfigFile<RuntimeConfigField> = {
      version: this.get().version + 1,
      updatedAt: new Date().toISOString(),
      values,
    };
    return this.replace(state);
  }

  seedFromEnv(
    env: Pick<
      AppEnv,
      | 'CLOUDFLARE_WORKER_URL'
      | 'CLOUDFLARE_TOKEN'
      | 'SEGMENT_PROXY_BASE_URL'
      | 'MANIFEST_PROXY_SECRET'
      | 'MANIFEST_PROXY_KEY_ACCESS'
      | 'LOG_SINK'
      | 'RESIDENTIAL_PROXY_ENABLED'
      | 'RESIDENTIAL_PROXY_URL'
      | 'RESIDENTIAL_PROXY_USERNAME'
      | 'RESIDENTIAL_PROXY_PASSWORD'
      | 'RESIDENTIAL_PROXY_HOSTS'
      | 'RESIDENTIAL_PROXY_TIMEOUT_MS'
    >,
  ): RuntimeConfigField[] {
    if (this.hasFile()) return [];
    const patch: Partial<Record<RuntimeConfigField, string | number | boolean>> = {};
    if (env.CLOUDFLARE_WORKER_URL) patch.cloudflareWorkerUrl = env.CLOUDFLARE_WORKER_URL;
    if (env.CLOUDFLARE_TOKEN) patch.cloudflareToken = env.CLOUDFLARE_TOKEN;
    if (env.SEGMENT_PROXY_BASE_URL) {
      patch.segmentProxyBaseUrl = env.SEGMENT_PROXY_BASE_URL;
      if (env.MANIFEST_PROXY_SECRET) patch.manifestProxySecret = env.MANIFEST_PROXY_SECRET;
    }
    if (env.MANIFEST_PROXY_KEY_ACCESS === false) patch.manifestProxyKeyAccess = false;
    if (env.LOG_SINK && env.LOG_SINK !== DEFAULT_LOG_SINK) patch.logSink = env.LOG_SINK;
    if (env.RESIDENTIAL_PROXY_ENABLED) patch.residentialProxyEnabled = true;
    if (env.RESIDENTIAL_PROXY_URL) patch.residentialProxyUrl = env.RESIDENTIAL_PROXY_URL;
    if (env.RESIDENTIAL_PROXY_USERNAME) patch.residentialProxyUsername = env.RESIDENTIAL_PROXY_USERNAME;
    if (env.RESIDENTIAL_PROXY_PASSWORD) patch.residentialProxyPassword = env.RESIDENTIAL_PROXY_PASSWORD;
    if (env.RESIDENTIAL_PROXY_HOSTS) patch.residentialProxyHosts = env.RESIDENTIAL_PROXY_HOSTS;
    if (env.RESIDENTIAL_PROXY_TIMEOUT_MS) patch.residentialProxyTimeoutMs = env.RESIDENTIAL_PROXY_TIMEOUT_MS;
    const fields = Object.keys(patch) as RuntimeConfigField[];
    if (fields.length === 0) return [];
    this.update(patch);
    return fields;
  }

  resolve(
    env: Pick<
      AppEnv,
      | 'CLOUDFLARE_WORKER_URL'
      | 'CLOUDFLARE_TOKEN'
      | 'SEGMENT_PROXY_BASE_URL'
      | 'SEGMENT_PROXY_TOKEN_TTL_MS'
      | 'MANIFEST_PROXY_TOKEN_TTL_MS'
      | 'MANIFEST_PROXY_SECRET'
      | 'MANIFEST_PROXY_KEY_ACCESS'
      | 'LOG_SINK'
      | 'RESIDENTIAL_PROXY_ENABLED'
      | 'RESIDENTIAL_PROXY_URL'
      | 'RESIDENTIAL_PROXY_USERNAME'
      | 'RESIDENTIAL_PROXY_PASSWORD'
      | 'RESIDENTIAL_PROXY_HOSTS'
      | 'RESIDENTIAL_PROXY_TIMEOUT_MS'
      | 'BACKEND_TIMEOUT_MS'
      | 'GLOBAL_DEADLINE_MS'
      | 'SEARCH_TIMEOUT_MS'
      | 'HTTP_TIMEOUT_MS'
      | 'SCRAPER_CONCURRENCY'
      | 'SA7_CONCURRENCY'
      | 'SEARCH_CONCURRENCY'
      | 'CIRCUIT_FAILURE_THRESHOLD'
      | 'CIRCUIT_COOLDOWN_MS'
      | 'MAX_STREAMS_PER_PROVIDER'
      | 'MAX_STREAMS'
    >,
  ): RuntimeConfigResolution {
    const resolved: Record<RuntimeConfigField, string | number | boolean | undefined> = {
      cloudflareWorkerUrl: undefined,
      cloudflareToken: undefined,
      segmentProxyBaseUrl: undefined,
      segmentProxyTokenTtlMs: undefined,
      manifestProxyTokenTtlMs: undefined,
      manifestProxySecret: undefined,
      manifestProxyKeyAccess: undefined,
      logSink: undefined,
      residentialProxyEnabled: undefined,
      residentialProxyUrl: undefined,
      residentialProxyUsername: undefined,
      residentialProxyPassword: undefined,
      residentialProxyHosts: undefined,
      residentialProxyTimeoutMs: undefined,
      backendTimeoutMs: undefined,
      globalDeadlineMs: undefined,
      searchTimeoutMs: undefined,
      httpTimeoutMs: undefined,
      scraperConcurrency: undefined,
      sa7Concurrency: undefined,
      searchConcurrency: undefined,
      circuitFailureThreshold: undefined,
      circuitCooldownMs: undefined,
      maxStreamsPerProvider: undefined,
      maxStreams: undefined,
    };
    const status = emptyStatus();
    const file = this.get();
    status.version = file.version;
    if (file.updatedAt) status.updatedAt = file.updatedAt;
    const managed = RUNTIME_CONFIG_FIELDS.filter((field) => hasOwn(file.values, field));

    for (const field of RUNTIME_CONFIG_FIELDS) {
      const numberFallback = NUMBER_DEFAULTS[field];
      const boolFallback = BOOLEAN_DEFAULTS[field];
      if (numberFallback !== undefined || boolFallback !== undefined) {
        const defaultVal: number | boolean | undefined = numberFallback ?? boolFallback;
        if (hasOwn(file.values, field)) {
          const stored = file.values[field];
          if ((typeof stored === 'number') || (typeof stored === 'boolean')) {
            resolved[field] = stored;
            status.fields[field] = { configured: true, source: 'file', value: stored };
          } else {
            resolved[field] = undefined;
            status.fields[field] = {
              configured: false,
              source: 'cleared',
              value: defaultVal,
            };
          }
        } else {
          const envValue = env[ENV_KEYS[field] as keyof typeof env];
          const value = typeof envValue === 'number' || typeof envValue === 'boolean'
            ? envValue
            : defaultVal;
          resolved[field] = value;
          status.fields[field] = {
            configured: true,
            source: 'env',
            value,
          };
        }
        continue;
      }

      if (NUMBER_FIELDS.has(field)) {
        const envValue = env[ENV_KEYS[field] as keyof typeof env];
        const envFallback = typeof envValue === 'number' ? envValue : undefined;
        const fallbackValue =
          TIMEOUT_CONFIG_FIELD_SET.has(field) && envFallback !== undefined
            ? { fallbackValue: envFallback }
            : {};
        if (hasOwn(file.values, field)) {
          const stored = file.values[field];
          if (typeof stored === 'number') {
            resolved[field] = stored;
            status.fields[field] = { configured: true, source: 'file', value: stored, ...fallbackValue };
          } else {
            resolved[field] = undefined;
            status.fields[field] = { configured: false, source: 'cleared', ...fallbackValue };
          }
        } else {
          if (envFallback !== undefined) {
            resolved[field] = envFallback;
            status.fields[field] = {
              configured: true,
              source: 'env',
              value: envFallback,
              ...fallbackValue,
            };
          } else {
            resolved[field] = undefined;
            status.fields[field] = { configured: false, source: 'unset' };
          }
        }
        continue;
      }

      if (hasOwn(file.values, field)) {
        const stored = file.values[field];
        if (typeof stored === 'string' && stored.trim()) {
          if (field === 'logSink') {
            resolved[field] = stored === 'cloudflare' ? 'cloudflare' : 'stdout';
          } else {
            resolved[field] = stored;
          }
          status.fields[field] = { configured: true, source: 'file' };
        } else {
          resolved[field] = undefined;
          status.fields[field] = { configured: false, source: 'cleared' };
        }
        continue;
      }

      const envValue = env[ENV_KEYS[field] as keyof typeof env];
      if (typeof envValue === 'string' && envValue.trim()) {
        resolved[field] = field === 'logSink'
          ? (envValue === 'cloudflare' ? 'cloudflare' : 'stdout')
          : envValue.trim();
        status.fields[field] = { configured: true, source: 'env' };
      } else {
        resolved[field] = undefined;
        status.fields[field] = { configured: false, source: 'unset' };
      }
    }

    return { values: resolved as RuntimeConfigValues, status, managed };
  }
}

export function createRuntimeConfigStore(options: {
  dataDir: string;
  onWarning?: (message: string) => void;
}): RuntimeConfigStore {
  return new RuntimeConfigStore({
    filePath: path.join(options.dataDir, 'runtime-config.json'),
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
}

export function applyRuntimeConfigToEnv(
  env: AppEnv,
  resolution: RuntimeConfigResolution,
): void {
  const managed = new Set(resolution.managed);
  const { values } = resolution;

  if (managed.has('cloudflareWorkerUrl') || managed.has('cloudflareToken')) {
    env.CLOUDFLARE_WORKER_URL = values.cloudflareWorkerUrl;
    env.CLOUDFLARE_TOKEN = values.cloudflareToken;
  }

  if (managed.has('segmentProxyBaseUrl') || managed.has('manifestProxySecret')) {
    const previousManifest = env.MANIFEST_PROXY_SECRET;
    env.SEGMENT_PROXY_BASE_URL = values.segmentProxyBaseUrl;
    env.MANIFEST_PROXY_SECRET = values.manifestProxySecret;
    if (
      managed.has('segmentProxyBaseUrl') &&
      env.SEGMENT_PROXY_BASE_URL &&
      !managed.has('manifestProxySecret') &&
      env.APP_SECRET &&
      previousManifest === deriveAppToken(env.APP_SECRET, 'manifest')
    ) {
      env.MANIFEST_PROXY_SECRET = undefined;
    }
  }

  if (managed.has('segmentProxyTokenTtlMs')) {
    env.SEGMENT_PROXY_TOKEN_TTL_MS =
      values.segmentProxyTokenTtlMs ?? DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS;
  }

  if (managed.has('manifestProxyTokenTtlMs')) {
    env.MANIFEST_PROXY_TOKEN_TTL_MS =
      values.manifestProxyTokenTtlMs ?? DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS;
  }

  if (managed.has('logSink')) {
    env.LOG_SINK = values.logSink ?? DEFAULT_LOG_SINK;
  }

  if (managed.has('manifestProxyKeyAccess')) {
    env.MANIFEST_PROXY_KEY_ACCESS = values.manifestProxyKeyAccess ?? true;
  }
  if (managed.has('residentialProxyEnabled')) {
    env.RESIDENTIAL_PROXY_ENABLED = values.residentialProxyEnabled ?? false;
  }
  if (managed.has('residentialProxyUrl')) {
    env.RESIDENTIAL_PROXY_URL = values.residentialProxyUrl ?? undefined;
  }
  if (managed.has('residentialProxyUsername')) {
    env.RESIDENTIAL_PROXY_USERNAME = values.residentialProxyUsername ?? undefined;
  }
  if (managed.has('residentialProxyPassword')) {
    env.RESIDENTIAL_PROXY_PASSWORD = values.residentialProxyPassword ?? undefined;
  }
  if (managed.has('residentialProxyHosts')) {
    env.RESIDENTIAL_PROXY_HOSTS = values.residentialProxyHosts ?? undefined;
  }
  if (managed.has('residentialProxyTimeoutMs')) {
    env.RESIDENTIAL_PROXY_TIMEOUT_MS = values.residentialProxyTimeoutMs ?? 10_000;
  }

  // Timeout/concurrency/circuit overrides: a stored number wins over
  // env/profile; cleared (undefined) leaves the env value untouched so the
  // deploy-time profile value applies again.
  if (managed.has('backendTimeoutMs') && typeof values.backendTimeoutMs === 'number') {
    env.BACKEND_TIMEOUT_MS = values.backendTimeoutMs;
  }
  if (managed.has('globalDeadlineMs') && typeof values.globalDeadlineMs === 'number') {
    env.GLOBAL_DEADLINE_MS = values.globalDeadlineMs;
  }
  if (managed.has('searchTimeoutMs') && typeof values.searchTimeoutMs === 'number') {
    env.SEARCH_TIMEOUT_MS = values.searchTimeoutMs;
  }
  if (managed.has('httpTimeoutMs') && typeof values.httpTimeoutMs === 'number') {
    env.HTTP_TIMEOUT_MS = values.httpTimeoutMs;
  }
  if (managed.has('scraperConcurrency') && typeof values.scraperConcurrency === 'number') {
    env.SCRAPER_CONCURRENCY = values.scraperConcurrency;
  }
  if (managed.has('sa7Concurrency') && typeof values.sa7Concurrency === 'number') {
    env.SA7_CONCURRENCY = values.sa7Concurrency;
  }
  if (managed.has('searchConcurrency') && typeof values.searchConcurrency === 'number') {
    env.SEARCH_CONCURRENCY = values.searchConcurrency;
  }
  if (managed.has('circuitFailureThreshold') && typeof values.circuitFailureThreshold === 'number') {
    env.CIRCUIT_FAILURE_THRESHOLD = values.circuitFailureThreshold;
  }
  if (managed.has('circuitCooldownMs') && typeof values.circuitCooldownMs === 'number') {
    env.CIRCUIT_COOLDOWN_MS = values.circuitCooldownMs;
  }
  if (managed.has('maxStreamsPerProvider') && typeof values.maxStreamsPerProvider === 'number') {
    env.MAX_STREAMS_PER_PROVIDER = values.maxStreamsPerProvider;
  }
  if (managed.has('maxStreams') && typeof values.maxStreams === 'number') {
    env.MAX_STREAMS = values.maxStreams;
  }

  applyDerivedSecrets(env);

  if (managed.has('manifestProxySecret') && !values.manifestProxySecret) {
    env.MANIFEST_PROXY_SECRET = undefined;
  }
}
