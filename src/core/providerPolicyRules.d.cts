export interface ProviderSelection {
  enabled: readonly string[];
  disabled: readonly string[];
}

export type ProviderOverrides = Readonly<Record<string, boolean>>;

export interface UpstreamProviderGateOptions {
  adoptUpstreamDisabled?: readonly string[];
  overrides?: ProviderOverrides | null;
}

export interface ProviderVersion {
  id: string;
  version: string;
}

export interface ProviderChange {
  isNew: boolean;
  updated: boolean;
  previousVersion: string | null;
}

export type ProviderChangeMap = Record<string, ProviderChange>;

export interface ProviderManifestState {
  id: string;
  upstreamEnabled: boolean;
}

export interface ProviderReconciliationResult {
  added: Array<{ id: string; upstreamEnabled: boolean }>;
  removed: string[];
  stateChanged: Array<{
    id: string;
    from: 'enabled' | 'disabled';
    to: 'enabled' | 'disabled';
  }>;
}

export interface ProviderPolicyPayload {
  version: number;
  locked: string[];
  disabled: string[];
  overrides: Record<string, boolean>;
  adoptUpstreamDisabled: string[];
}

export function normalizeId(value: string): string;
export function normalizeList(values: readonly string[]): Set<string>;
export function isProviderEnabled(id: string, selection: ProviderSelection): boolean;
export function normalizeProviderOverrides(
  overrides: ProviderOverrides | null | undefined,
): Map<string, boolean>;
export function isProviderEnabledWithOverrides(
  id: string,
  selection: ProviderSelection,
  overrides: ProviderOverrides | null | undefined,
  hardDisabled?: readonly string[],
): boolean;
export function isUpstreamDisabledProviderEnabled(
  id: string,
  upstreamEnabled: boolean,
  options?: UpstreamProviderGateOptions,
): boolean;
export function isProviderLocked(
  id: string,
  hardDisabled: readonly string[],
): boolean;
export function providerOverrideFor(
  id: string,
  overrides: ProviderOverrides | null | undefined,
): boolean | undefined;
export function selectEnabledProviders<T>(
  entries: readonly T[],
  selection: ProviderSelection,
  getId: (entry: T) => string,
): T[];
export function findDepartedProviderIds(
  previousIds: Iterable<string>,
  currentIds: Iterable<string>,
  selection: ProviderSelection,
): string[];
export function reconcileProviderStates(
  previous: readonly ProviderManifestState[] | null | undefined,
  current: readonly ProviderManifestState[],
): ProviderReconciliationResult;
export function computeProviderChanges(
  baseline: readonly ProviderVersion[] | null | undefined,
  current: readonly ProviderVersion[],
): ProviderChangeMap;
export function parseProviderPolicyPayload(
  raw: string | undefined,
): ProviderPolicyPayload;
export function dedupeIds(values: readonly string[]): string[];
export function normalizeOverrides(
  overrides: Record<string, boolean> | null | undefined,
): Record<string, boolean>;
export function isAdoptedUpstreamDisabled(
  id: string,
  payload: { adoptUpstreamDisabled: readonly string[] },
): boolean;
export function isLockedProvider(
  id: string,
  locked: readonly string[],
): boolean;
export function isProviderEnabledByPolicy(
  id: string,
  payload: ProviderPolicyPayload,
): boolean;
