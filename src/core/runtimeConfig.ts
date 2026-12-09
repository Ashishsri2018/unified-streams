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
  'logSink',
  'residentialProxyEnabled',
  'residentialProxyUrl',
  'residentialProxyUsername',
  'residentialProxyPassword',
  'residentialProxyHosts',
  'residentialProxyTimeoutMs',
] as const;

export type RuntimeConfigField = (typeof RUNTIME_CONFIG_FIELDS)[number];
export type RuntimeConfigManagedField = RuntimeConfigField;
type RuntimeConfigFile = JsonConfigFile<RuntimeConfigField>;

export interface RuntimeConfigValues {
  cloudflareWorkerUrl: string | undefined;
  cloudflareToken: string | undefined;
  segmentProxyBaseUrl: string | undefined;
  segmentProxyTokenTtlMs: number | undefined;
  manifestProxyTokenTtlMs: number | undefined;
  manifestProxySecret: string | undefined;
  logSink: LogSinkName | undefined;
  residentialProxyEnabled: boolean | undefined;
  residentialProxyUrl: string | undefined;
  residentialProxyUsername: string | undefined;
  residentialProxyPassword: string | undefined;
  residentialProxyHosts: string | undefined;
  residentialProxyTimeoutMs: number | undefined;
}

export interface RuntimeConfigFieldStatus {
  configured: boolean;
  source: 'file' | 'env' | 'cleared' | 'unset';
  value?: number | boolean;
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

export const RuntimeConfigPatchSchema = z.object({
  cloudflareWorkerUrl: NullableHttpsOriginSchema.optional(),
  cloudflareToken: NullableStringSchema.optional(),
  segmentProxyBaseUrl: NullableHttpsOriginSchema.optional(),
  segmentProxyTokenTtlMs: NullableTtlSchema.optional(),
  manifestProxyTokenTtlMs: NullableTtlSchema.optional(),
  manifestProxySecret: NullableStringSchema.optional(),
  logSink: NullableLogSinkSchema.optional(),
  residentialProxyEnabled: NullableBoolSchema.optional(),
  residentialProxyUrl: ProxyUrlSchema.optional(),
  residentialProxyUsername: NullableStringSchema.optional(),
  residentialProxyPassword: NullableStringSchema.optional(),
  residentialProxyHosts: NullableStringSchema.optional(),
  residentialProxyTimeoutMs: NullableTimeoutMsSchema.optional(),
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
  logSink: 'LOG_SINK',
  residentialProxyEnabled: 'RESIDENTIAL_PROXY_ENABLED',
  residentialProxyUrl: 'RESIDENTIAL_PROXY_URL',
  residentialProxyUsername: 'RESIDENTIAL_PROXY_USERNAME',
  residentialProxyPassword: 'RESIDENTIAL_PROXY_PASSWORD',
  residentialProxyHosts: 'RESIDENTIAL_PROXY_HOSTS',
  residentialProxyTimeoutMs: 'RESIDENTIAL_PROXY_TIMEOUT_MS',
};

const BOOLEAN_DEFAULTS: Partial<Record<RuntimeConfigField, boolean>> = {
  residentialProxyEnabled: false,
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
  replaceFromRemote(remote: Record<string, unknown>): JsonConfigFile<RuntimeConfigField> {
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
      logSink: NullableLogSinkSchema,
      residentialProxyEnabled: NullableBoolSchema,
      residentialProxyUrl: ProxyUrlSchema,
      residentialProxyUsername: NullableStringSchema,
      residentialProxyPassword: NullableStringSchema,
      residentialProxyHosts: NullableStringSchema,
      residentialProxyTimeoutMs: NullableTimeoutMsSchema,
    };
    const values: RuntimeConfigFile['values'] = {};
    for (const field of RUNTIME_CONFIG_FIELDS) {
      if (!hasOwn(remote, field)) continue;
      const parsed = fieldSchemas[field].safeParse(remote[field]);
      if (parsed.success) {
        values[field] = parsed.data;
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
      | 'LOG_SINK'
      | 'RESIDENTIAL_PROXY_ENABLED'
      | 'RESIDENTIAL_PROXY_URL'
      | 'RESIDENTIAL_PROXY_USERNAME'
      | 'RESIDENTIAL_PROXY_PASSWORD'
      | 'RESIDENTIAL_PROXY_HOSTS'
      | 'RESIDENTIAL_PROXY_TIMEOUT_MS'
    >,
  ): RuntimeConfigResolution {
    const resolved: Record<RuntimeConfigField, string | number | boolean | undefined> = {
      cloudflareWorkerUrl: undefined,
      cloudflareToken: undefined,
      segmentProxyBaseUrl: undefined,
      segmentProxyTokenTtlMs: undefined,
      manifestProxyTokenTtlMs: undefined,
      manifestProxySecret: undefined,
      logSink: undefined,
      residentialProxyEnabled: undefined,
      residentialProxyUrl: undefined,
      residentialProxyUsername: undefined,
      residentialProxyPassword: undefined,
      residentialProxyHosts: undefined,
      residentialProxyTimeoutMs: undefined,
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

  applyDerivedSecrets(env);

  if (managed.has('manifestProxySecret') && !values.manifestProxySecret) {
    env.MANIFEST_PROXY_SECRET = undefined;
  }
}
