import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AppEnv } from './env.js';
import { extractAndStripLegacyCredentials } from './legacyCredentials.js';

export const PROVIDER_CREDENTIAL_FIELDS = [
  'tmdbApiKey',
  'febboxUiCookie',
  'gramCinemaToken',
  'kartoonsToken',
] as const;

export type ProviderCredentialField = (typeof PROVIDER_CREDENTIAL_FIELDS)[number];
export type ProviderCredentialValues = Record<ProviderCredentialField, string | undefined>;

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

type StoredCredential = string | null | undefined;

interface ProviderCredentialsFile {
  version: number;
  updatedAt?: string;
  values: Partial<Record<ProviderCredentialField, StoredCredential>>;
}

const ENV_KEYS: Record<
  ProviderCredentialField,
  'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'
> = {
  tmdbApiKey: 'TMDB_API_KEY',
  febboxUiCookie: 'FEBBOX_UI_COOKIE',
  gramCinemaToken: 'GRAMCINEMA_TOKEN',
  kartoonsToken: 'KARTOONS_TOKEN',
};

function emptyFile(): ProviderCredentialsFile {
  return { version: 0, values: {} };
}

function hasOwn<T extends object>(value: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function parseFile(raw: unknown): ProviderCredentialsFile {
  const parsed = ProviderCredentialsFileSchema.parse(raw);
  const values: Partial<Record<ProviderCredentialField, StoredCredential>> = {};
  for (const field of PROVIDER_CREDENTIAL_FIELDS) {
    if (hasOwn(parsed, field)) values[field] = parsed[field];
  }
  return {
    version: parsed.version,
    ...(parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
    values,
  };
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

export class ProviderCredentialsStore {
  private readonly filePath: string;
  private readonly onWarning?: (message: string) => void;
  private state: ProviderCredentialsFile = emptyFile();
  private exists = false;

  constructor(options: ProviderCredentialsStoreOptions) {
    this.filePath = options.filePath;
    this.onWarning = options.onWarning;
  }

  getFilePath(): string {
    return this.filePath;
  }

  hasFile(): boolean {
    return this.exists;
  }

  get(): ProviderCredentialsFile {
    return {
      version: this.state.version,
      ...(this.state.updatedAt ? { updatedAt: this.state.updatedAt } : {}),
      values: { ...this.state.values },
    };
  }

  load(): ProviderCredentialsFile {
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
      this.onWarning?.(`provider credentials ignored: ${message}`);
      this.state = emptyFile();
    }
    return this.get();
  }

  /** Copy non-empty credential env vars into the store on first run only. */
  seedFromEnv(
    env: Pick<AppEnv, 'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'>,
  ): ProviderCredentialField[] {
    if (this.exists) return [];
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

  update(
    patch: Partial<Record<ProviderCredentialField, string | null>>,
  ): ProviderCredentialsFile {
    const values = { ...this.state.values };
    for (const field of PROVIDER_CREDENTIAL_FIELDS) {
      if (!hasOwn(patch, field)) continue;
      const raw = patch[field];
      const trimmed = raw?.trim();
      values[field] = trimmed ? trimmed : null;
    }
    const next: ProviderCredentialsFile = {
      version: this.state.version + 1,
      updatedAt: new Date().toISOString(),
      values,
    };
    this.persist(next);
    return this.get();
  }

  resolve(
    env: Pick<AppEnv, 'TMDB_API_KEY' | 'FEBBOX_UI_COOKIE' | 'GRAMCINEMA_TOKEN' | 'KARTOONS_TOKEN'>,
  ): ProviderCredentialsResolution {
    const values = {} as ProviderCredentialValues;
    const status = emptyStatus();
    status.version = this.state.version;
    if (this.state.updatedAt) status.updatedAt = this.state.updatedAt;

    for (const field of PROVIDER_CREDENTIAL_FIELDS) {
      if (hasOwn(this.state.values, field)) {
        const stored = this.state.values[field];
        if (stored === null || stored === undefined) {
          values[field] = undefined;
          status.fields[field] = { configured: false, source: 'cleared' };
        } else {
          values[field] = stored;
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

  private persist(next: ProviderCredentialsFile): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload: Record<string, unknown> = { version: next.version };
    if (next.updatedAt) payload.updatedAt = next.updatedAt;
    for (const field of PROVIDER_CREDENTIAL_FIELDS) {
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

export interface LegacyCredentialMigrationResult {
  migrated: ProviderCredentialField[];
  stripped: ProviderCredentialField[];
}

/**
 * Moves credentials found in legacy PROVIDER_SETTINGS_JSON / SCRAPER_SETTINGS_JSON
 * into the dedicated store, then strips them so the legacy JSON is never used as
 * a credential source again. Dedicated env values and explicit clears win.
 */
export function migrateLegacyProviderCredentials(
  store: ProviderCredentialsStore,
  env: Pick<
    AppEnv,
    | 'PROVIDER_SETTINGS_JSON'
    | 'SCRAPER_SETTINGS_JSON'
    | 'TMDB_API_KEY'
    | 'FEBBOX_UI_COOKIE'
    | 'GRAMCINEMA_TOKEN'
    | 'KARTOONS_TOKEN'
  >,
): LegacyCredentialMigrationResult {
  const scan = extractAndStripLegacyCredentials(
    env.PROVIDER_SETTINGS_JSON,
    env.SCRAPER_SETTINGS_JSON,
  );
  if (scan.providerSettingsJson !== undefined) {
    env.PROVIDER_SETTINGS_JSON = scan.providerSettingsJson;
  }
  if (scan.scraperSettingsJson !== undefined) {
    env.SCRAPER_SETTINGS_JSON = scan.scraperSettingsJson;
  }

  const stored = store.get().values;
  const patch: Partial<Record<ProviderCredentialField, string>> = {};
  for (const field of PROVIDER_CREDENTIAL_FIELDS) {
    const legacyValue = scan.values[field];
    if (!legacyValue) continue;
    if (hasOwn(stored, field)) continue;
    if (env[ENV_KEYS[field]]?.trim()) continue;
    patch[field] = legacyValue;
  }

  const migrated = Object.keys(patch) as ProviderCredentialField[];
  if (migrated.length > 0) store.update(patch);
  return { migrated, stripped: scan.stripped };
}
