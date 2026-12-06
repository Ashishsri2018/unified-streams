/**
 * Canonical URL and stream classifier.
 * Single source of truth for:
 * - Direct playable media recognition (extensions and streaming API endpoints like /api/watch/m3u8)
 * - Compressed archive detection (.zip, .rar, etc.)
 * - HTML web / embed page detection
 * - Blocker / anti-bot endpoint filtering
 * - Canonical stream key normalization for cross-fleet deduplication
 */

export const ARCHIVE_EXTENSIONS = /\.(zip|rar|7z|tar|gz|bz2|iso|xz|tgz|tbz2|zst)($|\?|&|#)/i;
export const BLOCKER_URL_PATTERN = /\/(slowdown|ratelimit|antibot)\b/i;

// Direct media extensions or unambiguous path segments (e.g. .m3u8, /m3u8, .mp4, /mp4, .mpd, /mpd).
// Ambiguous two/three-letter path segments such as /ts/ and /mov/ are intentionally excluded.
export const DIRECT_MEDIA_PATTERN =
  /\.(mp4|mkv|m4v|webm|avi|mov|flv|m3u8|mpd|ts|3gp|3g2|ogv|ogg|mpg|mpeg|wmv|asf|vob|m2ts|mp3|aac|flac|wav|m4a|opus)(?:$|[?&#/])|\/(mp4|mkv|m4v|webm|avi|flv|m3u8|mpd|3gp|3g2|ogv|ogg|mpg|mpeg|wmv|asf|vob|m2ts|mp3|aac|flac|wav|m4a|opus)(?:$|[?&#/])/i;
const DIRECT_ENDPOINT_HOST_PATTERN = /streamtape\./i;
const DIRECT_ENDPOINT_PATH_PATTERN = /\/(?:get_video)(?:$|[?&#/])/i;
export const HTML_EXTENSIONS = /\.(html?|php|aspx?|jsp|cgi)($|\?|&|#)/i;

export const EMBED_OR_WEB_PATTERNS = [
  /\/embed(?:\/|\?|$)/i,
  /\/player(?:\/|\?|$)/i,
  /\/watch(?:\/|\?|$)/i,
  /\/iframe(?:\/|\?|$)/i,
  /\/tg\/(?:go|bot)\b/i,
  /t\.me\//i,
  /telegram\./i,
];

export const KNOWN_EMBED_DOMAINS = [
  'moviesapi.to',
  'vidspark.to',
  'rubystm.com',
  'streamruby.net',
  'filesforever.link',
  'modiplay.xyz',
  'screenscape.me',
  'peachify.top',
  'nxsha.app',
  'nhdapi.com',
  'moviesnexus.fun',
  'vidrift.net',
  'vidout.pages.dev',
  'filmu.in',
  'vidbolt.xyz',
  'primesrc.',
  'xpass.',
  'vidrock.',
  'vaplayer.',
  'telegram.me',
  't.me',
  '2embed.to',
  '2embed.cc',
  'autoembed.to',
  'multimovies.site',
  'superembed.stream',
  'player.smashystream.com',
  'streamwish.to',
  'vidlox.me',
  'doodstream.com',
  'dood.to',
  'dood.so',
  'mixdrop.co',
  'filelions.to',
  'streamtape.com',
];

export interface StreamTextHint {
  server?: unknown;
  name?: unknown;
  title?: unknown;
  tag?: unknown;
  tags?: unknown[];
  quality?: unknown;
  externalUrl?: unknown;
}

export function isBlockerUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return BLOCKER_URL_PATTERN.test(rawUrl);
}

export function isArchiveUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (ARCHIVE_EXTENSIONS.test(rawUrl)) return true;
  try {
    const parsed = new URL(rawUrl);
    return ARCHIVE_EXTENSIONS.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isDirectMediaUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname;
    if (DIRECT_MEDIA_PATTERN.test(pathname)) {
      return true;
    }
    if (
      DIRECT_ENDPOINT_HOST_PATTERN.test(parsed.hostname) &&
      DIRECT_ENDPOINT_PATH_PATTERN.test(pathname)
    ) {
      return true;
    }
    // Check direct media in query parameters (e.g. ?url=...master.m3u8)
    for (const param of ['url', 'stream', 'link', 'source', 'src', 'file', 'm3u8']) {
      const val = parsed.searchParams.get(param);
      if (val && DIRECT_MEDIA_PATTERN.test(val)) {
        return true;
      }
    }
    return false;
  } catch {
    return DIRECT_MEDIA_PATTERN.test(rawUrl);
  }
}

function isDirectHost(hostname: string, pathname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host.startsWith('proxy.') ||
    host.endsWith('.r2.cloudflarestorage.com') ||
    host.endsWith('.googleusercontent.com') ||
    host.includes('direct-stream') ||
    (host === 'pixeldrain.com' && pathname.startsWith('/api/file/'))
  );
}

function hasEmbedTextHint(rawUrl: string, hint?: StreamTextHint): boolean {
  if (!hint) return false;
  const tagsStr = Array.isArray(hint.tags)
    ? hint.tags.filter((t): t is string => typeof t === 'string').join(' ')
    : '';
  const textHint = [
    typeof hint.server === 'string' ? hint.server : '',
    typeof hint.name === 'string' ? hint.name : '',
    typeof hint.title === 'string' ? hint.title : '',
    typeof hint.tag === 'string' ? hint.tag : '',
    tagsStr,
    typeof hint.quality === 'string' ? hint.quality : '',
  ].join(' ');
  return /\[embed\]|\bembed\b/i.test(textHint) && !isDirectMediaUrl(rawUrl);
}

export function isWebPage(rawUrl: string, hint?: StreamTextHint): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (typeof hint?.externalUrl === 'string' && hint.externalUrl.length > 0) return true;
  if (hasEmbedTextHint(rawUrl, hint)) return true;

  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname;
    const hostname = parsed.hostname.toLowerCase();

    // Direct media paths / extensions always take precedence over embed patterns
    if (isDirectMediaUrl(rawUrl)) return false;

    // Direct hosts
    if (isDirectHost(hostname, pathname)) return false;

    // HTML / script extensions
    if (HTML_EXTENSIONS.test(pathname)) return true;

    // Embed/web patterns in full path and query
    const fullPathAndQuery = `${pathname}${parsed.search}`;
    for (const pattern of EMBED_OR_WEB_PATTERNS) {
      if (pattern.test(fullPathAndQuery)) return true;
    }

    // Known embed / web player domains
    for (const domain of KNOWN_EMBED_DOMAINS) {
      if (domain.endsWith('.')) {
        if (hostname.startsWith(domain)) return true;
      } else if (hostname === domain || hostname.endsWith(`.${domain}`)) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

export function isExternalUrl(rawUrl: string, hint?: StreamTextHint): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (isArchiveUrl(rawUrl)) return true;
  return isWebPage(rawUrl, hint);
}

/** Lowercased BitTorrent info hash from a magnet URL, or null when absent. */
export function extractMagnetInfoHash(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!/^magnet:\?/i.test(trimmed)) return null;
  const match = trimmed.match(/xt=urn:btih:([a-zA-Z0-9]+)/i);
  return match ? match[1]!.toLowerCase() : null;
}

export function normalizeStreamKey(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (/^magnet:\?/i.test(trimmed)) {
    const hash = extractMagnetInfoHash(trimmed);
    return hash ? `magnet:${hash}` : trimmed.toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port ? `:${parsed.port}` : '';
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    return `${parsed.protocol}//${host}${port}${pathname}${parsed.search}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

// Query params that only carry signed-URL auth and never select the underlying
// resource. They are removed from the dedupe key only; the stream URL returned
// to clients is left untouched so playback keeps its valid signature.
const VOLATILE_SIGNATURE_PARAMS = new Set([
  'Signature',
  'KeyName',
  'Expires',
  'Policy',
  'Key-Pair-Id',
  'X-Amz-Algorithm',
  'X-Amz-Credential',
  'X-Amz-Date',
  'X-Amz-Expires',
  'X-Amz-SignedHeaders',
  'X-Amz-Signature',
  'X-Amz-Security-Token',
]);

// Goldenkite/warmsquare style token: `s1.<timestamp>.<n>.<hash>`.
const SIGNED_TOKEN_PATTERN = /^s\d+\.\d+\.\d+\.[A-Za-z0-9_-]+$/;

function isVolatileSignatureParam(name: string, value: string, params: URLSearchParams): boolean {
  if (VOLATILE_SIGNATURE_PARAMS.has(name)) return true;
  // febbox signatures: `sign` is only treated as volatile alongside its
  // companion timestamp/client marker, never on its own.
  if (name === 'sign') return params.has('t') || params.has('client') || params.has('KEY7');
  if (name === 't' && params.has('sign')) return true;
  // `s` is only a token when it matches the signed-token shape; otherwise it is
  // preserved (it can be a selector elsewhere).
  if (name === 's' && SIGNED_TOKEN_PATTERN.test(value)) return true;
  return false;
}

/**
 * Dedupe key for gateway merging. Unlike `normalizeStreamKey`, this drops
 * rotated signed-URL parameters so re-signed copies of the same file collapse.
 * Params that select a rendition or track (`quality`, `q`, `url`, `token`, ...)
 * are preserved, and the original URL is never modified. Magnets use the
 * `infohash:` scheme so they collide with infoHash-only streams; callers that
 * know a `fileIdx` must append it (see `getStreamDedupeKey`).
 */
export function canonicalizeStreamKey(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (/^magnet:\?/i.test(trimmed)) {
    const hash = extractMagnetInfoHash(trimmed);
    return hash ? `infohash:${hash}` : trimmed.toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port ? `:${parsed.port}` : '';
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }

    const kept: Array<[string, string]> = [];
    for (const [name, value] of parsed.searchParams) {
      if (!isVolatileSignatureParam(name, value, parsed.searchParams)) {
        kept.push([name, value]);
      }
    }
    kept.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
    const search =
      kept.length > 0
        ? `?${kept.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&')}`
        : '';

    return `${parsed.protocol}//${host}${port}${pathname}${search}`;
  } catch {
    return trimmed.toLowerCase();
  }
}
