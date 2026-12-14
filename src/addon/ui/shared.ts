import { z } from 'zod';
import {
  DEFAULT_USER_CONFIG,
  UserConfigSchema,
  encodeUserConfig,
  type UserConfig,
} from '../userConfig.js';
import {
  SOURCE_QUALITY_LABELS,
  STREAM_SORT_LABELS,
} from '../filters.js';

/**
 * Pure helpers shared by the server renderers, the catalog route, and the
 * unit tests. The browser keeps small copies of the config helpers; the parity
 * tests in tests/unit guard against drift.
 */

export const FLEETS = ['sa7', 'nuvio', 'vega'] as const;
export type FleetName = (typeof FLEETS)[number];

export function normalizeUiConfig(value: unknown): UserConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_USER_CONFIG };
  const candidate = value as Record<string, unknown>;
  let langs: string[] | undefined;
  if (Array.isArray(candidate.subtitleLangs)) {
    langs = [];
    const seen = new Set<string>();
    for (const item of candidate.subtitleLangs) {
      const lang = String(item ?? '').trim().toLowerCase().slice(0, 20);
      if (lang && !seen.has(lang)) {
        seen.add(lang);
        langs.push(lang);
      }
      if (langs.length === 20) break;
    }
  }
  const merged = { ...DEFAULT_USER_CONFIG, ...candidate, subtitleLangs: langs ?? DEFAULT_USER_CONFIG.subtitleLangs, v: 2 };
  const parsed = UserConfigSchema.safeParse(merged);
  if (!parsed.success) return { ...DEFAULT_USER_CONFIG };
  const config = parsed.data;
  config.backends = FLEETS.filter((fleet) => config.backends.includes(fleet));
  if (config.minRes !== null && config.maxRes !== null && config.minRes > config.maxRes) {
    return { ...config, minRes: null, maxRes: null };
  }
  return config;
}

export function validateUiConfig(value: unknown): string[] {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const issues: string[] = [];
  const minRes = typeof raw.minRes === 'number' ? raw.minRes : null;
  const maxRes = typeof raw.maxRes === 'number' ? raw.maxRes : null;
  const maxSizeGB = typeof raw.maxSizeGB === 'number' ? raw.maxSizeGB : null;
  if (minRes !== null && maxRes !== null && minRes > maxRes) {
    issues.push('Minimum resolution cannot be higher than maximum resolution.');
  }
  if (maxSizeGB !== null && (maxSizeGB < 0.1 || maxSizeGB > 1024)) {
    issues.push('Maximum file size must be between 0.1 and 1024 GB.');
  }
  if (Array.isArray(raw.backends) && raw.backends.length === 0) {
    issues.push('Select at least one provider fleet.');
  }
  const langs = Array.isArray(raw.subtitleLangs) ? raw.subtitleLangs : [];
  if (raw.subtitleMode === 'languages' && langs.length === 0) {
    issues.push('Add at least one subtitle language or switch to All tracks.');
  }
  const qualities = Array.isArray(raw.excludeQualities) ? raw.excludeQualities : [];
  if (qualities.some((tag) => typeof tag !== 'string' || !(tag in SOURCE_QUALITY_LABELS))) {
    issues.push('Unknown source quality tag.');
  }
  return issues;
}

export function installReady(value: unknown): boolean {
  return validateUiConfig(value).length === 0;
}

export function activeFilterCount(value: unknown): number {
  const config = normalizeUiConfig(value);
  let count = 0;
  if (config.minRes !== null || config.maxRes !== null) count += 1;
  if (config.maxSizeGB !== null) count += 1;
  if (config.excludeQualities.length > 0) count += 1;
  if (config.subtitleMode !== 'all' || config.subtitleLangs.length > 0) count += 1;
  return count;
}

export interface SummaryItem {
  label: string;
  value: string;
}

export function configSummary(value: unknown): SummaryItem[] {
  const config = normalizeUiConfig(value);
  const items: SummaryItem[] = [];
  const resolution =
    config.minRes === null && config.maxRes === null
      ? 'Any resolution'
      : config.minRes !== null && config.maxRes === null
        ? `${config.minRes}p and above`
        : config.maxRes !== null && config.minRes === null
          ? `${config.maxRes}p and below`
          : config.minRes === config.maxRes
            ? `${config.minRes}p only`
            : `${config.minRes}p to ${config.maxRes}p`;
  items.push({ label: 'Fleets', value: config.backends.join(', ') });
  items.push({ label: 'Resolution', value: resolution });
  items.push({
    label: 'File size',
    value: config.maxSizeGB === null ? 'No limit' : `Up to ${config.maxSizeGB} GB`,
  });
  items.push({
    label: 'Source quality',
    value:
      config.excludeQualities.length === 0
        ? 'All sources'
        : `Hide ${config.excludeQualities.map((tag) => SOURCE_QUALITY_LABELS[tag]).join(', ')}`,
  });
  items.push({ label: 'Order', value: STREAM_SORT_LABELS[config.sortBy] });
  items.push({
    label: 'Subtitles',
    value:
      config.subtitleMode === 'none'
        ? 'None'
        : config.subtitleLangs.length === 0
          ? 'All tracks retained'
          : config.subtitleLangs.join(', '),
  });
  return items;
}

export function encodeUiConfig(value: unknown): string {
  return encodeUserConfig(normalizeUiConfig(value));
}

export function buildManifestUrl(baseUrl: string, value: unknown): string {
  return `${baseUrl}/${encodeUiConfig(value)}/manifest.json`;
}

export function stremioUrl(manifestUrl: string): string {
  return manifestUrl.replace(/^https?:\/\//, 'stremio://');
}

const CatalogEntrySchema = z.object({
  id: z.string().max(128),
  name: z.string().max(128),
  types: z.array(z.string().max(32)).max(16),
  enabled: z.boolean(),
  upstreamEnabled: z.boolean(),
  adopted: z.boolean().default(false),
  loaded: z.boolean(),
  locked: z.boolean().default(false),
  missing: z.boolean().default(false),
  isNew: z.boolean().default(false),
  updated: z.boolean().default(false),
});

export const PublicCatalogSchema = z.object({
  ok: z.boolean(),
  checkedAt: z.string(),
  error: z.string().max(120).nullable().optional(),
  fleets: z.array(
    z.object({
      fleet: z.enum(['sa7', 'nuvio', 'vega']),
      ok: z.boolean(),
      error: z.string().max(200).nullable(),
      providers: z.array(CatalogEntrySchema),
    }),
  ),
});

export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;
export type FleetCatalog = z.infer<typeof PublicCatalogSchema>['fleets'][number];
export type PublicCatalog = z.infer<typeof PublicCatalogSchema>;

/** Strips error/version fields and drops locked (hard-disabled) providers. */
export function sanitizeCatalogEntry(value: unknown): CatalogEntry | null {
  const parsed = CatalogEntrySchema.safeParse(value);
  if (!parsed.success || parsed.data.locked) return null;
  return parsed.data;
}

export function filterCatalog(fleets: FleetCatalog[], query: string): FleetCatalog[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return fleets;
  return fleets
    .map((fleet) => ({
      ...fleet,
      providers: fleet.providers.filter((provider) =>
        [provider.name, provider.id, ...provider.types].some((value) =>
          value.toLowerCase().includes(needle),
        ),
      ),
    }))
    .filter((fleet) => fleet.providers.length > 0);
}

export const CATALOG_GROUPS = ['Movies', 'Series', 'Anime', 'Other'] as const;
export type CatalogGroup = (typeof CATALOG_GROUPS)[number];

export function catalogGroup(entry: CatalogEntry): CatalogGroup {
  const types = entry.types.map((type) => type.toLowerCase());
  if (types.includes('anime')) return 'Anime';
  if (types.includes('movie')) return 'Movies';
  if (types.includes('series') || types.includes('tv') || types.includes('show')) return 'Series';
  return 'Other';
}

export type OverallStatus = 'working' | 'degraded' | 'offline' | 'unknown';

export function overallStatus(health: unknown): OverallStatus {
  if (!health || typeof health !== 'object') return 'unknown';
  const status = (health as { status?: unknown }).status;
  if (status === 'ok') return 'working';
  if (status === 'degraded') return 'degraded';
  if (status === 'error') return 'offline';
  return 'unknown';
}
