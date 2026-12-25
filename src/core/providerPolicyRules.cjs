'use strict';

// Shared, dependency-free rules consumed by TypeScript fleet code and the
// CommonJS SA7 worker. Keep payload validation and selection semantics in one
// place so all three fleets agree.

const PROVIDER_ID = /^[A-Za-z0-9_.*-]+$/;
const PROVIDER_ID_MAX = 128;

function normalizeId(value) {
  return String(value).trim().toLowerCase();
}

function normalizeList(values) {
  return new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => String(value).trim().toLowerCase())
      .filter(Boolean),
  );
}

function isProviderEnabled(id, selection) {
  const key = normalizeId(id);
  const source = selection || {};
  const disabled = normalizeList(source.disabled);
  if (disabled.has('*') || disabled.has(key)) return false;
  const enabled = Array.isArray(source.enabled) ? source.enabled : [];
  if (enabled.length === 0) return true;
  return normalizeList(enabled).has(key);
}

function normalizeProviderOverrides(overrides) {
  const normalized = new Map();
  if (!overrides) return normalized;
  for (const [rawId, enabled] of Object.entries(overrides)) {
    const id = normalizeId(rawId);
    if (id) normalized.set(id, Boolean(enabled));
  }
  return normalized;
}

function isProviderEnabledWithOverrides(id, selection, overrides, hardDisabled) {
  const key = normalizeId(id);
  const hard = normalizeList(hardDisabled === undefined ? [] : hardDisabled);
  if (hard.has(key)) return false;
  const normalized = normalizeProviderOverrides(overrides);
  if (normalized.has(key)) return normalized.get(key) === true;
  if (normalized.has('*')) return normalized.get('*') === true;
  return isProviderEnabled(id, selection);
}

function overrideValue(id, overrides) {
  const key = normalizeId(id);
  if (!overrides) return undefined;
  for (const [rawId, enabled] of Object.entries(overrides)) {
    if (normalizeId(rawId) === key) return Boolean(enabled);
  }
  return undefined;
}

function isUpstreamDisabledProviderEnabled(id, upstreamEnabled, options) {
  if (upstreamEnabled) return true;
  const source = options || {};
  const key = normalizeId(id);
  if (
    (source.adoptUpstreamDisabled || []).some(
      (value) => normalizeId(value) === key,
    )
  ) {
    return true;
  }
  return providerOverrideFor(id, source.overrides) === true;
}

function isProviderLocked(id, hardDisabled) {
  return normalizeList(hardDisabled).has(normalizeId(id));
}

function providerOverrideFor(id, overrides) {
  return overrideValue(id, overrides);
}

function selectEnabledProviders(entries, selection, getId) {
  return entries.filter((entry) => isProviderEnabled(getId(entry), selection));
}

function findDepartedProviderIds(previousIds, currentIds, selection) {
  const current = new Set(
    Array.from(currentIds || [], (id) => String(id).trim().toLowerCase()).filter(Boolean),
  );
  const source = selection || {};
  const configured = normalizeList([
    ...(source.enabled || []),
    ...(source.disabled || []),
  ]);
  configured.delete('*');

  const departed = new Set();
  for (const raw of previousIds || []) {
    const id = String(raw).trim().toLowerCase();
    if (id && configured.has(id) && !current.has(id)) departed.add(id);
  }
  return Array.from(departed).sort();
}

function reconcileProviderStates(previous, current) {
  const result = { added: [], removed: [], stateChanged: [] };
  if (!previous) return result;

  const before = new Map();
  for (const entry of previous) {
    const id = String((entry && entry.id) || '').trim().toLowerCase();
    if (id) before.set(id, Boolean(entry && entry.upstreamEnabled));
  }
  const after = new Map();
  for (const entry of current || []) {
    const id = String((entry && entry.id) || '').trim().toLowerCase();
    if (id) after.set(id, Boolean(entry && entry.upstreamEnabled));
  }

  for (const [id, upstreamEnabled] of after) {
    if (!before.has(id)) {
      result.added.push({ id, upstreamEnabled });
      continue;
    }
    if (before.get(id) !== upstreamEnabled) {
      result.stateChanged.push({
        id,
        from: before.get(id) ? 'enabled' : 'disabled',
        to: upstreamEnabled ? 'enabled' : 'disabled',
      });
    }
  }
  for (const id of before.keys()) {
    if (!after.has(id)) result.removed.push(id);
  }
  return result;
}

function normalizeVersion(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function computeProviderChanges(baseline, current) {
  const changes = {};
  if (!baseline || baseline.length === 0) return changes;

  const previous = new Map();
  for (const entry of baseline) {
    const id = String((entry && entry.id) || '').trim().toLowerCase();
    if (!id) continue;
    previous.set(id, normalizeVersion(entry && entry.version));
  }

  for (const entry of current || []) {
    const id = String((entry && entry.id) || '').trim().toLowerCase();
    if (!id) continue;
    const version = normalizeVersion(entry && entry.version);
    const previousVersion = previous.get(id);
    if (previousVersion === undefined) {
      changes[id] = { isNew: true, updated: false, previousVersion: null };
      continue;
    }
    if (previousVersion !== version) {
      changes[id] = { isNew: false, updated: true, previousVersion };
    }
  }

  return changes;
}

function emptyPolicyPayload() {
  return {
    version: 0,
    locked: [],
    disabled: [],
    overrides: {},
    adoptUpstreamDisabled: [],
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseProviderIdList(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('expected array');
  return value.map((item) => {
    if (typeof item !== 'string') throw new Error('expected string');
    const trimmed = item.trim();
    if (
      trimmed.length < 1 ||
      trimmed.length > PROVIDER_ID_MAX ||
      !PROVIDER_ID.test(trimmed)
    ) {
      throw new Error('invalid provider id');
    }
    return trimmed;
  });
}

function parsePolicyOverrides(value) {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error('expected object');
  for (const enabled of Object.values(value)) {
    if (typeof enabled !== 'boolean') throw new Error('expected boolean');
  }
  return value;
}

function parseProviderPolicyPayload(raw) {
  if (!raw) return emptyPolicyPayload();
  try {
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyPolicyPayload();

    let version = 0;
    if (parsed.version !== undefined) {
      if (
        typeof parsed.version !== 'number' ||
        !Number.isFinite(parsed.version) ||
        !Number.isInteger(parsed.version) ||
        parsed.version < 0
      ) {
        return emptyPolicyPayload();
      }
      version = parsed.version;
    }

    const locked = parseProviderIdList(parsed.locked);
    const disabled = parseProviderIdList(parsed.disabled);
    const adoptUpstreamDisabled = parseProviderIdList(
      parsed.adoptUpstreamDisabled,
    );
    const rawOverrides = parsePolicyOverrides(parsed.overrides);

    return {
      version,
      locked: dedupeIds(locked),
      disabled: dedupeIds(disabled),
      overrides: normalizeOverrides(rawOverrides),
      adoptUpstreamDisabled: dedupeIds(adoptUpstreamDisabled),
    };
  } catch {
    return emptyPolicyPayload();
  }
}

function dedupeIds(values) {
  const seen = new Set();
  const result = [];
  for (const raw of Array.isArray(values) ? values : []) {
    const value = String(raw).trim();
    if (!value) continue;
    const key = value === '*' ? '*' : normalizeId(value);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function setOverride(target, key, enabled) {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value: enabled,
      configurable: true,
      enumerable: true,
      writable: true,
    });
    return;
  }
  target[key] = enabled;
}

function normalizeOverrides(overrides) {
  const result = {};
  if (!isRecord(overrides)) return result;
  for (const [rawId, enabled] of Object.entries(overrides)) {
    const id = normalizeId(rawId);
    if (id) setOverride(result, id, Boolean(enabled));
  }
  return result;
}

function isAdoptedUpstreamDisabled(id, payload) {
  const key = normalizeId(id);
  return ((payload && payload.adoptUpstreamDisabled) || []).some(
    (value) => normalizeId(value) === key,
  );
}

function isLockedProvider(id, locked) {
  const key = normalizeId(id);
  return (Array.isArray(locked) ? locked : []).some(
    (value) => normalizeId(value) === key,
  );
}

const disabledCache = new WeakMap();

function disabledSet(payload) {
  let set = disabledCache.get(payload);
  if (!set) {
    set = new Set(
      ((payload && payload.disabled) || []).map((value) => normalizeId(value)),
    );
    disabledCache.set(payload, set);
  }
  return set;
}

function isProviderEnabledByPolicy(id, payload) {
  const key = normalizeId(id);
  const value = payload || {};
  if (isLockedProvider(key, value.locked)) return false;
  const overrides = value.overrides || {};
  if (Object.prototype.hasOwnProperty.call(overrides, key)) {
    return overrides[key] === true;
  }
  if (Object.prototype.hasOwnProperty.call(overrides, '*')) {
    return overrides['*'] === true;
  }
  const disabled = disabledSet(value);
  return !disabled.has('*') && !disabled.has(key);
}

exports.normalizeId = normalizeId;
exports.normalizeList = normalizeList;
exports.isProviderEnabled = isProviderEnabled;
exports.normalizeProviderOverrides = normalizeProviderOverrides;
exports.isProviderEnabledWithOverrides = isProviderEnabledWithOverrides;
exports.isUpstreamDisabledProviderEnabled = isUpstreamDisabledProviderEnabled;
exports.isProviderLocked = isProviderLocked;
exports.providerOverrideFor = providerOverrideFor;
exports.selectEnabledProviders = selectEnabledProviders;
exports.findDepartedProviderIds = findDepartedProviderIds;
exports.reconcileProviderStates = reconcileProviderStates;
exports.computeProviderChanges = computeProviderChanges;
exports.parseProviderPolicyPayload = parseProviderPolicyPayload;
exports.dedupeIds = dedupeIds;
exports.normalizeOverrides = normalizeOverrides;
exports.isAdoptedUpstreamDisabled = isAdoptedUpstreamDisabled;
exports.isLockedProvider = isLockedProvider;
exports.isProviderEnabledByPolicy = isProviderEnabledByPolicy;
