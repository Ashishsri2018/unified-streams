import fs from 'node:fs';
import { writeFileAtomicSync } from './atomicFile.js';

export type JsonConfigValue = string | number | boolean | null;

export interface JsonConfigFile<TField extends string> {
  version: number;
  updatedAt?: string;
  values: Partial<Record<TField, JsonConfigValue | undefined>>;
}

export interface JsonConfigStoreOptions<TField extends string> {
  filePath: string;
  fields: readonly TField[];
  warningLabel: string;
  parse: (raw: unknown) => JsonConfigFile<TField>;
  normalize: (field: TField, value: JsonConfigValue | undefined) => JsonConfigValue;
  onWarning?: (message: string) => void;
}

export function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Decide whether a remote (D1) settings section should replace local state
 * at boot. Precedence is disk > D1 > env/defaults: a file that existed at
 * load is admin state on disk and always wins; only when no such file
 * exists does the D1 copy restore (a file created by env-seeding during
 * this boot did not exist at load, so D1 still beats the seed, and the
 * seed in turn is the fallback when D1 has no section either).
 */
export function shouldRestoreFromRemote(options: { fileExistedAtLoad: boolean }): boolean {
  return !options.fileExistedAtLoad;
}

export class JsonConfigStore<TField extends string> {
  private readonly filePath: string;
  private readonly fields: readonly TField[];
  private readonly warningLabel: string;
  private readonly parse: (raw: unknown) => JsonConfigFile<TField>;
  private readonly normalize: (field: TField, value: JsonConfigValue | undefined) => JsonConfigValue;
  private readonly onWarning?: (message: string) => void;
  private state: JsonConfigFile<TField> = { version: 0, values: {} };
  private exists = false;

  constructor(options: JsonConfigStoreOptions<TField>) {
    this.filePath = options.filePath;
    this.fields = options.fields;
    this.warningLabel = options.warningLabel;
    this.parse = options.parse;
    this.normalize = options.normalize;
    this.onWarning = options.onWarning;
  }

  getFilePath(): string {
    return this.filePath;
  }

  hasFile(): boolean {
    return this.exists;
  }

  get(): JsonConfigFile<TField> {
    return {
      version: this.state.version,
      ...(this.state.updatedAt ? { updatedAt: this.state.updatedAt } : {}),
      values: { ...this.state.values },
    };
  }

  /** Normalize one field through the store's configured normalizer. */
  normalizeField(field: TField, value: JsonConfigValue | undefined): JsonConfigValue {
    return this.normalize(field, value);
  }

  /** Atomically replace the whole file state (used for remote restoration). */
  replace(next: JsonConfigFile<TField>): JsonConfigFile<TField> {
    this.persist(next);
    return this.get();
  }

  load(): JsonConfigFile<TField> {
    this.exists = fs.existsSync(this.filePath);
    if (!this.exists) {
      this.state = { version: 0, values: {} };
      return this.get();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
      this.state = this.parse(raw);
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort permission tightening for pre-existing files.
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.onWarning?.(`${this.warningLabel} ignored: ${message}`);
      this.state = { version: 0, values: {} };
      // A corrupt file must not block seeding/restore forever: report no
      // file so seedFromEnv/remote restore can overwrite it (env fallback).
      this.exists = false;
    }
    return this.get();
  }

  update(patch: Partial<Record<TField, JsonConfigValue | undefined>>): JsonConfigFile<TField> {
    const values = { ...this.state.values };
    for (const field of this.fields) {
      if (!hasOwn(patch, field)) continue;
      const normalized = this.normalize(field, patch[field]);
      values[field] = normalized;
    }
    const next: JsonConfigFile<TField> = {
      version: this.state.version + 1,
      updatedAt: new Date().toISOString(),
      values,
    };
    this.persist(next);
    return this.get();
  }

  private persist(next: JsonConfigFile<TField>): void {
    const payload: Record<string, unknown> = { version: next.version };
    if (next.updatedAt) payload.updatedAt = next.updatedAt;
    for (const field of this.fields) {
      if (hasOwn(next.values, field)) payload[field] = next.values[field];
    }
    writeFileAtomicSync(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    this.state = next;
    this.exists = true;
  }
}
