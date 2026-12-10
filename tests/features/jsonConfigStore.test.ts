import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  JsonConfigStore,
  hasOwn,
  shouldRestoreFromRemote,
  type JsonConfigFile,
} from '../../src/core/jsonConfigStore.js';

type TestField = 'enabled' | 'label' | 'count';

function makeParse(): (raw: unknown) => JsonConfigFile<TestField> {
  return (raw: unknown): JsonConfigFile<TestField> => {
    const obj = raw as Record<string, unknown>;
    const values: Partial<Record<TestField, string | number | boolean | null | undefined>> = {};
    if (typeof obj['enabled'] === 'boolean') values.enabled = obj['enabled'];
    if (typeof obj['label'] === 'string') values.label = obj['label'];
    if (typeof obj['count'] === 'number') values.count = obj['count'];
    return {
      version: typeof obj['version'] === 'number' ? obj['version'] : 0,
      ...(typeof obj['updatedAt'] === 'string' ? { updatedAt: obj['updatedAt'] } : {}),
      values,
    };
  };
}

function makeNormalize(): (
  field: TestField,
  value: string | number | boolean | null | undefined,
) => string | number | boolean | null {
  return (field, value) => {
    if (field === 'count') return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    if (field === 'enabled') return typeof value === 'boolean' ? value : false;
    return typeof value === 'string' ? value.trim().slice(0, 100) : '';
  };
}

describe('hasOwn', () => {
  it('only reports own properties', () => {
    expect(hasOwn({ a: 1 }, 'a')).toBe(true);
    expect(hasOwn({ a: 1 }, 'b')).toBe(false);
    expect(hasOwn({}, 'toString')).toBe(false);
    expect(hasOwn(Object.create(null), 'x')).toBe(false);
    const proto = Object.create({ inherited: 1 });
    expect(hasOwn(proto, 'inherited')).toBe(false);
  });
});

describe('JsonConfigStore', () => {
  let dir: string;
  let filePath: string;
  let warnings: string[];

  function makeStore(): JsonConfigStore<TestField> {
    return new JsonConfigStore<TestField>({
      filePath,
      fields: ['enabled', 'label', 'count'],
      warningLabel: 'test config',
      parse: makeParse(),
      normalize: makeNormalize(),
      onWarning: (message) => warnings.push(message),
    });
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jcs-'));
    filePath = path.join(dir, 'nested', 'config.json');
    warnings = [];
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reports no file and empty state before anything is written', () => {
    const store = makeStore();
    expect(store.hasFile()).toBe(false);
    const state = store.load();
    expect(state).toEqual({ version: 0, values: {} });
    expect(store.hasFile()).toBe(false);
    expect(store.getFilePath()).toBe(filePath);
  });

  it('persists updates atomically and bumps the version', () => {
    const store = makeStore();
    store.load();
    const first = store.update({ enabled: true, label: ' hello ' });
    expect(first.version).toBe(1);
    expect(first.values).toEqual({ enabled: true, label: 'hello' });
    expect(first.updatedAt).toBeDefined();
    expect(store.hasFile()).toBe(true);

    // Atomic write: no temp files left behind
    const leftovers = fs.readdirSync(path.dirname(filePath)).filter((name) => name.includes('.tmp-'));
    expect(leftovers).toEqual([]);

    const second = store.update({ count: 7 });
    expect(second.version).toBe(2);
    expect(second.values).toEqual({ enabled: true, label: 'hello', count: 7 });
  });

  it('ignores fields not in the patch and unknown patch keys', () => {
    const store = makeStore();
    store.load();
    store.update({ label: 'keep me' });
    const next = store.update({ unknown: 'nope' } as never);
    expect(next.values.label).toBe('keep me');
    const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    expect(onDisk).not.toHaveProperty('unknown');
    // Unknown stored fields are not echoed on write either
    expect(onDisk).not.toHaveProperty('enabled');
  });

  it('allows explicitly setting a field to its normalized default', () => {
    const store = makeStore();
    store.load();
    store.update({ count: 5 });
    const next = store.update({ count: undefined });
    expect(next.values.count).toBe(0);
    expect(hasOwn(next.values, 'count')).toBe(true);
  });

  it('reloads persisted state from disk', () => {
    const first = makeStore();
    first.load();
    first.update({ enabled: true, label: 'roundtrip' });

    const second = makeStore();
    const state = second.load();
    expect(state.version).toBe(1);
    expect(state.values).toEqual({ enabled: true, label: 'roundtrip' });
    expect(second.hasFile()).toBe(true);
  });

  it('emits a warning and falls back to empty state on corrupt JSON', () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '{ not valid json');
    const store = makeStore();
    const state = store.load();
    expect(state).toEqual({ version: 0, values: {} });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('test config ignored:');
  });

  it('replace() overwrites the whole state and bumps nothing automatically', () => {
    const store = makeStore();
    store.load();
    store.update({ label: 'old' });
    const replaced = store.replace({
      version: 42,
      updatedAt: '2026-12-06T00:00:00.000Z',
      values: { enabled: false, count: 3 },
    });
    expect(replaced.version).toBe(42);
    expect(replaced.values).toEqual({ enabled: false, count: 3 });
    const reread = makeStore().load();
    expect(reread.values).toEqual({ enabled: false, count: 3 });
    expect(reread.version).toBe(42);
  });

  it('get() returns a copy that does not mutate internal state', () => {
    const store = makeStore();
    store.load();
    store.update({ label: 'a' });
    const snapshot = store.get();
    snapshot.values.label = 'tampered';
    expect(store.get().values.label).toBe('a');
  });

  it('normalizeField exposes the configured normalizer', () => {
    const store = makeStore();
    expect(store.normalizeField('label', ' padded ')).toBe('padded');
    expect(store.normalizeField('count', 'abc')).toBe(0);
    expect(store.normalizeField('enabled', 'yes')).toBe(false);
  });

  it('write file is created with mode 0600 on POSIX', () => {
    if (process.platform === 'win32') return;
    const store = makeStore();
    store.load();
    store.update({ label: 'perms' });
    const mode = fs.statSync(filePath).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe('shouldRestoreFromRemote', () => {
  it('restores from D1 only when no disk file existed at load (disk > D1 > env/defaults)', () => {
    expect(shouldRestoreFromRemote({ fileExistedAtLoad: false })).toBe(true);
    expect(shouldRestoreFromRemote({ fileExistedAtLoad: true })).toBe(false);
  });
});