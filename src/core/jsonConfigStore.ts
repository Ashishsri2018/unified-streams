import fs from 'node:fs';
import path from 'node:path';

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
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload: Record<string, unknown> = { version: next.version };
    if (next.updatedAt) payload.updatedAt = next.updatedAt;
    for (const field of this.fields) {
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
