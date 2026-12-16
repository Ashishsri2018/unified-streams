import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAppEnv } from '../../src/core/env.js';
import {
  applyRuntimeConfigToEnv,
  createRuntimeConfigStore,
  DEFAULT_LOG_SINK,
  DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS,
  RuntimeConfigPatchSchema,
  timeoutConfigError,
} from '../../src/core/runtimeConfig.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-config-'));
}

const EMPTY_ENV = {
  CLOUDFLARE_WORKER_URL: undefined,
  CLOUDFLARE_TOKEN: undefined,
  SEGMENT_PROXY_BASE_URL: undefined,
  SEGMENT_PROXY_TOKEN_TTL_MS: 3_600_000,
  MANIFEST_PROXY_TOKEN_TTL_MS: 21_600_000,
  MANIFEST_PROXY_SECRET: undefined,
  LOG_SINK: DEFAULT_LOG_SINK as 'stdout' | 'cloudflare',
};

describe('runtime config store', () => {
  it('seeds non-secret and explicit secret env values once with 0600 permissions', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      expect(store.hasFile()).toBe(false);

      const seeded = store.seedFromEnv({
        CLOUDFLARE_WORKER_URL: 'https://cf.example',
        CLOUDFLARE_TOKEN: 'cf-token',
        SEGMENT_PROXY_BASE_URL: 'https://segments.example',
        MANIFEST_PROXY_SECRET: 'explicit-manifest-secret',
        LOG_SINK: 'cloudflare',
      });
      expect(seeded).toEqual([
        'cloudflareWorkerUrl',
        'cloudflareToken',
        'segmentProxyBaseUrl',
        'manifestProxySecret',
        'logSink',
      ]);

      const filePath = path.join(dir, 'runtime-config.json');
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
      const persisted = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      expect(persisted.version).toBe(1);
      expect(persisted.cloudflareWorkerUrl).toBe('https://cf.example');
      expect(persisted.manifestProxySecret).toBe('explicit-manifest-secret');

      expect(
        store.seedFromEnv({
          CLOUDFLARE_WORKER_URL: 'https://new.example',
          CLOUDFLARE_TOKEN: 'new-token',
          SEGMENT_PROXY_BASE_URL: undefined,
          MANIFEST_PROXY_SECRET: undefined,
          LOG_SINK: 'stdout',
        }),
      ).toEqual([]);
      expect(
        store.resolve({
          ...EMPTY_ENV,
          CLOUDFLARE_WORKER_URL: 'https://new.example',
        }).values.cloudflareWorkerUrl,
      ).toBe('https://cf.example');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not seed a manifest secret when it was derived rather than explicit', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      const seeded = store.seedFromEnv({
        CLOUDFLARE_WORKER_URL: undefined,
        CLOUDFLARE_TOKEN: undefined,
        SEGMENT_PROXY_BASE_URL: undefined,
        MANIFEST_PROXY_SECRET: 'derived-looking-token',
        LOG_SINK: 'stdout',
      });
      expect(seeded).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lets file values win, falls back to env, and clears stored values', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({
        cloudflareWorkerUrl: 'https://file.example',
        segmentProxyTokenTtlMs: 120000,
        manifestProxySecret: null,
      });

      const resolved = store.resolve({
        CLOUDFLARE_WORKER_URL: 'https://env.example',
        CLOUDFLARE_TOKEN: 'env-token',
        SEGMENT_PROXY_BASE_URL: 'https://segments.example',
        SEGMENT_PROXY_TOKEN_TTL_MS: 3_600_000,
        MANIFEST_PROXY_TOKEN_TTL_MS: 21_600_000,
        MANIFEST_PROXY_SECRET: 'env-secret',
        LOG_SINK: 'stdout',
      });
      expect(resolved.values.cloudflareWorkerUrl).toBe('https://file.example');
      expect(resolved.values.cloudflareToken).toBe('env-token');
      expect(resolved.values.segmentProxyTokenTtlMs).toBe(120000);
      expect(resolved.status.fields.cloudflareWorkerUrl).toEqual({
        configured: true,
        source: 'file',
      });
      expect(resolved.status.fields.cloudflareToken).toEqual({
        configured: true,
        source: 'env',
      });
      expect(resolved.status.fields.segmentProxyTokenTtlMs).toEqual({
        configured: true,
        source: 'file',
        value: 120000,
      });
      expect(resolved.values.manifestProxySecret).toBeUndefined();
      expect(resolved.status.fields.manifestProxySecret).toEqual({
        configured: false,
        source: 'cleared',
      });
      expect(resolved.values.manifestProxyTokenTtlMs).toBe(21_600_000);
      expect(resolved.status.fields.logSink).toEqual({ configured: true, source: 'env' });
      expect(resolved.managed).toEqual([
        'cloudflareWorkerUrl',
        'segmentProxyTokenTtlMs',
        'manifestProxySecret',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies managed values without legacy Cloudflare derivations', () => {
    const env = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      CLOUDFLARE_WORKER_URL: 'https://old.example',
      CLOUDFLARE_TOKEN: 'old-token',
      SEGMENT_PROXY_BASE_URL: 'https://old-segments.example',
      MANIFEST_PROXY_SECRET: 'old-manifest-secret',
    });
    expect(env.CLOUDFLARE_WORKER_URL).toBe('https://old.example');

    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({
        cloudflareWorkerUrl: 'https://new.example',
        cloudflareToken: 'new-token',
        segmentProxyBaseUrl: null,
        segmentProxyTokenTtlMs: 120000,
        manifestProxyTokenTtlMs: 120000,
        manifestProxySecret: null,
        logSink: 'cloudflare',
      });
      applyRuntimeConfigToEnv(env, store.resolve(env));

      expect(env.CLOUDFLARE_WORKER_URL).toBe('https://new.example');
      expect(env.CLOUDFLARE_TOKEN).toBe('new-token');
      expect(env.SEGMENT_PROXY_BASE_URL).toBeUndefined();
      expect(env.SEGMENT_PROXY_TOKEN_TTL_MS).toBe(120000);
      expect(env.MANIFEST_PROXY_TOKEN_TTL_MS).toBe(120000);
      expect(env.LOG_SINK).toBe('cloudflare');
      expect(env.MANIFEST_PROXY_SECRET).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not reuse an APP_SECRET-derived manifest token when segments are enabled', () => {
    const env = loadAppEnv({ APP_SECRET: 'test_app_secret_value_1234567890' });
    expect(env.MANIFEST_PROXY_SECRET).toBeDefined();
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({ segmentProxyBaseUrl: 'https://segments.example' });
      applyRuntimeConfigToEnv(env, store.resolve(env));
      expect(env.SEGMENT_PROXY_BASE_URL).toBe('https://segments.example');
      expect(env.MANIFEST_PROXY_SECRET).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps segment rewriting and manifest derivation disabled when a managed secret is cleared', () => {
    const env = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      MANIFEST_PROXY_SECRET: 'old-manifest-secret',
    });
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({
        segmentProxyBaseUrl: 'https://segments.example',
        manifestProxySecret: null,
      });
      applyRuntimeConfigToEnv(env, store.resolve(env));
      expect(env.SEGMENT_PROXY_BASE_URL).toBe('https://segments.example');
      expect(env.MANIFEST_PROXY_SECRET).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores malformed files and validates updates', () => {
    const dir = tempDir();
    try {
      fs.writeFileSync(path.join(dir, 'runtime-config.json'), '{bad', 'utf8');
      const warnings: string[] = [];
      const store = createRuntimeConfigStore({
        dataDir: dir,
        onWarning: (message) => warnings.push(message),
      });
      store.load();
      expect(warnings).toHaveLength(1);
      expect(store.resolve(EMPTY_ENV).values.cloudflareWorkerUrl).toBeUndefined();

      expect(
        RuntimeConfigPatchSchema.safeParse({ cloudflareWorkerUrl: 'http://insecure.example' })
          .success,
      ).toBe(false);
      expect(
        RuntimeConfigPatchSchema.safeParse({ segmentProxyBaseUrl: 'https://seg.example/path' })
          .success,
      ).toBe(false);
      expect(
        RuntimeConfigPatchSchema.safeParse({ segmentProxyTokenTtlMs: '1000' }).success,
      ).toBe(false);
      expect(
        RuntimeConfigPatchSchema.parse({ segmentProxyTokenTtlMs: '120000' })
          .segmentProxyTokenTtlMs,
      ).toBe(120000);
      expect(
        RuntimeConfigPatchSchema.parse({ cloudflareToken: '  token  ' }).cloudflareToken,
      ).toBe('token');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an explicit manifest clear authoritative without segment rewriting', () => {
    const env = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      MANIFEST_PROXY_SECRET: 'old-manifest-secret',
    });
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({ manifestProxySecret: null });
      applyRuntimeConfigToEnv(env, store.resolve(env));
      expect(env.MANIFEST_PROXY_SECRET).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates log sink and manifest TTL updates', () => {
    expect(RuntimeConfigPatchSchema.parse({ logSink: 'cloudflare' }).logSink).toBe('cloudflare');
    expect(RuntimeConfigPatchSchema.safeParse({ logSink: 'file' }).success).toBe(false);
    expect(RuntimeConfigPatchSchema.parse({ manifestProxyTokenTtlMs: '120000' }).manifestProxyTokenTtlMs).toBe(120000);
    expect(RuntimeConfigPatchSchema.safeParse({ manifestProxyTokenTtlMs: '1000' }).success).toBe(false);
    expect(DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS).toBe(21_600_000);
  });

  it('stores and applies residential proxy settings', () => {
    const env = loadAppEnv({});
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({
        residentialProxyEnabled: true,
        residentialProxyUrl: 'http://proxy.example:3128',
        residentialProxyUsername: 'proxy-user',
        residentialProxyPassword: 'proxy-pass',
        residentialProxyHosts: 'hubcloud.cx,gdflix.',
        residentialProxyTimeoutMs: 5000,
      });

      const resolution = store.resolve(env);
      expect(resolution.values.residentialProxyEnabled).toBe(true);
      expect(resolution.values.residentialProxyUrl).toBe('http://proxy.example:3128');
      expect(resolution.values.residentialProxyHosts).toBe('hubcloud.cx,gdflix.');
      expect(resolution.values.residentialProxyTimeoutMs).toBe(5000);

      applyRuntimeConfigToEnv(env, resolution);
      expect(env.RESIDENTIAL_PROXY_ENABLED).toBe(true);
      expect(env.RESIDENTIAL_PROXY_URL).toBe('http://proxy.example:3128');
      expect(env.RESIDENTIAL_PROXY_USERNAME).toBe('proxy-user');
      expect(env.RESIDENTIAL_PROXY_PASSWORD).toBe('proxy-pass');
      expect(env.RESIDENTIAL_PROXY_HOSTS).toBe('hubcloud.cx,gdflix.');
      expect(env.RESIDENTIAL_PROXY_TIMEOUT_MS).toBe(5000);

      store.update({ residentialProxyEnabled: null, residentialProxyUrl: null });
      applyRuntimeConfigToEnv(env, store.resolve(env));
      expect(env.RESIDENTIAL_PROXY_ENABLED).toBe(false);
      expect(env.RESIDENTIAL_PROXY_URL).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves manifestProxyKeyAccess default-on with env/stored/cleared overrides', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      expect(store.resolve(loadAppEnv({})).values.manifestProxyKeyAccess).toBe(true);
      expect(
        store.resolve(loadAppEnv({ MANIFEST_PROXY_KEY_ACCESS: 'false' })).values
          .manifestProxyKeyAccess,
      ).toBe(false);

      store.update({ manifestProxyKeyAccess: false });
      expect(store.resolve(loadAppEnv({})).values.manifestProxyKeyAccess).toBe(false);
      const env = loadAppEnv({});
      applyRuntimeConfigToEnv(env, store.resolve(env));
      expect(env.MANIFEST_PROXY_KEY_ACCESS).toBe(false);

      store.update({ manifestProxyKeyAccess: null });
      expect(store.resolve(loadAppEnv({})).values.manifestProxyKeyAccess).toBeUndefined();
      expect(
        RuntimeConfigPatchSchema.parse({ manifestProxyKeyAccess: 'off' }).manifestProxyKeyAccess,
      ).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates residential proxy patches', () => {
    expect(
      RuntimeConfigPatchSchema.parse({ residentialProxyEnabled: 'true' }).residentialProxyEnabled,
    ).toBe(true);
    expect(
      RuntimeConfigPatchSchema.parse({ residentialProxyEnabled: 'off' }).residentialProxyEnabled,
    ).toBe(false);
    expect(
      RuntimeConfigPatchSchema.safeParse({ residentialProxyUrl: 'http://user:pass@proxy.example:3128' })
        .success,
    ).toBe(false);
    expect(
      RuntimeConfigPatchSchema.safeParse({ residentialProxyUrl: 'http://proxy.example:3128/path' })
        .success,
    ).toBe(false);
    expect(
      RuntimeConfigPatchSchema.parse({ residentialProxyTimeoutMs: '5000' }).residentialProxyTimeoutMs,
    ).toBe(5000);
  });
});

describe('timeout ordering fallbacks', () => {
  const fallbacks = {
    backendTimeoutMs: 30000,
    searchTimeoutMs: 10000,
    httpTimeoutMs: 20000,
  };

  it('drops remote timeout overrides that conflict with env fallbacks', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      const dropped = store.replaceFromRemote(
        {
          searchTimeoutMs: 40000,
          httpTimeoutMs: 25000,
          logSink: 'cloudflare',
        },
        fallbacks,
      );
      expect(dropped.values.searchTimeoutMs).toBeUndefined();
      expect(dropped.values.httpTimeoutMs).toBeUndefined();
      expect(dropped.values.backendTimeoutMs).toBeUndefined();
      expect(dropped.values.logSink).toBe('cloudflare');

      const droppedBackend = store.replaceFromRemote(
        { backendTimeoutMs: 9000, httpTimeoutMs: 5000 },
        fallbacks,
      );
      expect(droppedBackend.values.backendTimeoutMs).toBeUndefined();
      expect(droppedBackend.values.httpTimeoutMs).toBeUndefined();

      const kept = store.replaceFromRemote(
        { backendTimeoutMs: 60000, searchTimeoutMs: 20000, httpTimeoutMs: 25000 },
        fallbacks,
      );
      expect(kept.values.backendTimeoutMs).toBe(60000);
      expect(kept.values.searchTimeoutMs).toBe(20000);
      expect(kept.values.httpTimeoutMs).toBe(25000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops conflicting remote timeout overrides without fallbacks', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      const dropped = store.replaceFromRemote({
        backendTimeoutMs: 5000,
        searchTimeoutMs: 6000,
        httpTimeoutMs: 4000,
      });
      expect(dropped.values.backendTimeoutMs).toBeUndefined();
      expect(dropped.values.searchTimeoutMs).toBeUndefined();
      expect(dropped.values.httpTimeoutMs).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows restoring the baseline env defaults even when they violate the http <= backend constraint', () => {
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.replaceFromRemote(
        { backendTimeoutMs: 9000 },
        { backendTimeoutMs: 12000, searchTimeoutMs: 10000, httpTimeoutMs: 20000 },
      );
      expect(store.get().values.backendTimeoutMs).toBeUndefined();

      store.update({ logSink: 'cloudflare' });
      expect(
        timeoutConfigError(
          { backendTimeoutMs: 12000, searchTimeoutMs: 10000, httpTimeoutMs: 20000 },
          {},
        ),
      ).toBeUndefined();
      expect(
        timeoutConfigError(
          { backendTimeoutMs: 12000, searchTimeoutMs: 10000, httpTimeoutMs: 20000 },
          { backendTimeoutMs: true },
        ),
      ).toContain('httpTimeoutMs');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes env timeout fallbacks in runtime config status', () => {
    const env = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      BACKEND_TIMEOUT_MS: '45000',
      SEARCH_TIMEOUT_MS: '30000',
      HTTP_TIMEOUT_MS: '25000',
    });
    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({ backendTimeoutMs: 90000 });
      const resolved = store.resolve(env);
      expect(resolved.status.fields.backendTimeoutMs).toMatchObject({
        configured: true,
        source: 'file',
        value: 90000,
        fallbackValue: 45000,
      });
      expect(resolved.status.fields.searchTimeoutMs).toMatchObject({
        configured: true,
        source: 'env',
        value: 30000,
        fallbackValue: 30000,
      });
      expect(resolved.status.fields.httpTimeoutMs).toMatchObject({
        configured: true,
        source: 'env',
        value: 25000,
        fallbackValue: 25000,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
