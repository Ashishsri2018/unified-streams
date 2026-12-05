import { describe, expect, it } from 'vitest';
import {
  buildProviderPolicyPayload,
  duplicateModeForProfile,
  isAdoptedUpstreamDisabled,
  isLockedProvider,
  isProviderEnabledByPolicy,
  loadProviderPolicy,
  parseProviderPolicyPayload,
  resolveDuplicateDenials,
  resolvePolicyProfileName,
} from '../../src/core/providerPolicy.js';

const config = loadProviderPolicy();

describe('provider policy resolution', () => {
  it('resolves profiles and duplicate modes', () => {
    expect(resolvePolicyProfileName(config, 'railway')).toBe('railway');
    expect(resolvePolicyProfileName(config, 'beamup')).toBe('beamup');
    expect(resolvePolicyProfileName(config, 'generic')).toBe('railway');
    expect(resolvePolicyProfileName(config, 'unknown')).toBe('railway');
    // Railway is duplicateMode 'off': every copy stays enabled, so nothing
    // duplicate-derived is denied on any fleet.
    expect(duplicateModeForProfile(config, 'railway')).toBe('off');
    expect(duplicateModeForProfile(config, 'beamup')).toBe('backup');
  });

  it('derives duplicate denials from duplicatePriority', () => {
    // Railway runs in 'off' mode: all copies active, no duplicate denials.
    expect(resolveDuplicateDenials(config, 'railway', 'nuvio')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'railway', 'vega')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'railway', 'sa7')).toEqual([]);
    // Beamup keeps backup mode: primary (nuvio) copies are denied.
    expect(resolveDuplicateDenials(config, 'beamup', 'nuvio')).toContain('hexion');
    expect(resolveDuplicateDenials(config, 'beamup', 'vega')).not.toContain('4khdhub');
  });

  it('builds a worker payload with locked, disabled, and overrides', () => {
    // Beamup (backup mode) still exercises duplicate-derived denials.
    const payload = buildProviderPolicyPayload(
      config,
      'beamup',
      'nuvio',
      { animeworld: true, torrentio: true },
      4,
    );
    expect(payload.version).toBe(4);
    expect(payload.locked).toContain('torrentio');
    expect(payload.disabled).toContain('hexion');
    expect(payload.overrides).toEqual({ animeworld: true, torrentio: true });
    expect(isProviderEnabledByPolicy('torrentio', payload)).toBe(false);
    expect(isProviderEnabledByPolicy('animeworld', payload)).toBe(true);
  });

  it('keeps locked and adoption helpers case-insensitive', () => {
    expect(isLockedProvider('TORRENTIO', config.locked)).toBe(true);
    expect(isLockedProvider('unknown', config.locked)).toBe(false);
    expect(
      isAdoptedUpstreamDisabled('Some-Provider', {
        adoptUpstreamDisabled: ['some-provider'],
      }),
    ).toBe(true);
    expect(
      isAdoptedUpstreamDisabled('other', { adoptUpstreamDisabled: ['some-provider'] }),
    ).toBe(false);
  });

  it('parses invalid payloads as empty policy', () => {
    expect(parseProviderPolicyPayload(undefined)).toEqual({
      version: 0,
      locked: [],
      disabled: [],
      overrides: {},
      adoptUpstreamDisabled: [],
    });
    expect(parseProviderPolicyPayload('{bad json')).toEqual({
      version: 0,
      locked: [],
      disabled: [],
      overrides: {},
      adoptUpstreamDisabled: [],
    });
  });
});
