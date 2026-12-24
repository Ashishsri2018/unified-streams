import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import type { Request, Response } from 'express';
import { Agent } from 'undici';
import {
  canonicalizeUrlHostname,
  findManifestProxyEntry,
  isPrivateHostname,
  type ManifestProxyEntry,
  type ManifestProxyStore,
} from '../core/manifestProxyConfig.js';
import { logger } from '../core/logger.js';
import type { StremioStream } from './filters.js';

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 3;
const MAX_UPSTREAM_URL_LENGTH = 4096;
const MAX_MANIFEST_TOKEN_LENGTH = 8192;
const MAX_SEGMENT_HEADERS_LENGTH = 4096;
const MAX_SEGMENT_TOKEN_LENGTH = 8192;
const MAX_SEGMENT_PREFETCH_HINTS = 2;
const MIN_SEGMENT_TOKEN_TTL_MS = 60_000;
const SEGMENT_TOKEN_KIND = 's';
const MAX_AUTO_HEADERS = 20;
const MAX_AUTO_HEADER_NAME = 128;
const MAX_AUTO_HEADER_VALUE = 1024;
const MAX_AUTO_HEADER_JSON_LENGTH = 1024;
const SAFE_HEADER_NAME = /^[A-Za-z0-9-]+$/;

const SENSITIVE_SEGMENT_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);

// Stream headers come from provider modules, so they get the same restrictions
// as admin-configured proxy headers before they enter a signed URL.
const AUTO_BLOCKED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'range',
  'accept-encoding',
  'content-encoding',
]);

const PLAYLIST_URI_TAGS = new Set([
  'EXT-X-MEDIA',
  'EXT-X-STREAM-INF',
  'EXT-X-I-FRAME-STREAM-INF',
  'EXT-X-RENDITION-REPORT',
]);

const SEGMENT_URI_TAGS = new Set([
  'EXT-X-MAP',
  'EXT-X-PART',
  'EXT-X-PRELOAD-HINT',
]);

const HLS_CONTENT_TYPES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'text/plain',
]);

interface TokenPayload {
  u: string;
  e: number;
  h?: Record<string, string>;
  k?: string;
}

interface SegmentPrefetchHint {
  o: number;
  s: string;
}

interface SegmentTokenPayload {
  u: string;
  e: number;
  m: string;
  h: Record<string, string>;
  k: 's';
  n?: SegmentPrefetchHint[];
}

export interface VerifiedManifestToken {
  url: string;
  exp: number;
  headers?: Record<string, string>;
}

export interface SegmentProxyRuntime {
  baseUrl: string;
  ttlMs: number;
}

export interface SegmentRewriteOptions {
  entry: ManifestProxyEntry;
  baseUrl: string;
  secret: string;
  ttlMs: number;
  now?: number;
  /** Per-stream headers extracted from the provider result. */
  headers?: Record<string, string>;
}

export interface ManifestProxyRuntime {
  secret: string;
  ttlMs: number;
  store: ManifestProxyStore;
  /** Live kill switch for key access; undefined means enabled. */
  keyAccessEnabled?: () => boolean;
  /** Present only when an explicit MANIFEST_PROXY_SECRET is configured. */
  segmentProxy?: SegmentProxyRuntime;
  lookupHost?: (hostname: string) => Promise<string[]>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export interface ManifestProxyMergeOptions {
  baseUrl: string;
  secret: string;
  ttlMs: number;
  store: ManifestProxyStore;
  now?: () => number;
  /** Live kill switch for key access; undefined means enabled. */
  keyAccessEnabled?: () => boolean;
}

function sanitizeAutoProxyHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(result).length >= MAX_AUTO_HEADERS) break;
    const name = rawName.trim();
    if (!name || name.length > MAX_AUTO_HEADER_NAME || !SAFE_HEADER_NAME.test(name)) continue;
    const key = name.toLowerCase();
    if (AUTO_BLOCKED_HEADERS.has(key) || seen.has(key)) continue;
    if (typeof rawValue !== 'string') continue;
    const value = rawValue.trim();
    if (!value || value.length > MAX_AUTO_HEADER_VALUE) continue;
    if (/[\r\n\0]/.test(value)) continue;
    seen.add(key);
    result[name] = value;
  }
  if (JSON.stringify(result).length > MAX_AUTO_HEADER_JSON_LENGTH) return {};
  return result;
}

/** Manual admin headers win; provider headers fill in anything not configured. */
function mergeProxyHeaders(
  autoHeaders: Record<string, string>,
  manualHeaders: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  const names = new Map<string, string>();
  for (const [name, value] of Object.entries(autoHeaders)) {
    result[name] = value;
    names.set(name.toLowerCase(), name);
  }
  for (const [name, value] of Object.entries(manualHeaders)) {
    const key = name.toLowerCase();
    const existing = names.get(key);
    if (existing) delete result[existing];
    result[name] = value;
    names.set(key, name);
  }
  return result;
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function hmac(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('base64url');
}

function parseUpstreamUrl(raw: string): { url: URL; value: string } {
  const url = new URL(raw);
  const originalHost = url.hostname;
  if (!canonicalizeUrlHostname(url)) throw new Error('manifest proxy URL host is invalid');
  return { url, value: url.hostname === originalHost ? raw : url.href };
}

export function signManifestProxyToken(
  upstreamUrl: string,
  secret: string,
  ttlMs: number,
  now = Date.now(),
  headers?: Record<string, string>,
): string {
  const { url, value } = parseUpstreamUrl(upstreamUrl);
  if (url.protocol !== 'https:') throw new Error('manifest proxy URL must use https');
  if (value.length > MAX_UPSTREAM_URL_LENGTH) throw new Error('manifest proxy URL is too long');
  const safeHeaders = sanitizeAutoProxyHeaders(headers);
  const payload: TokenPayload = {
    u: value,
    e: now + Math.max(60_000, Math.trunc(ttlMs)),
    ...(Object.keys(safeHeaders).length > 0 ? { h: safeHeaders } : {}),
  };
  const body = base64url(JSON.stringify(payload));
  const token = `${body}.${hmac(body, secret)}`;
  if (token.length > MAX_MANIFEST_TOKEN_LENGTH) throw new Error('manifest proxy token is too long');
  return token;
}

function normalizeSegmentPrefetchUrl(raw: string): string | null {
  try {
    const { url, value } = parseUpstreamUrl(raw);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443')
    ) {
      return null;
    }
    return value.length <= MAX_UPSTREAM_URL_LENGTH ? value : null;
  } catch {
    return null;
  }
}

function buildSegmentPrefetchHints(
  currentUrl: string,
  nextUrls: readonly string[],
): SegmentPrefetchHint[] {
  const hints: SegmentPrefetchHint[] = [];
  for (const raw of nextUrls) {
    if (hints.length >= MAX_SEGMENT_PREFETCH_HINTS) break;
    const next = normalizeSegmentPrefetchUrl(raw);
    if (!next || next === currentUrl) continue;
    let shared = 0;
    const limit = Math.min(currentUrl.length, next.length);
    while (shared < limit && currentUrl.charCodeAt(shared) === next.charCodeAt(shared)) {
      shared += 1;
    }
    hints.push({ o: shared, s: next.slice(shared) });
  }
  return hints;
}

/**
 * Signed URL for the Cloudflare segment leg. The payload carries the entry's
 * match and headers so the Worker stays stateless, and `k` separates these
 * tokens from gateway manifest tokens that share the same HMAC secret.
 * `nextUrls` adds compact look-ahead hints ({ o, s } shared-prefix offset +
 * suffix) so the Worker can warm upcoming segments while this one streams.
 */
export function signSegmentProxyToken(
  upstreamUrl: string,
  entry: ManifestProxyEntry,
  baseUrl: string,
  secret: string,
  ttlMs: number,
  now = Date.now(),
  headers: Record<string, string> = entry.headers,
  nextUrls: readonly string[] = [],
): string {
  if (!entry.enabled || entry.mode !== 'full') {
    throw new Error('segment proxying is not enabled for this entry');
  }
  let url: URL;
  let normalized: string;
  try {
    const parsed = parseUpstreamUrl(upstreamUrl);
    url = parsed.url;
    normalized = url.href;
  } catch {
    throw new Error('segment proxy URL is invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  ) {
    throw new Error('segment proxy URL must use https with a standard port and no credentials');
  }
  if (normalized.length > MAX_UPSTREAM_URL_LENGTH) throw new Error('segment proxy URL is too long');
  if (!normalized.startsWith(entry.match)) {
    throw new Error('segment proxy URL is outside the entry prefix');
  }
  const serializedHeaders = JSON.stringify(headers);
  if (serializedHeaders.length > MAX_SEGMENT_HEADERS_LENGTH) {
    throw new Error('segment proxy headers are too large');
  }
  if (
    Object.keys(headers).some((name) =>
      SENSITIVE_SEGMENT_HEADERS.has(name.toLowerCase()),
    )
  ) {
    throw new Error('segment proxy headers must not contain credentials');
  }
  const payload: SegmentTokenPayload = {
    u: normalized,
    e: now + Math.max(MIN_SEGMENT_TOKEN_TTL_MS, Math.trunc(ttlMs)),
    m: entry.match,
    h: headers,
    k: SEGMENT_TOKEN_KIND,
  };
  const encodeToken = (value: SegmentTokenPayload): string => {
    const body = base64url(JSON.stringify(value));
    return `${body}.${hmac(body, secret)}`;
  };
  const hints = buildSegmentPrefetchHints(normalized, nextUrls);
  let token: string | null = null;
  if (hints.length > 0) {
    const hinted = encodeToken({ ...payload, n: hints });
    if (hinted.length <= MAX_SEGMENT_TOKEN_LENGTH) token = hinted;
  }
  if (!token) {
    token = encodeToken(payload);
    if (token.length > MAX_SEGMENT_TOKEN_LENGTH) {
      throw new Error('segment proxy token is too long');
    }
  }
  return `${baseUrl.replace(/\/+$/, '')}/proxy/segment?t=${encodeURIComponent(token)}`;
}

export function verifyManifestProxyToken(
  token: string,
  secret: string,
  now = Date.now(),
): VerifiedManifestToken | null {
  if (!token || token.length > MAX_MANIFEST_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;
  const expected = hmac(body, secret);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return null;
  if (!crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (record.k === SEGMENT_TOKEN_KIND) return null;
  if (typeof record.u !== 'string' || typeof record.e !== 'number') return null;
  if (record.u.length === 0 || record.u.length > MAX_UPSTREAM_URL_LENGTH) return null;
  if (!Number.isFinite(record.e) || record.e <= now) return null;
  try {
    if (new URL(record.u).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const headers = sanitizeAutoProxyHeaders(record.h);
  return {
    url: record.u,
    exp: record.e,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

function proxyUrlFor(
  upstreamUrl: string,
  baseUrl: string,
  secret: string,
  ttlMs: number,
  now?: number,
  headers?: Record<string, string>,
): string {
  const safeHeaders = sanitizeAutoProxyHeaders(headers);
  let token: string;
  try {
    token = signManifestProxyToken(upstreamUrl, secret, ttlMs, now, safeHeaders);
  } catch (error) {
    if (Object.keys(safeHeaders).length === 0) throw error;
    // Oversized headers must not make an otherwise valid stream unplayable.
    token = signManifestProxyToken(upstreamUrl, secret, ttlMs, now);
  }
  return `${baseUrl.replace(/\/+$/, '')}/proxy/manifest?t=${encodeURIComponent(token)}`;
}

function isHlsPlaylistUrl(raw: string): boolean {
  try {
    const pathname = new URL(raw).pathname.toLowerCase();
    return pathname.endsWith('.m3u8') || pathname.endsWith('.m3u');
  } catch {
    return false;
  }
}

// Recognizably non-playlist media (files, DASH manifests, archives) as a
// path extension or a media path segment. Extensionless token endpoints
// (e.g. /range/<token>, /stream2/…, /hls/<token>) serve playlists in
// practice and are not matched here.
const NON_PLAYLIST_MEDIA_PATTERN =
  /\.(mp4|mkv|m4v|webm|avi|mov|flv|mpd|ts|3gp|3g2|ogv|ogg|mpg|mpeg|wmv|asf|vob|m2ts|mp3|aac|flac|wav|m4a|opus|zip|rar|7z|tar|gz|bz2|iso)(?:$|\/)|\/(mp4|mkv|m4v|webm|avi|flv|mpd|3gp|3g2|ogv|ogg|mpg|mpeg|wmv|asf|vob|m2ts|mp3|aac|flac|wav|m4a|opus)(?:$|\/)/i;

/**
 * Whether a forced rewrite may proxy this URL: only playlist-like URLs.
 * The endpoint only serves HLS text, so forcing a file/DASH URL would
 * break clients that could have played it direct with their headers.
 */
function isPlaylistLikeUrl(raw: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(raw).pathname.toLowerCase();
  } catch {
    return false;
  }
  if (pathname.endsWith('.m3u8') || pathname.endsWith('.m3u')) return true;
  return !NON_PLAYLIST_MEDIA_PATTERN.test(pathname);
}

function resolveUri(value: string, baseUrl: string): string {
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) {
    return trimmed;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return value;
  }
}

function rewritePlaylistUri(
  value: string,
  upstreamUrl: string,
  baseUrl: string,
  secret: string,
  ttlMs: number,
  now: number | undefined,
  forceProxy: boolean,
  headers?: Record<string, string>,
): string {
  const absolute = resolveUri(value, upstreamUrl);
  if (!absolute.startsWith('https:')) return absolute;
  if (!forceProxy && !isHlsPlaylistUrl(absolute)) return absolute;
  return proxyUrlFor(absolute, baseUrl, secret, ttlMs, now, headers);
}

function rewriteSegmentUri(
  value: string,
  upstreamUrl: string,
  segmentProxy: SegmentRewriteOptions,
  nextUrls: readonly string[] = [],
): string {
  const absolute = resolveUri(value, upstreamUrl);
  const sign = (entry: ManifestProxyEntry): string =>
    signSegmentProxyToken(
      absolute,
      entry,
      segmentProxy.baseUrl,
      segmentProxy.secret,
      segmentProxy.ttlMs,
      segmentProxy.now,
      segmentProxy.headers,
      nextUrls,
    );
  try {
    return sign(segmentProxy.entry);
  } catch {
    // Cross-host fallback: segments served from another CDN host than the
    // entry host get a token signed for their own origin prefix. The
    // segment Worker enforces that prefix for segment fetches and prefetch
    // redirects; cross-host segments deliberately carry no lookahead hints.
    // Restricted to origin-root entries; path-pinned entries
    // keep their confinement, and any signing failure leaves the segment
    // direct instead of emitting an unusable URL.
    try {
      const entryUrl = new URL(segmentProxy.entry.match);
      if (entryUrl.pathname !== '/') return absolute;
      const originPrefix = `${new URL(absolute).origin}/`;
      return sign({ ...segmentProxy.entry, match: originPrefix });
    } catch {
      return absolute;
    }
  }
}

function rewriteInlineUris(
  line: string,
  upstreamUrl: string,
  baseUrl: string,
  secret: string,
  ttlMs: number,
  now: number | undefined,
  segmentProxy: SegmentRewriteOptions | undefined,
  headers?: Record<string, string>,
): string {
  const tag = line.slice(1).split(/[:\s]/, 1)[0];
  return line.replace(/URI="([^"]*)"/g, (_match, value: string) => {
    if (PLAYLIST_URI_TAGS.has(tag)) {
      // STREAM-INF variants proxy unconditionally (any extension), matching
      // the bare next-line branch above; other rendition playlists keep
      // the extension-gated behaviour in manifest mode.
      return `URI="${rewritePlaylistUri(
        value,
        upstreamUrl,
        baseUrl,
        secret,
        ttlMs,
        now,
        tag === 'EXT-X-STREAM-INF' || Boolean(segmentProxy),
        headers,
      )}"`;
    }
    if (segmentProxy && SEGMENT_URI_TAGS.has(tag)) {
      return `URI="${rewriteSegmentUri(value, upstreamUrl, segmentProxy)}"`;
    }
    return `URI="${resolveUri(value, upstreamUrl)}"`;
  });
}

/**
 * Ordered media segment URIs as the rewrite loop encounters them: bare
 * non-comment lines not consumed by a preceding EXT-X-STREAM-INF or handled
 * as nested playlists. Mirrors the loop conditions so indexes line up.
 */
function collectMediaSegmentUrls(
  lines: readonly string[],
  upstreamUrl: string,
  segmentProxy: SegmentRewriteOptions | undefined,
): string[] {
  if (!segmentProxy) return [];
  const urls: string[] = [];
  let expectStreamUri = false;
  for (const line of lines) {
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) expectStreamUri = !line.includes('URI="');
      continue;
    }
    if (!line.trim()) continue;
    if (expectStreamUri) {
      expectStreamUri = false;
      continue;
    }
    // Bare .m3u8 lines are nested playlists even without EXT-X-STREAM-INF,
    // so full mode must not send them to the segment Worker as media.
    const absolute = resolveUri(line, upstreamUrl);
    if (!isHlsPlaylistUrl(absolute)) urls.push(absolute);
  }
  return urls;
}

/**
 * Manifest mode proxies HLS playlist URIs only; full mode also sends media
 * URIs (including extensionless segments and init/part bytes) through the
 * segment Worker. Tags, comments, and line order are always preserved.
 * Segment tokens carry look-ahead hints for token i+2 (token 0 hints 1 and 2)
 * so the Worker can prefetch cold in-prefix upstream segments in the background.
 */
export function rewriteManifest(
  text: string,
  upstreamUrl: string,
  baseUrl: string,
  secret: string,
  ttlMs: number,
  now?: number,
  segmentProxy?: SegmentRewriteOptions,
  headers?: Record<string, string>,
): string {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const output: string[] = [];
  const mediaSegmentUrls = collectMediaSegmentUrls(lines, upstreamUrl, segmentProxy);
  let mediaSegmentIndex = -1;
  let expectStreamUri = false;

  for (const line of lines) {
    if (line.startsWith('#')) {
      // An inline STREAM-INF URI is already consumed by the inline rewrite
      // below; only a bare STREAM-INF expects the next URI line.
      if (line.startsWith('#EXT-X-STREAM-INF')) expectStreamUri = !line.includes('URI="');
      if (line.includes('URI="')) {
        output.push(
          rewriteInlineUris(line, upstreamUrl, baseUrl, secret, ttlMs, now, segmentProxy, headers),
        );
      } else {
        output.push(line);
      }
      continue;
    }

    if (!line.trim()) {
      output.push(line);
      continue;
    }

    if (expectStreamUri) {
      const absolute = resolveUri(line, upstreamUrl);
      output.push(
        absolute.startsWith('https:')
          ? proxyUrlFor(absolute, baseUrl, secret, ttlMs, now, headers)
          : absolute,
      );
      expectStreamUri = false;
      continue;
    }

    // Bare .m3u8 lines are nested playlists even without EXT-X-STREAM-INF,
    // so full mode must not send them to the segment Worker as media.
    const absolute = resolveUri(line, upstreamUrl);
    if (segmentProxy && !isHlsPlaylistUrl(absolute)) {
      mediaSegmentIndex += 1;
      const nextUrls = absolute.startsWith(segmentProxy.entry.match)
        ? (
            mediaSegmentIndex === 0
              ? mediaSegmentUrls.slice(1, 1 + MAX_SEGMENT_PREFETCH_HINTS)
              : mediaSegmentUrls.slice(mediaSegmentIndex + 2, mediaSegmentIndex + 3)
          ).filter((next) => next.startsWith(segmentProxy.entry.match))
        : undefined;
      output.push(rewriteSegmentUri(line, upstreamUrl, segmentProxy, nextUrls));
    } else {
      output.push(
        rewritePlaylistUri(line, upstreamUrl, baseUrl, secret, ttlMs, now, Boolean(segmentProxy), headers),
      );
    }
  }

  return output.join('\n');
}

export function rewriteManifestStreamUrl(
  stream: StremioStream,
  options: ManifestProxyMergeOptions,
): StremioStream {
  if (!stream.url || stream.externalUrl) return stream;
  const entry = findManifestProxyEntry(stream.url, options.store.getEntries());
  if (!entry) return stream;
  const headers = sanitizeAutoProxyHeaders(stream.behaviorHints?.proxyHeaders?.request);
  return {
    ...stream,
    url: proxyUrlFor(
      stream.url,
      options.baseUrl,
      options.secret,
      options.ttlMs,
      options.now?.(),
      headers,
    ),
  };
}

function hasOriginRequestHeader(stream: StremioStream): boolean {
  const request = stream.behaviorHints?.proxyHeaders?.request;
  if (!request || typeof request !== 'object' || Array.isArray(request)) return false;
  return Object.entries(request).some(
    ([name, value]) =>
      name.toLowerCase() === 'origin' && typeof value === 'string' && value.trim().length > 0,
  );
}

function isWorkersDevHlsUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.hostname.toLowerCase().endsWith('.workers.dev') && url.pathname.startsWith('/hls/');
  } catch {
    return false;
  }
}

/**
 * Some CDNs reject playback unless exact provider headers are sent, but
 * clients commonly strip them from proxyHeaders: VidRock-family hosts
 * require the exact Origin header (a forbidden header in many stacks), and
 * Quinox's workers.dev HLS utilities 403 non-browser User-Agents (mobile
 * players typically ignore the stream UA). Those streams are proxied
 * unconditionally (no store entry match needed: the signed token itself is
 * the credential at the endpoint, so rotating CDN/worker domains are
 * covered) and the gateway sends the provider headers server-side. A
 * matching store entry still adds its header overrides and full mode.
 * Non-playlist media URLs (files/DASH) are exempt: the endpoint serves HLS
 * text only, so forcing them would break header-honouring clients.
 */
export function rewriteForcedProxyStreamUrl(
  stream: StremioStream,
  options: ManifestProxyMergeOptions,
): StremioStream {
  if (!stream.url || stream.externalUrl) return stream;
  if (stream.url.startsWith(`${options.baseUrl.replace(/\/+$/, '')}/proxy/`)) return stream;
  const forceByOrigin = hasOriginRequestHeader(stream);
  const forceByWorker = isWorkersDevHlsUrl(stream.url);
  if (!forceByOrigin && !forceByWorker) return stream;
  if (!isPlaylistLikeUrl(stream.url)) return stream;
  // Key-access kill switch: unlisted forced streams stay direct (with
  // their headers) instead of being minted a proxy token. Entry-matched
  // streams are unaffected (the entry rewrite runs before this one).
  if (
    options.keyAccessEnabled &&
    !options.keyAccessEnabled() &&
    !findManifestProxyEntry(stream.url, options.store.getEntries())
  ) {
    return stream;
  }
  const headers = sanitizeAutoProxyHeaders(stream.behaviorHints?.proxyHeaders?.request);
  if (
    forceByOrigin &&
    !Object.keys(headers).some((name) => name.toLowerCase() === 'origin')
  ) {
    return stream;
  }
  try {
    return {
      ...stream,
      url: proxyUrlFor(
        stream.url,
        options.baseUrl,
        options.secret,
        options.ttlMs,
        options.now?.(),
        headers,
      ),
    };
  } catch {
    return stream;
  }
}

function defaultLookupHost(hostname: string): Promise<string[]> {
  return dns.lookup(hostname, { all: true, verbatim: true }).then((rows) => rows.map((row) => row.address));
}

function assertPublicAddresses(addresses: readonly string[]): boolean {
  return addresses.length > 0 && addresses.every((address) => !isPrivateHostname(address));
}

/**
 * Pin the connection to an address that passed the same private-address check.
 * Calling dns.lookup for validation and letting fetch resolve again would leave
 * a DNS-rebinding window between the two lookups.
 */
function pinnedLookup(lookupHost: (hostname: string) => Promise<string[]>): LookupFunction {
  return (hostname, options, callback) => {
    void lookupHost(hostname.replace(/^\[|\]$/g, '')).then(
      (addresses) => {
        if (!assertPublicAddresses(addresses)) {
          callback(
            Object.assign(new Error('blocked private address'), { code: 'EACCES' }),
            '',
            4,
          );
          return;
        }
        const family = options.family === 4 || options.family === 6 ? options.family : 0;
        const candidates = addresses
          .map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
          .filter((entry) => family === 0 || entry.family === family);
        if (candidates.length === 0) {
          callback(
            Object.assign(new Error('no address with the requested family'), { code: 'ENOTFOUND' }),
            '',
            4,
          );
          return;
        }
        if (options.all) {
          callback(null, candidates);
          return;
        }
        callback(null, candidates[0].address, candidates[0].family);
      },
      (error: NodeJS.ErrnoException) => callback(error, '', 4),
    );
  };
}

async function assertPublicUrl(
  rawUrl: string,
  lookupHost: (hostname: string) => Promise<string[]>,
): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (rawUrl.length > MAX_UPSTREAM_URL_LENGTH) return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  if (isPrivateHostname(url.hostname)) return false;
  const lookupName = url.hostname.replace(/^\[|\]$/g, '');
  try {
    return assertPublicAddresses(await lookupHost(lookupName));
  } catch {
    return false;
  }
}

type FetchResult =
  | { ok: true; body: string; contentType: string; finalUrl: string }
  | { ok: false; reason: 'upstream' | 'timeout' };

// HLS players re-fetch master and media playlists every few seconds. Reusing
// one dispatcher keeps the TCP/TLS pool warm; DNS is still validated and pinned
// per connection inside the lookup hook, so this does not weaken rebinding
// protection.
const manifestAgents = new WeakMap<ManifestProxyRuntime, Agent>();

function getManifestAgent(
  runtime: ManifestProxyRuntime,
  lookupHost: (hostname: string) => Promise<string[]>,
): Agent {
  let agent = manifestAgents.get(runtime);
  if (!agent) {
    agent = new Agent({ connect: { lookup: pinnedLookup(lookupHost) } });
    manifestAgents.set(runtime, agent);
  }
  return agent;
}

export async function closeManifestProxyAgent(runtime: ManifestProxyRuntime): Promise<void> {
  const agent = manifestAgents.get(runtime);
  if (!agent) return;
  manifestAgents.delete(runtime);
  await agent.close().catch(() => undefined);
}

async function fetchManifest(
  startUrl: string,
  runtime: ManifestProxyRuntime,
  autoHeaders: Record<string, string> = {},
  // Entry id of the allowlisted root URL, or null for key access: a valid
  // gateway-signed token may fetch any public host using the token's own
  // sanitized headers. The public-URL/DNS checks below apply either way.
  rootEntryId: string | null,
): Promise<FetchResult> {
  const lookupHost = runtime.lookupHost ?? defaultLookupHost;
  const fetchImpl = runtime.fetchImpl ?? fetch;
  const agent = runtime.fetchImpl ? null : getManifestAgent(runtime, lookupHost);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs ?? FETCH_TIMEOUT_MS);
  try {
    let currentUrl = startUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const entry = findManifestProxyEntry(currentUrl, runtime.store.getEntries());
      if (rootEntryId !== null && !entry) return { ok: false, reason: 'upstream' };
      if (!(await assertPublicUrl(currentUrl, lookupHost))) {
        return { ok: false, reason: 'upstream' };
      }
      const requestHeaders =
        rootEntryId === null
          ? autoHeaders
          : entry && entry.id === rootEntryId
            ? mergeProxyHeaders(autoHeaders, entry.headers)
            : (entry?.headers ?? autoHeaders);
      const response = await fetchImpl(currentUrl, {
        method: 'GET',
        headers: {
          ...requestHeaders,
          accept: 'application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*',
        },
        redirect: 'manual',
        signal: controller.signal,
        ...(agent ? { dispatcher: agent as never } : {}),
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          await response.body?.cancel().catch(() => undefined);
          return { ok: false, reason: 'upstream' };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          await response.body?.cancel().catch(() => undefined);
          return { ok: false, reason: 'upstream' };
        }
        const nextEntry = findManifestProxyEntry(nextUrl, runtime.store.getEntries(), {
          includeDisabled: true,
        });
        if (
          (nextEntry && !nextEntry.enabled) ||
          (rootEntryId !== null && !nextEntry)
        ) {
          await response.body?.cancel().catch(() => undefined);
          return { ok: false, reason: 'upstream' };
        }
        await response.body?.cancel().catch(() => undefined);
        currentUrl = nextUrl;
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'upstream' };
      }
      const declaredLength = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(declaredLength) && declaredLength > MAX_MANIFEST_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'upstream' };
      }
      // Stream-read with cap: a chunked/lying-length upstream must not
      // allocate the full body in memory before the size check.
      let buffer: Buffer;
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks: Buffer[] = [];
        let total = 0;
        let overflow = false;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > MAX_MANIFEST_BYTES) { overflow = true; break; }
            chunks.push(Buffer.from(value));
          }
        } finally {
          if (overflow) await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
        if (overflow) return { ok: false, reason: 'upstream' };
        buffer = Buffer.concat(chunks, total);
      } else {
        buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.byteLength > MAX_MANIFEST_BYTES) return { ok: false, reason: 'upstream' };
      }
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      const text = buffer.toString('utf-8').replace(/^\uFEFF/, '');
      if (!HLS_CONTENT_TYPES.has(contentType) && !text.trimStart().startsWith('#EXTM3U')) {
        return { ok: false, reason: 'upstream' };
      }
      return {
        ok: true,
        body: text,
        contentType: contentType || 'application/vnd.apple.mpegurl',
        finalUrl: currentUrl,
      };
    }
    return { ok: false, reason: 'upstream' };
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, reason: 'timeout' };
    logger.debug('manifest_proxy_upstream_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: 'upstream' };
  } finally {
    clearTimeout(timer);
  }
}

function setProxyCorsHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

function setProxyResponseHeaders(res: Response): void {
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  setProxyCorsHeaders(res);
}

function sendProxyError(res: Response, status: number, message: string): void {
  setProxyCorsHeaders(res);
  res.status(status).json({ error: message });
}

export async function handleManifestProxyRoute(
  req: Request,
  res: Response,
  runtime: ManifestProxyRuntime,
  publicBaseUrl?: string,
): Promise<void> {
  const startedAt = Date.now();
  const token = typeof req.query.t === 'string' ? req.query.t : '';
  if (!token) {
    sendProxyError(res, 400, 'missing token');
    return;
  }
  const now = runtime.now?.() ?? Date.now();
  const verified = verifyManifestProxyToken(token, runtime.secret, now);
  if (!verified) {
    sendProxyError(res, 403, 'invalid or expired token');
    return;
  }
  const entry = findManifestProxyEntry(verified.url, runtime.store.getEntries());
  // Key access: the HMAC signature above is the credential, so an unlisted
  // host may be fetched with the token's sanitized headers. A host matching
  // an explicitly disabled entry stays blocked (admin kill switch), as do
  // unlisted hosts when key access itself is toggled off.
  const keyAccessDisabled = runtime.keyAccessEnabled ? !runtime.keyAccessEnabled() : false;
  if (
    !entry &&
    (keyAccessDisabled ||
      findManifestProxyEntry(verified.url, runtime.store.getEntries(), { includeDisabled: true }))
  ) {
    sendProxyError(res, 403, 'host is not allowed');
    return;
  }

  const autoHeaders = verified.headers ?? {};
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
  const host = (() => {
    try {
      return new URL(verified.url).hostname;
    } catch {
      return 'invalid';
    }
  })();

  // HEAD is a liveness/capability probe: validate the token (and the
  // disabled-entry kill switch) but do not fetch the upstream playlist.
  if (req.method === 'HEAD') {
    setProxyResponseHeaders(res);
    logger.info('manifest_proxy_served', {
      host,
      status: 200,
      durationMs: Date.now() - startedAt,
      tokenHash,
    });
    res.status(200).end();
    return;
  }

  const result = await fetchManifest(verified.url, runtime, autoHeaders, entry?.id ?? null);
  const durationMs = Date.now() - startedAt;

  if (!result.ok) {
    const status = result.reason === 'timeout' ? 504 : 502;
    logger.warn('manifest_proxy_failed', {
      host,
      status,
      durationMs,
      tokenHash,
      reason: result.reason,
    });
    sendProxyError(res, status, result.reason === 'timeout' ? 'upstream timeout' : 'upstream failed');
    return;
  }

  setProxyResponseHeaders(res);
  logger.info('manifest_proxy_served', { host, status: 200, durationMs, tokenHash });
  const baseUrl =
    publicBaseUrl?.replace(/\/+$/, '') ||
    `${req.protocol}://${req.get('host') ?? 'localhost'}`;
  const finalEntry =
    findManifestProxyEntry(result.finalUrl, runtime.store.getEntries()) ?? entry;
  const inheritedAutoHeaders =
    !entry || finalEntry?.id === entry.id ? autoHeaders : {};
  const segmentProxy: SegmentRewriteOptions | undefined =
    finalEntry?.mode === 'full' && runtime.segmentProxy
      ? {
          entry: finalEntry,
          baseUrl: runtime.segmentProxy.baseUrl,
          secret: runtime.secret,
          ttlMs: runtime.segmentProxy.ttlMs,
          now,
          headers: mergeProxyHeaders(inheritedAutoHeaders, finalEntry.headers),
        }
      : undefined;
  res.status(200).send(
    rewriteManifest(
      result.body,
      result.finalUrl,
      baseUrl,
      runtime.secret,
      runtime.ttlMs,
      now,
      segmentProxy,
      inheritedAutoHeaders,
    ),
  );
}
