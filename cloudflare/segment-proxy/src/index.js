const MAX_TOKEN_LENGTH = 8192;
const MAX_UPSTREAM_URL_LENGTH = 4096;
const MAX_HEADERS_JSON_LENGTH = 4096;
const MAX_HEADERS = 20;
const MAX_HEADER_VALUE = 1024;
const MAX_REDIRECTS = 2;
const MAX_PREFETCH_HINTS = 2;
const UPSTREAM_TIMEOUT_MS = 20_000;
const PREFETCH_TIMEOUT_MS = 25_000;
const SEGMENT_TOKEN_KIND = 's';
const SAFE_HEADER_NAME = /^[A-Za-z0-9-]+$/;
const RANGE_PATTERN = /^bytes=(?:\d+-\d*|-\d+)$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_HEADERS = new Set([
  'host',
  'cookie',
  'set-cookie',
  'content-length',
  'connection',
  'transfer-encoding',
  'range',
  'accept-encoding',
  'content-encoding',
  'authorization',
  'proxy-authorization',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
};

function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function errorResponse(status, message, extraHeaders = {}) {
  return jsonResponse(status, { error: message }, extraHeaders);
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const keyCache = new Map();

async function hmacKey(secret) {
  let key = keyCache.get(secret);
  if (!key) {
    key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    keyCache.set(secret, key);
  }
  return key;
}

// NOTE: no DNS/private-IP resolution check here by design. Upstream URLs
// only arrive via HMAC-signed tokens minted by the gateway, the signed
// prefix is pinned (verified.prefix), redirects are re-checked against it,
// and fetches run on the Cloudflare edge. A DNS-rebinding defence would
// need resolver pinning the Workers fetch API cannot express.
function isSafeUpstreamUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    url.href === raw &&
    raw.length <= MAX_UPSTREAM_URL_LENGTH
  );
}

function isSafePrefix(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_UPSTREAM_URL_LENGTH) return false;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    url.pathname.endsWith('/') &&
    !url.search &&
    !url.hash &&
    url.href === raw
  );
}

function validateSignedHeaders(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (JSON.stringify(raw).length > MAX_HEADERS_JSON_LENGTH) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_HEADERS) return null;
  const headers = {};
  for (const [name, value] of entries) {
    const key = name.trim();
    if (!SAFE_HEADER_NAME.test(key) || BLOCKED_HEADERS.has(key.toLowerCase())) return null;
    if (typeof value !== 'string' || !value || value.length > MAX_HEADER_VALUE) return null;
    if (/[\r\n\0]/.test(value)) return null;
    headers[key] = value;
  }
  return headers;
}

function validatePrefetchHints(raw, currentUrl, prefix) {
  if (!Array.isArray(raw)) return [];
  const urls = [];
  for (const hint of raw) {
    if (urls.length >= MAX_PREFETCH_HINTS) break;
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)) continue;
    const { o, s } = hint;
    if (typeof o !== 'number' || !Number.isInteger(o) || o < 0 || o > currentUrl.length) continue;
    if (typeof s !== 'string' || !s || s.length > MAX_UPSTREAM_URL_LENGTH) continue;
    if (o + s.length > MAX_UPSTREAM_URL_LENGTH) continue;
    const url = currentUrl.slice(0, o) + s;
    if (url === currentUrl || !isSafeUpstreamUrl(url) || !url.startsWith(prefix)) continue;
    urls.push(url);
  }
  return urls;
}

async function verifySegmentToken(token, secret, now) {
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, signature] = parts;

  let valid = false;
  try {
    const key = await hmacKey(secret);
    valid = await crypto.subtle.verify(
      'HMAC',
      key,
      decodeBase64Url(signature),
      new TextEncoder().encode(body),
    );
  } catch {
    return null;
  }
  if (!valid) return null;

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(body)));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.k !== SEGMENT_TOKEN_KIND) return null;
  if (typeof payload.e !== 'number' || !Number.isFinite(payload.e) || payload.e <= now) return null;
  if (
    typeof payload.u !== 'string' ||
    !payload.u ||
    !isSafeUpstreamUrl(payload.u) ||
    !isSafePrefix(payload.m) ||
    !payload.u.startsWith(payload.m)
  ) {
    return null;
  }
  const headers = validateSignedHeaders(payload.h);
  if (!headers) return null;
  // Hints are an optimisation only: malformed entries are ignored rather
  // than rejecting an otherwise valid segment token.
  const prefetchUrls = validatePrefetchHints(payload.n, payload.u, payload.m);
  return { url: payload.u, prefix: payload.m, headers, exp: payload.e, prefetchUrls };
}

function cancelBody(response) {
  return response.body?.cancel().catch(() => undefined);
}

async function readAndDiscard(response) {
  if (!response.body) return;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done } = await reader.read();
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

// Warm the upstream cache for the next cold segments. Eagerly draining the
// response body makes the origin generate the segment once in the background
// so the player's own request later hits the warm edge/origin path.
async function prefetchSegment(url, headers, prefix, origin) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PREFETCH_TIMEOUT_MS);
  try {
    let currentUrl = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const upstream = await fetch(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (REDIRECT_STATUSES.has(upstream.status)) {
        const location = upstream.headers.get('location');
        await cancelBody(upstream);
        if (!location || hop === MAX_REDIRECTS) return;
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          return;
        }
        if (!isSafeUpstreamUrl(nextUrl) || !nextUrl.startsWith(prefix)) return;
        currentUrl = nextUrl;
        continue;
      }
      if (upstream.status !== 200 && upstream.status !== 206) {
        await cancelBody(upstream);
        return;
      }
      await readAndDiscard(upstream);
      return;
    }
  } catch {
    // Background warming is best-effort and never affects playback.
  } finally {
    clearTimeout(timer);
  }
}

function schedulePrefetch(prefetchUrls, headers, prefix, origin, ctx) {
  if (prefetchUrls.length === 0) return;
  if (!ctx || typeof ctx.waitUntil !== 'function') return;
  ctx.waitUntil(
    Promise.all(prefetchUrls.map((url) => prefetchSegment(url, headers, prefix, origin))),
  );
}

function streamedResponse(upstream, method, deadlineAt, hooks) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  const contentType = upstream.headers.get('content-type');
  if (contentType) headers.set('Content-Type', contentType);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) headers.set('Content-Range', contentRange);
  const acceptRanges = upstream.headers.get('accept-ranges');
  if (acceptRanges) headers.set('Accept-Ranges', acceptRanges);

  if (method === 'HEAD' || !upstream.body) {
    hooks.clear();
    void cancelBody(upstream);
    return new Response(null, { status: upstream.status, headers });
  }

  const reader = upstream.body.getReader();
  let finished = false;
  let streamController;
  const finish = () => {
    if (finished) return;
    finished = true;
    hooks.clear();
  };
  const fail = (error) => {
    if (finished) return;
    finish();
    try {
      streamController?.error(error);
    } catch {
      // The stream may already be closed or canceled.
    }
    void reader.cancel(error).catch(() => undefined);
  };
  hooks.setOnTimeout(() => fail(new Error('segment stream deadline exceeded')));

  const body = new ReadableStream({
    start(controller) {
      streamController = controller;
    },
    async pull(controller) {
      if (finished) return;
      if (Date.now() > deadlineAt) {
        fail(new Error('segment stream deadline exceeded'));
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          finish();
          controller.close();
          return;
        }
        if (value) controller.enqueue(value);
      } catch (error) {
        if (finished) return;
        finish();
        controller.error(error instanceof Error ? error : new Error('segment stream failed'));
      }
    },
    cancel(reason) {
      finish();
      hooks.abort();
      return reader.cancel(reason).catch(() => undefined);
    },
  });
  return new Response(body, { status: upstream.status, headers });
}

async function proxySegment(req, verified) {
  const clientRange = req.headers.get('range') || '';
  const range = RANGE_PATTERN.test(clientRange) ? clientRange : '';
  const headers = { ...verified.headers, ...(range ? { Range: range } : {}) };
  const controller = new AbortController();
  const deadlineAt = Date.now() + UPSTREAM_TIMEOUT_MS;
  let onStreamTimeout = null;
  let timer;
  let handedOff = false;
  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  timer = setTimeout(() => {
    controller.abort();
    onStreamTimeout?.();
  }, UPSTREAM_TIMEOUT_MS);
  const hooks = {
    clear: clearTimer,
    setOnTimeout: (callback) => {
      onStreamTimeout = callback;
    },
    abort: () => controller.abort(),
  };

  try {
    let currentUrl = verified.url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const upstream = await fetch(currentUrl, {
        method: req.method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (REDIRECT_STATUSES.has(upstream.status)) {
        if (hop === MAX_REDIRECTS) {
          await cancelBody(upstream);
          return errorResponse(502, 'too many upstream redirects');
        }
        const location = upstream.headers.get('location');
        if (!location) {
          await cancelBody(upstream);
          return errorResponse(502, 'invalid upstream redirect');
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          await cancelBody(upstream);
          return errorResponse(502, 'invalid upstream redirect');
        }
        if (!isSafeUpstreamUrl(nextUrl) || !nextUrl.startsWith(verified.prefix)) {
          await cancelBody(upstream);
          return errorResponse(502, 'upstream redirect outside allowed prefix');
        }
        await cancelBody(upstream);
        currentUrl = nextUrl;
        continue;
      }

      if (upstream.status !== 200 && upstream.status !== 206) {
        await cancelBody(upstream);
        return errorResponse(502, 'upstream failed');
      }
      const response = streamedResponse(upstream, req.method, deadlineAt, hooks);
      handedOff = true;
      return response;
    }
    return errorResponse(502, 'too many upstream redirects');
  } catch {
    if (controller.signal.aborted) return errorResponse(504, 'upstream timeout');
    return errorResponse(502, 'upstream failed');
  } finally {
    if (!handedOff) clearTimer();
  }
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: { ...CORS_HEADERS, Allow: 'GET, HEAD, OPTIONS' },
      });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return errorResponse(405, 'Method Not Allowed', { Allow: 'GET, HEAD, OPTIONS' });
    }

    const url = new URL(req.url);
    if (url.pathname !== '/proxy/segment') {
      return errorResponse(404, 'Not Found');
    }
    if (!env || !env.MANIFEST_PROXY_SECRET) {
      return errorResponse(503, 'segment proxy secret not configured');
    }
    const token = url.searchParams.get('t') || '';
    if (!token) return errorResponse(400, 'missing token');

    const verified = await verifySegmentToken(token, env.MANIFEST_PROXY_SECRET, Date.now());
    if (!verified) return errorResponse(403, 'invalid or expired token');
    if (req.method === 'GET') {
      schedulePrefetch(
        verified.prefetchUrls,
        verified.headers,
        verified.prefix,
        new URL(verified.url).origin,
        ctx,
      );
    }
    return proxySegment(req, verified);
  },
};
