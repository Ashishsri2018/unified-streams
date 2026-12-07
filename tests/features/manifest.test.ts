import { describe, expect, it } from 'vitest';
import { buildManifest, MANIFEST_ID } from '../../src/addon/manifest.js';

describe('buildManifest', () => {
  it('builds a configurable stream-only manifest with the requested version', () => {
    const manifest = buildManifest({
      addonVersion: '1.2.3',
      baseUrl: 'https://gateway.example/',
      hasTmdb: true,
    });

    expect(manifest.id).toBe(MANIFEST_ID);
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.types).toEqual(['movie', 'series']);
    expect(manifest.resources).toEqual(['stream']);
    expect(manifest.idPrefixes).toEqual(['tt', 'tmdb:', 'mal:', 'kitsu:', 'tvdb:']);
    expect(manifest.catalogs).toEqual([]);
    expect(manifest.behaviorHints.configurable).toBe(true);
    expect(manifest.logo).toBe('https://gateway.example/logo.png?v=1.2.3');
  });
});
