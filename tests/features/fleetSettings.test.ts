import { describe, expect, it } from 'vitest';
import {
  parseProviderSettings,
  parseScraperSettings,
  parseVegaSettings,
} from '../../src/core/fleetSettings.js';

describe('typed fleet settings', () => {
  it('parses provider settings and rejects non-objects', () => {
    expect(parseProviderSettings('{"vega":{"kv":{"a":1}}}')).toEqual({
      vega: { kv: { a: 1 } },
    });
    expect(parseProviderSettings('[]')).toEqual({});
    expect(parseProviderSettings('{bad')).toEqual({});
    expect(parseProviderSettings(undefined)).toEqual({});
  });

  it('requires scraper settings to be objects keyed by scraper id', () => {
    expect(parseScraperSettings('{"fjoral":{"enable720p":false}}')).toEqual({
      fjoral: { enable720p: false },
    });
    expect(parseScraperSettings('{"fjoral":true}')).toEqual({});
    expect(parseScraperSettings('null')).toEqual({});
  });

  it('validates the known Vega fields while preserving extras', () => {
    expect(parseVegaSettings('{"skipTimings":true,"kv":{"k":"v"}}')).toEqual({
      skipTimings: true,
      kv: { k: 'v' },
    });
    expect(parseVegaSettings('{"skipTimings":"yes"}')).toEqual({});
    expect(parseVegaSettings('{"extra":1}')).toEqual({ extra: 1 });
  });
});
