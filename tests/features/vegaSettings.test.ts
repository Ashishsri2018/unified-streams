import { describe, expect, it, vi } from 'vitest';
import {
  parseSettingsJson,
  SettingsManager,
} from '../../src/fleets/vega/providers/settings.js';
import type {
  KVStoreApi,
  LoggerLike,
  ProviderBundle,
  ProviderContextLike,
  SettingsSchemaField,
} from '../../src/fleets/vega/types.js';

class MemoryKv implements KVStoreApi {
  readonly values = new Map<string, unknown>();

  constructor(initial: Record<string, unknown> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.values.set(key, structuredClone(value));
    }
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    if (!this.values.has(key)) return undefined;
    return structuredClone(this.values.get(key)) as T;
  }

  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, structuredClone(value));
  }

  async delete(key: string): Promise<boolean> {
    return this.values.delete(key);
  }

  async keys(): Promise<string[]> {
    return [...this.values.keys()];
  }

  async clear(): Promise<void> {
    this.values.clear();
  }
}

function logger(): LoggerLike {
  const result: LoggerLike = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => result,
  };
  return result;
}

function manager(kv: MemoryKv, inlineJson: string): SettingsManager {
  return new SettingsManager({
    filePath: '/unused/provider-settings.json',
    inlineJson,
    kvStore: kv,
    logger: logger(),
  });
}

function bundle(fields: SettingsSchemaField[]): ProviderBundle {
  return {
    entry: {
      display_name: 'vega',
      value: 'vega',
      version: '1',
      disabled: false,
    },
    dir: '/unused/vega',
    modules: {
      settings: { getSettingsSchema: () => fields },
    },
  } as unknown as ProviderBundle;
}

describe('Vega settings manager', () => {
  it('deletes gateway-managed keys omitted from the derived settings', async () => {
    const kv = new MemoryKv({ febboxCookie: 'ui=stale', unrelated: true });
    const settings = manager(
      kv,
      JSON.stringify({ kv: {}, deleteKeys: ['febboxCookie'] }),
    );

    await settings.load();

    expect(await kv.get('febboxCookie')).toBeUndefined();
    expect(await kv.get('unrelated')).toBe(true);
  });

  it('leaves per-provider skipTimings keys alone without a global override', async () => {
    const kv = new MemoryKv({
      vega_skipTimings: false,
      torrentio_skipTimings: true,
    });

    await manager(kv, '{}').load();

    expect(await kv.get('vega_skipTimings')).toBe(false);
    expect(await kv.get('torrentio_skipTimings')).toBe(true);
  });

  it('re-applies skipTimings schema defaults but preserves other stored settings', async () => {
    const kv = new MemoryKv({
      vega_skipTimings: false,
      vega_quickDownload: false,
    });
    const settings = manager(kv, '{}');
    await settings.load();

    await settings.applySchemaDefaults(
      [
        bundle([
          { key: 'vega_skipTimings', defaultValue: true },
          { key: 'vega_quickDownload', defaultValue: true },
        ]),
      ],
      {} as ProviderContextLike,
    );

    expect(await kv.get('vega_skipTimings')).toBe(true);
    expect(await kv.get('vega_quickDownload')).toBe(false);
  });

  it('applies explicit global skipTimings values while honoring per-key overrides', async () => {
    const disabledKv = new MemoryKv({
      vega_skipTimings: true,
      other_skipTimings: true,
    });
    await manager(
      disabledKv,
      JSON.stringify({ skipTimings: false, kv: { vega_skipTimings: true } }),
    ).load();

    expect(await disabledKv.get('vega_skipTimings')).toBe(true);
    expect(await disabledKv.get('other_skipTimings')).toBe(false);

    const enabledKv = new MemoryKv({
      vega_skipTimings: false,
      other_skipTimings: false,
    });
    await manager(
      enabledKv,
      JSON.stringify({ skipTimings: true, kv: { vega_skipTimings: false } }),
    ).load();

    expect(await enabledKv.get('vega_skipTimings')).toBe(false);
    expect(await enabledKv.get('other_skipTimings')).toBe(true);
  });

  it('validates deleteKeys in provider settings JSON', () => {
    expect(
      parseSettingsJson('{"deleteKeys":["febboxCookie"]}', 'test'),
    ).toMatchObject({ deleteKeys: ['febboxCookie'] });
    expect(() =>
      parseSettingsJson('{"deleteKeys":[1]}', 'test'),
    ).toThrow('deleteKeys');
  });
});
