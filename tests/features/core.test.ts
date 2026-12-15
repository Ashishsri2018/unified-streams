import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isProviderEnabled, selectEnabledProviders, findDepartedProviderIds } from '../../src/core/policy.js';
import { CircuitBreaker, clampTimeout } from '../../src/core/concurrency.js';
import { deriveFleetEnv, loadAppEnv, resolveSnapshotDir } from '../../src/core/env.js';
import {
  applyRuntimeConfigToEnv,
  createRuntimeConfigStore,
} from '../../src/core/runtimeConfig.js';
import { readDataDirUsage } from '../../src/core/systemDisk.js';
import { loadConfig as loadNuvioConfig } from '../../src/fleets/nuvio/config.js';
import { loadConfig as loadVegaConfig } from '../../src/fleets/vega/config.js';

describe('provider policy and concurrency', () => {
  it('enforces shared allow and deny provider selection', () => {
    expect(isProviderEnabled('vidrock', { enabled: ['vidrock', 'desiflix'], disabled: [] })).toBe(true);
    expect(isProviderEnabled('unknown', { enabled: ['vidrock', 'desiflix'], disabled: [] })).toBe(false);
    expect(isProviderEnabled('moviesdrive', { enabled: [], disabled: ['moviesdrive'] })).toBe(false);
    expect(isProviderEnabled('vidrock', { enabled: [], disabled: ['moviesdrive'] })).toBe(true);
    expect(isProviderEnabled('vidrock', { enabled: [], disabled: ['*'] })).toBe(false);
    expect(isProviderEnabled('VIDROCK', { enabled: ['vidrock'], disabled: [] })).toBe(true);
    expect(isProviderEnabled('vidrock', { enabled: [], disabled: ['VIDROCK'] })).toBe(false);

    const entries = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(
      selectEnabledProviders(entries, { enabled: [], disabled: ['b'] }, (entry) => entry.id),
    ).toEqual([{ id: 'a' }, { id: 'c' }]);
  });

  it('detects configured providers that vanished from the upstream manifest', () => {
    const previous = ['sylphera', 'kethrax', 'novus'];
    const current = ['dexter', 'kethrax', 'novus'];
    expect(
      findDepartedProviderIds(previous, current, {
        enabled: [],
        disabled: ['sylphera', 'novus', 'torrentio'],
      }),
    ).toEqual(['sylphera']);
  });

  it('ignores providers that were never configured or never existed', () => {
    expect(
      findDepartedProviderIds(['sylphera', 'torrentio'], ['dexter'], {
        enabled: ['novus'],
        disabled: [],
      }),
    ).toEqual([]);
  });

  it('circuit breaker transitions between closed, open, and half-open', () => {
    const breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 100 });
    expect(breaker.getState()).toBe('closed');
    expect(breaker.canExecute()).toBe(true);

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.getState()).toBe('closed');

    breaker.recordFailure(); // 3rd failure opens circuit
    expect(breaker.getState()).toBe('open');
    expect(breaker.canExecute()).toBe(false);

    // empty outcome resets failures per spec
    breaker.recordEmpty();
    expect(breaker.getState()).toBe('closed');
  });

  it('clamps timeouts safely against remaining global deadline', () => {
    const res1 = clampTimeout(5000, 10000, 200);
    expect(res1.effectiveTimeoutMs).toBe(4800);
    expect(res1.shouldSkip).toBe(false);

    const res2 = clampTimeout(250, 10000, 200);
    expect(res2.shouldSkip).toBe(true);
  });

  it('forwards GITHUB_TOKEN to every fleet worker', () => {
    const appEnv = loadAppEnv({ GITHUB_TOKEN: 'ghp_test_token_123' });
    expect(deriveFleetEnv(appEnv, 'sa7', 7001).GITHUB_TOKEN).toBe('ghp_test_token_123');
    expect(deriveFleetEnv(appEnv, 'nuvio', 7002).GITHUB_TOKEN).toBe('ghp_test_token_123');
    expect(deriveFleetEnv(appEnv, 'vega', 7003).GITHUB_TOKEN).toBe('ghp_test_token_123');
  });

  it('forwards HTTP_TIMEOUT_MS to every fleet worker and caps the vega stream timeout by it', () => {
    const appEnv = loadAppEnv({ HTTP_TIMEOUT_MS: '25000', BACKEND_TIMEOUT_MS: '45000' });
    expect(deriveFleetEnv(appEnv, 'sa7', 7001).HTTP_TIMEOUT_MS).toBe('25000');
    expect(deriveFleetEnv(appEnv, 'nuvio', 7002).HTTP_TIMEOUT_MS).toBe('25000');
    expect(deriveFleetEnv(appEnv, 'vega', 7003).HTTP_TIMEOUT_MS).toBe('25000');
    expect(deriveFleetEnv(appEnv, 'vega', 7003).STREAM_TIMEOUT_MS).toBe('25000');
  });

  it('routes provider snapshots to SNAPSHOT_DIR and keeps fleet stores in DATA_DIR', () => {
    const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-env-'));
    try {
      // SA7 paths are only exported when a manifest exists at the target.
      const sa7Root = path.join(snapshotDir, 'sa7', 'cb-providers');
      fs.mkdirSync(path.join(sa7Root, 'providers'), { recursive: true });
      fs.writeFileSync(path.join(sa7Root, 'manifest.json'), '{}');

      const appEnv = loadAppEnv({ DATA_DIR: '/data-volume', SNAPSHOT_DIR: snapshotDir });
      expect(resolveSnapshotDir(appEnv)).toBe(snapshotDir);

      const sa7 = deriveFleetEnv(appEnv, 'sa7', 7001);
      expect(sa7.PROVIDER_DIR).toBe(path.join(snapshotDir, 'sa7', 'cb-providers', 'providers'));
      expect(sa7.PROVIDER_MANIFEST).toBe(path.join(sa7Root, 'manifest.json'));
      expect(sa7.DATA_DIR).toBe('/data-volume/sa7');

      const nuvio = deriveFleetEnv(appEnv, 'nuvio', 7002);
      expect(nuvio.NUVIO_CACHE_DIR).toBe(path.join(snapshotDir, 'nuvio'));

      const vega = deriveFleetEnv(appEnv, 'vega', 7003);
      expect(vega.PROVIDER_ROOT_DIR).toBe(
        path.join(snapshotDir, 'vega', 'providers', 'Zenda-Cross'),
      );
      // kv.json/cookies.json live under the worker DATA_DIR, i.e. the volume.
      expect(vega.DATA_DIR).toBe('/data-volume/vega');
    } finally {
      fs.rmSync(snapshotDir, { recursive: true, force: true });
    }
  });

  it('falls back to DATA_DIR for snapshots when SNAPSHOT_DIR is unset', () => {
    const appEnv = loadAppEnv({ DATA_DIR: '/data-volume', SNAPSHOT_DIR: '   ' });
    expect(resolveSnapshotDir(appEnv)).toBe('/data-volume');
    expect(deriveFleetEnv(appEnv, 'nuvio', 7002).NUVIO_CACHE_DIR).toBe('/data-volume/nuvio');
    expect(deriveFleetEnv(appEnv, 'vega', 7003).PROVIDER_ROOT_DIR).toBe(
      '/data-volume/vega/providers/Zenda-Cross',
    );
  });

  it('forwards NUVIO_SOURCE and NUVIO_BRANCH to the nuvio worker', () => {
    const appEnv = loadAppEnv({ NUVIO_SOURCE: 'eclipsia/nuvio-plugin', NUVIO_BRANCH: 'pages' });
    const nuvioEnv = deriveFleetEnv(appEnv, 'nuvio', 7002);
    expect(nuvioEnv.NUVIO_SOURCE).toBe('eclipsia/nuvio-plugin');
    expect(nuvioEnv.NUVIO_BRANCH).toBe('pages');
  });

  it('omits NUVIO_BRANCH so the nuvio worker resolves the repo default branch', () => {
    const appEnv = loadAppEnv({ NUVIO_BRANCH: '   ' });
    expect(deriveFleetEnv(appEnv, 'nuvio', 7002).NUVIO_BRANCH).toBeUndefined();
  });

  it('forwards VEGA_SOURCE and VEGA_BRANCH to the vega worker', () => {
    const appEnv = loadAppEnv({
      VEGA_SOURCE: 'owner/vega',
      VEGA_BRANCH: 'trunk',
    });
    const vegaEnv = deriveFleetEnv(appEnv, 'vega', 7003);
    expect(vegaEnv.PROVIDER_SOURCE).toBe('owner/vega');
    expect(vegaEnv.PROVIDER_BRANCH).toBe('trunk');
  });

  it('omits VEGA_BRANCH so the vega worker resolves the repo default branch', () => {
    const appEnv = loadAppEnv({ VEGA_BRANCH: '' });
    expect(deriveFleetEnv(appEnv, 'vega', 7003).PROVIDER_BRANCH).toBeUndefined();
  });

  it('derives distinct role tokens from APP_SECRET', () => {
    const appEnv = loadAppEnv({ APP_SECRET: 'test_app_secret_value_1234567890' });
    expect(appEnv.ADMIN_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(appEnv.INTERNAL_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(appEnv.MANIFEST_PROXY_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([appEnv.ADMIN_TOKEN, appEnv.INTERNAL_TOKEN, appEnv.MANIFEST_PROXY_SECRET]).size).toBe(3);

    const repeat = loadAppEnv({ APP_SECRET: 'test_app_secret_value_1234567890' });
    expect(repeat.ADMIN_TOKEN).toBe(appEnv.ADMIN_TOKEN);

    const sa7Env = deriveFleetEnv(appEnv, 'sa7', 7001);
    expect(sa7Env.INTERNAL_TOKEN).toBe(appEnv.INTERNAL_TOKEN);
  });

  it('ignores removed ADMIN_TOKEN and INTERNAL_TOKEN overrides', () => {
    const appEnv = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      ADMIN_TOKEN: 'legacy-admin-token',
      INTERNAL_TOKEN: 'legacy-internal-token',
    });
    expect(appEnv.ADMIN_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(appEnv.INTERNAL_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(appEnv.ADMIN_TOKEN).not.toBe('legacy-admin-token');
    expect(appEnv.INTERNAL_TOKEN).not.toBe('legacy-internal-token');
    expect(appEnv.MANIFEST_PROXY_SECRET).toMatch(/^[0-9a-f]{64}$/);
  });

  it('requires an explicit manifest secret when segment proxying is enabled', () => {
    const appEnv = loadAppEnv({
      APP_SECRET: 'test_app_secret_value_1234567890',
      SEGMENT_PROXY_BASE_URL: 'https://segments.example',
    });
    expect(appEnv.MANIFEST_PROXY_SECRET).toBeUndefined();
  });

  it('keeps one Cloudflare Worker URL and token', () => {
    const appEnv = loadAppEnv({
      CLOUDFLARE_WORKER_URL: 'https://cf.example',
      CLOUDFLARE_TOKEN: 'cf_test_token',
    });
    expect(appEnv.CLOUDFLARE_WORKER_URL).toBe('https://cf.example');
    expect(appEnv.CLOUDFLARE_TOKEN).toBe('cf_test_token');
    expect(appEnv).not.toHaveProperty('CLOUDFLARE_LOG_ENDPOINT');
    expect(appEnv).not.toHaveProperty('CLOUDFLARE_SETTINGS_ENDPOINT');
  });

  it('derives vega env with febboxCookie from FEBBOX_UI_COOKIE', () => {
    const appEnv = loadAppEnv({
      FEBBOX_UI_COOKIE: 'ui=test_jwt_cookie_token_123',
    });
    const vegaEnv = deriveFleetEnv(appEnv, 'vega', 7003);
    expect(vegaEnv.PROVIDER_SETTINGS_JSON).toBeDefined();
    const parsed = JSON.parse(vegaEnv.PROVIDER_SETTINGS_JSON);
    expect(parsed.kv).toBeDefined();
    expect(parsed.kv.febboxCookie).toBe('ui=test_jwt_cookie_token_123');

    // Also handles token without leading ui=
    const appEnv2 = loadAppEnv({
      FEBBOX_UI_COOKIE: 'raw_jwt_cookie_token_456',
    });
    const vegaEnv2 = deriveFleetEnv(appEnv2, 'vega', 7003);
    const parsed2 = JSON.parse(vegaEnv2.PROVIDER_SETTINGS_JSON);
    expect(parsed2.kv.febboxCookie).toBe('ui=raw_jwt_cookie_token_456');
  });

  it('derives nuvio env with pynvix uiToken from FEBBOX_UI_COOKIE', () => {
    const appEnv = loadAppEnv({
      FEBBOX_UI_COOKIE: 'ui=test_jwt_cookie_token_123',
      SCRAPER_SETTINGS_JSON: JSON.stringify({
        pynvix: { apiBase: 'https://proxy.example/api/media' },
      }),
    });
    const nuvioEnv = deriveFleetEnv(appEnv, 'nuvio', 7002);
    expect(nuvioEnv.SCRAPER_SETTINGS_JSON).toBeDefined();
    const parsed = JSON.parse(nuvioEnv.SCRAPER_SETTINGS_JSON);
    expect(parsed.pynvix.uiToken).toBe('ui=test_jwt_cookie_token_123');
    expect(parsed.pynvix.apiBase).toBe('https://proxy.example/api/media');

    const appEnv2 = loadAppEnv({
      FEBBOX_UI_COOKIE: 'raw_jwt_cookie_token_456',
    });
    const nuvioEnv2 = deriveFleetEnv(appEnv2, 'nuvio', 7002);
    const parsed2 = JSON.parse(nuvioEnv2.SCRAPER_SETTINGS_JSON);
    expect(parsed2.pynvix.uiToken).toBe('ui=raw_jwt_cookie_token_456');
  });

  it('derives vega env with kartoons session from KARTOONS_TOKEN', () => {
    const appEnv = loadAppEnv({
      KARTOONS_TOKEN: 'test_kartoons_jwt_token_123',
    });
    const vegaEnv = deriveFleetEnv(appEnv, 'vega', 7003);
    const parsed = JSON.parse(vegaEnv.PROVIDER_SETTINGS_JSON);
    expect(parsed.kv.kartoons_device_session).toEqual({
      token: 'test_kartoons_jwt_token_123',
    });

    // Also handles Bearer and token= prefixes
    const appEnv2 = loadAppEnv({
      KARTOONS_TOKEN: 'Bearer test_kartoons_jwt_bearer',
    });
    const vegaEnv2 = deriveFleetEnv(appEnv2, 'vega', 7003);
    const parsed2 = JSON.parse(vegaEnv2.PROVIDER_SETTINGS_JSON);
    expect(parsed2.kv.kartoons_device_session.token).toBe('test_kartoons_jwt_bearer');

    const appEnv3 = loadAppEnv({
      KARTOONS_TOKEN: 'token=test_kartoons_jwt_prefixed',
    });
    const vegaEnv3 = deriveFleetEnv(appEnv3, 'vega', 7003);
    const parsed3 = JSON.parse(vegaEnv3.PROVIDER_SETTINGS_JSON);
    expect(parsed3.kv.kartoons_device_session.token).toBe('test_kartoons_jwt_prefixed');
  });

  it('does not forward legacy credentials from provider or scraper settings JSON', () => {
    const appEnv = loadAppEnv({
      PROVIDER_SETTINGS_JSON: JSON.stringify({
        vega: {
          kv: {
            febboxCookie: 'ui=legacy',
            kartoons_device_session: { token: 'legacy', deviceId: 'd1' },
          },
        },
        nuvio: {
          fjoral: { cinemaTvToken: 'legacy_provider' },
          pynvix: {
            uiToken: 'legacy_ui_provider',
            uiTokens: 'legacy_ui_provider_2',
          },
        },
      }),
      SCRAPER_SETTINGS_JSON: JSON.stringify({
        fjoral: { cinemaTvToken: 'legacy_scraper', enable720p: false },
        pynvix: { uiToken: 'legacy_ui_scraper', uiTokens: 'legacy_ui_scraper_2' },
      }),
    });

    const vegaEnv = deriveFleetEnv(appEnv, 'vega', 7003);
    const vega = JSON.parse(vegaEnv.PROVIDER_SETTINGS_JSON);
    expect(vega.kv.febboxCookie).toBeUndefined();
    expect(vega.deleteKeys).toContain('febboxCookie');
    expect(vega.kv.kartoons_device_session).toEqual({ deviceId: 'd1' });

    const nuvioEnv = deriveFleetEnv(appEnv, 'nuvio', 7002);
    const nuvio = JSON.parse(nuvioEnv.SCRAPER_SETTINGS_JSON);
    expect(nuvio.fjoral.cinemaTvToken).toBeUndefined();
    expect(nuvio.fjoral.enable720p).toBe(false);
    expect(nuvio.pynvix.uiToken).toBeUndefined();
    expect(nuvio.pynvix.uiTokens).toBeUndefined();
  });

  it('derives nuvio env with cinemaTvToken from GRAMCINEMA_TOKEN', () => {
    const appEnv = loadAppEnv({
      GRAMCINEMA_TOKEN: 'gc_session=test_jwt_session_789',
    });
    const nuvioEnv = deriveFleetEnv(appEnv, 'nuvio', 7002);
    expect(nuvioEnv.SCRAPER_SETTINGS_JSON).toBeDefined();
    const parsed = JSON.parse(nuvioEnv.SCRAPER_SETTINGS_JSON);
    expect(parsed.fjoral).toBeDefined();
    expect(parsed.fjoral.cinemaTvToken).toBe('test_jwt_session_789');

    // Also handles Bearer prefix
    const appEnv2 = loadAppEnv({
      GRAMCINEMA_TOKEN: 'Bearer test_jwt_session_bearer',
    });
    const nuvioEnv2 = deriveFleetEnv(appEnv2, 'nuvio', 7002);
    const parsed2 = JSON.parse(nuvioEnv2.SCRAPER_SETTINGS_JSON);
    expect(parsed2.fjoral.cinemaTvToken).toBe('test_jwt_session_bearer');
  });

  it('parses and forwards SEARCH_CONCURRENCY and SCRAPER_CONCURRENCY with default 30', () => {
    // Default values
    const defaultAppEnv = loadAppEnv({});
    expect(defaultAppEnv.SEARCH_CONCURRENCY).toBe(30);
    expect(defaultAppEnv.SCRAPER_CONCURRENCY).toBe(30);

    const vegaDefaultEnv = deriveFleetEnv(defaultAppEnv, 'vega', 7003);
    expect(vegaDefaultEnv.SEARCH_CONCURRENCY).toBe('30');

    const nuvioDefaultEnv = deriveFleetEnv(defaultAppEnv, 'nuvio', 7002);
    expect(nuvioDefaultEnv.SCRAPER_CONCURRENCY).toBe('30');

    // Custom values
    const customAppEnv = loadAppEnv({
      SEARCH_CONCURRENCY: '25',
      SCRAPER_CONCURRENCY: '15',
    });
    expect(customAppEnv.SEARCH_CONCURRENCY).toBe(25);
    expect(customAppEnv.SCRAPER_CONCURRENCY).toBe(15);

    const vegaCustomEnv = deriveFleetEnv(customAppEnv, 'vega', 7003);
    expect(vegaCustomEnv.SEARCH_CONCURRENCY).toBe('25');

    const nuvioCustomEnv = deriveFleetEnv(customAppEnv, 'nuvio', 7002);
    expect(nuvioCustomEnv.SCRAPER_CONCURRENCY).toBe('15');

    // Total stream cap forwards to every fleet (SA7 via MAX_TOTAL_STREAMS).
    const cappedEnv = loadAppEnv({ MAX_STREAMS: '500' });
    expect(deriveFleetEnv(cappedEnv, 'nuvio', 7002).MAX_STREAMS).toBe('500');
    expect(deriveFleetEnv(cappedEnv, 'vega', 7003).MAX_STREAMS).toBe('500');
    expect(deriveFleetEnv(cappedEnv, 'sa7', 7001).MAX_TOTAL_STREAMS).toBe('500');
  });

  it('fleet configs accept the full gateway runtime ranges', () => {
    // Runtime-admin maxima (concurrency/threshold 1000, timeouts 300000)
    // must not exceed fleet zod caps, or a valid admin save would crash
    // the Nuvio/Vega workers at startup.
    const nuvio = loadNuvioConfig({
      SCRAPER_CONCURRENCY: '1000',
      SCRAPER_TIMEOUT_MS: '299000',
      BREAKER_FAILURE_THRESHOLD: '1000',
    });
    expect(nuvio.scraperConcurrency).toBe(1000);
    expect(nuvio.scraperTimeoutMs).toBe(299000);
    expect(nuvio.breakerFailureThreshold).toBe(1000);

    const vega = loadVegaConfig({
      SEARCH_CONCURRENCY: '1000',
      SEARCH_TIMEOUT_MS: '299000',
      BREAKER_FAILURE_THRESHOLD: '1000',
    });
    expect(vega.searchConcurrency).toBe(1000);
    expect(vega.searchTimeoutMs).toBe(299000);
    expect(vega.breakerFailureThreshold).toBe(1000);
  });

  it('validates the segment proxy origin and token TTL', () => {
    expect(loadAppEnv({}).SEGMENT_PROXY_BASE_URL).toBeUndefined();
    expect(loadAppEnv({}).SEGMENT_PROXY_TOKEN_TTL_MS).toBe(3_600_000);
    expect(loadAppEnv({ SEGMENT_PROXY_BASE_URL: 'https://segments.example/' }).SEGMENT_PROXY_BASE_URL).toBe(
      'https://segments.example',
    );
    expect(
      loadAppEnv({ SEGMENT_PROXY_TOKEN_TTL_MS: '120000' }).SEGMENT_PROXY_TOKEN_TTL_MS,
    ).toBe(120000);
    expect(() => loadAppEnv({ SEGMENT_PROXY_BASE_URL: 'http://segments.example' })).toThrow();
    expect(() => loadAppEnv({ SEGMENT_PROXY_BASE_URL: 'https://segments.example/path' })).toThrow();
    expect(() => loadAppEnv({ SEGMENT_PROXY_BASE_URL: 'https://segments.example/?a=1' })).toThrow();
    expect(() => loadAppEnv({ SEGMENT_PROXY_TOKEN_TTL_MS: '1000' })).toThrow();
  });

  it('keeps worker deadlines below the gateway backend timeout', () => {
    const env = loadAppEnv({ BACKEND_TIMEOUT_MS: '10000', GLOBAL_DEADLINE_MS: '12000' });

    const sa7Env = deriveFleetEnv(env, 'sa7', 7001);
    expect(Number(sa7Env.ADDON_DEADLINE_MS)).toBe(9000);
    expect(sa7Env.MAX_PER_PROVIDER_STREAMS).toBe(String(env.MAX_STREAMS_PER_PROVIDER));
    expect(sa7Env.BREAKER_FAILURE_THRESHOLD).toBe(String(env.CIRCUIT_FAILURE_THRESHOLD));

    const vegaEnv = deriveFleetEnv(env, 'vega', 7003);
    expect(Number(vegaEnv.GLOBAL_DEADLINE_MS)).toBe(9000);
    expect(Number(vegaEnv.SEARCH_TIMEOUT_MS)).toBeLessThanOrEqual(9000);
    expect(Number(vegaEnv.SETTLE_MS)).toBe(0);
    expect(Number(vegaEnv.EMPTY_FENCE_MS)).toBe(0);

    const nuvioEnv = deriveFleetEnv(env, 'nuvio', 7002);
    expect(Number(nuvioEnv.GLOBAL_DEADLINE_MS)).toBe(9000);
    expect(Number(nuvioEnv.SCRAPER_TIMEOUT_MS)).toBe(9000);

    const tightEnv = deriveFleetEnv(loadAppEnv({ BACKEND_TIMEOUT_MS: '3000' }), 'vega', 7003);
    expect(Number(tightEnv.GLOBAL_DEADLINE_MS)).toBe(2000);
    expect(Number(tightEnv.SETTLE_MS)).toBe(0);

    const defaultEnv = loadAppEnv();
    const defaultVega = deriveFleetEnv(defaultEnv, 'vega', 7003);
    expect(Number(defaultEnv.BACKEND_TIMEOUT_MS)).toBe(12000);
    expect(Number(defaultEnv.GLOBAL_DEADLINE_MS)).toBe(13000);
    expect(Number(defaultVega.GLOBAL_DEADLINE_MS)).toBe(11000);
  });

  it('forwards residential proxy settings to every fleet worker', () => {
    const env = loadAppEnv({
      RESIDENTIAL_PROXY_ENABLED: 'true',
      RESIDENTIAL_PROXY_URL: 'http://proxy.example:3128',
      RESIDENTIAL_PROXY_USERNAME: 'proxy-user',
      RESIDENTIAL_PROXY_PASSWORD: 'proxy-pass',
      RESIDENTIAL_PROXY_HOSTS: '*',
      RESIDENTIAL_PROXY_TIMEOUT_MS: '5000',
    });

    for (const [fleet, port] of [
      ['sa7', 7001],
      ['nuvio', 7002],
      ['vega', 7003],
    ] as const) {
      const fleetEnv = deriveFleetEnv(env, fleet, port);
      expect(fleetEnv.RESIDENTIAL_PROXY_ENABLED).toBe('true');
      expect(fleetEnv.RESIDENTIAL_PROXY_URL).toBe('http://proxy.example:3128');
      expect(fleetEnv.RESIDENTIAL_PROXY_USERNAME).toBe('proxy-user');
      expect(fleetEnv.RESIDENTIAL_PROXY_PASSWORD).toBe('proxy-pass');
      expect(fleetEnv.RESIDENTIAL_PROXY_HOSTS).toBe('*');
      expect(fleetEnv.RESIDENTIAL_PROXY_TIMEOUT_MS).toBe('5000');
    }

    const defaultEnv = deriveFleetEnv(loadAppEnv({}), 'nuvio', 7002);
    expect(defaultEnv.RESIDENTIAL_PROXY_ENABLED).toBe('false');
    expect(defaultEnv.RESIDENTIAL_PROXY_HOSTS).toContain('hubcloud.');
  });
});

describe('data dir usage and runtime numeric overrides', () => {
  it('sums regular file sizes under DATA_DIR and returns null for missing dirs', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'datadir-usage-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.json'), 'x'.repeat(100));
      fs.mkdirSync(path.join(dir, 'vega'));
      fs.writeFileSync(path.join(dir, 'vega', 'kv.json'), 'y'.repeat(50));
      expect(await readDataDirUsage(dir)).toBe(150);
      expect(await readDataDirUsage(path.join(dir, 'missing'))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stored timeout overrides win over env; cleared overrides leave env untouched', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-numeric-'));
    try {
      const store = createRuntimeConfigStore({ dataDir: dir });
      store.load();
      store.update({ backendTimeoutMs: 60000, circuitCooldownMs: 120000, httpTimeoutMs: 30000, maxStreamsPerProvider: 50, maxStreams: 500 });
      const profile = {
        BACKEND_TIMEOUT_MS: '45000',
        GLOBAL_DEADLINE_MS: '50000',
        SEARCH_TIMEOUT_MS: '30000',
        HTTP_TIMEOUT_MS: '25000',
        SCRAPER_CONCURRENCY: '40',
        SA7_CONCURRENCY: '40',
        CIRCUIT_FAILURE_THRESHOLD: '3',
        CIRCUIT_COOLDOWN_MS: '300000',
        MAX_STREAMS_PER_PROVIDER: '100',
        MAX_STREAMS: '1000',
      };
      const env = loadAppEnv(profile);
      const resolution = store.resolve(env);
      expect(resolution.values.backendTimeoutMs).toBe(60000);
      expect(resolution.values.globalDeadlineMs).toBe(50000);
      expect(resolution.values.httpTimeoutMs).toBe(30000);
      expect(resolution.values.maxStreamsPerProvider).toBe(50);
      expect(resolution.values.maxStreams).toBe(500);
      applyRuntimeConfigToEnv(env, resolution);
      expect(env.BACKEND_TIMEOUT_MS).toBe(60000);
      expect(env.HTTP_TIMEOUT_MS).toBe(30000);
      expect(env.MAX_STREAMS_PER_PROVIDER).toBe(50);
      expect(env.MAX_STREAMS).toBe(500);
      expect(env.CIRCUIT_COOLDOWN_MS).toBe(120000);
      expect(env.SCRAPER_CONCURRENCY).toBe(40);

      store.update({ backendTimeoutMs: null, httpTimeoutMs: null, maxStreamsPerProvider: null, maxStreams: null });
      const cleared = store.resolve(loadAppEnv(profile));
      expect(cleared.values.backendTimeoutMs).toBeUndefined();
      expect(cleared.values.httpTimeoutMs).toBeUndefined();
      expect(cleared.values.maxStreamsPerProvider).toBeUndefined();
      expect(cleared.values.maxStreams).toBeUndefined();
      const env2 = loadAppEnv(profile);
      applyRuntimeConfigToEnv(env2, cleared);
      expect(env2.BACKEND_TIMEOUT_MS).toBe(45000);
      expect(env2.HTTP_TIMEOUT_MS).toBe(25000);
      expect(env2.MAX_STREAMS_PER_PROVIDER).toBe(100);
      expect(env2.MAX_STREAMS).toBe(1000);
      expect(env2.CIRCUIT_COOLDOWN_MS).toBe(120000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
