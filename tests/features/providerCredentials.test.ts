import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAppEnv } from '../../src/core/env.js';
import {
  applyProviderCredentials,
  createProviderCredentialsStore,
  migrateLegacyProviderCredentials,
  ProviderCredentialsPatchSchema,
} from '../../src/core/providerCredentials.js';

const EMPTY_ENV = {
  TMDB_API_KEY: undefined,
  FEBBOX_UI_COOKIE: undefined,
  GRAMCINEMA_TOKEN: undefined,
  KARTOONS_TOKEN: undefined,
};

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'provider-credentials-'));
}

describe('provider credentials store', () => {
  it('seeds from env once and persists with 0600 permissions', () => {
    const dir = tempDir();
    try {
      const store = createProviderCredentialsStore({ dataDir: dir });
      store.load();
      expect(store.hasFile()).toBe(false);

      const seeded = store.seedFromEnv({
        TMDB_API_KEY: ' tmdb_from_env ',
        FEBBOX_UI_COOKIE: 'ui=from_env',
        GRAMCINEMA_TOKEN: undefined,
        KARTOONS_TOKEN: '',
      });
      expect(seeded).toEqual(['tmdbApiKey', 'febboxUiCookie']);
      expect(store.hasFile()).toBe(true);

      const filePath = path.join(dir, 'provider-credentials.json');
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
      const persisted = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      expect(persisted.version).toBe(1);
      expect(persisted.tmdbApiKey).toBe('tmdb_from_env');
      expect(persisted.febboxUiCookie).toBe('ui=from_env');

      const repeated = store.seedFromEnv({ TMDB_API_KEY: 'new_env_value' });
      expect(repeated).toEqual([]);
      expect(store.resolve({ TMDB_API_KEY: 'new_env_value' }).values.tmdbApiKey).toBe(
        'tmdb_from_env',
      );

      const reloaded = createProviderCredentialsStore({ dataDir: dir });
      reloaded.load();
      expect(reloaded.resolve(EMPTY_ENV).values.tmdbApiKey).toBe('tmdb_from_env');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lets file values win, falls back to env for missing fields, and clears with null', () => {
    const dir = tempDir();
    try {
      const store = createProviderCredentialsStore({ dataDir: dir });
      store.load();
      store.update({ tmdbApiKey: 'file_tmdb' });

      const resolved = store.resolve({
        TMDB_API_KEY: 'env_tmdb',
        FEBBOX_UI_COOKIE: undefined,
        GRAMCINEMA_TOKEN: 'env_gram',
        KARTOONS_TOKEN: undefined,
      });
      expect(resolved.values.tmdbApiKey).toBe('file_tmdb');
      expect(resolved.status.fields.tmdbApiKey).toEqual({
        configured: true,
        source: 'file',
      });
      expect(resolved.values.gramCinemaToken).toBe('env_gram');
      expect(resolved.status.fields.gramCinemaToken).toEqual({
        configured: true,
        source: 'env',
      });
      expect(resolved.values.febboxUiCookie).toBeUndefined();
      expect(resolved.status.fields.febboxUiCookie).toEqual({
        configured: false,
        source: 'unset',
      });

      store.update({ tmdbApiKey: null });
      const cleared = store.resolve({ TMDB_API_KEY: 'env_tmdb' });
      expect(cleared.values.tmdbApiKey).toBeUndefined();
      expect(cleared.status.fields.tmdbApiKey).toEqual({
        configured: false,
        source: 'cleared',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies resolved credentials to AppEnv', () => {
    const env = loadAppEnv({
      TMDB_API_KEY: 'env_tmdb',
      FEBBOX_UI_COOKIE: 'ui=env',
      GRAMCINEMA_TOKEN: 'env_gram',
      KARTOONS_TOKEN: 'env_kartoons',
    });
    applyProviderCredentials(env, {
      tmdbApiKey: undefined,
      febboxUiCookie: 'ui=file',
      gramCinemaToken: undefined,
      kartoonsToken: 'file_kartoons',
    });
    expect(env.TMDB_API_KEY).toBeUndefined();
    expect(env.FEBBOX_UI_COOKIE).toBe('ui=file');
    expect(env.GRAMCINEMA_TOKEN).toBeUndefined();
    expect(env.KARTOONS_TOKEN).toBe('file_kartoons');
  });

  it('ignores malformed files and keeps env fallback available', () => {
    const dir = tempDir();
    try {
      fs.writeFileSync(path.join(dir, 'provider-credentials.json'), '{not json', 'utf8');
      const warnings: string[] = [];
      const store = createProviderCredentialsStore({
        dataDir: dir,
        onWarning: (message) => warnings.push(message),
      });
      store.load();
      expect(warnings).toHaveLength(1);
      expect(store.resolve({ TMDB_API_KEY: 'env_tmdb' }).values.tmdbApiKey).toBe(
        'env_tmdb',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates credential patches', () => {
    expect(
      ProviderCredentialsPatchSchema.safeParse({ tmdbApiKey: '  key  ' }).success,
    ).toBe(true);
    expect(
      ProviderCredentialsPatchSchema.parse({ tmdbApiKey: '  key  ' }).tmdbApiKey,
    ).toBe('key');
    expect(
      ProviderCredentialsPatchSchema.safeParse({ tmdbApiKey: 'line\nbreak' }).success,
    ).toBe(false);
    expect(ProviderCredentialsPatchSchema.parse({ tmdbApiKey: '' }).tmdbApiKey).toBeNull();
  });
  it('migrates and strips credentials from legacy settings JSON', () => {
    const dir = tempDir();
    try {
      const store = createProviderCredentialsStore({ dataDir: dir });
      store.load();
      const env = loadAppEnv({
        PROVIDER_SETTINGS_JSON: JSON.stringify({
          vega: {
            kv: {
              febboxCookie: 'ui=legacy_febbox',
              kartoons_device_session: { token: 'legacy_kartoons', deviceId: 'd1' },
            },
          },
          nuvio: { fjoral: { cinemaTvToken: 'gc_session=legacy_provider' } },
        }),
        SCRAPER_SETTINGS_JSON: JSON.stringify({
          fjoral: { cinemaTvToken: 'legacy_scraper', enable720p: false },
          other: { keep: true },
        }),
      });

      const result = migrateLegacyProviderCredentials(store, env);
      expect(result.migrated).toEqual(['febboxUiCookie', 'gramCinemaToken', 'kartoonsToken']);
      expect(result.stripped).toEqual(['febboxUiCookie', 'kartoonsToken', 'gramCinemaToken']);
      expect(JSON.parse(env.PROVIDER_SETTINGS_JSON ?? '{}')).toEqual({
        vega: { kv: { kartoons_device_session: { deviceId: 'd1' } } },
        nuvio: { fjoral: {} },
      });
      expect(JSON.parse(env.SCRAPER_SETTINGS_JSON ?? '{}')).toEqual({
        fjoral: { enable720p: false },
        other: { keep: true },
      });

      const resolved = store.resolve(EMPTY_ENV);
      expect(resolved.values.febboxUiCookie).toBe('ui=legacy_febbox');
      expect(resolved.values.gramCinemaToken).toBe('legacy_scraper');
      expect(resolved.values.kartoonsToken).toBe('legacy_kartoons');
      expect(resolved.status.fields.febboxUiCookie.source).toBe('file');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('strips empty legacy credential keys without migrating them', () => {
    const dir = tempDir();
    try {
      const store = createProviderCredentialsStore({ dataDir: dir });
      store.load();
      const env = loadAppEnv({
        PROVIDER_SETTINGS_JSON: JSON.stringify({ vega: { kv: { febboxCookie: '' } } }),
        SCRAPER_SETTINGS_JSON: JSON.stringify({ fjoral: { cinemaTvToken: '   ' } }),
      });

      const result = migrateLegacyProviderCredentials(store, env);
      expect(result.migrated).toEqual([]);
      expect(result.stripped).toEqual(['febboxUiCookie', 'gramCinemaToken']);
      expect(JSON.parse(env.PROVIDER_SETTINGS_JSON ?? '{}')).toEqual({
        vega: { kv: {} },
      });
      expect(JSON.parse(env.SCRAPER_SETTINGS_JSON ?? '{}')).toEqual({ fjoral: {} });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not migrate legacy credentials over an explicit clear or dedicated env value', () => {
    const dir = tempDir();
    try {
      const store = createProviderCredentialsStore({ dataDir: dir });
      store.load();
      store.update({ gramCinemaToken: null });

      const env = loadAppEnv({
        FEBBOX_UI_COOKIE: 'ui=dedicated',
        PROVIDER_SETTINGS_JSON: JSON.stringify({
          vega: { kv: { febboxCookie: 'ui=legacy' } },
          nuvio: { fjoral: { cinemaTvToken: 'legacy_provider' } },
        }),
      });

      const result = migrateLegacyProviderCredentials(store, env);
      expect(result.migrated).toEqual([]);
      expect(result.stripped).toEqual(['febboxUiCookie', 'gramCinemaToken']);
      expect(env.FEBBOX_UI_COOKIE).toBe('ui=dedicated');
      expect(store.get().values.febboxUiCookie).toBeUndefined();
      expect(store.resolve(env).status.fields.gramCinemaToken).toEqual({
        configured: false,
        source: 'cleared',
      });
      expect(store.resolve(env).values.febboxUiCookie).toBe('ui=dedicated');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

});
