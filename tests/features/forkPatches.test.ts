import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  applyForkPatchRules,
  applySa7ForkPatches,
  applyVegaForkPatches,
  patchNuvioProviderCode,
} from '../../src/core/updater/forkPatches.js';
import { deriveFleetEnv, loadAppEnv } from '../../src/core/env.js';
import { parseVegaSettings } from '../../src/core/fleetSettings.js';
import { mergeAndFilterStreams } from '../../src/addon/merge.js';

let tmpDir = '';

function makeLogger() {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      warn: (message: string) => {
        warnings.push(message);
      },
    },
  };
}

async function writeFixture(relativePath: string, content: string): Promise<string> {
  const filePath = path.join(tmpDir, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf-8');
  return filePath;
}

function baselineDir(): string {
  const root = path.resolve('src/fleets/vega/providers-baseline/Zenda-Cross');
  const [sha] = readdirSync(root);
  return path.join(root, sha);
}

function vendorProvider(id: string): string {
  return path.resolve(`src/fleets/sa7/vendor/cb-providers/providers/${id}.js`);
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fork-patches-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('fork patch applier (fail-soft)', () => {
  it('applies the atomic gdflix steps together and is idempotent', async () => {
    const fixture = [
      'function*(){try{let wafCookies;try{yield axios.get(link)}catch(e){}',
      'const streamLinks2=[],res=yield axios(link);return streamLinks2}catch(error){return streamLinks}}',
    ].join('\n');
    const file = await writeFixture('drive/stream.js', fixture);
    const { warnings, logger } = makeLogger();

    const first = await applyVegaForkPatches(tmpDir, logger);
    const patched = await fs.readFile(file, 'utf-8');
    expect(patched).toContain('let streamLinks2=[];try{let wafCookies;');
    expect(patched).toContain('streamLinks2=[];const res=yield axios(link)');
    expect(patched).toContain('catch(error){return streamLinks2}');
    expect(first.applied).toBeGreaterThan(0);

    warnings.length = 0;
    const second = await applyVegaForkPatches(tmpDir, logger);
    expect(second.applied).toBe(0);
    expect(second.alreadyApplied).toBeGreaterThan(0);
    expect(warnings.some((w) => w.includes('vega-drive-gdflix-catch'))).toBe(false);
  });

  it('skips the whole rule without touching the file when one step drifts', async () => {
    // Step B changed upstream: A and C must NOT be applied on their own
    // (C alone would reference an out-of-scope variable again).
    const fixture = [
      'try{let wafCookies;try{yield axios.get(link)}catch(e){}',
      'const links=[],res=yield axios(link);return links}catch(error){return streamLinks}',
    ].join('\n');
    const file = await writeFixture('drive/stream.js', fixture);
    const { warnings, logger } = makeLogger();

    const summary = await applyVegaForkPatches(tmpDir, logger);

    expect(await fs.readFile(file, 'utf-8')).toBe(fixture);
    expect(summary.applied).toBe(0);
    expect(warnings.some((w) => w.includes('upstream pattern changed'))).toBe(true);
  });

  it('skips a rule atomically when an earlier step removes a later find', async () => {
    const fixture = 'alpha beta gamma';
    const file = await writeFixture('providers/overlap.js', fixture);
    const { warnings, logger } = makeLogger();

    const summary = await applyForkPatchRules(
      tmpDir,
      [
        {
          kind: 'replace',
          id: 'overlap',
          relativePath: 'providers/overlap.js',
          steps: [
            { find: 'alpha beta', replace: 'alpha' },
            { find: 'beta', replace: 'gamma' },
          ],
        },
      ],
      logger,
    );

    expect(await fs.readFile(file, 'utf-8')).toBe(fixture);
    expect(summary).toEqual({ applied: 0, alreadyApplied: 0, skipped: 1 });
    expect(warnings.some((warning) => warning.includes('overlap'))).toBe(true);
  });

  it('never throws on a completely missing snapshot tree', async () => {
    const { logger } = makeLogger();
    await expect(applyVegaForkPatches(tmpDir, logger)).resolves.toBeDefined();
    await expect(applySa7ForkPatches(tmpDir, logger)).resolves.toBeDefined();
  });

  it('patches real Vega baseline bundles and keeps them syntactically valid', async () => {
    const baseline = baselineDir();
    for (const rel of [
      'drive/stream.js',
      'luxMovies/stream.js',
      'castle/stream.js',
      '4khdhub/stream.js',
      'aniDream/stream.js',
      'katmovies/posts.js',
      'movieBoxWeb/posts.js',
      'movieBoxWeb/meta.js',
      'movieBoxWeb/stream.js',
    ]) {
      await writeFixture(rel, await fs.readFile(path.join(baseline, rel), 'utf-8'));
    }
    await writeFixture('animesalt/settings.js', '// settings\n');
    await writeFixture(
      'manifest.json',
      JSON.stringify([
        { value: 'animesalt', version: '1.2', hasSettings: true },
        { value: 'drive', version: '2.30', hasSettings: true },
      ]),
    );
    const { logger } = makeLogger();

    await applyVegaForkPatches(tmpDir, logger);

    const drive = await fs.readFile(path.join(tmpDir, 'drive/stream.js'), 'utf-8');
    expect(drive).toContain('catch(error){return streamLinks2}');
    expect(drive).not.toContain('catch(error){return streamLinks}');
    expect(() => new vm.Script(drive)).not.toThrow();

    const lux = await fs.readFile(path.join(tmpDir, 'luxMovies/stream.js'), 'utf-8');
    expect(lux).toContain(')||[])[1]||link;try{const filepressLink');
    expect(() => new vm.Script(lux)).not.toThrow();

    const castle = await fs.readFile(path.join(tmpDir, 'castle/stream.js'), 'utf-8');
    expect(castle).not.toContain('||episodes[0]');
    expect(() => new vm.Script(castle)).not.toThrow();

    const hd = await fs.readFile(path.join(tmpDir, '4khdhub/stream.js'), 'utf-8');
    expect(hd).toContain('for(let attempts=0;attempts<10&&vcloudLink.includes("Invalid Request");attempts++){');
    expect(() => new vm.Script(hd)).not.toThrow();

    const dream = await fs.readFile(path.join(tmpDir, 'aniDream/stream.js'), 'utf-8');
    expect(dream).toContain('buffer=buffer.slice(-8192);');
    expect(() => new vm.Script(dream)).not.toThrow();

    const kat = await fs.readFile(path.join(tmpDir, 'katmovies/posts.js'), 'utf-8');
    expect(kat).toContain('/?q=${query}&page=${page}');
    expect(kat).toContain('/?q=${query}`');
    expect(kat).not.toContain('/?s=${query}');
    expect(kat).toContain('link=slug.startsWith("http")?slug:`${baseUrl}${slug.startsWith("/")?"":"/"}${slug}`');
    expect(kat).toContain('link:postUrl.href');
    expect(() => new vm.Script(kat)).not.toThrow();

    for (const rel of ['movieBoxWeb/posts.js', 'movieBoxWeb/meta.js', 'movieBoxWeb/stream.js']) {
      const movieBox = await fs.readFile(path.join(tmpDir, rel), 'utf-8');
      expect(movieBox).toContain('"NuxtError"===type');
      expect(() => new vm.Script(movieBox)).not.toThrow();
    }

    await expect(fs.access(path.join(tmpDir, 'animesalt/settings.js'))).rejects.toThrow();
    const manifest = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8'),
    ) as Array<Record<string, unknown>>;
    expect(manifest.find((e) => e.value === 'animesalt')?.hasSettings).toBe(false);
    expect(manifest.find((e) => e.value === 'drive')?.hasSettings).toBe(true);
  });

  it('patches real SA7 vendor files and keeps them syntactically valid', async () => {
    for (const id of [
      'moviesdrive',
      'hdhub4u',
      'castle',
      'anizen',
      'animesky',
      'gokuhd',
      'rogmovies',
      'play4u',
      'vegaplay',
      'vegamovies',
      'moviebox',
    ]) {
      await writeFixture(`providers/${id}.js`, await fs.readFile(vendorProvider(id), 'utf-8'));
    }
    const { logger } = makeLogger();

    const summary = await applySa7ForkPatches(tmpDir, logger);
    expect(summary.applied).toBe(14);

    const moviesdrive = await fs.readFile(path.join(tmpDir, 'providers/moviesdrive.js'), 'utf-8');
    expect(moviesdrive).toContain('Season\\s*0*${seasonNum}(?!\\d)');

    const hdhub4u = await fs.readFile(path.join(tmpDir, 'providers/hdhub4u.js'), 'utf-8');
    expect(hdhub4u).toContain('} else {\n            domainCacheTimestamp = now;');

    const castle = await fs.readFile(path.join(tmpDir, 'providers/castle.js'), 'utf-8');
    expect(castle).toContain('episodes[0] && episodes[0].id != null ? episodes[0].id.toString() : null');

    const hdhub4uSa7 = await fs.readFile(path.join(tmpDir, 'providers/hdhub4u.js'), 'utf-8');
    expect(hdhub4uSa7).toContain('function getRedirectLinks(url, depth = 0)');
    expect(hdhub4uSa7).toContain('return depth >= 5 ? null : yield getRedirectLinks(newUrl, depth + 1);');

    const anizen = await fs.readFile(path.join(tmpDir, 'providers/anizen.js'), 'utf-8');
    expect(anizen).not.toContain('ul.ep-range a, a[data-ids]');
    expect(anizen).toContain("__none__");

    const animesky = await fs.readFile(path.join(tmpDir, 'providers/animesky.js'), 'utf-8');
    expect(animesky).toContain('if (matched.sim <= 0)');

    for (const id of ['gokuhd', 'rogmovies']) {
      const code = await fs.readFile(path.join(tmpDir, `providers/${id}.js`), 'utf-8');
      expect(code).toContain('const eligibleBlocks = mediaType === "tv" ? uniqueBlocks.filter((b) => headingSeasonOk(b.heading)) : uniqueBlocks;');
      expect(code).toContain('if (bestScore < 0.5) return [];');
      expect(code).not.toContain('for (const block of uniqueBlocks.slice(0, 3)) {');
      expect(code).not.toContain('const bestMatch = searchResults[0];');
    }

    for (const id of ['play4u', 'vegaplay']) {
      const code = await fs.readFile(path.join(tmpDir, `providers/${id}.js`), 'utf-8');
      expect(code).toContain('aria-label="([^"]*)"');
      expect(code).toContain('while ((labelMatch = pattern.exec(searchHtml)) !== null)');
      expect(code).not.toContain('const match = pattern.exec(searchHtml);');
    }

    const vegamovies = await fs.readFile(path.join(tmpDir, 'providers/vegamovies.js'), 'utf-8');
    expect(vegamovies).toContain('const wantWords = wantTitle.split(" ").filter');
    expect(vegamovies).toContain('if (!bestMatch) return [];');
    expect(vegamovies).not.toContain('const bestMatch = searchResults[0];');

    const moviebox = await fs.readFile(path.join(tmpDir, 'providers/moviebox.js'), 'utf-8');
    expect(moviebox).toContain('/\\/other\\/2026\\/(?:09|10)\\//.test(rawStreamUrl)');
    expect(moviebox).not.toContain('rawStreamUrl.includes("/other/2026/09/")');

    for (const id of [
      'moviesdrive',
      'hdhub4u',
      'castle',
      'anizen',
      'animesky',
      'gokuhd',
      'rogmovies',
      'play4u',
      'vegaplay',
      'vegamovies',
      'moviebox',
    ]) {
      const code = await fs.readFile(path.join(tmpDir, `providers/${id}.js`), 'utf-8');
      expect(() => new vm.Script(code), id).not.toThrow();
    }
  });

  it('gates VegaMovies fuzzy search hits by requested title and fails closed', async () => {
    await writeFixture(
      'providers/vegamovies.js',
      await fs.readFile(vendorProvider('vegamovies'), 'utf-8'),
    );
    const { logger } = makeLogger();
    await applySa7ForkPatches(tmpDir, logger);
    const patched = await fs.readFile(path.join(tmpDir, 'providers/vegamovies.js'), 'utf-8');
    const calls: string[] = [];

    function runProvider(hits: Array<{ document: Record<string, unknown> }>) {
      const response = (data: unknown) => ({
        ok: true,
        status: 200,
        json: async () => data,
        text: async () => JSON.stringify(data),
      });
      const context = {
        module: { exports: {} as Record<string, unknown> },
        exports: {},
        AbortSignal,
        AbortController,
        setTimeout,
        clearTimeout,
        URLSearchParams,
        console,
        fetch: async (input: string | URL | Request) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          calls.push(url);
          if (url.includes('api.tmdb.org/3/find/tt1187043')) {
            return response({
              movie_results: [{ id: 20453, title: '3 Idiots', release_date: '2009-12-25' }],
            });
          }
          if (url.includes('domains.json')) {
            return response({ vegamovies: 'https://vegamoviez.test' });
          }
          if (url.includes('ts-search.php')) {
            return response({ found: hits.length, hits });
          }
          return response({});
        },
      };
      vm.runInNewContext(patched, context);
      const getStreams = context.module.exports.getStreams as (
        tmdbId: string,
        mediaType: string,
        season: number | null,
        episode: number | null,
      ) => Promise<unknown[]>;
      return getStreams('tt1187043', 'movie', null, null);
    }

    const wrongOnly = await runProvider([
      {
        document: {
          post_title: 'Download The Apothecary Diaries (Season 1 - 3) Anime Series 1080p',
          permalink: '/download-the-apothecary-diaries/',
        },
      },
    ]);
    expect(wrongOnly).toEqual([]);
    expect(calls.some((url) => url.includes('download-the-apothecary-diaries'))).toBe(false);

    calls.length = 0;
    await runProvider([
      {
        document: {
          post_title: 'Download The Sacred Jewel (Season 1) K-DRAMA Series 1080p',
          permalink: '/download-the-sacred-jewel/',
        },
      },
      {
        document: {
          post_title: 'Download 3 Idiots (2009) Hindi 1080p WEB-DL',
          permalink: '/download-3-idiots/',
        },
      },
    ]);
    expect(calls.some((url) => url.includes('download-the-sacred-jewel'))).toBe(false);
    expect(calls.some((url) => url.includes('download-3-idiots'))).toBe(true);
  });

  it('patches KickAssAnime media Origin and preserves it through the gateway response', async () => {
    // Shape of the active, non-bundled SA7 snapshot's stream constructor.
    const upstream = [
      ' const streams = [];',
      ' var hdrs = { Referer: "https://krussdomi.com/" };',
      ' streams.push({',
      '   name: "KickAssAnime",',
      '   url: "https://hls.krussdomi.com/manifest/example/video.m3u8",',
      '   title: "KickAssAnime - 1080p SUB",',
      '   type: "m3u8",',
      '   headers: hdrs,',
      '   behaviorHints: { notWebReady: false, proxyHeaders: { request: hdrs } },',
      ' });',
    ].join('\n');
    const file = await writeFixture('providers/kickassanime.js', upstream);
    const { logger } = makeLogger();

    await expect(applySa7ForkPatches(tmpDir, logger)).resolves.toMatchObject({ applied: 1 });
    const patched = await fs.readFile(file, 'utf-8');
    const sandbox: { module: { exports: Array<Record<string, unknown>> } } = {
      module: { exports: [] },
    };
    new vm.Script(`${patched}\nmodule.exports = streams;`).runInNewContext(sandbox);
    const emitted = sandbox.module.exports[0];
    expect(emitted.headers).toEqual({
      Referer: 'https://krussdomi.com/',
      Origin: 'https://krussdomi.com',
    });

    // The actual SA7 formatter must preserve Origin in the wire headers,
    // rather than classifying this HLS thumbnail URL as an HTML page.
    const formatLoader = (await import('node:module')).createRequire(import.meta.url);
    const { toStremioStream } = formatLoader('../../src/fleets/sa7/format.js') as {
      toStremioStream(
        stream: Record<string, unknown>,
        provider: { name: string },
      ): Parameters<typeof mergeAndFilterStreams>[0][number]['streams'][number];
    };
    const result = toStremioStream(emitted, { name: 'KickAssAnime' });
    expect(result.url).toBeDefined();
    expect(result.externalUrl).toBeUndefined();
    const [stream] = mergeAndFilterStreams(
      [{ fleet: 'sa7', streams: [result] }],
      { includeUnknownRes: true, includeUnknownSize: true },
      100,
    );
    expect(stream).toBeDefined();
    expect(stream.behaviorHints?.proxyHeaders?.request).toMatchObject({
      Referer: 'https://krussdomi.com/',
      Origin: 'https://krussdomi.com',
    });
    await expect(applySa7ForkPatches(tmpDir, logger)).resolves.toMatchObject({
      applied: 0,
      alreadyApplied: 1,
    });
  });

  it('patches real Nuvio snapshot files in memory and keeps them syntactically valid', async () => {
    const wrap = (code: string) =>
      `(function(module,exports,require,fetch,TMDB_API_KEY,SCRAPER_SETTINGS,openWebView,__filename,__dirname){${code}\n})`;
    for (const id of ['zyrvael', 'pynvix', 'quinox', 'soryn', 'haylox']) {
      const code = await fs.readFile(
        path.resolve(`src/fleets/nuvio/snapshot/providers/${id}.js`),
        'utf-8',
      );
      const patched = patchNuvioProviderCode(code, id);
      expect(patched.applied, id).toHaveLength(1);
      expect(patched.skipped, id).toHaveLength(0);
      expect(() => new vm.Script(wrap(patched.code)), id).not.toThrow();
    }

    const soryn = await fs.readFile(
      path.resolve('src/fleets/nuvio/snapshot/providers/soryn.js'),
      'utf-8',
    );
    const patchedSoryn = patchNuvioProviderCode(soryn, 'soryn');
    expect(patchedSoryn.code).toContain('"/mobile/pv/playlist.php"');
    expect(patchedSoryn.code).toContain('"/mobile/hs/playlist.php"');
    expect(patchedSoryn.code).toContain('"Referer": mobileBase + "/home"');
    expect(patchedSoryn.code).not.toContain('player.php');
    expect(patchNuvioProviderCode(patchedSoryn.code, 'soryn')).toMatchObject({
      applied: [],
      alreadyApplied: ['nuvio-soryn-mobile-playlist'],
      skipped: [],
    });

    const zyrvael = await fs.readFile(
      path.resolve('src/fleets/nuvio/snapshot/providers/zyrvael.js'),
      'utf-8',
    );
    const patchedZyrvael = patchNuvioProviderCode(zyrvael, 'zyrvael');
    expect(patchedZyrvael.code).toContain('SCRAPER_SETTINGS.enable720p');
    expect(patchedZyrvael.code).not.toContain('quality: "1080p",');

    const haylox = await fs.readFile(
      path.resolve('src/fleets/nuvio/snapshot/providers/haylox.js'),
      'utf-8',
    );
    const patchedHaylox = patchNuvioProviderCode(haylox, 'haylox');
    expect(patchedHaylox.code).toContain(
      'if (!url || /\\.html?(?:[/?#]|$)/i.test(url)) return null;',
    );
    expect(patchNuvioProviderCode(patchedHaylox.code, 'haylox')).toMatchObject({
      applied: [],
      alreadyApplied: ['nuvio-haylox-html-url-reject'],
    });
    const hayloxContext = {
      module: { exports: {} as Record<string, unknown> },
      exports: {},
      setTimeout,
      clearTimeout,
      TextEncoder,
      crypto,
      fetch: async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const data = url.includes('enc-dec.app')
          ? { result: 'encrypted-id' }
          : {
              stream: {
                qualities: {
                  '1080p': {
                    url: 'https://www.fzmovies.cms/movie-3 Idiots_720P-.html/season-0/episode-0-r480P-h265',
                  },
                  '720p': { url: 'https://cdn.example/master.m3u8' },
                },
              },
            };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(data),
        };
      },
    };
    vm.runInNewContext(patchedHaylox.code, hayloxContext);
    const hayloxStreams = await (
      hayloxContext.module.exports.getStreams as (
        tmdbId: number,
        mediaType: string,
      ) => Promise<Array<{ url: string }>>
    )(1187043, 'movie');
    expect(hayloxStreams).toHaveLength(1);
    expect(hayloxStreams[0]?.url).toBe('https://cdn.example/master.m3u8');

    const drifted = zyrvael.replace('quality: "1080p",', 'quality: otherQuality,');
    const driftResult = patchNuvioProviderCode(drifted, 'zyrvael');
    expect(driftResult.code).toBe(drifted);
    expect(driftResult.skipped).toHaveLength(1);
  });

  it('seeds unseeded Vega kv keys from defaults.env', () => {
    const appEnv = loadAppEnv({});
    const vegaEnv = deriveFleetEnv(appEnv, 'vega', 7003);
    const raw = vegaEnv.PROVIDER_SETTINGS_JSON;
    expect(raw).toBeDefined();
    const settings = parseVegaSettings(raw);
    expect(settings.kv).toMatchObject({
      everything_skipTimings: true,
      vega_skipTimings: true,
      vega_quickDownload: true,
    });
  });
});
