import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomicSync } from './atomicFile.js';

export const MANIFEST_PROXY_MODES = ['manifest', 'full'] as const;
export type ManifestProxyMode = (typeof MANIFEST_PROXY_MODES)[number];

export const MANIFEST_PROXY_MATCH_KINDS = ['prefix', 'suffix'] as const;
export type ManifestProxyMatchKind = (typeof MANIFEST_PROXY_MATCH_KINDS)[number];

export class ManifestProxyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestProxyValidationError';
  }
}

export class ManifestProxyNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestProxyNotFoundError';
  }
}

export interface ManifestProxyEntry {
  id: string;
  match: string;
  matchKind: ManifestProxyMatchKind;
  mode: ManifestProxyMode;
  enabled: boolean;
  headers: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface ManifestProxyConfigFile {
  version: number;
  updatedAt?: string;
  entries: ManifestProxyEntry[];
}

export interface ManifestProxyStoreOptions {
  filePath: string;
  onWarning?: (message: string) => void;
}

const MAX_ENTRIES = 50;
const MAX_HEADERS = 20;
const MAX_URL_LENGTH = 2048;
/** Signed upstream URLs in tokens may be up to 4096 chars; entry prefixes stay short. */
export const MAX_MANIFEST_PROXY_URL_LENGTH = 4096;
const MAX_HEADER_VALUE = 1024;
const BLOCKED_HEADERS = new Set([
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

const SAFE_HEADER_NAME = /^[A-Za-z0-9-]+$/;

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return a >= 224;
}

function isPrivateIpv6(hostname: string): boolean {
  const value = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (value === '::1' || value === '::') return true;
  if (value.startsWith('fc') || value.startsWith('fd')) return true;
  if (value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb')) {
    return true;
  }
  if (value.startsWith('ff')) return true;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  // IPv4-compatible forms such as `::127.0.0.1` also route to the embedded
  // address even though they are deprecated.
  const compatible = value.match(/^::(\d+\.\d+\.\d+\.\d+)$/);
  if (compatible) return isPrivateIpv4(compatible[1]);
  // URL parsers normalize some IPv4-mapped/compatible addresses to hex groups,
  // e.g. `::ffff:7f00:1` or `::7f00:1` for 127.0.0.1. Decode them before the
  // private check.
  const hexGroups = value.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexGroups) {
    const high = Number.parseInt(hexGroups[1], 16);
    const low = Number.parseInt(hexGroups[2], 16);
    return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return false;
}

function canonicalHostname(raw: string): string {
  const value = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  // A trailing DNS root dot names the same host; strip it before matching or
  // private-target checks so `localhost.` and `moon.example./` cannot bypass them.
  return value.includes(':') ? value : value.replace(/\.+$/, '');
}

/** Canonicalize a URL host in place; IPv6 literals are left untouched. */
export function canonicalizeUrlHostname(url: URL): boolean {
  const hostname = url.hostname;
  if (!hostname) return false;
  if (hostname.includes(':') || hostname.startsWith('[')) return true;
  const canonical = canonicalHostname(hostname);
  if (!canonical) return false;
  if (canonical !== hostname) {
    try {
      url.hostname = canonical;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Best-effort literal check. Hostnames are resolved again before every
 * upstream fetch; this only rejects obvious local targets at config time.
 */
export function isPrivateHostname(hostname: string): boolean {
  const value = canonicalHostname(hostname);
  if (!value) return true;
  if (value === 'localhost' || value.endsWith('.localhost')) return true;
  if (value.endsWith('.local')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) return isPrivateIpv4(value);
  if (value.includes(':')) return isPrivateIpv6(value);
  return false;
}

export function normalizeManifestProxyMatch(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ManifestProxyValidationError('URL is required');
  if (trimmed.length > MAX_URL_LENGTH) throw new ManifestProxyValidationError('URL is too long');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ManifestProxyValidationError('URL is invalid');
  }
  if (url.protocol !== 'https:') throw new ManifestProxyValidationError('URL must use https');
  if (url.username || url.password) throw new ManifestProxyValidationError('URL must not contain credentials');
  if (url.port && url.port !== '443') throw new ManifestProxyValidationError('URL must use the standard https port');
  if (url.search || url.hash) throw new ManifestProxyValidationError('URL must not contain a query or fragment');
  if (!canonicalizeUrlHostname(url)) throw new ManifestProxyValidationError('URL host is invalid');
  if (isPrivateHostname(url.hostname)) {
    throw new ManifestProxyValidationError('URL host must be public');
  }
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return `${url.origin}${pathname}`;
}

// Shared hosting platforms: a suffix entry for the platform itself would
// allow-list every tenant, so subdomains of these keep their full host.
const SHARED_PLATFORM_SUFFIXES = [
  'workers.dev',
  'pages.dev',
  'r2.dev',
  'vercel.app',
  'netlify.app',
  'fly.dev',
  'deno.dev',
  'github.io',
  'gitlab.io',
  'herokuapp.com',
  'firebaseapp.com',
  'web.app',
  'repl.co',
  'replit.dev',
  'supabase.co',
] as const;

// Common registrable-domain suffixes with a mandatory second-level label.
const TWO_LEVEL_PUBLIC_SUFFIXES = [
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'co.in',
  'com.br',
  'co.jp',
  'or.jp',
  'co.kr',
  'com.cn',
  'com.tw',
  'com.sg',
  'com.hk',
  'co.nz',
  'com.pl',
  'com.mx',
  'com.tr',
  'co.za',
  'com.ar',
  'com.co',
] as const;

function isIpLiteralHost(hostname: string): boolean {
  return hostname.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
}

/**
 * Registrable domain for a suffix entry. IP literals keep their full host;
 * subdomains of shared platforms keep their full host (never the platform);
 * everything else collapses to the registrable domain (last two labels, or
 * last three under a known two-level public suffix).
 */
export function deriveManifestProxySuffixDomain(rawHostname: string): string {
  const hostname = canonicalHostname(rawHostname);
  if (!hostname) throw new ManifestProxyValidationError('URL host is invalid');
  if (isIpLiteralHost(hostname)) return hostname;
  if (!/^[a-z0-9.-]+$/.test(hostname) || hostname.includes('..')) {
    throw new ManifestProxyValidationError('URL host is invalid');
  }
  for (const platform of SHARED_PLATFORM_SUFFIXES) {
    if (hostname === platform) {
      throw new ManifestProxyValidationError('shared platform domains cannot be used as suffix entries');
    }
    if (hostname.endsWith(`.${platform}`)) return hostname;
  }
  const labels = hostname.split('.').filter(Boolean);
  if (labels.length < 2) throw new ManifestProxyValidationError('URL host is invalid');
  for (const suffix of TWO_LEVEL_PUBLIC_SUFFIXES) {
    if (hostname === suffix) throw new ManifestProxyValidationError('URL host is a public suffix');
    if (hostname.endsWith(`.${suffix}`)) {
      if (labels.length < 3) throw new ManifestProxyValidationError('URL host is a public suffix');
      return labels.slice(-3).join('.');
    }
  }
  return labels.slice(-2).join('.');
}

/**
 * Normalize a domain (suffix) entry from any pasted input: a bare domain,
 * a `*.` wildcard, or a full stream URL whose token path/query carries no
 * routing meaning — only the registrable domain survives.
 */
export function normalizeManifestProxySuffixMatch(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ManifestProxyValidationError('URL is required');
  if (trimmed.length > MAX_URL_LENGTH) throw new ManifestProxyValidationError('URL is too long');
  let candidate = trimmed;
  if (candidate.startsWith('*.')) candidate = `https://${candidate.slice(2)}`;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new ManifestProxyValidationError('URL is invalid');
  }
  if (url.protocol !== 'https:') throw new ManifestProxyValidationError('URL must use https');
  if (url.username || url.password) throw new ManifestProxyValidationError('URL must not contain credentials');
  if (url.port && url.port !== '443') throw new ManifestProxyValidationError('URL must use the standard https port');
  if (!canonicalizeUrlHostname(url)) throw new ManifestProxyValidationError('URL host is invalid');
  if (isPrivateHostname(url.hostname)) throw new ManifestProxyValidationError('URL host must be public');
  const domain = deriveManifestProxySuffixDomain(url.hostname);
  if (isPrivateHostname(domain)) throw new ManifestProxyValidationError('URL host must be public');
  return `https://${domain.includes(':') ? `[${domain}]` : domain}/`;
}

function validateHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ManifestProxyValidationError('headers must be an object');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) throw new ManifestProxyValidationError('too many headers');
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!SAFE_HEADER_NAME.test(name)) throw new ManifestProxyValidationError(`invalid header name '${name}'`);
    const key = name.toLowerCase();
    if (BLOCKED_HEADERS.has(key)) throw new ManifestProxyValidationError(`header '${name}' is not allowed`);
    if (seen.has(key)) throw new ManifestProxyValidationError(`duplicate header '${name}'`);
    seen.add(key);
    if (typeof rawValue !== 'string') throw new ManifestProxyValidationError(`header '${name}' must be a string`);
    const value = rawValue.trim();
    if (!value || value.length > MAX_HEADER_VALUE) {
      throw new ManifestProxyValidationError(`header '${name}' has an invalid length`);
    }
    if (/[\r\n\0]/.test(value)) throw new ManifestProxyValidationError(`header '${name}' contains invalid characters`);
    result[name] = value;
  }
  return result;
}

const EntrySchema = z.object({
  id: z.string().trim().min(1).max(128),
  match: z.string().trim().min(1).max(MAX_URL_LENGTH),
  matchKind: z.enum(MANIFEST_PROXY_MATCH_KINDS).default('prefix'),
  mode: z.enum(MANIFEST_PROXY_MODES).default('manifest'),
  enabled: z.boolean().default(true),
  headers: z.record(z.string(), z.string()).default({}),
  createdAt: z.string().default(() => new Date().toISOString()),
  updatedAt: z.string().default(() => new Date().toISOString()),
});

const ConfigFileSchema = z.object({
  version: z.number().int().min(0).default(0),
  updatedAt: z.string().optional(),
  entries: z.array(EntrySchema).max(MAX_ENTRIES).default([]),
});

const VIDY_HEADERS: Record<string, string> = {
  Referer: 'https://www.vidy.st/',
  Origin: 'https://www.vidy.st',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

/**
 * Built-in entries are merged with persisted entries. A persisted entry with
 * the same id overrides the built-in one (used to disable or edit a default).
 */
export const DEFAULT_MANIFEST_PROXY_ENTRIES: readonly ManifestProxyEntry[] = [
  {
    id: 'vidy-moon',
    match: 'https://moon.goldenkite.top/',
    matchKind: 'prefix',
    mode: 'manifest',
    enabled: true,
    headers: { ...VIDY_HEADERS },
    createdAt: '2026-11-24T00:00:00.000Z',
    updatedAt: '2026-11-24T00:00:00.000Z',
  },
  {
    id: 'vidy-sun2',
    match: 'https://sun2.warmsquare.top/',
    matchKind: 'prefix',
    mode: 'full',
    enabled: true,
    headers: { ...VIDY_HEADERS },
    createdAt: '2026-11-24T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  },
  // Reno worker hostnames may churn; keep this disabled until the host is
  // confirmed stable. Admin can enable it without a Worker redeploy.
  {
    id: 'vidy-reno',
    match: 'https://white-tooth-8z23.wellsrobertsonkmlt.workers.dev/',
    matchKind: 'prefix',
    mode: 'full',
    enabled: false,
    headers: { ...VIDY_HEADERS },
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  },
];

export function emptyManifestProxyConfig(): ManifestProxyConfigFile {
  return { version: 0, entries: [] };
}

function normalizeProxyEntry(entry: z.infer<typeof EntrySchema>): ManifestProxyEntry {
  // Suffix entries match by registrable domain, so they cannot pin a segment
  // prefix: manifest mode only.
  if (entry.matchKind === 'suffix' && entry.mode === 'full') {
    throw new ManifestProxyValidationError('domain suffix entries must use manifest mode');
  }
  return {
    id: entry.id,
    match:
      entry.matchKind === 'suffix'
        ? normalizeManifestProxySuffixMatch(entry.match)
        : normalizeManifestProxyMatch(entry.match),
    matchKind: entry.matchKind,
    mode: entry.mode,
    enabled: entry.enabled,
    headers: validateHeaders(entry.headers),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

export function parseManifestProxyConfig(raw: unknown): ManifestProxyConfigFile {
  const parsed = ConfigFileSchema.parse(raw);
  return {
    version: parsed.version,
    ...(parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
    entries: parsed.entries.map(normalizeProxyEntry),
  };
}

/** Salvage valid entries from a config with one bad entry (load path only;
 * strict parse is kept for writes). One http:// entry must not wipe the rest. */
function salvageManifestProxyConfig(raw: unknown): ManifestProxyConfigFile {
  if (!raw || typeof raw !== 'object') return emptyManifestProxyConfig();
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'number' && Number.isInteger(obj.version) && obj.version >= 0 ? obj.version : 0;
  const entries: ManifestProxyEntry[] = [];
  if (Array.isArray(obj.entries)) {
    for (const candidate of obj.entries.slice(0, MAX_ENTRIES)) {
      const parsed = EntrySchema.safeParse(candidate);
      if (!parsed.success) continue;
      try {
        entries.push(normalizeProxyEntry(parsed.data));
      } catch {
        // Skip this entry only.
      }
    }
  }
  return {
    version,
    ...(typeof obj.updatedAt === 'string' ? { updatedAt: obj.updatedAt } : {}),
    entries,
  };
}

function mergeEntries(persisted: readonly ManifestProxyEntry[]): ManifestProxyEntry[] {
  const byId = new Map<string, ManifestProxyEntry>();
  for (const entry of DEFAULT_MANIFEST_PROXY_ENTRIES) byId.set(entry.id, { ...entry });
  for (const entry of persisted) byId.set(entry.id, { ...entry });
  return Array.from(byId.values());
}

export interface FindManifestProxyEntryOptions {
  /** Signed upstream URLs can be longer than admin entry URLs. */
  maxUrlLength?: number;
  /** Restrict the lookup to one mode; the default accepts manifest and full. */
  mode?: ManifestProxyMode;
  /** Include disabled entries (used to detect an explicit admin kill switch). */
  includeDisabled?: boolean;
}

function suffixEntryDomain(entry: ManifestProxyEntry): string | null {
  try {
    return canonicalHostname(new URL(entry.match).hostname) || null;
  } catch {
    return null;
  }
}

function entryMatchesUrl(entry: ManifestProxyEntry, normalizedUrl: string, hostname: string): boolean {
  if (entry.matchKind === 'suffix') {
    const domain = suffixEntryDomain(entry);
    return domain !== null && (hostname === domain || hostname.endsWith(`.${domain}`));
  }
  return normalizedUrl.startsWith(entry.match);
}

function entrySpecificity(entry: ManifestProxyEntry): number {
  // A literal prefix is more specific than the domain it sits on; among
  // suffix entries a longer domain is more specific.
  return entry.matchKind === 'suffix' ? (suffixEntryDomain(entry)?.length ?? 0) : entry.match.length;
}

export function findManifestProxyEntry(
  rawUrl: string,
  entries: readonly ManifestProxyEntry[],
  options: FindManifestProxyEntryOptions = {},
): ManifestProxyEntry | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (rawUrl.length > (options.maxUrlLength ?? MAX_MANIFEST_PROXY_URL_LENGTH)) return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  if (!canonicalizeUrlHostname(url)) return null;
  if (isPrivateHostname(url.hostname)) return null;

  let best: ManifestProxyEntry | null = null;
  const normalizedUrl = url.href;
  const hostname = canonicalHostname(url.hostname);
  for (const entry of entries) {
    if (!entry.enabled && !options.includeDisabled) continue;
    if (options.mode && entry.mode !== options.mode) continue;
    if (!entryMatchesUrl(entry, normalizedUrl, hostname)) continue;
    if (!best || entrySpecificity(entry) > entrySpecificity(best)) best = entry;
  }
  return best;
}

function uniqueId(): string {
  return `mp-${crypto.randomUUID()}`;
}

export class ManifestProxyStore {
  private readonly filePath: string;
  private readonly onWarning?: (message: string) => void;
  private state: ManifestProxyConfigFile = emptyManifestProxyConfig();

  constructor(options: ManifestProxyStoreOptions) {
    this.filePath = options.filePath;
    this.onWarning = options.onWarning;
  }

  getFilePath(): string {
    return this.filePath;
  }

  get(): ManifestProxyConfigFile {
    return this.state;
  }

  getVersion(): number {
    return this.state.version;
  }

  getEntries(): ManifestProxyEntry[] {
    return mergeEntries(this.state.entries);
  }

  load(): ManifestProxyConfigFile {
    if (!fs.existsSync(this.filePath)) {
      this.state = emptyManifestProxyConfig();
      return this.state;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
      try {
        this.state = parseManifestProxyConfig(raw);
      } catch {
        this.state = salvageManifestProxyConfig(raw);
        this.onWarning?.('manifest proxy config: salvaged valid entries, dropped invalid ones');
      }
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort permission tightening for pre-existing files.
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.onWarning?.(`manifest proxy config ignored: ${message}`);
      this.state = emptyManifestProxyConfig();
    }
    return this.state;
  }

  replace(next: unknown): ManifestProxyConfigFile {
    return this.persist(parseManifestProxyConfig(next));
  }

  add(input: {
    match: string;
    headers?: unknown;
    mode?: unknown;
    matchKind?: unknown;
  }): ManifestProxyEntry {
    const matchKind = z
      .enum(MANIFEST_PROXY_MATCH_KINDS)
      .safeParse(input.matchKind ?? 'prefix');
    if (!matchKind.success) throw new ManifestProxyValidationError('invalid proxy match kind');
    const match =
      matchKind.data === 'suffix'
        ? normalizeManifestProxySuffixMatch(input.match)
        : normalizeManifestProxyMatch(input.match);
    const headers = validateHeaders(input.headers);
    const mode = z.enum(MANIFEST_PROXY_MODES).safeParse(input.mode ?? 'manifest');
    if (!mode.success) throw new ManifestProxyValidationError('invalid proxy mode');
    if (matchKind.data === 'suffix' && mode.data === 'full') {
      throw new ManifestProxyValidationError('domain suffix entries must use manifest mode');
    }
    const entries = this.getEntries();
    if (entries.length >= MAX_ENTRIES) throw new ManifestProxyValidationError(`at most ${MAX_ENTRIES} entries are allowed`);
    if (entries.some((entry) => entry.matchKind === matchKind.data && entry.match === match)) {
      throw new ManifestProxyValidationError('an entry for this URL prefix already exists');
    }
    const now = new Date().toISOString();
    const entry: ManifestProxyEntry = {
      id: uniqueId(),
      match,
      matchKind: matchKind.data,
      mode: mode.data,
      enabled: true,
      headers,
      createdAt: now,
      updatedAt: now,
    };
    this.persist({
      ...this.state,
      version: this.state.version + 1,
      updatedAt: now,
      entries: [...this.state.entries, entry],
    });
    return entry;
  }

  toggle(id: string, enabled: boolean): ManifestProxyEntry {
    return this.update(id, { enabled });
  }

  setMode(id: string, mode: ManifestProxyMode): ManifestProxyEntry {
    const parsed = z.enum(MANIFEST_PROXY_MODES).safeParse(mode);
    if (!parsed.success) throw new ManifestProxyValidationError('invalid proxy mode');
    const current = this.getEntries().find((entry) => entry.id === id);
    if (current?.matchKind === 'suffix' && parsed.data === 'full') {
      throw new ManifestProxyValidationError('domain suffix entries must use manifest mode');
    }
    return this.update(id, { mode: parsed.data });
  }

  private update(
    id: string,
    changes: Partial<Pick<ManifestProxyEntry, 'enabled' | 'mode'>>,
  ): ManifestProxyEntry {
    const current = this.getEntries().find((entry) => entry.id === id);
    if (!current) throw new ManifestProxyNotFoundError('entry not found');
    const now = new Date().toISOString();
    const existing = this.state.entries.find((entry) => entry.id === id);
    const next: ManifestProxyEntry = {
      ...(existing ?? current),
      ...changes,
      updatedAt: now,
    };
    const entries = existing
      ? this.state.entries.map((entry) => (entry.id === id ? next : entry))
      : [...this.state.entries, next];
    this.persist({
      ...this.state,
      version: this.state.version + 1,
      updatedAt: now,
      entries,
    });
    return next;
  }

  remove(id: string): ManifestProxyEntry | null {
    const current = this.getEntries().find((entry) => entry.id === id);
    if (!current) return null;
    const isDefault = DEFAULT_MANIFEST_PROXY_ENTRIES.some((entry) => entry.id === id);
    const now = new Date().toISOString();
    if (isDefault) {
      // Built-in entries cannot be deleted from code; persist a disabled copy.
      const existing = this.state.entries.find((entry) => entry.id === id);
      const disabled: ManifestProxyEntry = {
        ...(existing ?? current),
        enabled: false,
        updatedAt: now,
      };
      const entries = existing
        ? this.state.entries.map((entry) => (entry.id === id ? disabled : entry))
        : [...this.state.entries, disabled];
      this.persist({
        ...this.state,
        version: this.state.version + 1,
        updatedAt: now,
        entries,
      });
      return disabled;
    }
    this.persist({
      ...this.state,
      version: this.state.version + 1,
      updatedAt: now,
      entries: this.state.entries.filter((entry) => entry.id !== id),
    });
    return current;
  }

  private persist(next: ManifestProxyConfigFile): ManifestProxyConfigFile {
    writeFileAtomicSync(this.filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    this.state = next;
    return next;
  }
}

export function createManifestProxyStore(options: {
  dataDir: string;
  onWarning?: (message: string) => void;
}): ManifestProxyStore {
  return new ManifestProxyStore({
    filePath: path.join(options.dataDir, 'manifest-proxy.json'),
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
}
