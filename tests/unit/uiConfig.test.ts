import { describe, it, expect } from 'vitest';
import {
  activeFilterCount,
  buildManifestUrl,
  catalogGroup,
  configSummary,
  encodeUiConfig,
  filterCatalog,
  installReady,
  normalizeUiConfig,
  overallStatus,
  sanitizeCatalogEntry,
  stremioUrl,
  validateUiConfig,
} from '../../src/addon/ui/shared.js';
import {
  escapeJsonForScript,
  parseSidebarCookie,
  parseTabHash,
  parseThemeCookie,
  serializeBootstrap,
} from '../../src/addon/ui/bootstrap.js';
import { encodeUserConfig } from '../../src/addon/userConfig.js';

const defaults = normalizeUiConfig({});

describe('UI config helpers', () => {
  it('matches the server v2 encoder byte for byte', () => {
    const fixtures = [
      {},
      { maxRes: 720, backends: ['vega'] },
      {
        v: 2,
        minRes: 1080,
        maxRes: null,
        includeUnknownRes: false,
        maxSizeGB: 8,
        includeUnknownSize: true,
        subtitleMode: 'languages',
        subtitleLangs: ['en', 'es'],
        includeUnknownSubtitleLang: false,
        backends: ['sa7', 'nuvio'],
      },
    ];
    for (const fixture of fixtures) {
      expect(encodeUiConfig(fixture)).toBe(encodeUserConfig(fixture));
    }
  });

  it('builds the manifest URL and the stremio scheme URL', () => {
    const encoded = encodeUiConfig(defaults);
    expect(buildManifestUrl('https://example.com', defaults)).toBe(`https://example.com/${encoded}/manifest.json`);
    expect(stremioUrl('https://example.com/a/manifest.json')).toBe('stremio://example.com/a/manifest.json');
  });

  it('normalizes malformed input and enforces at least one fleet', () => {
    expect(normalizeUiConfig(undefined)).toEqual(defaults);
    expect(normalizeUiConfig({ minRes: 2000, maxRes: 720 }).minRes).toBeNull();
    expect(normalizeUiConfig({ minRes: 2000, maxRes: 720 }).maxRes).toBeNull();
    expect(normalizeUiConfig({ backends: [] }).backends).toEqual(['sa7', 'nuvio', 'vega']);
    expect(normalizeUiConfig({ backends: ['vega', 'sa7'] }).backends).toEqual(['sa7', 'vega']);
    expect(normalizeUiConfig({ subtitleLangs: ['EN', 'en', 'es', ''] }).subtitleLangs).toEqual(['en', 'es']);
    expect(
      normalizeUiConfig({ subtitleLangs: Array.from({ length: 30 }, (_, index) => `lang${index}`) }).subtitleLangs,
    ).toHaveLength(20);
  });

  it('validates configuration issues', () => {
    expect(validateUiConfig(defaults)).toEqual([]);
    expect(installReady(defaults)).toBe(true);
    expect(validateUiConfig({ minRes: 1080, maxRes: 720 })).toContain(
      'Minimum resolution cannot be higher than maximum resolution.',
    );
    expect(validateUiConfig({ maxSizeGB: 2000 })[0]).toContain('Maximum file size');
    expect(validateUiConfig({ subtitleMode: 'languages', subtitleLangs: [] })[0]).toContain('subtitle language');
  });

  it('counts only non-default filters and summarizes the config', () => {
    expect(activeFilterCount(defaults)).toBe(0);
    expect(activeFilterCount({ maxRes: 720, subtitleLangs: ['en'] })).toBe(2);
    expect(activeFilterCount({ maxSizeGB: 4, subtitleMode: 'none' })).toBe(2);
    const summary = configSummary({ minRes: 1080, backends: ['vega'], subtitleLangs: ['en'] });
    expect(summary.find((item) => item.label === 'Resolution')?.value).toBe('1080p and above');
    expect(summary.find((item) => item.label === 'Fleets')?.value).toBe('vega');
  });
});

describe('catalog helpers', () => {
  const entry = {
    id: 'provider-a',
    name: 'Provider A',
    types: ['movie', 'series'],
    enabled: true,
    upstreamEnabled: true,
    loaded: true,
    locked: false,
    lastError: 'do not expose',
    version: 'v9',
    previousVersion: 'v8',
  };

  it('strips sensitive fields and drops locked entries', () => {
    const clean = sanitizeCatalogEntry(entry);
    expect(clean).not.toBeNull();
    expect(clean).not.toHaveProperty('lastError');
    expect(clean).not.toHaveProperty('version');
    expect(clean).not.toHaveProperty('previousVersion');
    expect(sanitizeCatalogEntry({ ...entry, locked: true })).toBeNull();
  });

  it('filters by name, id, and type without mutating input', () => {
    const fleets = [
      {
        fleet: 'sa7' as const,
        ok: true,
        error: null,
        providers: [sanitizeCatalogEntry(entry)!, sanitizeCatalogEntry({ ...entry, id: 'anime-x', name: 'Anime X', types: ['anime'] })!],
      },
    ];
    expect(filterCatalog(fleets, 'movie')[0].providers).toHaveLength(1);
    expect(filterCatalog(fleets, 'anime')[0].providers[0].id).toBe('anime-x');
    expect(filterCatalog(fleets, 'PROVIDER')[0].providers).toHaveLength(1);
    expect(filterCatalog(fleets, '')[0].providers).toHaveLength(2);
    expect(fleets[0].providers).toHaveLength(2);
  });

  it('groups provider types in a stable order', () => {
    expect(catalogGroup(sanitizeCatalogEntry(entry)!)).toBe('Movies');
    expect(catalogGroup(sanitizeCatalogEntry({ ...entry, types: ['anime', 'movie'] })!)).toBe('Anime');
    expect(catalogGroup(sanitizeCatalogEntry({ ...entry, types: ['series'] })!)).toBe('Series');
    expect(catalogGroup(sanitizeCatalogEntry({ ...entry, types: [] })!)).toBe('Other');
  });

  it('maps health status to dashboard status words', () => {
    expect(overallStatus({ status: 'ok' })).toBe('working');
    expect(overallStatus({ status: 'degraded' })).toBe('degraded');
    expect(overallStatus({ status: 'error' })).toBe('offline');
    expect(overallStatus(null)).toBe('unknown');
  });
});

describe('bootstrap serialization and cookies', () => {
  it('escapes script-breaking characters', () => {
    const value = { text: '</script>&\u2028\u2029' };
    const escaped = escapeJsonForScript(JSON.stringify(value));
    expect(escaped).not.toContain('</script>');
    expect(escaped).not.toContain('&');
    expect(escaped).not.toContain('\u2028');
    expect(escaped).not.toContain('\u2029');
  });

  it('serializes a typed bootstrap payload', () => {
    const json = serializeBootstrap({
      baseUrl: 'https://example.com',
      addonName: 'Unified Streams',
      version: '1.0.0',
      adminEnabled: false,
      initialTab: 'overview',
      configSource: 'url',
      config: defaults as unknown as Record<string, unknown>,
      defaults: defaults as unknown as Record<string, unknown>,
      theme: 'dark',
      sidebar: 'expanded',
    });
    expect(JSON.parse(json)).toMatchObject({ initialTab: 'overview', theme: 'dark', sidebar: 'expanded' });
  });

  it('validates cookies and hashes with Zod fallbacks', () => {
    expect(parseThemeCookie('light')).toBe('light');
    expect(parseThemeCookie('<script>')).toBe('dark');
    expect(parseSidebarCookie('collapsed')).toBe('collapsed');
    expect(parseSidebarCookie(undefined)).toBe('expanded');
    expect(parseTabHash('#filters')).toBe('filters');
    expect(parseTabHash('#nope')).toBe('overview');
  });
});
