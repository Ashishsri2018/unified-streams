import type {
  ProviderOverrides,
  ProviderSelection,
  UpstreamProviderGateOptions,
} from './providerPolicyRules.cjs';
import {
  findDepartedProviderIds as rulesFindDepartedProviderIds,
  isProviderEnabled as rulesIsProviderEnabled,
  isProviderEnabledWithOverrides as rulesIsProviderEnabledWithOverrides,
  isProviderLocked as rulesIsProviderLocked,
  isUpstreamDisabledProviderEnabled as rulesIsUpstreamDisabledProviderEnabled,
  normalizeProviderOverrides as rulesNormalizeProviderOverrides,
  providerOverrideFor as rulesProviderOverrideFor,
  selectEnabledProviders as rulesSelectEnabledProviders,
} from './providerPolicyRules.cjs';

export type {
  ProviderOverrides,
  ProviderSelection,
  UpstreamProviderGateOptions,
};

export function isProviderEnabled(
  id: string,
  selection: ProviderSelection,
): boolean {
  return rulesIsProviderEnabled(id, selection);
}

export function normalizeProviderOverrides(
  overrides: ProviderOverrides | null | undefined,
): Map<string, boolean> {
  return rulesNormalizeProviderOverrides(overrides);
}

/**
 * Applies runtime admin overrides on top of the deploy-time selection.
 * Precedence: hard-disabled > runtime override > baseline selection.
 */
export function isProviderEnabledWithOverrides(
  id: string,
  selection: ProviderSelection,
  overrides: ProviderOverrides | null | undefined,
  hardDisabled: readonly string[] = [],
): boolean {
  return rulesIsProviderEnabledWithOverrides(
    id,
    selection,
    overrides,
    hardDisabled,
  );
}

/**
 * Upstream-disabled providers stay inactive by default. Deploy-time adoption
 * or an explicit per-ID runtime override can opt them in; wildcard overrides
 * only affect the baseline selection and never mass-enable upstream-disabled
 * providers. Callers still apply locked/selection checks separately.
 */
export function isUpstreamDisabledProviderEnabled(
  id: string,
  upstreamEnabled: boolean,
  options: UpstreamProviderGateOptions = {},
): boolean {
  return rulesIsUpstreamDisabledProviderEnabled(id, upstreamEnabled, options);
}

export function isProviderLocked(
  id: string,
  hardDisabled: readonly string[],
): boolean {
  return rulesIsProviderLocked(id, hardDisabled);
}

export function providerOverrideFor(
  id: string,
  overrides: ProviderOverrides | null | undefined,
): boolean | undefined {
  return rulesProviderOverrideFor(id, overrides);
}

export function selectEnabledProviders<T>(
  entries: readonly T[],
  selection: ProviderSelection,
  getId: (entry: T) => string,
): T[] {
  return rulesSelectEnabledProviders(entries, selection, getId);
}

/**
 * Returns configured provider IDs that were present in the previous manifest but
 * have disappeared from the current one. Upstream renames must be reconciled in
 * config/providers.json; without this the stale ID silently stops applying.
 */
export function findDepartedProviderIds(
  previousIds: Iterable<string>,
  currentIds: Iterable<string>,
  selection: ProviderSelection,
): string[] {
  return rulesFindDepartedProviderIds(previousIds, currentIds, selection);
}
