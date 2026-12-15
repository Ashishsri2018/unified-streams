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
  type ProviderPolicyConfig,
} from '../../src/core/providerPolicy.js';

const config = loadProviderPolicy();

// Synthetic backup-mode profile: no shipped profile uses 'backup' anymore,
// but the derivation logic must stay covered.
const backupConfig: ProviderPolicyConfig = {
  ...config,
  profiles: {
    ...config.profiles,
    backuptest: {
      duplicateMode: 'backup',
      sa7: { deny: [] },
      nuvio: { deny: [] },
      vega: { deny: [] },
    },
  },
};

describe('provider policy resolution', () => {
  it('resolves profiles and duplicate modes', () => {
    expect(resolvePolicyProfileName(config, 'railway')).toBe('railway');
    expect(resolvePolicyProfileName(config, 'beamup')).toBe('beamup');
    expect(resolvePolicyProfileName(config, 'generic')).toBe('railway');
    expect(resolvePolicyProfileName(config, 'unknown')).toBe('railway');
    // Railway and Beamup are duplicateMode 'off': every copy stays enabled,
    // so nothing duplicate-derived is denied on any fleet.
    expect(duplicateModeForProfile(config, 'railway')).toBe('off');
    expect(duplicateModeForProfile(config, 'beamup')).toBe('off');
  });

  it('derives duplicate denials from duplicatePriority', () => {
    // Railway and Beamup run in 'off' mode: all copies active, no denials.
    expect(resolveDuplicateDenials(config, 'railway', 'nuvio')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'railway', 'vega')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'railway', 'sa7')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'beamup', 'nuvio')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'beamup', 'vega')).toEqual([]);
    expect(resolveDuplicateDenials(config, 'beamup', 'sa7')).toEqual([]);
    // Backup mode (synthetic profile): primary (nuvio) copies are denied.
    expect(resolveDuplicateDenials(backupConfig, 'backuptest', 'nuvio')).toContain('hexion');
    expect(resolveDuplicateDenials(backupConfig, 'backuptest', 'vega')).not.toContain('4khdhub');
  });

  it('builds a worker payload with locked, disabled, and overrides', () => {
    // Synthetic backup-mode profile exercises duplicate-derived denials.
    const payload = buildProviderPolicyPayload(
      backupConfig,
      'backuptest',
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
