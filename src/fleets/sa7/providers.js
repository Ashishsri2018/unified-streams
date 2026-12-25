require('./lib/cheerio-hook');

const fs = require('fs');
const path = require('path');
const config = require('./config');
const rules = require('../../core/providerPolicyRules.cjs');

let registry = null;
let activeSource = null;
let manifestProviderIds = null;
let baselineVersions = null;
let providerChanges = {};
let previousProviderStates = null;
let reconciliation = { added: [], removed: [], stateChanged: [] };
const loadErrors = new Map();

function readSnapshotSha(root) {
  try {
    const sha = fs.readFileSync(path.join(root, 'UPSTREAM_COMMIT'), 'utf8').trim();
    return sha || null;
  } catch {
    return null;
  }
}

function sourceDefinitions() {
  const manifestPath = config.providerManifest;
  const primaryRoot = path.dirname(manifestPath);
  const previousRoot = `${primaryRoot}.previous`;
  const manifestName = path.basename(manifestPath);
  const primaryDir = config.providerDir;
  const relativeDir = path.relative(primaryRoot, primaryDir);
  const previousDir =
    relativeDir && !relativeDir.startsWith('..') && !path.isAbsolute(relativeDir)
      ? path.join(previousRoot, relativeDir)
      : path.join(previousRoot, path.basename(primaryDir || 'providers'));

  return [
    {
      kind: 'primary',
      root: primaryRoot,
      manifestPath,
      providerDir: primaryDir,
    },
    {
      kind: 'previous',
      root: previousRoot,
      manifestPath: path.join(previousRoot, manifestName),
      providerDir: previousDir,
    },
  ];
}

function hardDisabledSet() {
  return new Set(
    (config.hardDisabledProviders || []).map((id) =>
      String(id).trim().toLowerCase()
    )
  );
}

function baselineSelection() {
  return {
    enabled: [],
    disabled: config.disabledProviders || [],
  };
}

function upstreamAllowed(id, upstreamEnabled) {
  return rules.isUpstreamDisabledProviderEnabled(id, upstreamEnabled, {
    adoptUpstreamDisabled: config.adoptUpstreamDisabled,
    overrides: config.runtimeOverrides,
  });
}

function effectiveEnabled(id) {
  return rules.isProviderEnabledWithOverrides(
    id,
    baselineSelection(),
    config.runtimeOverrides,
    config.hardDisabledProviders
  );
}

function manifestEntries(manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return manifest && Array.isArray(manifest.providers) ? manifest.providers : [];
}

function currentManifestPath() {
  return activeSource ? activeSource.manifestPath : config.providerManifest;
}

function loadProvider(entry, providerDir) {
  const file = path.join(providerDir, path.basename(entry.filename));
  const mod = require(file);
  const getStreams =
    typeof mod.getStreams === 'function'
      ? mod.getStreams
      : mod.default && typeof mod.default.getStreams === 'function'
        ? mod.default.getStreams
        : null;

  if (!getStreams) throw new Error('missing getStreams export');

  return {
    id: entry.id,
    name: entry.name || entry.id,
    types: Array.isArray(entry.supportedTypes) ? entry.supportedTypes : ['movie', 'tv'],
    getStreams,
    order: 0,
  };
}

function clearProviderModuleCache(dir) {
  const prefix = `${path.resolve(dir)}${path.sep}`;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(prefix)) {
      delete require.cache[key];
    }
  }
}

function clearAllProviderModuleCaches() {
  for (const source of sourceDefinitions()) {
    clearProviderModuleCache(source.providerDir);
  }
}

function buildCandidate(source) {
  let providers;
  try {
    providers = manifestEntries(source.manifestPath);
  } catch (error) {
    return { ok: false, error };
  }
  if (providers.length === 0) {
    return {
      ok: false,
      error: new Error(`provider manifest is empty or invalid: ${source.manifestPath}`),
    };
  }

  const selection = baselineSelection();
  const manifestIds = providers
    .map((provider) => (provider && typeof provider.id === 'string' ? provider.id : ''))
    .filter(Boolean);
  const versions = providers
    .map((provider) => ({
      id: provider && typeof provider.id === 'string' ? provider.id : '',
      version: provider && provider.version ? String(provider.version) : '',
    }))
    .filter((provider) => provider.id);

  const hasBaseline = Boolean(baselineVersions && baselineVersions.length > 0);
  const nextChanges = hasBaseline
    ? rules.computeProviderChanges(baselineVersions, versions)
    : {};
  const nextBaselineVersions = hasBaseline ? baselineVersions : versions;

  const states = providers.map((provider) => ({
    id: String(provider && provider.id ? provider.id : '').trim().toLowerCase(),
    upstreamEnabled: provider && provider.enabled !== false,
  }));
  let nextReconciliation = reconciliation;
  let diffLog = null;
  if (previousProviderStates) {
    nextReconciliation = rules.reconcileProviderStates(previousProviderStates, states);
    const { added, removed, stateChanged } = nextReconciliation;
    if (added.length || removed.length || stateChanged.length) {
      diffLog = `[providers] snapshot diff: added=${added.length} removed=${removed.length} state_changed=${stateChanged.length}`;
    }
  }

  let departedLog = null;
  if (manifestProviderIds) {
    const departed = rules.findDepartedProviderIds(
      manifestProviderIds,
      manifestIds,
      selection
    );
    if (departed.length > 0) {
      departedLog = `[providers] configured provider(s) missing from manifest: ${departed.join(', ')}`;
    }
  }

  const enabledEntries = providers.filter((provider) => {
    if (!upstreamAllowed(provider.id, provider.enabled !== false)) return false;
    return effectiveEnabled(provider.id);
  });

  const skippedLogs = [];
  const nextLoadErrors = new Map();
  const next = [];
  for (const entry of enabledEntries) {
    try {
      const provider = loadProvider(entry, source.providerDir);
      provider.order = next.length;
      next.push(provider);
    } catch (error) {
      const key = String(entry.id).trim().toLowerCase();
      nextLoadErrors.set(key, error.message);
      skippedLogs.push(`[providers] skipped ${entry.id}: ${error.message}`);
    }
  }

  if (enabledEntries.length > 0 && next.length === 0) {
    return {
      ok: false,
      error: new Error('no enabled providers could be loaded from snapshot'),
    };
  }

  const disabledList = selection.disabled.join(', ') || 'none';
  return {
    ok: true,
    source: { ...source, sha: readSnapshotSha(source.root) },
    registry: next,
    manifestIds,
    baselineVersions: nextBaselineVersions,
    providerChanges: nextChanges,
    reconciliation: nextReconciliation,
    providerStates: states,
    loadErrors: nextLoadErrors,
    logs: {
      departed: departedLog,
      diff: diffLog,
      skipped: skippedLogs,
      loaded: `[providers] loaded ${next.length}/${enabledEntries.length} (disabled: ${disabledList})`,
    },
  };
}

function commitCandidate(candidate) {
  registry = candidate.registry;
  activeSource = candidate.source;
  manifestProviderIds = candidate.manifestIds;
  baselineVersions = candidate.baselineVersions;
  providerChanges = candidate.providerChanges;
  reconciliation = candidate.reconciliation;
  previousProviderStates = candidate.providerStates;
  loadErrors.clear();
  for (const [key, value] of candidate.loadErrors) loadErrors.set(key, value);

  if (candidate.logs.departed) console.warn(candidate.logs.departed);
  if (candidate.logs.diff) console.log(candidate.logs.diff);
  for (const message of candidate.logs.skipped) console.warn(message);
  console.log(candidate.logs.loaded);
}

function loadFromCandidates() {
  clearAllProviderModuleCaches();
  let primaryError = null;
  let lastError = null;
  for (const source of sourceDefinitions()) {
    if (source.kind === 'previous' && !fs.existsSync(source.manifestPath)) {
      continue;
    }
    const candidate = buildCandidate(source);
    if (candidate.ok) {
      if (source.kind === 'previous' && primaryError) {
        console.warn(
          `[providers] primary snapshot unusable (${primaryError.message}); using previous snapshot`
        );
      }
      commitCandidate(candidate);
      return candidate.registry;
    }
    if (source.kind === 'primary') primaryError = candidate.error;
    lastError = candidate.error;
  }
  throw primaryError || lastError || new Error('no usable provider snapshot');
}

function getRegistry() {
  if (!registry) {
    loadFromCandidates();
  }
  return registry;
}

function reloadProviders() {
  return loadFromCandidates();
}

function providersFor(mediaType) {
  const wanted = mediaType === 'tv' ? ['tv', 'anime'] : ['movie'];
  return getRegistry().filter((p) => p.types.some((t) => wanted.includes(t)));
}

function getCatalog() {
  const registryList = getRegistry();
  const loaded = new Set(registryList.map((provider) => String(provider.id).toLowerCase()));
  const entries = manifestEntries(currentManifestPath());
  const known = new Set(
    entries
      .map((entry) => String((entry && entry.id) || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const providers = entries.map((entry) => {
    const id = typeof entry.id === 'string' ? entry.id : '';
    const key = id.trim().toLowerCase();
    const available = entry.enabled !== false;
    const change = providerChanges[key];
    return {
      id,
      name: entry.name || id,
      types: Array.isArray(entry.supportedTypes) ? entry.supportedTypes : ['movie', 'tv'],
      enabled: upstreamAllowed(id, available) && effectiveEnabled(id),
      upstreamEnabled: available,
      adopted: rules.isAdoptedUpstreamDisabled(id, {
        adoptUpstreamDisabled: config.adoptUpstreamDisabled || [],
      }),
      loaded: loaded.has(key),
      locked: rules.isLockedProvider(id, config.hardDisabledProviders || []),
      missing: false,
      lastError: loadErrors.get(key) || null,
      version: entry.version ? String(entry.version) : '',
      isNew: Boolean(change && change.isNew),
      updated: Boolean(change && change.updated),
      previousVersion: change && change.previousVersion != null ? change.previousVersion : null,
    };
  });
  // Override-only providers (configured but absent from the manifest) get
  // missing synthetics like Nuvio/Vega so admin can show/clear them.
  for (const rawId of Object.keys(config.runtimeOverrides || {})) {
    if (rawId === '*') continue;
    const key = String(rawId).trim().toLowerCase();
    if (!key || known.has(key)) continue;
    providers.push({
      id: rawId,
      name: rawId,
      types: ['movie', 'tv'],
      enabled: false,
      upstreamEnabled: false,
      adopted: false,
      loaded: false,
      locked: rules.isLockedProvider(rawId, config.hardDisabledProviders || []),
      missing: true,
      lastError: 'provider not present in manifest',
      version: '',
      isNew: false,
      updated: false,
      previousVersion: null,
    });
  }
  return {
    fleet: 'sa7',
    version: Number(config.selectionVersion || 0),
    providers,
    reconciliation,
  };
}

function normalizeRuntimeOverrides(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const booleanOnly = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'boolean') booleanOnly[key] = value;
  }
  return rules.normalizeOverrides(booleanOnly);
}

function applyRuntimeSelection(overrides, version) {
  config.runtimeOverrides = normalizeRuntimeOverrides(overrides);
  if (typeof version === 'number' && Number.isFinite(version)) {
    config.selectionVersion = version;
  }
  clearAllProviderModuleCaches();
  if (!activeSource) {
    loadFromCandidates();
  } else {
    const candidate = buildCandidate(activeSource);
    if (!candidate.ok) {
      registry = loadFromCandidates();
    } else {
      commitCandidate(candidate);
    }
  }
  return getCatalog();
}

function getSnapshotInfo() {
  if (!activeSource) {
    return { sha: null, stale: false, source: null, root: null };
  }
  return {
    sha: activeSource.sha || readSnapshotSha(activeSource.root),
    stale: activeSource.kind === 'previous',
    source: activeSource.kind,
    root: activeSource.root,
  };
}

module.exports = {
  getRegistry,
  providersFor,
  reloadProviders,
  getCatalog,
  applyRuntimeSelection,
  getSnapshotInfo,
};
