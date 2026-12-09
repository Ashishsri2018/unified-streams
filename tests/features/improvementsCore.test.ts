import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBodyCapped } from '../../src/core/cappedBody.js';
import { JsonConfigStore } from '../../src/core/jsonConfigStore.js';
import { ManifestProxyStore, findManifestProxyEntry } from '../../src/core/manifestProxyConfig.js';
import { ProviderOverridesStore } from '../../src/core/providerOverrides.js';
import { redactObject } from '../../src/core/redact.js';
import { createRuntimeConfigStore } from '../../src/core/runtimeConfig.js';
import { inferResolution, parseSizeBytes } from '../../src/core/streamQuality.js';
import { normalizeSubtitleLanguage, normalizeSubtitlesTrackList } from '../../src/core/subtitles.js';

const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'us-core-'));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('improvements: core correctness', () => {
  it('subtitle prototype lookup and string-track default', () => {
    expect(normalizeSubtitleLanguage('constructor')).toBe('unknown');
    expect(normalizeSubtitleLanguage('toString')).toBe('unknown');
    const tracks = normalizeSubtitlesTrackList(['https://sub.test/a.vtt'], 'p');
    expect(tracks[0]?.lang).toBe('unknown');
  });

  it('fps-suffixed resolutions and thousands-separated sizes', () => {
    expect(inferResolution('Movie 720p60')).toBe(720);
    expect(inferResolution('Movie 1080p30fps')).toBe(1080);
    expect(parseSizeBytes('File 1,500 MB')).toBe(1500 * 1024 ** 2);
    expect(parseSizeBytes('Size: 1,5 GiB')).toBe(Math.round(1.5 * 1024 ** 3));
  });

  it('redacts substring credential keys', () => {
    const out = redactObject({
      uiToken: 'x',
      febboxCookie: 'y',
      t_hash_t: 'z',
      debridApiKey: 'k',
      kartoonsToken: 't',
      count: 3,
    }) as Record<string, unknown>;
    expect(out.uiToken).toBe('[REDACTED]');
    expect(out.febboxCookie).toBe('[REDACTED]');
    expect(out.t_hash_t).toBe('[REDACTED]');
    expect(out.debridApiKey).toBe('[REDACTED]');
    expect(out.kartoonsToken).toBe('[REDACTED]');
    expect(out.count).toBe(3);
  });

  it('capped reader rejects oversized chunked bodies', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(600)));
        controller.enqueue(new TextEncoder().encode('y'.repeat(600)));
        controller.close();
      },
    });
    const res = new Response(stream);
    expect(await readBodyCapped(res, 1000)).toBeNull();
    const ok = new Response('{"a":1}');
    expect(await readBodyCapped(ok, 1000)).toBe('{"a":1}');
  });

  it('corrupt json config does not block reseeding', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'cfg.json');
    fs.writeFileSync(file, '{not json');
    const store = new JsonConfigStore({
      filePath: file,
      fields: ['a'],
      warningLabel: 'test',
      parse: (raw) => raw as never,
      normalize: (_f, v) => v ?? null,
    });
    store.load();
    expect(store.hasFile()).toBe(false);
  });

  it('runtime replaceFromRemote drops schema-invalid values', () => {
    const store = createRuntimeConfigStore({ dataDir: tmpDir() });
    store.load();
    store.replaceFromRemote({
      segmentProxyTokenTtlMs: -5,
      cloudflareWorkerUrl: 'not-a-url',
      residentialProxyUrl: 'http://user:pass@169.254.169.254/foo?x=1',
      logSink: 'cloudflare',
      manifestProxyTokenTtlMs: 7200000,
    });
    const values = store.get().values;
    expect(values.segmentProxyTokenTtlMs).toBeUndefined();
    expect(values.cloudflareWorkerUrl).toBeUndefined();
    expect(values.residentialProxyUrl).toBeUndefined();
    expect(values.logSink).toBe('cloudflare');
    expect(values.manifestProxyTokenTtlMs).toBe(7200000);
  });

  it('signed proxy URLs over 2048 chars still match entries', () => {
    const store = new ManifestProxyStore({ filePath: path.join(tmpDir(), 'mp.json') });
    const longUrl = `https://moon.goldenkite.top/${'a'.repeat(2100)}.m3u8`;
    expect(findManifestProxyEntry(longUrl, store.getEntries())?.id).toBe('vidy-moon');
  });

  it('one bad manifest-proxy entry does not wipe the rest on load', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'mp.json');
    fs.writeFileSync(file, JSON.stringify({
      version: 3,
      entries: [
        { id: 'bad', match: 'http://insecure.example/', mode: 'manifest', enabled: true, headers: {}, createdAt: 'x', updatedAt: 'x' },
        { id: 'good', match: 'https://cdn.example.com/', mode: 'manifest', enabled: true, headers: {}, createdAt: 'x', updatedAt: 'x' },
      ],
    }));
    const store = new ManifestProxyStore({ filePath: file });
    store.load();
    expect(store.get().entries.map((e) => e.id)).toEqual(['good']);
  });

  it('one bad provider override does not wipe the rest on load; setOverride validates', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'overrides.json');
    fs.writeFileSync(file, JSON.stringify({
      version: 2,
      fleets: { sa7: { goodone: false, 'bad id!': true }, nuvio: { other: 'yes' }, vega: {} },
    }));
    const store = new ProviderOverridesStore({ filePath: file });
    store.load();
    expect(store.getFleet('sa7')).toEqual({ goodone: false });
    expect(store.getFleet('nuvio')).toEqual({});
    expect(() => store.setOverride('sa7', 'bad id!', true)).toThrow('invalid provider id');
  });
});
