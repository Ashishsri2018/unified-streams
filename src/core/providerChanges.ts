import type {
  ProviderChange,
  ProviderChangeMap,
  ProviderManifestState,
  ProviderReconciliationResult,
  ProviderVersion,
} from './providerPolicyRules.cjs';
import {
  computeProviderChanges as rulesComputeProviderChanges,
  reconcileProviderStates as rulesReconcileProviderStates,
} from './providerPolicyRules.cjs';

export type {
  ProviderChange,
  ProviderChangeMap,
  ProviderManifestState,
  ProviderReconciliationResult,
  ProviderVersion,
};

export function reconcileProviderStates(
  previous: readonly ProviderManifestState[] | null | undefined,
  current: readonly ProviderManifestState[],
): ProviderReconciliationResult {
  return rulesReconcileProviderStates(previous, current);
}

export function computeProviderChanges(
  baseline: readonly ProviderVersion[] | null | undefined,
  current: readonly ProviderVersion[],
): ProviderChangeMap {
  return rulesComputeProviderChanges(baseline, current);
}
