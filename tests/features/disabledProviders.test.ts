import { describe, it, expect } from 'vitest';
import { deriveFleetEnv, loadAppEnv } from '../../src/core/env.js';
import {
  isProviderEnabledByPolicy,
  parseProviderPolicyPayload,
} from '../../src/core/providerPolicy.js';

function policyFrom(env: Record<string, string>) {
  const raw = env.PROVIDER_POLICY_JSON;
  expect(raw).toBeDefined();
  return parseProviderPolicyPayload(raw);
}

describe('provider policy derivation', () => {
  it('emits only the consolidated policy payload', () => {
    const appEnv = loadAppEnv({});
    for (const fleet of ['sa7', 'nuvio', 'vega'] as const) {
      const env = deriveFleetEnv(appEnv, fleet, 7000);
      expect(env.PROVIDER_POLICY_JSON).toBeDefined();
      expect(env.SA7_ENABLED_PROVIDERS).toBeUndefined();
      expect(env.SA7_DISABLED_PROVIDERS).toBeUndefined();
      expect(env.ENABLED_PROVIDERS).toBeUndefined();
      expect(env.DISABLED_PROVIDERS).toBeUndefined();
      expect(env.ENABLED_SCRAPERS).toBeUndefined();
      expect(env.DISABLED_SCRAPERS).toBeUndefined();
      expect(env.RUNTIME_OVERRIDES_JSON).toBeUndefined();
      expect(env.HARD_DISABLED_PROVIDERS).toBeUndefined();
      expect(env.SELECTION_VERSION).toBeUndefined();
    }
  });

  it('enables every duplicate copy on Railway (duplicateMode off)', () => {
    const appEnv = loadAppEnv({ INSTANCE_PROFILE: 'railway' });
    const sa7 = policyFrom(deriveFleetEnv(appEnv, 'sa7', 7001));
    const nuvio = policyFrom(deriveFleetEnv(appEnv, 'nuvio', 7002));
    const vega = policyFrom(deriveFleetEnv(appEnv, 'vega', 7003));

    // Railway uses duplicateMode 'off': no copy is denied anywhere,
    // so every fleet keeps all of its own copies.
    const groupIds = [
      'hexion',
      'zyrvael',
      '4khdhub',
      'anikoto',
      'castle',
      'hdhub4u',
      'kissKh',
      'multi',
      'movieBox',
      'movieBoxWeb',
      'animeworld',
      'showbox',
      'animesalt',
      'anizone',
      'multimovies',
      'netmirror',
      'moviebox',
      'karnis',
      'qyrvaen',
      'fyron',
      'fastrion',
      'soryn',
      'mavonyx',
      'pynvix',
      'gravix',
      'lenyr',
    ];
    for (const policy of [nuvio, vega, sa7]) {
      for (const id of groupIds) {
        expect(policy.disabled).not.toContain(id);
      }
    }
  });

  it('enables every duplicate copy on Beamup (duplicateMode off)', () => {
    const appEnv = loadAppEnv({ INSTANCE_PROFILE: 'beamup' });
    const sa7 = policyFrom(deriveFleetEnv(appEnv, 'sa7', 7001));
    const nuvio = policyFrom(deriveFleetEnv(appEnv, 'nuvio', 7002));
    const vega = policyFrom(deriveFleetEnv(appEnv, 'vega', 7003));

    // Beamup uses duplicateMode 'off' like Railway: no copy is denied
    // anywhere, including the primary (nuvio) copies backup mode denied.
    for (const policy of [sa7, nuvio, vega]) {
      expect(policy.disabled).toEqual([]);
    }
    expect(isProviderEnabledByPolicy('hexion', nuvio)).toBe(true);
    expect(isProviderEnabledByPolicy('animesalt', vega)).toBe(true);
  });

  it('railway and beamup have no profile deny lists', () => {
    const appEnv = loadAppEnv({ INSTANCE_PROFILE: 'railway' });
    const nuvio = policyFrom(deriveFleetEnv(appEnv, 'nuvio', 7002));
    // Railway deny lists were cleared intentionally: nothing is denied here.
    expect(nuvio.disabled).not.toContain('kethrax');
    expect(nuvio.disabled).not.toContain('sylphera');

    // Beamup deny lists were cleared the same way: nothing is denied on
    // any fleet (only the global locked list stays hard-off).
    const beamupEnv = loadAppEnv({ INSTANCE_PROFILE: 'beamup' });
    for (const fleet of ['sa7', 'nuvio', 'vega'] as const) {
      const policy = policyFrom(deriveFleetEnv(beamupEnv, fleet, 7000));
      expect(policy.disabled).toEqual([]);
    }
    const beamupSa7 = policyFrom(deriveFleetEnv(beamupEnv, 'sa7', 7001));
    expect(isProviderEnabledByPolicy('anizen', beamupSa7)).toBe(true);
    expect(isProviderEnabledByPolicy('desiflix', beamupSa7)).toBe(true);
  });

  it('falls back to the default profile for generic and unknown names', () => {
    const generic = loadAppEnv({ INSTANCE_PROFILE: 'generic' });
    const unknown = loadAppEnv({ INSTANCE_PROFILE: 'not-a-profile' });
    const railway = loadAppEnv({ INSTANCE_PROFILE: 'railway' });

    const genericPolicy = policyFrom(deriveFleetEnv(generic, 'nuvio', 7002));
    const unknownPolicy = policyFrom(deriveFleetEnv(unknown, 'nuvio', 7002));
    const railwayPolicy = policyFrom(deriveFleetEnv(railway, 'nuvio', 7002));

    expect(genericPolicy.disabled.sort()).toEqual(railwayPolicy.disabled.sort());
    expect(unknownPolicy.disabled.sort()).toEqual(railwayPolicy.disabled.sort());
  });

  it('carries runtime overrides but locked providers still win', () => {
    const appEnv = loadAppEnv({ INSTANCE_PROFILE: 'railway' });
    const env = deriveFleetEnv(appEnv, 'vega', 7003, { torrentio: true, animeworld: true }, 7);
    const policy = policyFrom(env);

    expect(policy.version).toBe(7);
    expect(policy.overrides).toMatchObject({ torrentio: true, animeworld: true });
    expect(policy.locked).toContain('torrentio');
    expect(policy.locked).toContain('mxplayer');
    // maelith runs a synchronous proof-of-work that blocks the shared event
    // loop; it is no longer hard-locked so operators can disable it manually
    // via /admin overrides instead.
    expect(policy.locked).not.toContain('maelith');
    expect(isProviderEnabledByPolicy('torrentio', policy)).toBe(false);
    expect(isProviderEnabledByPolicy('maelith', policy)).toBe(true);
    const maelithOverride = parseProviderPolicyPayload(
      JSON.stringify({ ...policy, overrides: { maelith: false } }),
    );
    expect(isProviderEnabledByPolicy('maelith', maelithOverride)).toBe(false);
    expect(isProviderEnabledByPolicy('animeworld', policy)).toBe(true);
    // A locked provider stays disabled even with a wildcard override.
    const wildcard = parseProviderPolicyPayload(
      JSON.stringify({ ...policy, overrides: { '*': true } }),
    );
    expect(isProviderEnabledByPolicy('mxplayer', wildcard)).toBe(false);
  });

  it('applies the Beamup runtime settings while keeping policy deny-based', () => {
    const appEnv = loadAppEnv({ INSTANCE_PROFILE: 'beamup' });
    expect(Number(appEnv.BACKEND_TIMEOUT_MS)).toBe(12000);
    expect(Number(appEnv.GLOBAL_DEADLINE_MS)).toBe(13000);
    expect(Number(appEnv.SEARCH_CONCURRENCY)).toBe(40);
    expect(Number(appEnv.SCRAPER_CONCURRENCY)).toBe(40);
    expect(Number(appEnv.SA7_CONCURRENCY)).toBe(40);

    const sa7Env = deriveFleetEnv(appEnv, 'sa7', 7001);
    const nuvioEnv = deriveFleetEnv(appEnv, 'nuvio', 7002);
    const vegaEnv = deriveFleetEnv(appEnv, 'vega', 7003);
    expect(Number(sa7Env.PROVIDER_CONCURRENCY)).toBe(40);
    expect(nuvioEnv.SCRAPER_CONCURRENCY).toBe('40');
    expect(vegaEnv.SEARCH_CONCURRENCY).toBe('40');
  });

  it('applies the Railway profile timeouts', () => {
    const appEnv = loadAppEnv({ INSTANCE_PROFILE: 'railway' });
    expect(Number(appEnv.BACKEND_TIMEOUT_MS)).toBe(45000);
    expect(Number(appEnv.GLOBAL_DEADLINE_MS)).toBe(50000);
    expect(Number(appEnv.SEARCH_CONCURRENCY)).toBe(40);
    expect(Number(appEnv.SEARCH_TIMEOUT_MS)).toBe(30000);
    expect(Number(appEnv.HTTP_TIMEOUT_MS)).toBe(25000);
  });
});
