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

  it('normalizes valid shared policy payloads with strict validation', () => {
    const raw = `{
      "version": 3,
      "locked": ["Torrentio", "torrentio", "Some_Prov", "x-y", "wild*"],
      "disabled": [" Hexion ", "hexion", "a.b"],
      "overrides": {
        " Beta ": true,
        "GAMMA": false,
        "   ": true,
        "__proto__": true
      },
      "adoptUpstreamDisabled": [" Example-Provider ", "example-provider"]
    }`;
    const parsed = parseProviderPolicyPayload(raw);

    expect(parsed.version).toBe(3);
    expect(parsed.locked).toEqual(['Torrentio', 'Some_Prov', 'x-y', 'wild*']);
    expect(parsed.disabled).toEqual(['Hexion', 'a.b']);
    expect(parsed.adoptUpstreamDisabled).toEqual(['Example-Provider']);
    expect(parsed.overrides).toEqual(
      expect.objectContaining({ beta: true, gamma: false }),
    );
    expect(parsed.overrides[' Beta ']).toBeUndefined();
    expect(Object.keys(parsed.overrides).sort()).toEqual([
      '__proto__',
      'beta',
      'gamma',
    ]);
    expect(Object.prototype.hasOwnProperty.call(parsed.overrides, '__proto__')).toBe(true);
    expect(parsed.overrides.__proto__).toBe(true);
    expect(Object.getPrototypeOf(parsed.overrides)).toBe(Object.prototype);
    expect(isProviderEnabledByPolicy('Torrentio', parsed)).toBe(false);
    expect(isProviderEnabledByPolicy('beta', parsed)).toBe(true);
    expect(isProviderEnabledByPolicy('gamma', parsed)).toBe(false);
    expect(isProviderEnabledByPolicy('hexion', parsed)).toBe(false);
    expect(isProviderEnabledByPolicy('unlisted', parsed)).toBe(true);

    const maxId = 'p'.repeat(128);
    expect(
      parseProviderPolicyPayload(
        JSON.stringify({ locked: [maxId, '*', '*'] }),
      ).locked,
    ).toEqual([maxId, '*']);
  });

  it('rejects every malformed shared policy payload as empty policy', () => {
    const empty = {
      version: 0,
      locked: [],
      disabled: [],
      overrides: {},
      adoptUpstreamDisabled: [],
    };
    const invalidPayloads = [
      '',
      'null',
      '[]',
      '"text"',
      '42',
      'true',
      '{"version": -1}',
      '{"version": 1.5}',
      '{"version": "1"}',
      '{"version": null}',
      '{"version": 1e999}',
      '{"locked": "torrentio"}',
      '{"locked": [123]}',
      '{"locked": [""]}',
      '{"locked": ["   "]}',
      '{"locked": ["bad id"]}',
      '{"locked": ["bad/id"]}',
      `{"locked": ["${'x'.repeat(129)}"]}`,
      '{"disabled": [null]}',
      '{"disabled": ["bad id"]}',
      '{"adoptUpstreamDisabled": [42]}',
      '{"adoptUpstreamDisabled": ["bad/id"]}',
      '{"overrides": []}',
      '{"overrides": null}',
      '{"overrides": "gamma"}',
      '{"overrides": {"alpha": "yes"}}',
      '{"overrides": {"alpha": 1}}',
      '{"overrides": {"alpha": null}}',
    ];

    for (const raw of invalidPayloads) {
      expect(parseProviderPolicyPayload(raw), raw).toEqual(empty);
    }
  });
});
