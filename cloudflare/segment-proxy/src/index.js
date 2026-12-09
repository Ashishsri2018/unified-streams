const MAX_TOKEN_LENGTH = 8192;
const MAX_UPSTREAM_URL_LENGTH = 4096;
const MAX_HEADERS_JSON_LENGTH = 4096;
const MAX_HEADERS = 20;
const MAX_HEADER_VALUE = 1024;
const MAX_REDIRECTS = 2;
const UPSTREAM_TIMEOUT_MS = 20_000;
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
  return { url: payload.u, prefix: payload.m, headers, exp: payload.e };
}

function streamedResponse(upstream, method, deadlineMs) {
  // Enforce the deadline during body streaming too: a slow-drip upstream
  // must not hold the invocation past the header-phase timeout.
  const body = upstream.body && deadlineMs
    ? upstream.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          if (Date.now() > deadlineMs) {
            controller.error(new Error('segment stream deadline exceeded'));
            return;
          }
          controller.enqueue(chunk);
        },
      }))
    : upstream.body;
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
  return new Response(method === 'HEAD' ? null : body, {
    status: upstream.status,
    headers,
  });
}

async function proxySegment(req, verified) {
  const clientRange = req.headers.get('range') || '';
  const range = RANGE_PATTERN.test(clientRange) ? clientRange : '';
  const headers = { ...verified.headers, ...(range ? { Range: range } : {}) };
  const controller = new AbortController();
  const deadlineAt = Date.now() + UPSTREAM_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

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
          clearTimeout(timer);
          return errorResponse(502, 'too many upstream redirects');
        }
        const location = upstream.headers.get('location');
        if (!location) {
          clearTimeout(timer);
          return errorResponse(502, 'invalid upstream redirect');
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          clearTimeout(timer);
          return errorResponse(502, 'invalid upstream redirect');
        }
        if (!isSafeUpstreamUrl(nextUrl) || !nextUrl.startsWith(verified.prefix)) {
          clearTimeout(timer);
          return errorResponse(502, 'upstream redirect outside allowed prefix');
        }
        currentUrl = nextUrl;
        continue;
      }

      clearTimeout(timer);
      if (upstream.status !== 200 && upstream.status !== 206) {
        return errorResponse(502, 'upstream failed');
      }
      return streamedResponse(upstream, req.method, deadlineAt);
    }
    return errorResponse(502, 'too many upstream redirects');
  } catch {
    if (controller.signal.aborted) return errorResponse(504, 'upstream timeout');
    return errorResponse(502, 'upstream failed');
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(req, env) {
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
    return proxySegment(req, verified);
  },
};
