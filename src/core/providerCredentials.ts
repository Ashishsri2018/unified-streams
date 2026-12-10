import path from 'node:path';
import { z } from 'zod';
import type { AppEnv } from './env.js';
import {
  JsonConfigStore,
  hasOwn,
  type JsonConfigFile,
  type JsonConfigValue,
} from './jsonConfigStore.js';

export const PROVIDER_CREDENTIAL_FIELDS = [
  'tmdbApiKey',
  'febboxUiCookie',
  'gramCinemaToken',
  'kartoonsToken',
] as const;

export type ProviderCredentialField = (typeof PROVIDER_CREDENTIAL_FIELDS)[number];
export type ProviderCredentialValues = Record<ProviderCredentialField, string | undefined>;
type ProviderCredentialsFile = JsonConfigFile<ProviderCredentialField>;

export interface ProviderCredentialFieldStatus {
  configured: boolean;
  source: 'file' | 'env' | 'cleared' | 'unset';
}

export interface ProviderCredentialsStatus {
  version: number;
  updatedAt?: string;
  fields: Record<ProviderCredentialField, ProviderCredentialFieldStatus>;
}

export interface ProviderCredentialsResolution {
  values: ProviderCredentialValues;
  status: ProviderCredentialsStatus;
}

const MAX_CREDENTIAL_LENGTH = 4096;

const CredentialValueSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  },
  z.union([
    z
      .string()
      .max(MAX_CREDENTIAL_LENGTH)
      .refine((value) => !/[\r\n]/.test(value), 'must not contain line breaks'),
    z.null(),
  ]),
);

export const ProviderCredentialsPatchSchema = z.object({
  tmdbApiKey: CredentialValueSchema.optional(),
  febboxUiCookie: CredentialValueSchema.optional(),
  gramCinemaToken: CredentialValueSchema.optional(),
  kartoonsToken: CredentialValueSchema.optional(),
});

const ProviderCredentialsFileSchema = z.object({
  version: z.number().int().min(0).default(0),
  updatedAt: z.string().optional(),
  tmdbApiKey: CredentialValueSchema.optional(),
  febboxUiCookie: CredentialValueSchema.optional(),
  gramCinemaToken: CredentialValueSchema.optional(),
  kartoonsToken: CredentialValueSchema.optional(),
});

const ENV_KEYS: Record<
  ProviderCredentialField,
  'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'
> = {
  tmdbApiKey: 'TMDB_API_KEY',
  febboxUiCookie: 'FEBBOX_UI_COOKIE',
  gramCinemaToken: 'GRAMCINEMA_TOKEN',
  kartoonsToken: 'KARTOONS_TOKEN',
};

function parseFile(raw: unknown): ProviderCredentialsFile {
  const parsed = ProviderCredentialsFileSchema.parse(raw);
  const values: ProviderCredentialsFile['values'] = {};
  for (const field of PROVIDER_CREDENTIAL_FIELDS) {
    if (hasOwn(parsed, field)) values[field] = parsed[field];
  }
  return {
    version: parsed.version,
    ...(parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
    values,
  };
}

function normalizeValue(_field: ProviderCredentialField, value: JsonConfigValue | undefined): JsonConfigValue {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : null;
}

function emptyStatus(): ProviderCredentialsStatus {
  return {
    version: 0,
    fields: {
      tmdbApiKey: { configured: false, source: 'unset' },
      febboxUiCookie: { configured: false, source: 'unset' },
      gramCinemaToken: { configured: false, source: 'unset' },
      kartoonsToken: { configured: false, source: 'unset' },
    },
  };
}

export interface ProviderCredentialsStoreOptions {
  filePath: string;
  onWarning?: (message: string) => void;
}

export class ProviderCredentialsStore extends JsonConfigStore<ProviderCredentialField> {
  constructor(options: ProviderCredentialsStoreOptions) {
    super({
      filePath: options.filePath,
      fields: PROVIDER_CREDENTIAL_FIELDS,
      warningLabel: 'provider credentials',
      parse: parseFile,
      normalize: normalizeValue,
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
  }

  /** Replace local state from a remote (Cloudflare) blob during startup.
   * Same validation as the admin path: values that fail the credential
   * schema (oversized, line breaks, non-strings) are dropped, never stored.
   * Explicit nulls (cleared credentials) are kept. */
  replaceFromRemote(remote: Record<string, unknown>): JsonConfigFile<ProviderCredentialField> {
    const values: ProviderCredentialsFile['values'] = {};
    for (const field of PROVIDER_CREDENTIAL_FIELDS) {
      if (!hasOwn(remote, field)) continue;
      const parsed = CredentialValueSchema.safeParse(remote[field]);
      if (parsed.success) {
        values[field] = parsed.data;
      }
    }
    const state: JsonConfigFile<ProviderCredentialField> = {
      version: this.get().version + 1,
      updatedAt: new Date().toISOString(),
      values,
    };
    return this.replace(state);
  }

  /** Copy non-empty credential env vars into the store on first run only. */
  seedFromEnv(
    env: Pick<AppEnv, 'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'>,
  ): ProviderCredentialField[] {
    if (this.hasFile()) return [];
    const patch: Partial<Record<ProviderCredentialField, string>> = {};
    for (const field of PROVIDER_CREDENTIAL_FIELDS) {
      const value = env[ENV_KEYS[field]]?.trim();
      if (value) patch[field] = value;
    }
    const fields = Object.keys(patch) as ProviderCredentialField[];
    if (fields.length === 0) return [];
    this.update(patch);
    return fields;
  }

  resolve(
    env: Pick<AppEnv, 'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'>,
  ): ProviderCredentialsResolution {
    const values = {} as ProviderCredentialValues;
    const status = emptyStatus();
    const file = this.get();
    status.version = file.version;
    if (file.updatedAt) status.updatedAt = file.updatedAt;

    for (const field of PROVIDER_CREDENTIAL_FIELDS) {
      if (hasOwn(file.values, field)) {
        const stored = file.values[field];
        if (stored === null || stored === undefined) {
          values[field] = undefined;
          status.fields[field] = { configured: false, source: 'cleared' };
        } else {
          values[field] = String(stored);
          status.fields[field] = { configured: true, source: 'file' };
        }
        continue;
      }
      const envValue = env[ENV_KEYS[field]]?.trim();
      if (envValue) {
        values[field] = envValue;
        status.fields[field] = { configured: true, source: 'env' };
      } else {
        values[field] = undefined;
        status.fields[field] = { configured: false, source: 'unset' };
      }
    }

    return { values, status };
  }
}

export function createProviderCredentialsStore(options: {
  dataDir: string;
  onWarning?: (message: string) => void;
}): ProviderCredentialsStore {
  return new ProviderCredentialsStore({
    filePath: path.join(options.dataDir, 'provider-credentials.json'),
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
}

export function applyProviderCredentials(
  env: Pick<
    AppEnv,
    'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'
  >,
  values: ProviderCredentialValues,
): void {
  env.TMDB_API_KEY = values.tmdbApiKey;
  env.FEBBOX_UI_COOKIE = values.febboxUiCookie;
  env.GRAMCINEMA_TOKEN = values.gramCinemaToken;
  env.KARTOONS_TOKEN = values.kartoonsToken;
}
