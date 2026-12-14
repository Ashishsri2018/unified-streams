import { describe, it, expect } from 'vitest';
import {
  encodeUserConfig,
  decodeUserConfig,
  toFilterConfig,
  DEFAULT_USER_CONFIG,
} from '../../src/addon/userConfig.js';

describe('userConfig encoding and decoding', () => {
  it('encodes and decodes v2 config correctly', () => {
    const config = {
      ...DEFAULT_USER_CONFIG,
      maxRes: 720,
      includeUnknownRes: false,
      maxSizeGB: 5.5,
      subtitleMode: 'languages' as const,
      subtitleLangs: ['en', 'hi'],
      sortBy: 'size-desc' as const,
      backends: ['sa7' as const, 'nuvio' as const],
    };

    const encoded = encodeUserConfig(config);
    expect(typeof encoded).toBe('string');

    const decoded = decodeUserConfig(encoded);
    expect(decoded.maxRes).toBe(720);
    expect(decoded.includeUnknownRes).toBe(false);
    expect(decoded.maxSizeGB).toBe(5.5);
    expect(decoded.subtitleMode).toBe('languages');
    expect(decoded.subtitleLangs).toEqual(['en', 'hi']);
    expect(decoded.sortBy).toBe('size-desc');
    expect(toFilterConfig(decoded).sortBy).toBe('size-desc');
    expect(decoded.backends).toEqual(['sa7', 'nuvio']);
  });

  it('decodes legacy v1 config with fallback to v2 defaults', () => {
    const v1 = {
      backends: ['sa7', 'vega'],
    };
    const encodedV1 = Buffer.from(JSON.stringify(v1)).toString('base64url');
    const decoded = decodeUserConfig(encodedV1);

    expect(decoded.v).toBe(2);
    expect(decoded.backends).toEqual(['sa7', 'vega']);
    expect(decoded.maxRes).toBeNull();
    expect(decoded.subtitleMode).toBe('all');
  });

  it('defaults the sort for older v2 configs without the field', () => {
    const encoded = Buffer.from(JSON.stringify({ v: 2, maxRes: 1080 })).toString('base64url');
    const decoded = decodeUserConfig(encoded);

    expect(decoded.maxRes).toBe(1080);
    expect(decoded.sortBy).toBe('default');
  });

  it('falls back to the default sort without discarding other valid fields', () => {
    const encoded = Buffer.from(
      JSON.stringify({ v: 2, maxRes: 720, sortBy: 'bogus-order' }),
    ).toString('base64url');
    const decoded = decodeUserConfig(encoded);

    expect(decoded.maxRes).toBe(720);
    expect(decoded.sortBy).toBe('default');
  });

  it('discards only the invalid fields instead of resetting the whole config', () => {
    const encoded = Buffer.from(
      JSON.stringify({
        v: 2,
        maxRes: 720,
        minRes: 'not-a-number',
        maxSizeGB: 5000,
        includeUnknownSize: false,
        subtitleMode: 'bogus',
        subtitleLangs: ['en', 42],
        sortBy: 'bogus-order',
        backends: ['bogus'],
      }),
    ).toString('base64url');
    const decoded = decodeUserConfig(encoded);

    expect(decoded.maxRes).toBe(720);
    expect(decoded.includeUnknownSize).toBe(false);
    expect(decoded.minRes).toBeNull();
    expect(decoded.maxSizeGB).toBeNull();
    expect(decoded.subtitleMode).toBe('all');
    // Per-element salvage: valid 'en' survives the bad 42 element.
    expect(decoded.subtitleLangs).toEqual(['en']);
    expect(decoded.sortBy).toBe('default');
    expect(decoded.backends).toEqual(['sa7', 'nuvio', 'vega']);
  });

  it('safely handles invalid JSON and malformed input', () => {
    expect(decodeUserConfig('invalid-base64-string!@#$')).toEqual(DEFAULT_USER_CONFIG);
    expect(decodeUserConfig(undefined)).toEqual(DEFAULT_USER_CONFIG);
  });

  it('resets both resolution bounds when the minimum exceeds the maximum', () => {
    const encoded = encodeUserConfig({ minRes: 1080, maxRes: 720 });
    const decoded = decodeUserConfig(encoded);

    expect(decoded.minRes).toBeNull();
    expect(decoded.maxRes).toBeNull();
  });

  it('round-trips excludeQualities and filters unknown tags', () => {
    const encoded = encodeUserConfig({ excludeQualities: ['cam', 'hdtc', 'bogus' as never] });
    const decoded = decodeUserConfig(encoded);
    expect(decoded.excludeQualities).toEqual(['cam', 'hdtc']);
    expect(toFilterConfig(decoded).excludeQualities).toEqual(['cam', 'hdtc']);

    const legacy = decodeUserConfig(encodeUserConfig({}));
    expect(legacy.excludeQualities).toEqual([]);
  });

  it('keeps subtitle fields only for backwards-compatible decoding', () => {
    const encoded = encodeUserConfig({ subtitleMode: 'none', subtitleLangs: ['en'] });
    const decoded = decodeUserConfig(encoded);

    expect(decoded.subtitleMode).toBe('none');
    expect(decoded.subtitleLangs).toEqual(['en']);
  });
});
