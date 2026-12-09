interface Env {
  DB: D1Database;
  LOG_BUCKET?: R2Bucket;
  AUTH_TOKEN?: string;
}

const DEFAULT_SETTINGS_KEY = 'provider_overrides';
const SETTINGS_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const MAX_SETTINGS_BYTES = 64 * 1024;

function resolveSettingsKey(url: URL): string | null {
  const raw = url.searchParams.get('key');
  if (raw === null) return DEFAULT_SETTINGS_KEY;
  const key = raw.trim();
  return SETTINGS_KEY_PATTERN.test(key) ? key : null;
}

async function tokenMatches(authHeader: string, token: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(authHeader)),
    crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${token}`)),
  ]);
  const left = new Uint8Array(actual);
  const right = new Uint8Array(expected);
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index]! ^ right[index]!;
  }
  return diff === 0;
}

interface SettingsRow {
  value_json: string;
  version: number;
  updated_at: string;
}

interface RawLogEvent {
  id?: string;
  ts: string;
  level: string;
  service: string;
  fleet?: string;
  event: string;
  requestId?: string;
  route?: string;
  type?: string;
  contentId?: string;
  provider?: string;
  outcome?: string;
  status?: number;
  durationMs?: number;
  streams?: number;
  error?: { name: string; message: string; stack?: string };
  meta?: Record<string, unknown>;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (!env.AUTH_TOKEN) {
      return new Response('Ingest token not configured', { status: 503 });
    }
    const authHeader = req.headers.get('authorization') || '';
    if (!(await tokenMatches(authHeader, env.AUTH_TOKEN))) {
      return new Response('Unauthorized', { status: 401 });
    }

    const settingsKey = resolveSettingsKey(url);

    if (url.pathname === '/v1/settings' && req.method === 'GET') {
      if (!settingsKey) return new Response('Invalid settings key', { status: 400 });
      try {
        const row = await env.DB
          .prepare('SELECT value_json, version, updated_at FROM app_settings WHERE key = ?')
          .bind(settingsKey)
          .first<SettingsRow>();
        if (!row) return Response.json({ settings: null });
        return Response.json({
          settings: JSON.parse(row.value_json),
          version: row.version,
          updatedAt: row.updated_at,
        });
      } catch (err) {
        void err;
        return new Response('Internal Server Error', { status: 500 });
      }
    }

    if (url.pathname === '/v1/settings' && req.method === 'PUT') {
      if (!settingsKey) return new Response('Invalid settings key', { status: 400 });
      try {
        const rawBody = await req.text();
        if (rawBody.length > MAX_SETTINGS_BYTES) {
          return new Response('Payload too large', { status: 413 });
        }
        const body = JSON.parse(rawBody) as { settings?: unknown };
        if (!body || typeof body !== 'object' || typeof body.settings !== 'object' || body.settings === null || Array.isArray(body.settings)) {
          return new Response('Invalid settings payload', { status: 400 });
        }
        const valueJson = JSON.stringify(body.settings);
        if (valueJson.length > MAX_SETTINGS_BYTES) {
          return new Response('Payload too large', { status: 413 });
        }
        const now = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO app_settings (key, value_json, version, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             version = app_settings.version + 1,
             updated_at = excluded.updated_at`
        ).bind(settingsKey, valueJson, now).run();
        const row = await env.DB
          .prepare('SELECT version, updated_at FROM app_settings WHERE key = ?')
          .bind(settingsKey)
          .first<{ version: number; updated_at: string }>();
        return Response.json({
          ok: true,
          version: row?.version ?? 1,
          updatedAt: row?.updated_at ?? now,
        });
      } catch (err) {
        void err;
        return new Response('Internal Server Error', { status: 500 });
      }
    }

    if (url.pathname === '/v1/logs' && req.method === 'POST') {
      try {
        const rawBody = await req.text();
        if (rawBody.length > 1_000_000) {
          return new Response('Payload too large', { status: 413 });
        }
        const body = JSON.parse(rawBody) as { events?: unknown };
        const incoming = Array.isArray(body?.events) ? body.events : [];
        const events = incoming
          .slice(0, 500)
          .filter((value): value is RawLogEvent => {
            if (typeof value !== 'object' || value === null) return false;
            const e = value as Record<string, unknown>;
            return (
              typeof e.ts === 'string' && e.ts.length <= 64 &&
              typeof e.level === 'string' && e.level.length <= 16 &&
              typeof e.service === 'string' && e.service.length <= 32 &&
              typeof e.event === 'string' && e.event.length <= 128
            );
          });
        if (events.length === 0) return new Response('OK', { status: 200 });

        // Bounded field lengths: unvalidated meta/error/status must not
        // bloat rows or poison the batch.
        const clamp = (v: unknown, max: number): string | null =>
          typeof v === 'string' && v ? v.slice(0, max) : null;
        const intOrNull = (v: unknown, min: number, max: number): number | null =>
          typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.trunc(v) : null;

        // Insert batch to D1. INSERT OR IGNORE: one duplicate event id
        // (client retry) must not 500 the whole batch.
        const statements = events.map((e) => {
          const id = clamp(e.id, 128) || crypto.randomUUID();
          const metaJson = e.meta ? JSON.stringify(e.meta) : null;
          return env.DB.prepare(
            `INSERT OR IGNORE INTO log_events (id, ts, level, service, fleet, event, request_id, route, type, content_id, provider, outcome, status, duration_ms, streams, error_name, error_message, error_stack, meta_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            id, e.ts, e.level, e.service, clamp(e.fleet, 32), e.event, clamp(e.requestId, 128),
            clamp(e.route, 256), clamp(e.type, 32), clamp(e.contentId, 128), clamp(e.provider, 128),
            clamp(e.outcome, 64), intOrNull(e.status, 0, 999), intOrNull(e.durationMs, 0, 86400000),
            intOrNull(e.streams, 0, 100000), clamp(e.error?.name, 128), clamp(e.error?.message, 2000),
            clamp(e.error?.stack, 8000), metaJson && metaJson.length <= 16384 ? metaJson : null
          );
        });

        await env.DB.batch(statements);

        // Archive to R2 if bound
        if (env.LOG_BUCKET) {
          const key = `logs/${new Date().toISOString().slice(0, 10)}/${Date.now()}-${crypto.randomUUID()}.json`;
          await env.LOG_BUCKET.put(key, JSON.stringify(events));
        }

        return new Response('OK', { status: 200 });
      } catch (err) {
        void err;
        return new Response('Internal Server Error', { status: 500 });
      }
    }

    if (url.pathname === '/v1/query' && req.method === 'GET') {
      const parsedLimit = Number.parseInt(url.searchParams.get('limit') || '50', 10);
      const limit = Number.isFinite(parsedLimit)
        ? Math.min(500, Math.max(1, parsedLimit))
        : 50;
      const fleetParam = url.searchParams.get('fleet');
      const fleet = fleetParam && /^[A-Za-z0-9_-]{1,32}$/.test(fleetParam) ? fleetParam : null;
      let query = 'SELECT * FROM log_events';
      const params: unknown[] = [];
      if (fleet) {
        query += ' WHERE fleet = ?';
        params.push(fleet);
      }
      query += ' ORDER BY ts DESC LIMIT ?';
      params.push(limit);

      const results = await env.DB.prepare(query).bind(...params).all();
      return Response.json(results.results);
    }

    return new Response('Not Found', { status: 404 });
  },
};
