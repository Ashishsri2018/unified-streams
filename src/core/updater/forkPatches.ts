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
export const FORK_PATCH_EPOCH = 8;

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

// gokuhd/rogmovies take the first 3 download blocks of a post with no
// season check, but post blocks are season-tagged batches ("Download X S03
// ... 720p", "Season 15 {...} 480p" — verified live 2026-12-16), so a
// requested S01 returns S03 batch links labeled S01. Skip blocks whose
// heading explicitly contradicts the requested season/episode; headings
// without a season marker stay eligible (fail-open).
const SA7_SEASON_BLOCK_STEPS: ForkPatchStep[] = [
  {
    find: '      const streams = [];\n      for (const block of uniqueBlocks.slice(0, 3)) {',
    replace:
      '      const streams = [];\n' +
      '      const reqSeason = parseInt(season, 10) || null;\n' +
      '      const reqEpisode = parseInt(episode, 10) || null;\n' +
      '      const headingSeasonOk = (heading) => {\n' +
      '        if (!reqSeason) return true;\n' +
      '        const t = String(heading || "");\n' +
      '        const range = t.match(/Season\\s*(\\d{1,2})\\s*-\\s*(\\d{1,2})/i);\n' +
      '        if (range) return reqSeason >= parseInt(range[1], 10) && reqSeason <= parseInt(range[2], 10);\n' +
      '        const se = t.match(/\\bS(\\d{1,2})(?:E(\\d{1,3}))?\\b/i);\n' +
      '        const sn = t.match(/\\bSeason\\s*(\\d{1,2})/i);\n' +
      '        const hSeason = se ? parseInt(se[1], 10) : sn ? parseInt(sn[1], 10) : null;\n' +
      '        if (hSeason !== null && hSeason !== reqSeason) return false;\n' +
      '        if (se && se[2] && reqEpisode && parseInt(se[2], 10) !== reqEpisode) return false;\n' +
      '        return true;\n' +
      '      };\n' +
      '      const eligibleBlocks = mediaType === "tv" ? uniqueBlocks.filter((b) => headingSeasonOk(b.heading)) : uniqueBlocks;\n' +
      '      for (const block of eligibleBlocks.slice(0, 3)) {',
  },
];

// gokuhd/rogmovies use searchResults[0] with no title check; site search
// relevance is unreliable (verified live 2026-12-16: RogMovies "Grand Blue
// Dreaming" → Khatron Ke Khiladi first). Pick the best title match by
// word overlap instead, and fail closed when nothing overlaps.
const SA7_BEST_MATCH_STEPS: ForkPatchStep[] = [
  {
    find: '      const bestMatch = searchResults[0];',
    replace:
      '      const normTitle = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\\s+/g, " ").trim();\n' +
      '      const wantTitle = normTitle(mediaInfo.title);\n' +
      '      let bestMatch = searchResults[0];\n' +
      '      if (wantTitle) {\n' +
      '        let bestScore = -1;\n' +
      '        for (const cand of searchResults) {\n' +
      '          const ct = normTitle(cand.title);\n' +
      '          if (!ct) continue;\n' +
      '          let score = 0;\n' +
      '          if (ct === wantTitle || ct.includes(wantTitle) || wantTitle.includes(ct)) score = 3;\n' +
      '          else {\n' +
      '            const words = wantTitle.split(" ").filter((w) => w.length > 2);\n' +
      '            score = words.length ? words.filter((w) => ct.includes(w)).length / words.length : 0;\n' +
      '          }\n' +
      '          if (score > bestScore) { bestScore = score; bestMatch = cand; }\n' +
      '        }\n' +
      '        if (bestScore < 0.5) return [];\n' +
      '      }',
  },
];

// vegamovies `searchVega` returns every fuzzy ts-search hit (verified live
// 2026-12-26: "3 Idiots" returns 318 hits led by The Apothecary Diaries
// because the token "3" matched; "Sacred Games" returns The Sacred Jewel /
// The Seed of the Sacred Fig), and getStreams then takes searchResults[0]
// and labels unrelated links as the requested title. Accept only a candidate
// containing every meaningful requested title word (prefix-tolerant for
// plural/suffix drift), and fail closed when nothing matches.
const SA7_VEGAMOVIES_TITLE_GATE_STEPS: ForkPatchStep[] = [
  {
    find: '      const bestMatch = searchResults[0];',
    replace:
      '      const normTitle = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\\s+/g, " ").trim();\n' +
      '      const titleStopWords = new Set(["the", "a", "an", "of", "and", "or", "in", "on", "at", "to", "for"]);\n' +
      '      const wantTitle = normTitle(mediaInfo.title);\n' +
      '      const wantWords = wantTitle.split(" ").filter((w) => w.length > 1 && !titleStopWords.has(w));\n' +
      '      let bestMatch = null;\n' +
      '      if (wantTitle) {\n' +
      '        for (const cand of searchResults) {\n' +
      '          const ct = normTitle(cand.title);\n' +
      '          if (!ct) continue;\n' +
      '          const ctWords = ct.split(" ");\n' +
      '          if (wantWords.length) {\n' +
      '            const all = wantWords.every((w) => ctWords.includes(w) || (w.length >= 4 && ctWords.some((t) => t.length >= 4 && (t.indexOf(w) === 0 || w.indexOf(t) === 0))));\n' +
      '            if (all) { bestMatch = cand; break; }\n' +
      '          } else if (ct.indexOf(wantTitle) !== -1) {\n' +
      '            bestMatch = cand;\n' +
      '            break;\n' +
      '          }\n' +
      '        }\n' +
      '        if (!bestMatch) return [];\n' +
      '      } else {\n' +
      '        bestMatch = searchResults[0];\n' +
      '      }',
  },
];

// anikage matches browse hits with `includes` and falls back to results[0].
// Empty `english` titles match every query via `cleanQ.includes("")`, and a
// missing exact hit picks an unrelated first result (verified live 2026-12-26:
// Parasite -> Bubblegum Crisis TOKYO 2040, year from TMDB relabeled as 2019).
// Require a non-empty title match plus year overlap (when both years exist)
// and fail closed instead of taking results[0].
const SA7_ANIKAGE_TITLE_GATE_STEPS: ForkPatchStep[] = [
  {
    find:
      '      const anime = results.find((r) => {\n' +
      '        var _a2, _b2;\n' +
      '        const eng = (((_a2 = r.title) == null ? void 0 : _a2.english) || "").toLowerCase();\n' +
      '        const rom = (((_b2 = r.title) == null ? void 0 : _b2.romaji) || "").toLowerCase();\n' +
      '        return eng.includes(cleanQ) || cleanQ.includes(eng) || rom.includes(cleanQ) || cleanQ.includes(rom);\n' +
      '      }) || results[0];',
    replace:
      '      const reqAniYear = parseInt(String(meta.year || "").slice(0, 4), 10) || null;\n' +
      '      const normAniTitle = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();\n' +
      '      const wantAniTitle = normAniTitle(meta.title) || normAniTitle(cleanQ);\n' +
      '      const anime = results.find((r) => {\n' +
      '        var _a2, _b2;\n' +
      '        const eng = normAniTitle(((_a2 = r.title) == null ? void 0 : _a2.english) || "");\n' +
      '        const rom = normAniTitle(((_b2 = r.title) == null ? void 0 : _b2.romaji) || "");\n' +
      '        if (!eng && !rom) return false;\n' +
      '        const titleOk = [eng, rom].some((t) => t && (t === wantAniTitle || t.startsWith(wantAniTitle + " ") || wantAniTitle.startsWith(t + " ")));\n' +
      '        if (!titleOk) return false;\n' +
      '        const yr = parseInt(String(r.year || "").slice(0, 4), 10) || null;\n' +
      '        if (reqAniYear && yr && Math.abs(yr - reqAniYear) > 1) return false;\n' +
      '        return true;\n' +
      '      });\n' +
      '      if (!anime) return [];',
  },
];

// play4u/vegaplay searchFallback takes the first /series/tt… href on the
// search page, which is a trending carousel card (verified live
// 2026-12-16: query "Breaking Bad" → first card Panchayat). Require the
// card aria-label to match the requested title before using its link.
const SA7_SEARCH_FALLBACK_STEPS: ForkPatchStep[] = [
  {
    find:
      '  const pattern = isTv ? /href="(\\/series\\/tt\\d+)"/gi : /href="(\\/watch\\/tt\\d+)"/gi;\n' +
      '  const match = pattern.exec(searchHtml);\n' +
      '  if (!match)\n' +
      '    return null;',
    replace:
      '  const pattern = isTv ? /href="(\\/series\\/(tt\\d+))"[^>]*aria-label="([^"]*)"/gi : /href="(\\/watch\\/(tt\\d+))"[^>]*aria-label="([^"]*)"/gi;\n' +
      '  const normLabel = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\\s+/g, " ").trim();\n' +
      '  const wantLabel = normLabel(title);\n' +
      '  let match = null;\n' +
      '  let labelMatch;\n' +
      '  while ((labelMatch = pattern.exec(searchHtml)) !== null) {\n' +
      '    const lab = normLabel(labelMatch[3]);\n' +
      '    if (lab && wantLabel && (lab === wantLabel || lab.includes(wantLabel) || wantLabel.includes(lab))) { match = labelMatch; break; }\n' +
      '  }\n' +
      '  if (!match)\n' +
      '    return null;',
  },
];

export const SA7_FORK_PATCH_RULES: ForkPatchRule[] = [
  {
    kind: 'replace',
    id: 'sa7-kickassanime-manifest-origin',
    relativePath: 'providers/kickassanime.js',
    steps: [
      {
        // The active provider publishes Referer-only playback headers. Its
        // nested segment CDN returns a Cloudflare 403 without the matching
        // Origin; with it the same bounded request returns MPEG-TS.
        find: 'var hdrs = { Referer: "https://krussdomi.com/" };',
        replace: 'var hdrs = { Referer: "https://krussdomi.com/", Origin: "https://krussdomi.com" };',
      },
    ],
  },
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
  {
    kind: 'replace',
    id: 'sa7-animesky-candidate-sim-gate',
    relativePath: 'providers/animesky.js',
    steps: [
      {
        // Best-by-similarity candidate was accepted even at similarity 0
        // (no shared word with the TMDB title), i.e. an unrelated post.
        find: '      const matched = candidates[0];',
        replace: '      const matched = candidates[0];\n      if (matched.sim <= 0)\n        return [];',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-gokuhd-season-block-gate',
    relativePath: 'providers/gokuhd.js',
    steps: SA7_SEASON_BLOCK_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-rogmovies-season-block-gate',
    relativePath: 'providers/rogmovies.js',
    steps: SA7_SEASON_BLOCK_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-gokuhd-best-match',
    relativePath: 'providers/gokuhd.js',
    steps: SA7_BEST_MATCH_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-rogmovies-best-match',
    relativePath: 'providers/rogmovies.js',
    steps: SA7_BEST_MATCH_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-anikage-title-gate',
    relativePath: 'providers/anikage.js',
    steps: SA7_ANIKAGE_TITLE_GATE_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-vegamovies-title-gate',
    relativePath: 'providers/vegamovies.js',
    steps: SA7_VEGAMOVIES_TITLE_GATE_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-moviebox-placeholder-filter',
    relativePath: 'providers/moviebox.js',
    steps: [
      {
        // Same unsigned raw /other/YYYY/MM/ placeholder MP4 family as the
        // existing September skip; production returned the same 23-second
        // placeholder for both 3 Idiots and Sacred Games in October.
        find:
          '              if (finalStreamUrl === rawStreamUrl && rawStreamUrl.includes("/other/2026/09/"))\n' +
          '                continue;',
        replace:
          '              if (finalStreamUrl === rawStreamUrl && /\\/other\\/2026\\/(?:09|10)\\//.test(rawStreamUrl))\n' +
          '                continue;',
      },
    ],
  },
  {
    kind: 'replace',
    id: 'sa7-play4u-search-fallback-title-gate',
    relativePath: 'providers/play4u.js',
    steps: SA7_SEARCH_FALLBACK_STEPS,
  },
  {
    kind: 'replace',
    id: 'sa7-vegaplay-search-fallback-title-gate',
    relativePath: 'providers/vegaplay.js',
    steps: SA7_SEARCH_FALLBACK_STEPS,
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
    id: 'nuvio-qorva-alphabetic-title-gate',
    providerId: 'qorva',
    steps: [
      {
        // Alternative titles in non-Latin scripts reduce to year-only tokens
        // in normWords() (e.g. Japanese Parasite alt title -> "2019"), which
        // then matches unrelated 2019 posts. Keep only names containing at
        // least one alphabetic word; full-title scoring stays unchanged.
        find: '        return n && a.indexOf(n) === i && normWords(n).length;',
        replace:
          '        return n && a.indexOf(n) === i && normWords(n).some(function (w) { return /[a-z]/.test(w); });',
      },
    ],
  },
  {
    id: 'nuvio-fyron-exact-title-only',
    providerId: 'fyron',
    steps: [
      {
        // pickDrama() fell back to results[0] when no exact title matched,
        // so "Squid Game" selected an unrelated KissKH drama and would emit
        // wrong-title streams once the Episode PNG JSON response is allowed.
        find: '        return results[0];\n    }\n\n    function pickEpisode',
        replace: '        return null;\n    }\n\n    function pickEpisode',
      },
    ],
  },
  {
    id: 'nuvio-xylos-exact-title-only',
    providerId: 'xylos',
    steps: [
      {
        // searchSlug() fell back to results[0] when no exact title matched,
        // so "Squid Game" became "Squid Girl" and emitted unrelated streams.
        find: '            return results[0].slug || null;',
        replace: '            return null;',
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
  {
    id: 'nuvio-haylox-html-url-reject',
    providerId: 'haylox',
    steps: [
      {
        // Production payload emitted an upstream HTML landing page
        // (www.fzmovies.cms/movie-3 Idiots_720P-.html/season-0/...); media
        // responses are playlist/file URLs, never .html pages. Reject them
        // in the shared stream constructor so direct and walked fields agree.
        find: '    function toStream(url, qualityKey) {\n        if (!url) return null;',
        replace:
          '    function toStream(url, qualityKey) {\n        if (!url || /\\.html?(?:[/?#]|$)/i.test(url)) return null;',
      },
    ],
  },
  {
    id: 'nuvio-soryn-mobile-playlist',
    providerId: 'soryn',
    steps: [
      {
        // newtv/player.php still returns links, but its tv.imgcdn.kim/newtv/hls
        // playback path 404s (and carries an "unknown" token). The mobile
        // playlist API returns live HLS sources whose manifests play with the
        // app's Referer header. Use the OTT-specific playlist route.
        find: [
          '                return request("player.php", catalog.ott, { id: contentId }, { usertoken: token }).then(function (player) {',
          '                    if (!player || player.status === "otp" || !hasValidStreamToken(player.video_link)) return [];',
          '',
          '                    var masterUrl = String(player.video_link);',
          '                    var streamHeaders = {',
          '                        "Referer": String(player.referer || REFERER),',
          '                        "User-Agent": S_UA',
          '                    };',
          '',
          '                    var label = "NetMirror \\u2022 " + catalog.label;',
          '                    return [{',
          '                        name: label,',
          '                        title: label,',
          '                        url: masterUrl,',
          '                        quality: "Auto",',
          '                        type: "hls",',
          '                        headers: streamHeaders',
          '                    }];',
          '                });',
        ].join('\n'),
        replace: [
          '                var mobileBase = "https://net90.cc";',
          '                var playlistPath = catalog.ott === "pv" ? "/mobile/pv/playlist.php" : catalog.ott === "hs" ? "/mobile/hs/playlist.php" : "/mobile/playlist.php";',
          '                return fetch(mobileBase + playlistPath + "?id=" + encodeURIComponent(contentId), {',
          '                    headers: {',
          '                        "User-Agent": S_UA,',
          '                        "Accept": "application/json, text/plain, */*"',
          '                    }',
          '                }).then(function (response) {',
          '                    if (!response.ok) return null;',
          '                    return response.json();',
          '                }).then(function (data) {',
          '                    var entry = Array.isArray(data) ? data[0] : data;',
          '                    var sources = entry && Array.isArray(entry.sources) ? entry.sources : [];',
          '                    var source = null;',
          '                    for (var i = 0; i < sources.length; i++) {',
          '                        if (!sources[i] || !sources[i].file) continue;',
          '                        if (!source || sources[i].label === "Auto") source = sources[i];',
          '                        if (sources[i].label === "Auto") break;',
          '                    }',
          '                    if (!source) return [];',
          '',
          '                    var masterUrl = String(source.file);',
          '                    if (masterUrl.indexOf("//") === 0) masterUrl = "https:" + masterUrl;',
          '                    else if (masterUrl.charAt(0) === "/") masterUrl = mobileBase + masterUrl;',
          '                    else if (masterUrl.indexOf("http://") !== 0 && masterUrl.indexOf("https://") !== 0) masterUrl = mobileBase + "/" + masterUrl;',
          '                    var streamHeaders = {',
          '                        "Referer": mobileBase + "/home",',
          '                        "User-Agent": S_UA',
          '                    };',
          '',
          '                    var label = "NetMirror \\u2022 " + catalog.label;',
          '                    return [{',
          '                        name: label,',
          '                        title: label,',
          '                        url: masterUrl,',
          '                        quality: "Auto",',
          '                        type: "hls",',
          '                        headers: streamHeaders',
          '                    }];',
          '                }).then(null, function () {',
          '                    return [];',
          '                });',
        ].join('\n'),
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
