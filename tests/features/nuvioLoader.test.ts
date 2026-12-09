import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ProxyAgent } from 'undici';
import { loadScraper } from '../../src/fleets/nuvio/nuvio/loader.js';
import type { NuvioScraperEntry } from '../../src/fleets/nuvio/types.js';

const entry: NuvioScraperEntry = {
  id: 'counter',
  name: 'Counter',
  description: null,
  version: '1.0.0',
  author: null,
  supportedTypes: ['movie', 'tv'],
  filename: 'providers/counter.js',
  enabled: true,
  formats: [],
  contentLanguage: [],
  hasSettings: true,
  disabledPlatforms: [],
};

const code = `
globalThis.__evalCount = (globalThis.__evalCount || 0) + 1;
async function onSettings() {
  return [
    { type: 'toggle', key: 'flag', label: 'Flag', defaultValue: true },
    { type: 'text', key: 'token', label: 'Token', defaultValue: 'default-token' },
  ];
}
async function getStreams() {
  return [{ name: String(SCRAPER_SETTINGS.flag) + ':' + SCRAPER_SETTINGS.token, url: 'http://example.com/v' }];
}
module.exports = { getStreams, onSettings };
`;

declare global {
  var __evalCount: number | undefined;
}

describe('nuvio scraper loading', () => {
  beforeEach(() => {
    globalThis.__evalCount = 0;
  });

  it('compiles each scraper exactly once and applies onSettings defaults', async () => {
    const loaded = await loadScraper({
      entry,
      code,
      tmdbApiKey: null,
      envSettings: {},
      fetchTimeoutMs: 1000,
    });

    expect(globalThis.__evalCount).toBe(1);
    expect(loaded.hasSettings).toBe(true);
    expect(loaded.settings).toEqual({ flag: true, token: 'default-token' });
    expect(await loaded.getStreams(1, 'movie')).toEqual([
      { name: 'true:default-token', url: 'http://example.com/v' },
    ]);
  });

  it('exposes a bare global cheerio for scrapers that never require it', async () => {
    // lyrin/qyrvaen call `cheerio.load()` without requiring the module; the
    // loader publishes the app copy on globalThis (like CryptoJS).
    const bareCheerioCode = `
      async function getStreams() {
        const $ = cheerio.load('<p>hybrid</p>');
        return [{ name: $('p').text(), url: 'http://example.com/v.mp4' }];
      }
      module.exports = { getStreams };
    `;

    const loaded = await loadScraper({
      entry: { ...entry, id: 'lyrin', name: 'Lyrin' },
      code: bareCheerioCode,
      tmdbApiKey: null,
      envSettings: {},
      fetchTimeoutMs: 1000,
    });

    expect(await loaded.getStreams(1, 'movie')).toEqual([
      { name: 'hybrid', url: 'http://example.com/v.mp4' },
    ]);
    // No onSettings export in this scraper: derived flag must be false even
    // though the manifest entry above declares hasSettings: true.
    expect(loaded.hasSettings).toBe(false);
  });

  it('keeps environment overrides without a second compile', async () => {
    const loaded = await loadScraper({
      entry,
      code,
      tmdbApiKey: null,
      envSettings: { flag: false, token: 'override' },
      fetchTimeoutMs: 1000,
    });

    expect(globalThis.__evalCount).toBe(1);
    expect(loaded.settings).toEqual({ flag: false, token: 'override' });
    expect(await loaded.getStreams(1, 'movie')).toEqual([
      { name: 'false:override', url: 'http://example.com/v' },
    ]);
  });

  it('defers GramCinema genLink calls until playback', async () => {
    const fileId = 'AgADrwsAAsZloEc';
    const fetchImpl = vi.fn(async () => {
      throw new Error('genLink should not run while listing streams');
    });
    const gramCinemaCode = `
      async function getStreams() {
        const res = await fetch('https://tga-hd.api.hashhackers.com/genLink?type=mix_media&id=${fileId}');
        const data = await res.json();
        return [{ name: 'GramCinema', url: data.url }];
      }
      module.exports = { getStreams };
    `;

    const loaded = await loadScraper({
      entry: { ...entry, id: 'fjoral', name: 'GramCinema' },
      code: gramCinemaCode,
      tmdbApiKey: null,
      envSettings: {},
      fetchTimeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(await loaded.getStreams(1, 'tv', 1, 3)).toEqual([
      {
        name: 'GramCinema',
        url: `https://cdn1.apranet.eu.org/dl/${fileId}/lazy.mkv`,
      },
    ]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('strips h from kethrax playlist fetches and emitted stream URLs', async () => {
    const url = 'https://vixsrc.to/playlist/240126?token=abc&h=1&lang=en';
    const expected = 'https://vixsrc.to/playlist/240126?token=abc&lang=en';
    const fetchImpl = vi.fn(async () => new Response('#EXTM3U'));
    const kethraxCode = `
      async function getStreams() {
        await fetch('${url}');
        return [{ name: 'VixSrc', url: '${url}', type: 'hls' }];
      }
      module.exports = { getStreams };
    `;

    const loaded = await loadScraper({
      entry: { ...entry, id: 'kethrax', name: 'VixSrc' },
      code: kethraxCode,
      tmdbApiKey: null,
      envSettings: {},
      fetchTimeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(await loaded.getStreams(1, 'movie')).toEqual([
      { name: 'VixSrc', url: expected, type: 'hls' },
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(expected, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('injects openWebView into provider modules', async () => {
    const openWebView = vi.fn(async () => ({
      url: 'https://vixsrc.to/embed/1',
      data: '<html>player</html>',
      cookies: 'cf_clearance=abc',
      userAgent: 'test-browser',
    }));
    const browserCode = `
      async function getStreams() {
        const result = await openWebView('https://vixsrc.to/embed/1', { waitForCookie: 'cf_clearance' });
        return [{ name: result.cookies, url: 'https://example.com/v' }];
      }
      module.exports = { getStreams };
    `;

    const loaded = await loadScraper({
      entry,
      code: browserCode,
      tmdbApiKey: null,
      envSettings: {},
      fetchTimeoutMs: 1000,
      openWebView,
    });

    expect(await loaded.getStreams(1, 'movie')).toEqual([
      { name: 'cf_clearance=abc', url: 'https://example.com/v' },
    ]);
    expect(openWebView).toHaveBeenCalledWith('https://vixsrc.to/embed/1', {
      waitForCookie: 'cf_clearance',
    });
  });

  it('attaches the residential proxy dispatcher only to matching providers', async () => {
    const dispatcher = { marker: 'proxy-agent' } as unknown as ProxyAgent;
    const seen: Array<Record<string, unknown> | undefined> = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(init as Record<string, unknown> | undefined);
      return new Response('ok');
    });
    const proxyCode = `
      async function getStreams() {
        await fetch('https://hubcloud.cx/file');
        await fetch('https://example.com/file');
        return [];
      }
      module.exports = { getStreams };
    `;

    const loaded = await loadScraper({
      entry,
      code: proxyCode,
      tmdbApiKey: null,
      envSettings: {},
      fetchTimeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      resolveProxyDispatcher: (url) => (url.includes('hubcloud.cx') ? dispatcher : undefined),
    });

    await loaded.getStreams(1, 'movie');
    expect(seen[0]?.dispatcher).toBe(dispatcher);
    expect(seen[1]?.dispatcher).toBeUndefined();
  });
});
