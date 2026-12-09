import crypto from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import { isProviderLocked } from '../core/policy.js';
import {
  isAdoptedUpstreamDisabled,
  loadProviderPolicy,
} from '../core/providerPolicy.js';
import { FLEETS, type FleetName } from '../core/providerOverrides.js';
import { MANIFEST_PROXY_MODES } from '../core/manifestProxyConfig.js';
import {
  ProviderCredentialsPatchSchema,
  type ProviderCredentialsStatus,
} from '../core/providerCredentials.js';
import {
  DEFAULT_LOG_SINK,
  DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS,
  DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS,
  RuntimeConfigPatchSchema,
  type RuntimeConfigStatus,
} from '../core/runtimeConfig.js';
import type { ProviderCatalogResponse } from '../core/contract.js';
import type { StreamHandlerContext } from './stream.js';
import type { RemoteSettingsBlob } from '../core/remoteSettings.js';
import { getPublicBaseUrl } from './configure.js';
import { logger } from '../core/logger.js';
import {
  clearSessionCookie,
  isAuthenticated,
  sameOrigin,
  setSessionCookie,
  verifyAdminToken,
} from './adminAuth.js';
import { renderAdminLoginPage, renderAdminPage } from './adminHtml.js';

const ToggleSchema = z.object({
  fleet: z.enum(FLEETS),
  id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_.*-]+$/),
  enabled: z.boolean().nullable(),
});

const ProxyAddSchema = z.object({
  match: z.string().trim().min(1).max(2048),
  mode: z.enum(MANIFEST_PROXY_MODES).default('manifest'),
  headers: z.record(z.string(), z.string()).optional(),
});

const ProxyModeSchema = z.object({
  id: z.string().trim().min(1).max(128),
  mode: z.enum(MANIFEST_PROXY_MODES),
});

const ProxyToggleSchema = z.object({
  id: z.string().trim().min(1).max(128),
  enabled: z.boolean(),
});

const ProxyIdSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

interface FleetCatalog {
  fleet: FleetName;
  version: number;
  providers: ProviderCatalogResponse['providers'];
  error: string | null;
}

interface AdminCatalog {
  version: number;
  fleets: FleetCatalog[];
}

function newNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

function setHtmlHeaders(res: Response, nonce: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none';`,
  );
}

export function createAdminRouter(ctx: StreamHandlerContext): Router {
  const router = express.Router();
  const store = ctx.overridesStore;
  const adminToken = ctx.adminToken;
  if (!store || !adminToken) {
    throw new Error('admin router requires token and overrides store');
  }
  const overrides = store;
  const credentialsStore = ctx.credentialsStore;
  const runtimeConfigStore = ctx.runtimeConfigStore;
  const policy = loadProviderPolicy();

  function currentCredentialStatus(): ProviderCredentialsStatus | undefined {
    if (!credentialsStore) return undefined;
    if (ctx.getCredentialStatus) return ctx.getCredentialStatus();
    return credentialsStore.resolve({
      TMDB_API_KEY: undefined,
      FEBBOX_UI_COOKIE: undefined,
      GRAMCINEMA_TOKEN: undefined,
      KARTOONS_TOKEN: undefined,
    }).status;
  }

  function currentRuntimeConfigStatus(): RuntimeConfigStatus | undefined {
    if (!runtimeConfigStore) return undefined;
    if (ctx.getRuntimeConfigStatus) return ctx.getRuntimeConfigStatus();
    return runtimeConfigStore.resolve({
      CLOUDFLARE_WORKER_URL: undefined,
      CLOUDFLARE_TOKEN: undefined,
      SEGMENT_PROXY_BASE_URL: undefined,
      SEGMENT_PROXY_TOKEN_TTL_MS: DEFAULT_SEGMENT_PROXY_TOKEN_TTL_MS,
      MANIFEST_PROXY_TOKEN_TTL_MS: DEFAULT_MANIFEST_PROXY_TOKEN_TTL_MS,
      MANIFEST_PROXY_SECRET: undefined,
      LOG_SINK: DEFAULT_LOG_SINK,
      RESIDENTIAL_PROXY_ENABLED: undefined,
      RESIDENTIAL_PROXY_URL: undefined,
      RESIDENTIAL_PROXY_USERNAME: undefined,
      RESIDENTIAL_PROXY_PASSWORD: undefined,
      RESIDENTIAL_PROXY_HOSTS: undefined,
      RESIDENTIAL_PROXY_TIMEOUT_MS: 10_000,
    }).status;
  }

  let toggleQueue: Promise<unknown> = Promise.resolve();
  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = toggleQueue.then(task, task);
    toggleQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function serializeRuntimeConfigForRemote(file: {
    version: number;
    updatedAt?: string;
    values: Partial<Record<string, string | number | boolean | null | undefined>>;
  }): Record<string, unknown> {
    const section: Record<string, unknown> = {
      version: file.version,
      ...(file.updatedAt ? { updatedAt: file.updatedAt } : {}),
    };
    for (const [field, value] of Object.entries(file.values)) {
      if (value !== undefined) section[field] = value;
    }
    return section;
  }

  function currentRemoteSnapshot(): RemoteSettingsBlob {
    const proxyStore = ctx.manifestProxy?.store;
    const runtimeConfig = runtimeConfigStore
      ? serializeRuntimeConfigForRemote(runtimeConfigStore.get())
      : undefined;
    return {
      ...overrides.get(),
      ...(proxyStore ? { manifestProxy: proxyStore.get() } : {}),
      ...(runtimeConfig ? { runtimeConfig } : {}),
    };
  }

  async function saveRemoteSnapshot(): Promise<{ version: number; updatedAt?: string }> {
    const remote = ctx.remoteSettings;
    if (!remote || !remote.isConfigured()) {
      throw new Error('Cloudflare settings backup is not configured');
    }
    return remote.save(currentRemoteSnapshot());
  }

  async function saveRemoteSnapshotBestEffort(context: Record<string, unknown>): Promise<boolean> {
    const remote = ctx.remoteSettings;
    if (!remote || !remote.isConfigured()) return false;
    try {
      await remote.save(currentRemoteSnapshot());
      return true;
    } catch (error) {
      logger.warn('admin.remote_snapshot_save_failed', {
        ...context,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async function readCatalog(): Promise<AdminCatalog> {
    const fleets = await Promise.all(
      FLEETS.map(async (fleet): Promise<FleetCatalog> => {
        const result = await ctx.workers[fleet].getProviders();
        if ('error' in result) {
          return { fleet, version: 0, providers: [], error: result.error };
        }
        return { fleet, version: result.version, providers: result.providers, error: null };
      }),
    );
    return { version: overrides.getVersion(), fleets };
  }

  router.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    if (!sameOrigin(req)) {
      logger.warn('admin.origin_rejected', {
        origin: req.header('origin')?.slice(0, 200),
        host: req.header('host'),
        forwardedHost: req.header('x-forwarded-host'),
      });
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const token = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).token : undefined;
    if (!verifyAdminToken(token, adminToken)) {
      logger.warn('admin.login_failed', { ip: req.ip });
      const nonce = newNonce();
      res.status(401);
      setHtmlHeaders(res, nonce);
      res.send(
        renderAdminLoginPage({
          addonName: 'Unified Streams',
          logoUrl: `${getPublicBaseUrl(req, ctx.publicBaseUrl)}/logo.svg`,
          scriptNonce: nonce,
          error: 'Invalid admin token.',
        }),
      );
      return;
    }
    setSessionCookie(req, res, adminToken);
    res.redirect(303, '/admin');
  });

  router.post('/logout', (req, res) => {
    if (!sameOrigin(req)) {
      logger.warn('admin.origin_rejected', {
        origin: req.header('origin')?.slice(0, 200),
        host: req.header('host'),
        forwardedHost: req.header('x-forwarded-host'),
        route: 'logout',
      });
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    clearSessionCookie(req, res);
    res.redirect(303, '/admin');
  });

  router.use((req: Request, res: Response, next) => {
    if (isAuthenticated(req, adminToken)) {
      next();
      return;
    }
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.status(401);
    const nonce = newNonce();
    setHtmlHeaders(res, nonce);
    res.send(
      renderAdminLoginPage({
        addonName: 'Unified Streams',
        logoUrl: `${getPublicBaseUrl(req, ctx.publicBaseUrl)}/logo.svg`,
        scriptNonce: nonce,
      }),
    );
  });

  router.get('/', (req, res) => {
    const nonce = newNonce();
    setHtmlHeaders(res, nonce);
    res.send(
      renderAdminPage({
        addonName: 'Unified Streams',
        logoUrl: `${getPublicBaseUrl(req, ctx.publicBaseUrl)}/logo.svg`,
        configureUrl: `${getPublicBaseUrl(req, ctx.publicBaseUrl)}/configure`,
        scriptNonce: nonce,
        settings: ctx.adminSettings,
        version: overrides.getVersion(),
        remoteBackupEnabled: Boolean(ctx.remoteSettings?.isConfigured()),
        manifestProxyEnabled: Boolean(ctx.manifestProxy?.store),
        ...(credentialsStore ? { credentials: currentCredentialStatus() } : {}),
        ...(runtimeConfigStore ? { integrations: currentRuntimeConfigStatus() } : {}),
        ...(runtimeConfigStore ? { residential: currentRuntimeConfigStatus() } : {}),
      }),
    );
  });

  router.get('/api/catalog', async (_req, res) => {
    try {
      res.status(200).json(await readCatalog());
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/api/credentials', (_req, res) => {
    const status = currentCredentialStatus();
    if (!status) {
      res.status(503).json({ error: 'provider credential store is not configured' });
      return;
    }
    res.status(200).json(status);
  });

  router.post('/api/credentials', express.json({ limit: '16kb' }), async (req, res) => {
    if (!sameOrigin(req)) {
      logger.warn('admin.origin_rejected', {
        origin: req.header('origin')?.slice(0, 200),
        host: req.header('host'),
        forwardedHost: req.header('x-forwarded-host'),
        route: 'credentials',
      });
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!credentialsStore) {
      res.status(503).json({ error: 'provider credential store is not configured' });
      return;
    }
    const parsed = ProviderCredentialsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid provider credentials' });
      return;
    }
    const changed = Object.keys(parsed.data);
    if (changed.length === 0) {
      res.status(400).json({ error: 'No credential fields supplied' });
      return;
    }

    await serialize(async () => {
      try {
        credentialsStore.update(parsed.data);
        ctx.cache.clear();
        const status = currentCredentialStatus();
        logger.info('admin.provider_credentials_updated', {
          fields: changed,
          version: status?.version ?? credentialsStore.get().version,
        });
        res.status(200).json({
          ok: true,
          version: status?.version ?? credentialsStore.get().version,
          restartRequired: true,
          ...(status ? { fields: status.fields } : {}),
        });
      } catch (error) {
        logger.error('admin.provider_credentials_failed', error);
        res.status(500).json({ ok: false, error: 'Failed to save provider credentials' });
      }
    });
  });

  router.get('/api/integrations', (_req, res) => {
    const status = currentRuntimeConfigStatus();
    if (!status) {
      res.status(503).json({ error: 'runtime config store is not configured' });
      return;
    }
    res.status(200).json(status);
  });

  router.post('/api/integrations', express.json({ limit: '16kb' }), async (req, res) => {
    if (!sameOrigin(req)) {
      logger.warn('admin.origin_rejected', {
        origin: req.header('origin')?.slice(0, 200),
        host: req.header('host'),
        forwardedHost: req.header('x-forwarded-host'),
        route: 'integrations',
      });
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!runtimeConfigStore) {
      res.status(503).json({ error: 'runtime config store is not configured' });
      return;
    }
    const parsed = RuntimeConfigPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid runtime config' });
      return;
    }
    const changed = Object.keys(parsed.data);
    if (changed.length === 0) {
      res.status(400).json({ error: 'No runtime config fields supplied' });
      return;
    }

    await serialize(async () => {
      try {
        runtimeConfigStore.update(parsed.data);
        const status = currentRuntimeConfigStatus();
        // Back up every runtime config change to the instance Cloudflare row so
        // it survives container restarts on hosts without a persistent disk.
        const remoteSaved = await saveRemoteSnapshotBestEffort({
          route: 'integrations',
          fields: changed,
        });
        logger.info('admin.runtime_config_updated', {
          fields: changed,
          version: status?.version ?? runtimeConfigStore.get().version,
          remoteSaved,
        });
        res.status(200).json({
          ok: true,
          version: status?.version ?? runtimeConfigStore.get().version,
          restartRequired: true,
          remoteSaved,
          ...(status ? { fields: status.fields } : {}),
        });
      } catch (error) {
        logger.error('admin.runtime_config_failed', error);
        res.status(500).json({ ok: false, error: 'Failed to save runtime config' });
      }
    });
  });

  router.post(
    '/api/outbound-proxy/test',
    async (req, res) => {
      if (!sameOrigin(req)) {
        logger.warn('admin.origin_rejected', {
          origin: req.header('origin')?.slice(0, 200),
          host: req.header('host'),
          forwardedHost: req.header('x-forwarded-host'),
          route: 'outbound-proxy-test',
        });
        res.status(403).json({ ok: false, error: 'Forbidden' });
        return;
      }
      if (!runtimeConfigStore) {
        res.status(503).json({ ok: false, error: 'runtime config store is not configured' });
        return;
      }
      const values = ctx.getRuntimeConfigValues?.() ?? runtimeConfigStore.get().values;
      const enabled = typeof values.residentialProxyEnabled === 'boolean' ? values.residentialProxyEnabled : undefined;
      const url = typeof values.residentialProxyUrl === 'string' ? values.residentialProxyUrl : undefined;
      if (!enabled || !url) {
        res.status(200).json({ ok: false, proxyEnabled: false, message: 'Proxy not enabled or URL missing' });
        return;
      }
      try {
        const { checkProxyHealth } = await import('../core/outboundProxy.js');
        const result = await checkProxyHealth({
          enabled: true,
          url,
          username: typeof values.residentialProxyUsername === 'string' ? values.residentialProxyUsername : undefined,
          password: typeof values.residentialProxyPassword === 'string' ? values.residentialProxyPassword : undefined,
          hosts: typeof values.residentialProxyHosts === 'string' ? values.residentialProxyHosts : undefined,
          timeoutMs: typeof values.residentialProxyTimeoutMs === 'number' ? values.residentialProxyTimeoutMs : 10_000,
        });
        res.status(200).json({ ok: result.ok, egressIp: result.egressIp, latencyMs: result.latencyMs });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  router.post(
    '/api/providers/toggle',
    express.json({ limit: '16kb' }),
    async (req, res) => {
      if (!sameOrigin(req)) {
        logger.warn('admin.origin_rejected', {
          origin: req.header('origin')?.slice(0, 200),
          host: req.header('host'),
          forwardedHost: req.header('x-forwarded-host'),
          route: 'toggle',
        });
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      const parsed = ToggleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid toggle request' });
        return;
      }
      const { fleet, id, enabled } = parsed.data;
      const key = id.toLowerCase();
      if (isProviderLocked(key, policy.locked)) {
        res.status(409).json({ error: `${id} is locked by policy` });
        return;
      }

      await serialize(async () => {
        try {
          const catalog = await readCatalog();
          const target = catalog.fleets.find((item) => item.fleet === fleet);
          if (!target || target.error) {
            res.status(503).json({ error: target?.error ?? `${fleet} catalog unavailable` });
            return;
          }
          const catalogEntry = target.providers.find(
            (provider) => provider.id.toLowerCase() === key,
          );
          if (!catalogEntry && enabled !== null) {
            res.status(404).json({ error: `${id} is not present in the ${fleet} catalog` });
            return;
          }
          if (
            enabled === true &&
            catalogEntry &&
            catalogEntry.upstreamEnabled === false &&
            !isAdoptedUpstreamDisabled(id, policy)
          ) {
            res.status(409).json({
              error: `${id} is disabled upstream; add it to adoptUpstreamDisabled and redeploy`,
            });
            return;
          }

          const previousOverrides = overrides.getFleet(fleet);
          const nextOverrides: Record<string, boolean> = { ...previousOverrides };
          if (enabled === null) {
            delete nextOverrides[key];
          } else {
            nextOverrides[key] = enabled;
          }
          const currentValue = previousOverrides[key];
          const changed = enabled === null ? currentValue !== undefined : currentValue !== enabled;
          if (!changed) {
            // Nothing changed: reuse the catalog already read above.
            res.status(200).json({ ok: true, version: overrides.getVersion(), catalog });
            return;
          }

          const version = overrides.getVersion() + 1;
          const selection = await ctx.workers[fleet].setProviderSelection(nextOverrides, version);
          if (!selection.ok) {
            res.status(502).json({
              ok: false,
              version,
              error: selection.error ?? 'worker rejected provider selection',
            });
            return;
          }

          try {
            overrides.setOverride(fleet, id, enabled);
          } catch (error) {
            await ctx.workers[fleet].setProviderSelection(previousOverrides, version - 1).catch(() => undefined);
            logger.error('admin.persist_failed', error, { fleet, provider: id });
            res.status(500).json({ ok: false, error: 'Failed to persist provider override' });
            return;
          }

          ctx.cache.clear();
          logger.info('admin.provider_selection', {
            fleet,
            provider: id,
            enabled,
            version: overrides.getVersion(),
          });
          res.status(200).json({
            ok: true,
            version: overrides.getVersion(),
            catalog: await readCatalog(),
          });
        } catch (error) {
          logger.error('admin.toggle_failed', error, { fleet, provider: id });
          if (!res.headersSent) {
            res.status(500).json({ ok: false, error: 'Provider toggle failed' });
          }
        }
      });
    },
  );

  router.get('/api/manifest-proxy', (_req, res) => {
    const proxyStore = ctx.manifestProxy?.store;
    if (!proxyStore) {
      res.status(503).json({ error: 'manifest proxy is not configured' });
      return;
    }
    res.status(200).json({ version: proxyStore.getVersion(), entries: proxyStore.getEntries() });
  });

  router.post(
    '/api/manifest-proxy/add',
    express.json({ limit: '32kb' }),
    async (req, res) => {
      if (!sameOrigin(req)) {
        logger.warn('admin.origin_rejected', {
          origin: req.header('origin')?.slice(0, 200),
          host: req.header('host'),
          forwardedHost: req.header('x-forwarded-host'),
          route: 'manifest_proxy_add',
        });
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      const proxyStore = ctx.manifestProxy?.store;
      if (!proxyStore) {
        res.status(503).json({ error: 'manifest proxy is not configured' });
        return;
      }
      const parsed = ProxyAddSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid manifest proxy entry' });
        return;
      }
      await serialize(async () => {
        try {
          const entry = proxyStore.add(parsed.data);
          ctx.cache.clear();
          logger.info('admin.manifest_proxy_added', {
            id: entry.id,
            host: new URL(entry.match).hostname,
            version: proxyStore.getVersion(),
          });
          const remoteSaved = await saveRemoteSnapshotBestEffort({
            route: 'manifest_proxy_add',
            id: entry.id,
          });
          res.status(200).json({
            ok: true,
            version: proxyStore.getVersion(),
            entry,
            entries: proxyStore.getEntries(),
            remoteSaved,
          });
        } catch (error) {
          res.status(400).json({
            error: error instanceof Error ? error.message : 'Failed to add manifest proxy entry',
          });
        }
      });
    },
  );

  router.post(
    '/api/manifest-proxy/toggle',
    express.json({ limit: '8kb' }),
    async (req, res) => {
      if (!sameOrigin(req)) {
        logger.warn('admin.origin_rejected', {
          origin: req.header('origin')?.slice(0, 200),
          host: req.header('host'),
          forwardedHost: req.header('x-forwarded-host'),
          route: 'manifest_proxy_toggle',
        });
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      const proxyStore = ctx.manifestProxy?.store;
      if (!proxyStore) {
        res.status(503).json({ error: 'manifest proxy is not configured' });
        return;
      }
      const parsed = ProxyToggleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid manifest proxy toggle' });
        return;
      }
      await serialize(async () => {
        try {
          const entry = proxyStore.toggle(parsed.data.id, parsed.data.enabled);
          ctx.cache.clear();
          logger.info('admin.manifest_proxy_toggled', {
            id: entry.id,
            enabled: entry.enabled,
            version: proxyStore.getVersion(),
          });
          const remoteSaved = await saveRemoteSnapshotBestEffort({
            route: 'manifest_proxy_toggle',
            id: entry.id,
          });
          res.status(200).json({
            ok: true,
            version: proxyStore.getVersion(),
            entries: proxyStore.getEntries(),
            remoteSaved,
          });
        } catch (error) {
          res.status(404).json({
            error: error instanceof Error ? error.message : 'Manifest proxy entry not found',
          });
        }
      });
    },
  );

  router.post(
    '/api/manifest-proxy/mode',
    express.json({ limit: '8kb' }),
    async (req, res) => {
      if (!sameOrigin(req)) {
        logger.warn('admin.origin_rejected', {
          origin: req.header('origin')?.slice(0, 200),
          host: req.header('host'),
          forwardedHost: req.header('x-forwarded-host'),
          route: 'manifest_proxy_mode',
        });
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      const proxyStore = ctx.manifestProxy?.store;
      if (!proxyStore) {
        res.status(503).json({ error: 'manifest proxy is not configured' });
        return;
      }
      const parsed = ProxyModeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid manifest proxy mode' });
        return;
      }
      await serialize(async () => {
        try {
          const entry = proxyStore.setMode(parsed.data.id, parsed.data.mode);
          ctx.cache.clear();
          logger.info('admin.manifest_proxy_mode_changed', {
            id: entry.id,
            mode: entry.mode,
            version: proxyStore.getVersion(),
          });
          const remoteSaved = await saveRemoteSnapshotBestEffort({
            route: 'manifest_proxy_mode',
            id: entry.id,
          });
          res.status(200).json({
            ok: true,
            version: proxyStore.getVersion(),
            entries: proxyStore.getEntries(),
            remoteSaved,
          });
        } catch (error) {
          res.status(404).json({
            error: error instanceof Error ? error.message : 'Manifest proxy entry not found',
          });
        }
      });
    },
  );

  router.post(
    '/api/manifest-proxy/remove',
    express.json({ limit: '8kb' }),
    async (req, res) => {
      if (!sameOrigin(req)) {
        logger.warn('admin.origin_rejected', {
          origin: req.header('origin')?.slice(0, 200),
          host: req.header('host'),
          forwardedHost: req.header('x-forwarded-host'),
          route: 'manifest_proxy_remove',
        });
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      const proxyStore = ctx.manifestProxy?.store;
      if (!proxyStore) {
        res.status(503).json({ error: 'manifest proxy is not configured' });
        return;
      }
      const parsed = ProxyIdSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid manifest proxy remove request' });
        return;
      }
      await serialize(async () => {
        const removed = proxyStore.remove(parsed.data.id);
        if (!removed) {
          res.status(404).json({ error: 'Manifest proxy entry not found' });
          return;
        }
        ctx.cache.clear();
        logger.info('admin.manifest_proxy_removed', {
          id: removed.id,
          enabled: removed.enabled,
          version: proxyStore.getVersion(),
        });
        const remoteSaved = await saveRemoteSnapshotBestEffort({
          route: 'manifest_proxy_remove',
          id: removed.id,
        });
        res.status(200).json({
          ok: true,
          version: proxyStore.getVersion(),
          entries: proxyStore.getEntries(),
          remoteSaved,
        });
      });
    },
  );

  router.post('/api/providers/save', async (req, res) => {
    if (!sameOrigin(req)) {
      logger.warn('admin.origin_rejected', {
        origin: req.header('origin')?.slice(0, 200),
        host: req.header('host'),
        forwardedHost: req.header('x-forwarded-host'),
        route: 'save',
      });
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const remote = ctx.remoteSettings;
    if (!remote || !remote.isConfigured()) {
      res.status(503).json({ error: 'Cloudflare settings backup is not configured' });
      return;
    }

    await serialize(async () => {
      try {
        const saved = await saveRemoteSnapshot();
        logger.info('admin.provider_overrides_saved', {
          version: overrides.getVersion(),
          manifestProxyVersion: ctx.manifestProxy?.store?.getVersion() ?? 0,
          remoteVersion: saved.version,
        });
        res.status(200).json({
          ok: true,
          remoteVersion: saved.version,
          ...(saved.updatedAt ? { remoteUpdatedAt: saved.updatedAt } : {}),
        });
      } catch (error) {
        logger.error('admin.provider_overrides_save_failed', error);
        res.status(502).json({ ok: false, error: 'Failed to save overrides to Cloudflare' });
      }
    });
  });

  return router;
}
