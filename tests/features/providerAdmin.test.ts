import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createGatewayApp } from '../../src/addon/app.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';
import type { WorkerClient } from '../../src/core/workerClient.js';
import type { RemoteSettingsClient } from '../../src/core/remoteSettings.js';
import {
  createProviderOverridesStore,
  type ProviderOverridesStore,
} from '../../src/core/providerOverrides.js';
import {
  createProviderCredentialsStore,
  type ProviderCredentialsStore,
} from '../../src/core/providerCredentials.js';
import {
  createRuntimeConfigStore,
  type RuntimeConfigStore,
} from '../../src/core/runtimeConfig.js';
import {
  isProviderEnabledWithOverrides,
  isProviderLocked,
  isUpstreamDisabledProviderEnabled,
} from '../../src/core/policy.js';

const HARD = ['torrentio'];

function catalog(fleet: 'sa7' | 'nuvio' | 'vega', version: number) {
  return {
    fleet,
    version,
    providers: [
      {
        id: 'alpha',
        name: 'Alpha',
        types: ['movie', 'tv'],
        enabled: true,
        loaded: true,
        locked: false,
        missing: false,
        lastError: null,
      },
      ...(fleet === 'sa7'
        ? [
            {
              id: 'torrentio',
              name: 'Torrentio',
              types: ['movie'],
              enabled: false,
              upstreamEnabled: true,
              adopted: false,
              loaded: false,
              locked: true,
              missing: false,
              lastError: null,
            },
          ]
        : []),
      {
        id: 'adoptme',
        name: 'Adopt Me',
        types: ['movie'],
        enabled: false,
        upstreamEnabled: false,
        adopted: false,
        loaded: false,
        locked: false,
        missing: false,
        lastError: null,
      },
    ],
  };
}

function makeWorker(fleet: 'sa7' | 'nuvio' | 'vega') {
  let version = 0;
  return {
    getProviders: vi.fn(async () => catalog(fleet, version)),
    setProviderSelection: vi.fn(async (overrides: Record<string, boolean>, next: number) => {
      version = next;
      return { ok: true, version: next, applied: Object.keys(overrides) };
    }),
  };
}

describe('provider overrides and policy', () => {
  it('applies hard-disable, runtime override, then baseline precedence', () => {
    const selection = { enabled: [], disabled: ['blocked'] };
    expect(isProviderEnabledWithOverrides('open', selection, {}, HARD)).toBe(true);
    expect(isProviderEnabledWithOverrides('blocked', selection, { blocked: true }, HARD)).toBe(true);
    expect(isProviderEnabledWithOverrides('open', selection, { open: false }, HARD)).toBe(false);
    expect(isProviderEnabledWithOverrides('torrentio', selection, { torrentio: true }, HARD)).toBe(false);
    expect(isProviderEnabledWithOverrides('open', selection, { open: false, blocked: true }, HARD)).toBe(false);
    expect(isProviderEnabledWithOverrides('open', selection, { '*': false }, HARD)).toBe(false);
    expect(isProviderEnabledWithOverrides('blocked', selection, { '*': true }, HARD)).toBe(true);
    expect(isProviderEnabledWithOverrides('open', selection, { '*': false, open: true }, HARD)).toBe(true);
    expect(isProviderLocked('TORRENTIO', HARD)).toBe(true);
    expect(isProviderLocked('open', HARD)).toBe(false);
  });

  it('keeps upstream-disabled providers opt-in per id, never via wildcard', () => {
    expect(isUpstreamDisabledProviderEnabled('on', true)).toBe(true);
    expect(isUpstreamDisabledProviderEnabled('off', false)).toBe(false);
    expect(
      isUpstreamDisabledProviderEnabled('off', false, {
        adoptUpstreamDisabled: ['OFF'],
      }),
    ).toBe(true);
    expect(
      isUpstreamDisabledProviderEnabled('off', false, {
        overrides: { '*': true },
      }),
    ).toBe(false);
    expect(
      isUpstreamDisabledProviderEnabled('off', false, {
        overrides: { OFF: true },
      }),
    ).toBe(true);
    expect(
      isUpstreamDisabledProviderEnabled('off', false, {
        overrides: { off: false },
        adoptUpstreamDisabled: ['off'],
      }),
    ).toBe(true);
    expect(
      isProviderEnabledWithOverrides('off', { enabled: [], disabled: [] }, { off: false }),
    ).toBe(false);
  });

  it('persists overrides atomically and increments the version', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overrides-'));
    try {
      const store = createProviderOverridesStore({ dataDir: dir });
      store.load();
      expect(store.getVersion()).toBe(0);

      store.setOverride('sa7', 'alpha', false);
      store.setOverride('sa7', 'beta', true);
      expect(store.getVersion()).toBe(2);
      expect(store.getFleet('sa7')).toEqual({ alpha: false, beta: true });

      const reloaded = createProviderOverridesStore({ dataDir: dir });
      reloaded.load();
      expect(reloaded.getVersion()).toBe(2);
      expect(reloaded.getFleet('sa7')).toEqual({ alpha: false, beta: true });

      reloaded.setOverride('sa7', 'alpha', null);
      expect(reloaded.getFleet('sa7')).toEqual({ beta: true });
      expect(reloaded.getVersion()).toBe(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('provider admin gateway', () => {
  let dir: string;
  let store: ProviderOverridesStore;
  let workers: Record<'sa7' | 'nuvio' | 'vega', ReturnType<typeof makeWorker>>;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-'));
    store = createProviderOverridesStore({ dataDir: dir });
    store.load();
    workers = {
      sa7: makeWorker('sa7'),
      nuvio: makeWorker('nuvio'),
      vega: makeWorker('vega'),
    };
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function makeApp(
    adminToken?: string,
    remoteSettings?: RemoteSettingsClient,
    credentialsStore?: ProviderCredentialsStore,
    runtimeConfigStore?: RuntimeConfigStore,
    resetAllCircuits?: () => Record<string, number>,
    scheduler?: StreamHandlerContext['scheduler'],
  ) {
    const ctx: StreamHandlerContext = {
      cache: new GatewayStreamCache(),
      workers: workers as unknown as Record<'sa7' | 'nuvio' | 'vega', WorkerClient>,
      addonVersion: '1.0.0',
      policyVersion: String(store.getVersion()),
      getPolicyVersion: () => String(store.getVersion()),
      maxStreams: 1000,
      globalDeadlineMs: 12000,
      workerTimeoutMs: 10000,
      ...(adminToken ? { adminToken, overridesStore: store } : {}),
      ...(remoteSettings ? { remoteSettings } : {}),
      ...(credentialsStore
        ? {
            credentialsStore,
            getCredentialStatus: () =>
              credentialsStore.resolve({
                TMDB_API_KEY: undefined,
                FEBBOX_UI_COOKIE: undefined,
                GRAMCINEMA_TOKEN: undefined,
                KARTOONS_TOKEN: undefined,
              }).status,
          }
        : {}),
      ...(runtimeConfigStore
        ? {
            runtimeConfigStore,
            getRuntimeConfigStatus: () =>
              runtimeConfigStore.resolve({
                CLOUDFLARE_WORKER_URL: undefined,
                CLOUDFLARE_TOKEN: undefined,
                SEGMENT_PROXY_BASE_URL: undefined,
                SEGMENT_PROXY_TOKEN_TTL_MS: 3_600_000,
                MANIFEST_PROXY_SECRET: undefined,
                LOG_SINK: 'stdout',
                RESIDENTIAL_PROXY_ENABLED: undefined,
                RESIDENTIAL_PROXY_URL: undefined,
                RESIDENTIAL_PROXY_USERNAME: undefined,
                RESIDENTIAL_PROXY_PASSWORD: undefined,
                RESIDENTIAL_PROXY_HOSTS: undefined,
                RESIDENTIAL_PROXY_TIMEOUT_MS: 10_000,
                BACKEND_TIMEOUT_MS: 12000,
                GLOBAL_DEADLINE_MS: 13000,
                SEARCH_TIMEOUT_MS: 10000,
                SCRAPER_CONCURRENCY: 30,
                SA7_CONCURRENCY: 30,
                SEARCH_CONCURRENCY: 30,
                CIRCUIT_FAILURE_THRESHOLD: 3,
                CIRCUIT_COOLDOWN_MS: 300000,
              }).status,
          }
        : {}),
      ...(resetAllCircuits ? { resetAllCircuits } : {}),
      ...(scheduler ? { scheduler } : {}),
      adminSettings: {
        instanceProfile: 'generic',
        backendTimeoutMs: 12000,
        globalDeadlineMs: 13000,
        searchTimeoutMs: 10000,
        httpTimeoutMs: 20000,
        scraperConcurrency: 30,
        sa7Concurrency: 30,
        searchConcurrency: 30,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 300000,
      },
    };
    return createGatewayApp(ctx, Date.now());
  }

  it('returns 404 for /admin when the admin token is absent', async () => {
    const app = makeApp();
    expect((await request(app).get('/admin')).status).toBe(404);
    expect((await request(app).post('/admin/api/providers/toggle')).status).toBe(404);
  });

  it('requires login and sets an HttpOnly session cookie', async () => {
    const app = makeApp('secret-token');
    const page = await request(app).get('/admin');
    expect(page.status).toBe(401);
    expect(page.text).toContain('Admin token');

    const denied = await request(app).post('/admin/login').type('form').send({ token: 'wrong' });
    expect(denied.status).toBe(401);

    const accepted = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    expect(accepted.status).toBe(303);
    const cookie = accepted.headers['set-cookie']?.[0] ?? '';
    expect(cookie).toContain('us_admin=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).not.toContain('secret-token');

    const authed = await request(app).get('/admin').set('Cookie', cookie);
    expect(authed.status).toBe(200);
    expect(authed.text).toContain('Provider admin');
    expect(authed.text).toContain('System status');
    expect(authed.text).toContain('System resources');
    expect(authed.text).toContain('id="health-uptime"');
    expect(authed.text).toContain('id="disk-free"');
    expect(authed.text).toContain('id="disk-used"');
    expect(authed.text).toContain('id="search-clear"');
    expect(authed.text).toContain('aria-label="Clear provider filter"');
    expect(authed.text).toContain('id="providers-reset-all"');
    expect(authed.text).toContain('id="circuits-reset"');
    expect(authed.text).toContain('providers-table');
    expect(authed.text).toContain('sortProviderRows');
    expect(authed.text).toContain('Last updated');
    expect(authed.text).not.toContain('setInterval(load, 30000)');
    expect(authed.text).not.toContain('setInterval(loadHealth, 15000)');
    expect(authed.text).toContain('aria-label="Admin navigation"');
    expect(authed.text).toContain('data-tab-btn="providers"');
    expect(authed.text).toContain('id="admin-menu-btn"');
    expect(authed.text).not.toContain('class="tab-bar"');
    expect(authed.text).toContain('#providers');
    expect(authed.text).toContain('.credential .clear input[type="checkbox"]');
    expect(authed.text).toContain('body:not(.app) main:has(.app-layout)');
    expect(authed.text).toContain('applyProviderSort()');
    expect(authed.text).toContain('loadAdminGroup(group, false)');
    expect(authed.text).toContain('input.placeholder = state.value');
    expect(authed.text).toContain('void runProxyTest()');
    expect(authed.text).toContain('Fleet update status unavailable');
    const csp = authed.headers['content-security-policy'] ?? '';
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'self'");
  });

  it('toggles a provider, persists it, and rejects locked providers', async () => {
    const app = makeApp('secret-token');
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';
    workers.sa7.setProviderSelection.mockClear();

    const locked = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'sa7', id: 'torrentio', enabled: true });
    expect(locked.status).toBe(409);
    expect(workers.sa7.setProviderSelection).not.toHaveBeenCalled();

    workers.nuvio.setProviderSelection.mockClear();
    const enabledUpstream = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'nuvio', id: 'adoptme', enabled: true });
    expect(enabledUpstream.status).toBe(200);
    expect(enabledUpstream.body.ok).toBe(true);
    expect(workers.nuvio.setProviderSelection).toHaveBeenCalledWith({ adoptme: true }, 1);
    expect(store.getFleet('nuvio')).toEqual({ adoptme: true });

    const clearedUpstream = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'nuvio', id: 'adoptme', enabled: null });
    expect(clearedUpstream.status).toBe(200);
    expect(store.getFleet('nuvio')).toEqual({});
    expect(store.getVersion()).toBe(2);

    const unknown = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'sa7', id: 'ghost', enabled: true });
    expect(unknown.status).toBe(404);

    const res = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'sa7', id: 'alpha', enabled: false });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(workers.sa7.setProviderSelection).toHaveBeenCalledWith({ alpha: false }, 3);
    expect(store.getFleet('sa7')).toEqual({ alpha: false });

    const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'provider-overrides.json'), 'utf8'));
    expect(persisted.version).toBe(3);
    expect(persisted.fleets.sa7).toEqual({ alpha: false });

    const reset = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'sa7', id: 'alpha', enabled: null });
    expect(reset.status).toBe(200);
    expect(store.getFleet('sa7')).toEqual({});
    expect(store.getVersion()).toBe(4);
  });

  it('reset-all clears every provider override in one version bump', async () => {
    const app = makeApp('secret-token');
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';
    store.setOverride('sa7', 'alpha', false);
    store.setOverride('nuvio', 'alpha', false);
    const versionBefore = store.getVersion();
    workers.sa7.setProviderSelection.mockClear();
    workers.nuvio.setProviderSelection.mockClear();
    workers.vega.setProviderSelection.mockClear();

    const res = await request(app)
      .post('/admin/api/providers/reset-all')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.cleared).toBe(2);
    expect(res.body.version).toBe(versionBefore + 1);
    expect(store.get()).toMatchObject({ fleets: { sa7: {}, nuvio: {}, vega: {} } });
    expect(workers.sa7.setProviderSelection).toHaveBeenCalledWith({}, versionBefore + 1);
    expect(workers.nuvio.setProviderSelection).toHaveBeenCalledWith({}, versionBefore + 1);
    expect(workers.vega.setProviderSelection).toHaveBeenCalledWith({}, versionBefore + 1);

    const empty = await request(app)
      .post('/admin/api/providers/reset-all')
      .set('Cookie', cookie)
      .send({});
    expect(empty.status).toBe(200);
    expect(empty.body.cleared).toBe(0);
    expect(store.getVersion()).toBe(versionBefore + 1);
  });

  it('auto-saves provider toggles to disk and Cloudflare (no manual save)', async () => {
    const save = vi.fn().mockResolvedValue({ version: 12, updatedAt: '2026-11-24T00:00:00.000Z' });
    const remote = {
      isConfigured: () => true,
      save,
    } as unknown as RemoteSettingsClient;
    const app = makeApp('secret-token', remote);
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';

    const res = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .send({ fleet: 'sa7', id: 'alpha', enabled: false });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.remoteSaved).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        fleets: expect.objectContaining({
          sa7: expect.objectContaining({ alpha: false }),
        }),
      }),
    );

    // The old manual "Save to Cloudflare" endpoint is gone.
    const manual = await request(app)
      .post('/admin/api/providers/save')
      .set('Cookie', cookie);
    expect(manual.status).toBe(405);
  });

  it('stores provider credentials without echoing values', async () => {
    const credentialDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-credentials-'));
    try {
      const credentialsStore = createProviderCredentialsStore({ dataDir: credentialDir });
      credentialsStore.load();
      const app = makeApp('secret-token', undefined, credentialsStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';

      const page = await request(app).get('/admin').set('Cookie', cookie);
      expect(page.status).toBe(200);
      expect(page.text).toContain('Provider credentials');
      expect(page.text).toContain('credential-tmdbApiKey');

      const loaded = await request(app).get('/admin/api/credentials').set('Cookie', cookie);
      expect(loaded.status).toBe(200);
      expect(loaded.body.fields.tmdbApiKey).toEqual({ configured: false, source: 'unset' });

      const saved = await request(app)
        .post('/admin/api/credentials')
        .set('Cookie', cookie)
        .send({ tmdbApiKey: 'tmdb-secret-value', kartoonsToken: null });
      expect(saved.status).toBe(200);
      expect(saved.body.ok).toBe(true);
      expect(saved.body.restartRequired).toBe(true);
      expect(saved.body.fields.tmdbApiKey).toEqual({ configured: true, source: 'file' });
      expect(saved.body.fields.kartoonsToken).toEqual({ configured: false, source: 'cleared' });
      expect(JSON.stringify(saved.body)).not.toContain('tmdb-secret-value');

      const status = await request(app).get('/admin/api/credentials').set('Cookie', cookie);
      expect(status.status).toBe(200);
      expect(status.body.version).toBe(1);
      expect(JSON.stringify(status.body)).not.toContain('tmdb-secret-value');

      const persisted = JSON.parse(
        fs.readFileSync(path.join(credentialDir, 'provider-credentials.json'), 'utf8'),
      );
      expect(persisted.tmdbApiKey).toBe('tmdb-secret-value');
      expect(persisted.kartoonsToken).toBeNull();

      const invalid = await request(app)
        .post('/admin/api/credentials')
        .set('Cookie', cookie)
        .send({ tmdbApiKey: 'line\nbreak' });
      expect(invalid.status).toBe(400);

      const empty = await request(app)
        .post('/admin/api/credentials')
        .set('Cookie', cookie)
        .send({});
      expect(empty.status).toBe(400);

      const crossOrigin = await request(app)
        .post('/admin/api/credentials')
        .set('Cookie', cookie)
        .set('Origin', 'https://evil.example')
        .send({ febboxUiCookie: 'ui=evil' });
      expect(crossOrigin.status).toBe(403);
    } finally {
      fs.rmSync(credentialDir, { recursive: true, force: true });
    }
  });


  it('stores Cloudflare and segment config without echoing secrets', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-runtime-config-'));
    try {
      const runtimeConfigStore = createRuntimeConfigStore({ dataDir: configDir });
      runtimeConfigStore.load();
      const app = makeApp('secret-token', undefined, undefined, runtimeConfigStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';

      const page = await request(app).get('/admin').set('Cookie', cookie);
      expect(page.status).toBe(200);
      expect(page.text).toContain('Cloudflare');
      expect(page.text).toContain('integration-cloudflareWorkerUrl');
      expect(page.text).toContain('integration-logSink');
      expect(page.text).toContain('integration-manifestProxyTokenTtlMs');

      const loaded = await request(app).get('/admin/api/integrations').set('Cookie', cookie);
      expect(loaded.status).toBe(200);
      expect(loaded.body.fields.cloudflareToken).toEqual({
        configured: false,
        source: 'unset',
      });
      expect(loaded.body.fields.segmentProxyTokenTtlMs).toMatchObject({
        configured: true,
        source: 'env',
        value: 3_600_000,
      });

      const saved = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({
          cloudflareWorkerUrl: 'https://cf.example',
          cloudflareToken: 'cf-secret-token',
          segmentProxyBaseUrl: 'https://segments.example',
          manifestProxySecret: 'manifest-secret-value',
          segmentProxyTokenTtlMs: '120000',
          manifestProxyTokenTtlMs: '180000',
          logSink: 'cloudflare',
        });
      expect(saved.status).toBe(200);
      expect(saved.body.ok).toBe(true);
      expect(saved.body.restartRequired).toBe(true);
      expect(saved.body.fields.cloudflareWorkerUrl).toEqual({
        configured: true,
        source: 'file',
      });
      expect(saved.body.fields.segmentProxyTokenTtlMs).toEqual({
        configured: true,
        source: 'file',
        value: 120000,
      });
      expect(saved.body.fields.manifestProxyTokenTtlMs).toEqual({
        configured: true,
        source: 'file',
        value: 180000,
      });
      expect(saved.body.fields.logSink).toEqual({ configured: true, source: 'file' });
      expect(JSON.stringify(saved.body)).not.toContain('cf-secret-token');
      expect(JSON.stringify(saved.body)).not.toContain('manifest-secret-value');

      const persisted = JSON.parse(
        fs.readFileSync(path.join(configDir, 'runtime-config.json'), 'utf8'),
      );
      expect(persisted.cloudflareToken).toBe('cf-secret-token');
      expect(persisted.manifestProxySecret).toBe('manifest-secret-value');
      expect(persisted.segmentProxyTokenTtlMs).toBe(120000);
      expect(persisted.manifestProxyTokenTtlMs).toBe(180000);
      expect(persisted.logSink).toBe('cloudflare');
      expect(fs.statSync(path.join(configDir, 'runtime-config.json')).mode & 0o777).toBe(
        0o600,
      );

      const invalidUrl = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ cloudflareWorkerUrl: 'http://insecure.example' });
      expect(invalidUrl.status).toBe(400);

      const invalidTtl = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ segmentProxyTokenTtlMs: '1000' });
      expect(invalidTtl.status).toBe(400);

      const invalidSink = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ logSink: 'file' });
      expect(invalidSink.status).toBe(400);

      const empty = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({});
      expect(empty.status).toBe(400);

      const crossOrigin = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .set('Origin', 'https://evil.example')
        .send({ cloudflareToken: 'cf-evil' });
      expect(crossOrigin.status).toBe(403);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('rejects cross-origin toggles', async () => {
    const app = makeApp('secret-token');
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';
    const res = await request(app)
      .post('/admin/api/providers/toggle')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example')
      .send({ fleet: 'sa7', id: 'alpha', enabled: false });
    expect(res.status).toBe(403);
  });

  it('backs up runtime config to Cloudflare on every integrations save', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-runtime-remote-'));
    try {
      const runtimeConfigStore = createRuntimeConfigStore({ dataDir: configDir });
      runtimeConfigStore.load();
      const saved = vi.fn().mockResolvedValue({ version: 7, updatedAt: '2026-12-05T00:00:00.000Z' });
      const remote = {
        isConfigured: () => true,
        save: saved,
      } as unknown as RemoteSettingsClient;
      const app = makeApp('secret-token', remote, undefined, runtimeConfigStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';

      const res = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({
          residentialProxyEnabled: true,
          residentialProxyUrl: 'http://127.0.0.1:3128',
          residentialProxyUsername: 'tester',
          residentialProxyPassword: 'secret-pass',
          residentialProxyHosts: 'cinevood.plus',
        });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.remoteSaved).toBe(true);
      expect(saved).toHaveBeenCalledTimes(1);

      const snapshot = saved.mock.calls[0][0] as { runtimeConfig?: Record<string, unknown> };
      expect(snapshot.runtimeConfig).toBeDefined();
      expect(snapshot.runtimeConfig?.residentialProxyEnabled).toBe(true);
      expect(snapshot.runtimeConfig?.residentialProxyUrl).toBe('http://127.0.0.1:3128');
      expect(snapshot.runtimeConfig?.residentialProxyUsername).toBe('tester');
      expect(snapshot.runtimeConfig?.residentialProxyPassword).toBe('secret-pass');
      expect(snapshot.runtimeConfig?.residentialProxyHosts).toBe('cinevood.plus');
      // Secrets must not leak into the HTTP response body.
      expect(JSON.stringify(res.body)).not.toContain('secret-pass');
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('clears the gateway stream cache after runtime config updates', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-runtime-cache-'));
    try {
      const runtimeConfigStore = createRuntimeConfigStore({ dataDir: configDir });
      runtimeConfigStore.load();
      const app = makeApp('secret-token', undefined, undefined, runtimeConfigStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';
      const clearSpy = vi.spyOn(GatewayStreamCache.prototype, 'clear');
      try {
        const res = await request(app)
          .post('/admin/api/integrations')
          .set('Cookie', cookie)
          .send({ manifestProxyKeyAccess: false });
        expect(res.status).toBe(200);
        expect(clearSpy).toHaveBeenCalled();
      } finally {
        clearSpy.mockRestore();
      }
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('backs up provider credentials to Cloudflare on every credentials save', async () => {
    const credentialDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-credentials-remote-'));
    try {
      const credentialsStore = createProviderCredentialsStore({ dataDir: credentialDir });
      credentialsStore.load();
      const saved = vi.fn().mockResolvedValue({ version: 9, updatedAt: '2026-12-05T00:00:00.000Z' });
      const remote = {
        isConfigured: () => true,
        save: saved,
      } as unknown as RemoteSettingsClient;
      const app = makeApp('secret-token', remote, credentialsStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';

      const res = await request(app)
        .post('/admin/api/credentials')
        .set('Cookie', cookie)
        .send({ tmdbApiKey: 'tmdb-secret-value', kartoonsToken: null });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.remoteSaved).toBe(true);
      expect(saved).toHaveBeenCalledTimes(1);

      const snapshot = saved.mock.calls[0][0] as { providerCredentials?: Record<string, unknown> };
      expect(snapshot.providerCredentials).toBeDefined();
      expect(snapshot.providerCredentials?.tmdbApiKey).toBe('tmdb-secret-value');
      expect(snapshot.providerCredentials?.kartoonsToken).toBeNull();
      // Secrets must not leak into the HTTP response body.
      expect(JSON.stringify(res.body)).not.toContain('tmdb-secret-value');
    } finally {
      fs.rmSync(credentialDir, { recursive: true, force: true });
    }
  });

  it('restores provider credentials from the Cloudflare blob, dropping invalid values', () => {
    const credentialDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-credentials-restore-'));
    try {
      const store = createProviderCredentialsStore({ dataDir: credentialDir });
      store.load();
      expect(store.hasFile()).toBe(false);
      const state = store.replaceFromRemote({
        version: 4,
        tmdbApiKey: 'tmdb-restored',
        febboxUiCookie: null,
        gramCinemaToken: 'line\nbreak',
        kartoonsToken: 'x'.repeat(5000),
        unknownField: 'ignored',
      });
      expect(state.version).toBe(1);
      expect(fs.existsSync(path.join(credentialDir, 'provider-credentials.json'))).toBe(true);

      const reloaded = createProviderCredentialsStore({ dataDir: credentialDir });
      reloaded.load();
      const resolution = reloaded.resolve({
        TMDB_API_KEY: undefined,
        FEBBOX_UI_COOKIE: undefined,
        GRAMCINEMA_TOKEN: 'env-gram',
        KARTOONS_TOKEN: 'env-kartoons',
      });
      expect(resolution.values.tmdbApiKey).toBe('tmdb-restored');
      expect(resolution.status.fields.febboxUiCookie).toEqual({ configured: false, source: 'cleared' });
      // Invalid remote values were dropped, so env fallback applies.
      expect(resolution.values.gramCinemaToken).toBe('env-gram');
      expect(resolution.values.kartoonsToken).toBe('env-kartoons');
    } finally {
      fs.rmSync(credentialDir, { recursive: true, force: true });
    }
  });

  it('restores runtime config from the Cloudflare blob when the local file is gone', () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-runtime-restore-'));
    try {
      const store = createRuntimeConfigStore({ dataDir: configDir });
      store.load();
      expect(store.hasFile()).toBe(false);
      const state = store.replaceFromRemote({
        version: 3,
        residentialProxyEnabled: true,
        residentialProxyUrl: 'http://home.example:3128',
        residentialProxyUsername: 'tester',
        residentialProxyPassword: 'pw',
        residentialProxyHosts: 'cinevood.plus',
        residentialProxyTimeoutMs: 20000,
        unknownField: 'ignored',
      });
      expect(state.version).toBe(1);
      expect(fs.existsSync(path.join(configDir, 'runtime-config.json'))).toBe(true);
      const reloaded = createRuntimeConfigStore({ dataDir: configDir });
      reloaded.load();
      const values = reloaded.resolve({
        CLOUDFLARE_WORKER_URL: undefined,
        CLOUDFLARE_TOKEN: undefined,
        SEGMENT_PROXY_BASE_URL: undefined,
        SEGMENT_PROXY_TOKEN_TTL_MS: 3_600_000,
        MANIFEST_PROXY_TOKEN_TTL_MS: 21_600_000,
        MANIFEST_PROXY_SECRET: undefined,
        LOG_SINK: 'stdout',
        RESIDENTIAL_PROXY_ENABLED: undefined,
        RESIDENTIAL_PROXY_URL: undefined,
        RESIDENTIAL_PROXY_USERNAME: undefined,
        RESIDENTIAL_PROXY_PASSWORD: undefined,
        RESIDENTIAL_PROXY_HOSTS: undefined,
        RESIDENTIAL_PROXY_TIMEOUT_MS: 10_000,
      }).values;
      expect(values.residentialProxyEnabled).toBe(true);
      expect(values.residentialProxyUrl).toBe('http://home.example:3128');
      expect(values.residentialProxyTimeoutMs).toBe(20000);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('resets all circuits via the admin endpoint', async () => {
    const resetAllCircuits = vi.fn(() => ({ sa7: 1, nuvio: 2, vega: 0 }));
    const app = makeApp('secret-token', undefined, undefined, undefined, resetAllCircuits);
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';
    const page = await request(app).get('/admin').set('Cookie', cookie);
    expect(page.text).toContain('id="circuits-reset"');
    expect(page.text).toContain('/admin/api/circuits/reset');
    expect(page.text).toContain('data-tab-btn="proxy"');
    expect(page.text).toContain('data-tab-btn="settings"');

    const res = await request(app)
      .post('/admin/api/circuits/reset')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, reset: 3, fleets: { sa7: 1, nuvio: 2, vega: 0 } });
    expect(resetAllCircuits).toHaveBeenCalledTimes(1);
  });

  it('force-updates fleets sequentially in the background via the admin endpoint', async () => {
    const events: string[] = [];
    const resolvers: Array<() => void> = [];
    const checkFleet = vi.fn((fleet: 'sa7' | 'nuvio' | 'vega') => {
      events.push(`start:${fleet}`);
      return new Promise<boolean>((resolve) => {
        resolvers.push(() => {
          events.push(`end:${fleet}`);
          resolve(true);
        });
      });
    });
    const scheduler = {
      getStatus: vi.fn(),
      checkFleet,
    } as unknown as NonNullable<StreamHandlerContext['scheduler']>;
    const app = makeApp('secret-token', undefined, undefined, undefined, undefined, scheduler);
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';
    const page = await request(app).get('/admin').set('Cookie', cookie);
    expect(page.text).toContain('id="fleets-update"');
    expect(page.text).toContain('/admin/api/update-fleets');

    const started = await request(app)
      .post('/admin/api/update-fleets')
      .set('Cookie', cookie)
      .send({});
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ ok: true, started: true, fleets: ['sa7', 'nuvio', 'vega'] });

    // Only the first fleet is in flight; a second trigger is rejected.
    await vi.waitFor(() => expect(events).toEqual(['start:sa7']));
    const conflict = await request(app)
      .post('/admin/api/update-fleets')
      .set('Cookie', cookie)
      .send({});
    expect(conflict.status).toBe(409);

    // Each next fleet starts only after the previous one resolves.
    resolvers[0]();
    await vi.waitFor(() => expect(events).toEqual(['start:sa7', 'end:sa7', 'start:nuvio']));
    resolvers[1]();
    await vi.waitFor(() => expect(events).toEqual(['start:sa7', 'end:sa7', 'start:nuvio', 'end:nuvio', 'start:vega']));
    resolvers[2]();
    await vi.waitFor(() =>
      expect(events).toEqual(['start:sa7', 'end:sa7', 'start:nuvio', 'end:nuvio', 'start:vega', 'end:vega']),
    );
    expect(checkFleet.mock.calls.map(([fleet]) => fleet)).toEqual(['sa7', 'nuvio', 'vega']);

    // Once finished, a new update can be started again.
    const again = await request(app)
      .post('/admin/api/update-fleets')
      .set('Cookie', cookie)
      .send({});
    expect(again.status).toBe(202);
    await vi.waitFor(() => expect(resolvers).toHaveLength(4));
    resolvers[3]();
    await vi.waitFor(() => expect(events.filter((e) => e === 'start:sa7')).toHaveLength(2));
  });

  it('returns 503 from force update when no scheduler is configured', async () => {
    const app = makeApp('secret-token');
    const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
    const cookie = login.headers['set-cookie']?.[0] ?? '';
    const res = await request(app)
      .post('/admin/api/update-fleets')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(503);
  });

  it('persists timeout overrides, validates search < backend, and clearing restores env', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-timeouts-'));
    try {
      const runtimeConfigStore = createRuntimeConfigStore({ dataDir: configDir });
      runtimeConfigStore.load();
      const app = makeApp('secret-token', undefined, undefined, runtimeConfigStore);
      const login = await request(app).post('/admin/login').type('form').send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';
      const page = await request(app).get('/admin').set('Cookie', cookie);
      expect(page.text).toContain('id="runtime-backendTimeoutMs"');
      expect(page.text).toContain('id="runtime-httpTimeoutMs"');
      expect(page.text).toContain('id="runtime-maxStreamsPerProvider"');
      expect(page.text).toContain('id="runtime-maxStreams"');
      expect(page.text).toContain('id="runtime-searchConcurrency"');
      expect(page.text).toContain('How many Vega providers are queried at the same time for one query');
      expect(page.text).toContain('Most streams a single provider can return for one query');
      expect(page.text).toContain('Per-request timeout for outbound provider HTTP calls');
      expect(page.text).toContain('Consecutive failures (errors/timeouts) after which a provider circuit breaker opens');
      expect(page.text).toContain('id="timeouts-save"');
      expect(page.text).not.toContain('Timeouts are deploy-time settings');
      expect(page.text).toContain('id="integrations-section" data-tab="proxy"');
      expect(page.text).toContain('Stream proxy via Cloudflare (segments &amp; manifests)');
      expect(page.text).toContain('Addon egress proxy (residential IP)');
      expect(page.text).not.toContain('style="margin-bottom:14px"');
      expect(page.text).toContain('class="search-bar residential-live" id="residential-live"');
      expect(page.text).toMatch(/id="residential-residentialProxyTimeoutMs"[^>]*min="1000"/);
      expect(page.text).toContain('remoteSavedWarning(data)');

      const saved = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ backendTimeoutMs: 60000, scraperConcurrency: 50, searchConcurrency: 25 });
      expect(saved.status).toBe(200);
      expect(saved.body.restartRequired).toBe(true);
      expect(runtimeConfigStore.get().values.backendTimeoutMs).toBe(60000);
      expect(runtimeConfigStore.get().values.scraperConcurrency).toBe(50);
      expect(runtimeConfigStore.get().values.searchConcurrency).toBe(25);

      const invalid = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ searchTimeoutMs: 70000 });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error).toContain('searchTimeoutMs');

      const invalidHttp = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ httpTimeoutMs: 70000 });
      expect(invalidHttp.status).toBe(400);
      expect(invalidHttp.body.error).toContain('httpTimeoutMs');

      const savedHttp = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ httpTimeoutMs: 30000 });
      expect(savedHttp.status).toBe(200);
      expect(runtimeConfigStore.get().values.httpTimeoutMs).toBe(30000);

      const savedCaps = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ maxStreamsPerProvider: 50, maxStreams: 500 });
      expect(savedCaps.status).toBe(200);
      expect(runtimeConfigStore.get().values.maxStreamsPerProvider).toBe(50);
      expect(runtimeConfigStore.get().values.maxStreams).toBe(500);

      const blockedClear = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ backendTimeoutMs: null });
      expect(blockedClear.status).toBe(400);
      expect(blockedClear.body.error).toContain('httpTimeoutMs');
      expect(runtimeConfigStore.get().values.backendTimeoutMs).toBe(60000);

      const clearedHttp = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ httpTimeoutMs: null });
      expect(clearedHttp.status).toBe(200);
      expect(runtimeConfigStore.get().values.httpTimeoutMs).toBeNull();

      const cleared = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ backendTimeoutMs: null });
      expect(cleared.status).toBe(200);

      const resolution = runtimeConfigStore.resolve({
        CLOUDFLARE_WORKER_URL: undefined,
        CLOUDFLARE_TOKEN: undefined,
        SEGMENT_PROXY_BASE_URL: undefined,
        SEGMENT_PROXY_TOKEN_TTL_MS: 3_600_000,
        MANIFEST_PROXY_TOKEN_TTL_MS: 6_000_000,
        MANIFEST_PROXY_SECRET: undefined,
        LOG_SINK: 'stdout',
        RESIDENTIAL_PROXY_ENABLED: undefined,
        RESIDENTIAL_PROXY_URL: undefined,
        RESIDENTIAL_PROXY_USERNAME: undefined,
        RESIDENTIAL_PROXY_PASSWORD: undefined,
        RESIDENTIAL_PROXY_HOSTS: undefined,
        RESIDENTIAL_PROXY_TIMEOUT_MS: 10_000,
        BACKEND_TIMEOUT_MS: 45000,
        GLOBAL_DEADLINE_MS: 50000,
        SEARCH_TIMEOUT_MS: 30000,
        SCRAPER_CONCURRENCY: 40,
        SA7_CONCURRENCY: 40,
        SEARCH_CONCURRENCY: 40,
        CIRCUIT_FAILURE_THRESHOLD: 3,
        CIRCUIT_COOLDOWN_MS: 300000,
      });
      expect(resolution.values.backendTimeoutMs).toBeUndefined();
      expect(resolution.values.scraperConcurrency).toBe(50);
      expect(resolution.values.searchConcurrency).toBe(25);
      expect(resolution.status.fields.backendTimeoutMs).toMatchObject({
        configured: false,
        source: 'cleared',
      });
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('validates cleared timeout overrides against env fallbacks', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-timeout-fallbacks-'));
    try {
      const runtimeConfigStore = createRuntimeConfigStore({ dataDir: configDir });
      runtimeConfigStore.load();
      const app = makeApp('secret-token', undefined, undefined, runtimeConfigStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';

      runtimeConfigStore.update({ backendTimeoutMs: 90000, searchTimeoutMs: 40000 });
      const blockedSearchFallback = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ backendTimeoutMs: null });
      expect(blockedSearchFallback.status).toBe(400);
      expect(blockedSearchFallback.body.error).toContain('searchTimeoutMs');
      expect(runtimeConfigStore.get().values.backendTimeoutMs).toBe(90000);

      runtimeConfigStore.update({ backendTimeoutMs: 9000, searchTimeoutMs: 5000 });
      const blockedSearchEnvFallback = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ searchTimeoutMs: null });
      expect(blockedSearchEnvFallback.status).toBe(400);
      expect(blockedSearchEnvFallback.body.error).toContain('searchTimeoutMs');
      expect(runtimeConfigStore.get().values.searchTimeoutMs).toBe(5000);

      runtimeConfigStore.update({ backendTimeoutMs: 15000, httpTimeoutMs: 10000 });
      const blockedHttpEnvFallback = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ httpTimeoutMs: null });
      expect(blockedHttpEnvFallback.status).toBe(400);
      expect(blockedHttpEnvFallback.body.error).toContain('httpTimeoutMs');
      expect(runtimeConfigStore.get().values.httpTimeoutMs).toBe(10000);

      runtimeConfigStore.update({ backendTimeoutMs: 90000, searchTimeoutMs: 8000 });
      const allowedClear = await request(app)
        .post('/admin/api/integrations')
        .set('Cookie', cookie)
        .send({ backendTimeoutMs: null });
      expect(allowedClear.status).toBe(200);
      expect(runtimeConfigStore.get().values.backendTimeoutMs).toBeNull();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('renders the residential proxy live status block', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-runtime-ui-'));
    try {
      const runtimeConfigStore = createRuntimeConfigStore({ dataDir: configDir });
      runtimeConfigStore.load();
      const app = makeApp('secret-token', undefined, undefined, runtimeConfigStore);
      const login = await request(app)
        .post('/admin/login')
        .type('form')
        .send({ token: 'secret-token' });
      const cookie = login.headers['set-cookie']?.[0] ?? '';
      const page = await request(app).get('/admin').set('Cookie', cookie);
      expect(page.status).toBe(200);
      expect(page.text).toContain('id="res-proxy-state"');
      expect(page.text).toContain('id="res-proxy-ip"');
      expect(page.text).toContain('id="res-proxy-test"');
      expect(page.text).toContain('runProxyTest');
      expect(page.text).toContain('/admin/api/outbound-proxy/test');
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});
