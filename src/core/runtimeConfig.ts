import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AppEnv } from './env.js';
import { HttpsOriginSchema, applyDerivedSecrets } from './env.js';

export const DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS = 3_600_000;

export const RUNTIME_CONFIG_FIELDS = [
  'cloudflareWorkerUrl',
  'cloudflareToken',
  'segmentProxyBaseUrl',
  'segmentProxyTokenTtlMs',
  'manifestProxySecret',
] as const;

export type RuntimeConfigField = (typeof RUNTIME_CONFIG_FIELDS)[number];
export type RuntimeConfigManagedField = RuntimeConfigField;

export interface RuntimeConfigValues {
  cloudflareWorkerUrl: string | undefined;
  cloudflareToken: string | undefined;
  segmentProxyBaseUrl: string | undefined;
  segmentProxyTokenTtlMs: number | undefined;
  manifestProxySecret: string | undefined;
}

export interface RuntimeConfigFieldStatus {
  configured: boolean;
  source: 'file' | 'env' | 'cleared' | 'unset';
  value?: number;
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

export const RuntimeConfigPatchSchema = z.object({
  cloudflareWorkerUrl: NullableHttpsOriginSchema.optional(),
  cloudflareToken: NullableStringSchema.optional(),
  segmentProxyBaseUrl: NullableHttpsOriginSchema.optional(),
  segmentProxyTokenTtlMs: NullableTtlSchema.optional(),
  manifestProxySecret: NullableStringSchema.optional(),
});

const RuntimeConfigFileSchema = RuntimeConfigPatchSchema.extend({
  version: z.number().int().min(0).default(0),
  updatedAt: z.string().optional(),
});

type StoredValue = string | number | null | undefined;

interface RuntimeConfigFile {
  version: number;
  updatedAt?: string;
  values: Partial<Record<RuntimeConfigField, StoredValue>>;
}

const ENV_KEYS: Record<RuntimeConfigField, keyof AppEnv> = {
  cloudflareWorkerUrl: 'CLOUDFLARE_WORKER_URL',
  cloudflareToken: 'CLOUDFLARE_TOKEN',
  segmentProxyBaseUrl: 'SEGMENT_PROXY_BASE_URL',
  segmentProxyTokenTtlMs: 'SEGMENT_PROXY_TOKEN_TTL_MS',
  manifestProxySecret: 'MANIFEST_PROXY_SECRET',
};

function emptyFile(): RuntimeConfigFile {
  return { version: 0, values: {} };
}

function hasOwn<T extends object>(value: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function parseFile(raw: unknown): RuntimeConfigFile {
  const parsed = RuntimeConfigFileSchema.parse(raw);
  const values: Partial<Record<RuntimeConfigField, StoredValue>> = {};
  for (const field of RUNTIME_CONFIG_FIELDS) {
    if (hasOwn(parsed, field)) values[field] = parsed[field];
  }
  return {
    version: parsed.version,
    ...(parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
    values,
  };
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
      manifestProxySecret: { configured: false, source: 'unset' },
    },
  };
}

export interface RuntimeConfigStoreOptions {
  filePath: string;
  onWarning?: (message: string) => void;
}

export class RuntimeConfigStore {
  private readonly filePath: string;
  private readonly onWarning?: (message: string) => void;
  private state: RuntimeConfigFile = emptyFile();
  private exists = false;

  constructor(options: RuntimeConfigStoreOptions) {
    this.filePath = options.filePath;
    this.onWarning = options.onWarning;
  }

  getFilePath(): string {
    return this.filePath;
  }

  hasFile(): boolean {
    return this.exists;
  }

  get(): RuntimeConfigFile {
    return {
      version: this.state.version,
      ...(this.state.updatedAt ? { updatedAt: this.state.updatedAt } : {}),
      values: { ...this.state.values },
    };
  }

  load(): RuntimeConfigFile {
    this.exists = fs.existsSync(this.filePath);
    if (!this.exists) {
      this.state = emptyFile();
      return this.get();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
      this.state = parseFile(raw);
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort permission tightening for pre-existing files.
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.onWarning?.(`runtime config ignored: ${message}`);
      this.state = emptyFile();
    }
    return this.get();
  }

  seedFromEnv(
    env: Pick<
      AppEnv,
      | 'CLOUDFLARE_WORKER_URL'
      | 'CLOUDFLARE_TOKEN'
      | 'SEGMENT_PROXY_BASE_URL'
      | 'MANIFEST_PROXY_SECRET'
    >,
  ): RuntimeConfigField[] {
    if (this.exists) return [];
    const patch: Partial<Record<RuntimeConfigField, string>> = {};
    if (env.CLOUDFLARE_WORKER_URL) patch.cloudflareWorkerUrl = env.CLOUDFLARE_WORKER_URL;
    if (env.CLOUDFLARE_TOKEN) patch.cloudflareToken = env.CLOUDFLARE_TOKEN;
    if (env.SEGMENT_PROXY_BASE_URL) {
      patch.segmentProxyBaseUrl = env.SEGMENT_PROXY_BASE_URL;
      // Only seed a manifest secret when segment proxying forced it to be explicit.
      if (env.MANIFEST_PROXY_SECRET) patch.manifestProxySecret = env.MANIFEST_PROXY_SECRET;
    }
    const fields = Object.keys(patch) as RuntimeConfigField[];
    if (fields.length === 0) return [];
    this.update(patch);
    return fields;
  }

  update(
    patch: Partial<Record<RuntimeConfigField, string | number | null>>,
  ): RuntimeConfigFile {
    const values = { ...this.state.values };
    for (const field of RUNTIME_CONFIG_FIELDS) {
      if (!hasOwn(patch, field)) continue;
      const raw = patch[field];
      if (field === 'segmentProxyTokenTtlMs') {
        values[field] = typeof raw === 'number' ? raw : null;
        continue;
      }
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      values[field] = trimmed ? trimmed : null;
    }
    const next: RuntimeConfigFile = {
      version: this.state.version + 1,
      updatedAt: new Date().toISOString(),
      values,
    };
    this.persist(next);
    return this.get();
  }

  resolve(
    env: Pick<
      AppEnv,
      | 'CLOUDFLARE_WORKER_URL'
      | 'CLOUDFLARE_TOKEN'
      | 'SEGMENT_PROXY_BASE_URL'
      | 'SEGMENT_PROXY_TOKEN_TTL_MS'
      | 'MANIFEST_PROXY_SECRET'
    >,
  ): RuntimeConfigResolution {
    const values: RuntimeConfigValues = {
      cloudflareWorkerUrl: undefined,
      cloudflareToken: undefined,
      segmentProxyBaseUrl: undefined,
      segmentProxyTokenTtlMs: undefined,
      manifestProxySecret: undefined,
    };
    const status = emptyStatus();
    status.version = this.state.version;
    if (this.state.updatedAt) status.updatedAt = this.state.updatedAt;
    const managed = RUNTIME_CONFIG_FIELDS.filter((field) =>
      hasOwn(this.state.values, field),
    );

    for (const field of RUNTIME_CONFIG_FIELDS) {
      if (field === 'segmentProxyTokenTtlMs') {
        if (hasOwn(this.state.values, field)) {
          const stored = this.state.values[field];
          if (typeof stored === 'number') {
            values[field] = stored;
            status.fields[field] = { configured: true, source: 'file', value: stored };
          } else {
            values[field] = undefined;
            status.fields[field] = {
              configured: false,
              source: 'cleared',
              value: DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS,
            };
          }
        } else {
          const envValue = env.SEGMENT_PROXY_TOKEN_TTL_MS;
          values[field] = envValue;
          status.fields[field] = {
            configured: true,
            source: 'env',
            value: envValue,
          };
        }
        continue;
      }

      if (hasOwn(this.state.values, field)) {
        const stored = this.state.values[field];
        if (typeof stored === 'string' && stored.trim()) {
          values[field] = stored;
          status.fields[field] = { configured: true, source: 'file' };
        } else {
          values[field] = undefined;
          status.fields[field] = { configured: false, source: 'cleared' };
        }
        continue;
      }

      const envValue = env[ENV_KEYS[field] as keyof typeof env];
      if (typeof envValue === 'string' && envValue.trim()) {
        values[field] = envValue.trim();
        status.fields[field] = { configured: true, source: 'env' };
      } else {
        values[field] = undefined;
        status.fields[field] = { configured: false, source: 'unset' };
      }
    }

    return { values, status, managed };
  }

  private persist(next: RuntimeConfigFile): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload: Record<string, unknown> = { version: next.version };
    if (next.updatedAt) payload.updatedAt = next.updatedAt;
    for (const field of RUNTIME_CONFIG_FIELDS) {
      if (hasOwn(next.values, field)) payload[field] = next.values[field];
    }
    const temp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.renameSync(temp, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // The temp file mode already limits access on POSIX systems.
    }
    this.state = next;
    this.exists = true;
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
    // Admin-managed Cloudflare config is authoritative, so remove endpoints and
    // tokens derived from the previous environment values before re-deriving.
    env.CLOUDFLARE_LOG_ENDPOINT = undefined;
    env.CLOUDFLARE_SETTINGS_ENDPOINT = undefined;
    env.CLOUDFLARE_LOG_TOKEN = undefined;
    env.CLOUDFLARE_SETTINGS_TOKEN = undefined;
  }

  if (managed.has('segmentProxyBaseUrl') || managed.has('manifestProxySecret')) {
    env.SEGMENT_PROXY_BASE_URL = values.segmentProxyBaseUrl;
    env.MANIFEST_PROXY_SECRET = values.manifestProxySecret;
  }

  if (managed.has('segmentProxyTokenTtlMs')) {
    env.SEGMENT_PROXY_TOKEN_TTL_MS =
      values.segmentProxyTokenTtlMs ?? DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS;
  }

  applyDerivedSecrets(env);
}
