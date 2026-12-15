import { promises as fs } from 'node:fs';
import path from 'node:path';

// Local overlay patches applied to vendored provider copies at snapshot
// install time (SA7 staging dir / Vega snapshot dir). The patched trees live
// under DATA_DIR and are rebuilt on every upstream update, so the patches must
// re-apply cleanly against each new snapshot — and must NEVER break the
// install when upstream drift makes a pattern disappear. Every rule is
// fail-soft: a missing file or missing pattern logs a warning and the
// original (buggy) upstream code is kept for that rule.

// Bump whenever the SA7 patch rules change materially. The gateway scheduler
// compares this against the epoch recorded in <fleet>-updater-state.json and
// force-reinstalls the SA7 snapshot once when they differ, so installs made
// before a patch existed still get patched even if the upstream SHA is
// unchanged. Vega patches apply at snapshot load, so Vega needs no epoch.
export const FORK_PATCH_EPOCH = 3;

export interface ForkPatchLogger {
  warn(message: string): void;
}

export interface ForkPatchStep {
  find: string;
  replace: string;
}

export interface ForkReplaceRule {
  kind: 'replace';
  id: string;
  // Path relative to the snapshot root (SA7: providers/<id>.js, Vega: <id>/<module>.js)
  relativePath: string;
  // Atomic: every step's `find` must be present before any step is applied.
  steps: ForkPatchStep[];
}

export interface ForkDeleteRule {
  kind: 'delete';
  id: string;
  relativePath: string;
}

export type ForkPatchRule = ForkReplaceRule | ForkDeleteRule;

export interface ForkPatchSummary {
  applied: number;
  alreadyApplied: number;
  skipped: number;
}

type ReplaceOutcome =
  | { status: 'applied'; text: string }
  | { status: 'alreadyApplied' | 'skipped'; missing: number };

function applyReplaceSteps(
  text: string,
  steps: readonly ForkPatchStep[],
): ReplaceOutcome {
  const missingFinds = steps.filter((step) => !text.includes(step.find)).length;
  if (missingFinds > 0) {
    if (steps.every((step) => text.includes(step.replace))) {
      return { status: 'alreadyApplied', missing: missingFinds };
    }
    return { status: 'skipped', missing: missingFinds };
  }

  let next = text;
  for (const step of steps) {
    const idx = next.indexOf(step.find);
    if (idx === -1) {
      return { status: 'skipped', missing: 1 };
    }
    next = next.slice(0, idx) + step.replace + next.slice(idx + step.find.length);
  }
  return { status: 'applied', text: next };
}

async function applyReplaceRule(
  rootDir: string,
  rule: ForkReplaceRule,
  logger: ForkPatchLogger,
): Promise<'applied' | 'alreadyApplied' | 'skipped'> {
  const filePath = path.join(rootDir, rule.relativePath);
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf-8');
  } catch {
    logger.warn(`[fork-patches] ${rule.id}: file not found (${rule.relativePath}), skipped`);
    return 'skipped';
  }

  const result = applyReplaceSteps(text, rule.steps);
  if (result.status === 'applied') {
    await fs.writeFile(filePath, result.text, 'utf-8');
    return 'applied';
  }
  if (result.status === 'alreadyApplied') return 'alreadyApplied';
  logger.warn(
    `[fork-patches] ${rule.id}: upstream pattern changed (${result.missing}/${rule.steps.length} steps missing), skipped`,
  );
  return 'skipped';
}

async function applyDeleteRule(
  rootDir: string,
  rule: ForkDeleteRule,
  logger: ForkPatchLogger,
): Promise<'applied' | 'alreadyApplied' | 'skipped'> {
  const filePath = path.join(rootDir, rule.relativePath);
  try {
    await fs.unlink(filePath);
    return 'applied';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'alreadyApplied';
    logger.warn(`[fork-patches] ${rule.id}: delete failed (${rule.relativePath}), skipped`);
    return 'skipped';
  }
}

export async function applyForkPatchRules(
  rootDir: string,
  rules: readonly ForkPatchRule[],
  logger: ForkPatchLogger,
): Promise<ForkPatchSummary> {
  const summary: ForkPatchSummary = { applied: 0, alreadyApplied: 0, skipped: 0 };
  try {
    for (const rule of rules) {
      try {
        const outcome =
          rule.kind === 'delete'
            ? await applyDeleteRule(rootDir, rule, logger)
            : await applyReplaceRule(rootDir, rule, logger);
        summary[outcome] += 1;
      } catch (error) {
        summary.skipped += 1;
        logger.warn(
          `[fork-patches] ${rule.id}: unexpected error (${error instanceof Error ? error.message : String(error)}), skipped`,
        );
      }
    }
  } catch (error) {
    logger.warn(
      `[fork-patches] aborted (${error instanceof Error ? error.message : String(error)}); continuing with unpatched providers`,
    );
  }
  return summary;
}

const GDFLIX_PROVIDERS = ['drive', 'katmovies', 'mod', 'topmovies', 'uhd', 'zeefliz'] as const;

// gdflixExtractor declares `streamLinks2` inside its try block but the outer
// catch returns the undeclared `streamLinks`, throwing ReferenceError and
// discarding the provider's results. Hoist the declaration (steps A+B) so the
// catch can return the partially collected links (step C).
const GDFLIX_STEPS: ForkPatchStep[] = [
  {
    find: 'try{let wafCookies;try{yield axios.get(link',
    replace: 'let streamLinks2=[];try{let wafCookies;try{yield axios.get(link',
  },
  {
    find: 'const streamLinks2=[],res=yield axios',
    replace: 'streamLinks2=[];const res=yield axios',
  },
  {
    find: 'catch(error){return streamLinks}',
    replace: 'catch(error){return streamLinks2}',
  },
];

export const VEGA_FORK_PATCH_RULES: ForkPatchRule[] = [
  ...GDFLIX_PROVIDERS.map((provider) => ({
    kind: 'replace' as const,
    id: `vega-${provider}-gdflix-catch`,
    relativePath: `${provider}/stream.js`,
    steps: GDFLIX_STEPS,
  })),
  {
    kind: 'replace',
    id: 'vega-luxmovies-cloud-link',
    relativePath: 'luxMovies/stream.js',
    steps: [
      {
        find: ')||[])[1];try{const filepressLink',
        replace: ')||[])[1]||link;try{const filepressLink',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-castle-episode-fallthrough',
    relativePath: 'castle/stream.js',
    steps: [
      {
        find: '||(1===episodes.length?episodes[0]:null)||episodes[0]',
        replace: '||(1===episodes.length?episodes[0]:null)',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-4khdhub-redirect-loop-bound',
    relativePath: '4khdhub/stream.js',
    steps: [
      {
        find: 'for(;vcloudLink.includes("Invalid Request");){',
        replace: 'for(let attempts=0;attempts<10&&vcloudLink.includes("Invalid Request");attempts++){',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-anidream-progress-buffer-trim',
    relativePath: 'aniDream/stream.js',
    steps: [
      {
        // Buffer grew unbounded and was fully reparsed per chunk (quadratic).
        find: 'const parsed3=parseLastProgressEvent(buffer);if(parsed3){',
        replace: 'const parsed3=parseLastProgressEvent(buffer);buffer=buffer.slice(-8192);if(parsed3){',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-movieboxweb-nuxt-error-posts',
    relativePath: 'movieBoxWeb/posts.js',
    steps: [
      {
        // Newer Nuxt payloads tag error entries as ["NuxtError", <index>];
        // the bundled devalue hydrator throws on unknown string tags, which
        // fails the whole page parse. Hydrate the error payload like a Ref
        // instead so surrounding data still parses.
        find: 'if("string"==typeof type)throw new Error(`Unsupported Nuxt data type: ${type}`);',
        replace:
          'if("NuxtError"===type){const result3=hydrate(value[1]);return hydrated[index]=result3,result3}if("string"==typeof type)throw new Error(`Unsupported Nuxt data type: ${type}`);',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-movieboxweb-nuxt-error-meta',
    relativePath: 'movieBoxWeb/meta.js',
    steps: [
      {
        find: 'if("string"==typeof type)throw new Error(`Unsupported Nuxt data type: ${type}`);',
        replace:
          'if("NuxtError"===type){const result3=hydrate(value[1]);return hydrated[index]=result3,result3}if("string"==typeof type)throw new Error(`Unsupported Nuxt data type: ${type}`);',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-movieboxweb-nuxt-error-stream',
    relativePath: 'movieBoxWeb/stream.js',
    steps: [
      {
        find: 'if("string"==typeof type)throw new Error(`Unsupported Nuxt data type: ${type}`);',
        replace:
          'if("NuxtError"===type){const result3=hydrate(value[1]);return hydrated[index]=result3,result3}if("string"==typeof type)throw new Error(`Unsupported Nuxt data type: ${type}`);',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-katmovies-search-q-param',
    relativePath: 'katmovies/posts.js',
    steps: [
      {
        // Site search moved from the WordPress-era `?s=` param to `?q=`;
        // `?s=` now returns the homepage listing, so no candidate ever
        // matched the requested title.
        find: '/?s=${query}&page=${page}',
        replace: '/?q=${query}&page=${page}',
      },
      {
        find: '/?s=${query}',
        replace: '/?q=${query}',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'vega-katmovies-absolute-post-links',
    relativePath: 'katmovies/posts.js',
    steps: [
      {
        // Post links were emitted root-relative (`/slug`); downstream
        // extraction does `new URL(link)` and threw Invalid URL, discarding
        // the provider's results. Absolutize against the provider base URL
        // in both the Svelte-data and cheerio fallback mappings.
        find: 'link=slug.startsWith("/")?slug:`/${slug}`',
        replace:
          'link=slug.startsWith("http")?slug:`${baseUrl}${slug.startsWith("/")?"":"/"}${slug}`',
      },
      {
        find: 'link:`${postUrl.pathname}${postUrl.search}${postUrl.hash}`',
        replace: 'link:postUrl.href',
      },
    ],
  },
  // animesalt/animeworld declare 5 settings but never read them (dead knobs).
  // Strip the settings module so the admin UI stops offering inert controls;
  // behavior is unchanged (the pipeline already does title/episode matching).
  { kind: 'delete', id: 'vega-animesalt-dead-settings', relativePath: 'animesalt/settings.js' },
  { kind: 'delete', id: 'vega-animeworld-dead-settings', relativePath: 'animeworld/settings.js' },
];

const NO_SETTINGS_PROVIDERS = new Set(['animesalt', 'animeworld']);

async function stripDeadSettingsFlags(rootDir: string, logger: ForkPatchLogger): Promise<void> {
  const manifestPath = path.join(rootDir, 'manifest.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as unknown;
  } catch {
    logger.warn('[fork-patches] vega manifest unreadable, hasSettings strip skipped');
    return;
  }
  if (!Array.isArray(parsed)) {
    logger.warn('[fork-patches] vega manifest is not a list, hasSettings strip skipped');
    return;
  }
  let changed = false;
  for (const entry of parsed) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as { value?: unknown }).value === 'string' &&
      NO_SETTINGS_PROVIDERS.has((entry as { value: string }).value) &&
      (entry as { hasSettings?: unknown }).hasSettings === true
    ) {
      (entry as { hasSettings: boolean }).hasSettings = false;
      changed = true;
    }
  }
  if (!changed) return;
  await fs.writeFile(manifestPath, `${JSON.stringify(parsed)}\n`, 'utf-8');
}

export async function applyVegaForkPatches(
  rootDir: string,
  logger: ForkPatchLogger,
): Promise<ForkPatchSummary> {
  const summary = await applyForkPatchRules(rootDir, VEGA_FORK_PATCH_RULES, logger);
  try {
    await stripDeadSettingsFlags(rootDir, logger);
  } catch (error) {
    logger.warn(
      `[fork-patches] vega hasSettings strip failed (${error instanceof Error ? error.message : String(error)}), skipped`,
    );
  }
  return summary;
}

export const SA7_FORK_PATCH_RULES: ForkPatchRule[] = [
  {
    kind: 'replace',
    id: 'sa7-moviesdrive-season-boundary',
    relativePath: 'providers/moviesdrive.js',
    steps: [
      {
        // `Season 1` substring also matches "Season 12"; require end-of-number.
        find: 'const stag = `Season ${seasonNum}`;',
        replace: 'const stag = `Season\\s*0*${seasonNum}(?!\\d)`;',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-moviesmod-season-format',
    relativePath: 'providers/moviesmod.js',
    steps: [
      {
        // `(S0${seasonNum}|...` renders S010 for season 10, which never
        // matches S10-labelled entries and falls back positionally.
        find: '(S0${seasonNum}|Season ${seasonNum})',
        replace: '(S${String(seasonNum).padStart(2, "0")}|Season ${seasonNum})',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-hdhub4u-domain-cache-ts',
    relativePath: 'providers/hdhub4u.js',
    steps: [
      {
        // Timestamp was only set when the domain changed, so an unchanged
        // domain refetched domains.json on every call.
        find: '            domainCacheTimestamp = now;\n          }\n        }',
        replace:
          '            domainCacheTimestamp = now;\n          } else {\n            domainCacheTimestamp = now;\n          }\n        }',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-multimovies-title-year-gate',
    relativePath: 'providers/multimovies.js',
    steps: [
      {
        // First type-matching search result was accepted with no title/year
        // check. Require a title match (when the candidate carries one) and
        // reject year mismatches; with no candidate title, fall back to the
        // previous first-result behavior.
        find: '        if (data.type === targetType) {\n          if (!selected)\n            selected = data;',
        replace:
          '        if (data.type === targetType) {\n' +
          '          const candTitle = String(data.title || data.name || "").toLowerCase().replace(/[^a-z0-9 ]/gi, " ").replace(/\\s+/g, " ").trim();\n' +
          '          const wantTitle = String(meta.title || "").toLowerCase().replace(/[^a-z0-9 ]/gi, " ").replace(/\\s+/g, " ").trim();\n' +
          '          const titleOk = !candTitle || !wantTitle || candTitle === wantTitle || candTitle.includes(wantTitle) || wantTitle.includes(candTitle);\n' +
          '          const yearOk = !(data.year && meta.year && String(data.year) !== String(meta.year));\n' +
          '          if (!titleOk || !yearOk) continue;\n' +
          '          if (!selected)\n            selected = data;',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-kurage-server-url-guard',
    relativePath: 'providers/kurage.js',
    steps: [
      {
        // `server.url.startsWith` threw on server entries without a URL,
        // discarding the provider's whole result.
        find: 'servers.forEach((server) => {',
        replace: 'servers.forEach((server) => {\n          if (!server || typeof server.url !== "string" || !server.url) return;',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-castle-episode-id-guard',
    relativePath: 'providers/castle.js',
    steps: [
      {
        // `episodes[0].id.toString()` crashed when the fallback episode had
        // no id; the existing `if (!episodeId) throw` then handles it.
        find: 'episodeId = episodes[0].id.toString();',
        replace: 'episodeId = episodes[0] && episodes[0].id != null ? episodes[0].id.toString() : null;',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-hdhub4u-redirect-depth-cap',
    relativePath: 'providers/hdhub4u.js',
    steps: [
      {
        // Recursive redirect chase had no depth bound; a redirect cycle
        // loops until the provider deadline.
        find: 'function getRedirectLinks(url) {',
        replace: 'function getRedirectLinks(url, depth = 0) {',
      },
      {
        find: 'return yield getRedirectLinks(newUrl);',
        replace: 'return depth >= 5 ? null : yield getRedirectLinks(newUrl, depth + 1);',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-anizen-episode-fallback-removal',
    relativePath: 'providers/anizen.js',
    steps: [
      {
        // Missing episode fell back to the first episode node, then streams
        // were labeled with the requested episode. Keep the empty result so
        // the existing `if (!dataIds) return []` path handles it.
        find: 'targetEpEl = $ep("ul.ep-range a, a[data-ids]").first();',
        replace: "targetEpEl = $ep(\"ul.ep-range a[data-num='__none__']\").first();",
      },
    ],
  },
];

export function applySa7ForkPatches(
  rootDir: string,
  logger: ForkPatchLogger,
): Promise<ForkPatchSummary> {
  return applyForkPatchRules(rootDir, SA7_FORK_PATCH_RULES, logger);
}

// Nuvio providers are evaluated from in-memory Buffers (no on-disk tree to
// patch), so their rules apply to the code string at load time instead.
// Same fail-soft/atomic semantics as the disk applier above.
export interface NuvioForkPatchRule {
  id: string;
  providerId: string;
  steps: ForkPatchStep[];
}

export const NUVIO_FORK_PATCH_RULES: NuvioForkPatchRule[] = [
  {
    id: 'nuvio-zyrvael-quality-setting',
    providerId: 'zyrvael',
    steps: [
      {
        // Every stream was labeled 1080p regardless of the quality toggles,
        // making the 720p setting dead.
        find: 'quality: "1080p",',
        replace:
          'quality: (typeof SCRAPER_SETTINGS !== "undefined" && SCRAPER_SETTINGS.enable720p && !SCRAPER_SETTINGS.enable1080p) ? "720p" : "1080p",',
      },
    ],
  },
  {
    id: 'nuvio-pynvix-season-folder-normalize',
    providerId: 'pynvix',
    steps: [
      {
        // Exact match on `season ${n}` missed folders named "Season 01".
        find:
          '      const seasonName   = `season ${seasonNum}`;\n' +
          '      const seasonFolder = listRes.data.file_list.find(\n' +
          '        f => f.file_name && f.file_name.toLowerCase() === seasonName\n' +
          '      );',
        replace:
          '      const seasonFolder = listRes.data.file_list.find(\n' +
          '        f => f.file_name && new RegExp(`^season\\\\s*0*${seasonNum}$`, "i").test(f.file_name.trim())\n' +
          '      );',
      },
    ],
  },
  {
    id: 'nuvio-quinox-nonce-alphabet',
    providerId: 'quinox',
    steps: [
      {
        // Index 62-63 of the 64-char nonce alphabet were unreachable.
        find: 'Math.random() * 62',
        replace: 'Math.random() * 64',
      },
    ],
  },
];

export interface NuvioPatchResult {
  code: string;
  applied: string[];
  alreadyApplied: string[];
  skipped: string[];
}

export function patchNuvioProviderCode(code: string, providerId: string): NuvioPatchResult {
  const result: NuvioPatchResult = { code, applied: [], alreadyApplied: [], skipped: [] };
  const key = providerId.toLowerCase();
  for (const rule of NUVIO_FORK_PATCH_RULES) {
    if (rule.providerId.toLowerCase() !== key) continue;
    const outcome = applyReplaceSteps(result.code, rule.steps);
    if (outcome.status === 'applied') {
      result.code = outcome.text;
      result.applied.push(rule.id);
    } else if (outcome.status === 'alreadyApplied') {
      result.alreadyApplied.push(rule.id);
    } else {
      result.skipped.push(rule.id);
    }
  }
  return result;
}
