import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deriveAppToken, loadAppEnv } from '../../src/core/env.js';
import {
  applyRuntimeConfigToEnv,
  createRuntimeConfigStore,
  RuntimeConfigPatchSchema,
} from '../../src/core/runtimeConfig.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-config-'));
}

const EMPTY_ENV = {
  CLOUDFLARE_WORKER_URL: undefined,
  CLOUDFLARE_TOKEN: undefined,
  SEGMENT_PROXY_BASE_URL: undefined,
  SEGMENT_PROXY_TOKEN_TTL_MS: 3_600_000,
  MANIFEST_PROXY_SECRET: undefined,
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
      });
      expect(seeded).toEqual([
        'cloudflareWorkerUrl',
        'cloudflareToken',
        'segmentProxyBaseUrl',
        'manifestProxySecret',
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
        MANIFEST_PROXY_SECRET: 'env-secret',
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
      expect(resolved.managed).toEqual([
        'cloudflareWorkerUrl',
        'segmentProxyTokenTtlMs',
        'manifestProxySecret',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies managed values and clears stale Cloudflare derivations', () => {
    const env = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      CLOUDFLARE_WORKER_URL: 'https://old.example',
      CLOUDFLARE_TOKEN: 'old-token',
      SEGMENT_PROXY_BASE_URL: 'https://old-segments.example',
      MANIFEST_PROXY_SECRET: 'old-manifest-secret',
    });
    expect(env.CLOUDFLARE_LOG_ENDPOINT).toBe('https://old.example/v1/logs');

    const dir = tempDir();
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({
        cloudflareWorkerUrl: 'https://new.example',
        cloudflareToken: 'new-token',
        segmentProxyBaseUrl: null,
        segmentProxyTokenTtlMs: 120000,
        manifestProxySecret: null,
      });
      applyRuntimeConfigToEnv(env, store.resolve(env));

      expect(env.CLOUDFLARE_WORKER_URL).toBe('https://new.example');
      expect(env.CLOUDFLARE_TOKEN).toBe('new-token');
      expect(env.CLOUDFLARE_LOG_ENDPOINT).toBe('https://new.example/v1/logs');
      expect(env.CLOUDFLARE_SETTINGS_ENDPOINT).toBe('https://new.example');
      expect(env.CLOUDFLARE_LOG_TOKEN).toBe('new-token');
      expect(env.CLOUDFLARE_SETTINGS_TOKEN).toBe('new-token');
      expect(env.SEGMENT_PROXY_BASE_URL).toBeUndefined();
      expect(env.SEGMENT_PROXY_TOKEN_TTL_MS).toBe(120000);
      expect(env.MANIFEST_PROXY_SECRET).toBe(
        deriveAppToken('test_app_secret_value_1234567890', 'manifest'),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps segment rewriting disabled when a managed URL has no secret', () => {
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
});
