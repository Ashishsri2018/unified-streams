import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createGatewayApp } from '../../src/addon/app.js';
import { GatewayStreamCache } from '../../src/core/cache.js';
import type { StreamHandlerContext } from '../../src/addon/stream.js';
import type { WorkerClient } from '../../src/core/workerClient.js';
import { createProviderOverridesStore } from '../../src/core/providerOverrides.js';
import {
  createManifestProxyStore,
  findManifestProxyEntry,
  type ManifestProxyEntry,
  type ManifestProxyStore,
} from '../../src/core/manifestProxyConfig.js';
import {
  rewriteManifest,
  rewriteManifestStreamUrl,
  rewriteForcedProxyStreamUrl,
  signManifestProxyToken,
  signSegmentProxyToken,
  verifyManifestProxyToken,
  type ManifestProxyRuntime,
} from '../../src/addon/manifestProxy.js';
import { mergeAndFilterStreams } from '../../src/addon/merge.js';
import type { StremioStream } from '../../src/addon/filters.js';

const SECRET = 'test-secret-value';
const TTL = 6 * 60 * 60 * 1000;
const BASE = 'https://gateway.example';

function tempStore(): { dir: string; store: ManifestProxyStore; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-proxy-test-'));
  const store = createManifestProxyStore({ dataDir: dir });
  store.load();
  return { dir, store, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function sun2Entry(store: ManifestProxyStore): ManifestProxyEntry {
  const entry = store.getEntries().find((item) => item.id === 'vidy-sun2');
  if (!entry) throw new Error('vidy-sun2 default entry is missing');
  return entry;
}

function decodeToken(url: string): Record<string, unknown> {
  const token = new URL(url).searchParams.get('t') ?? '';
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf-8')) as Record<
    string,
    unknown
  >;
}

function runtime(store: ManifestProxyStore, overrides: Partial<ManifestProxyRuntime> = {}): ManifestProxyRuntime {
  return {
    secret: SECRET,
    ttlMs: TTL,
    store,
    lookupHost: async () => ['93.184.216.34'],
    ...overrides,
  };
}

const FILTERS = {
  minRes: null,
  maxRes: null,
  includeUnknownRes: true,
  maxSizeGB: null,
  includeUnknownSize: true,
  subtitleMode: 'all' as const,
  subtitleLangs: [],
  includeUnknownSubtitleLang: true,
};

function makeApp(
  store: ManifestProxyStore,
  proxyRuntime: ManifestProxyRuntime,
  adminToken?: string,
  remote?: { isConfigured: () => boolean; save: ReturnType<typeof vi.fn> },
) {
  const overridesStore = createProviderOverridesStore({ dataDir: path.dirname(store.getFilePath()) });
  overridesStore.load();
  const ctx: StreamHandlerContext = {
    cache: new GatewayStreamCache(),
    workers: {} as Record<'sa7' | 'nuvio' | 'vega', WorkerClient>,
    addonVersion: '1.0.0',
    policyVersion: '0',
    maxStreams: 1000,
    globalDeadlineMs: 12000,
    workerTimeoutMs: 10000,
    publicBaseUrl: BASE,
    manifestProxy: proxyRuntime,
    ...(adminToken ? { adminToken, overridesStore } : {}),
    ...(remote ? { remoteSettings: remote as never } : {}),
  };
  return createGatewayApp(ctx, Date.now());
}

async function login(app: ReturnType<typeof makeApp>): Promise<string> {
  const response = await request(app).post('/admin/login').type('form').send({ token: 'admin' });
  return response.headers['set-cookie']?.[0] ?? '';
}

describe('manifest proxy tokens and rewrite', () => {
  it('signs and verifies tokens, rejecting tampering and expiry', () => {
    const now = 1_700_000_000_000;
    const token = signManifestProxyToken('https://moon.goldenkite.top/a.m3u8', SECRET, TTL, now);
    expect(verifyManifestProxyToken(token, SECRET, now + 1000)).toEqual({
      url: 'https://moon.goldenkite.top/a.m3u8',
      exp: now + TTL,
    });
    expect(verifyManifestProxyToken(token, SECRET, now + TTL + 1)).toBeNull();
    expect(verifyManifestProxyToken(`${token}x`, SECRET, now)).toBeNull();
    expect(verifyManifestProxyToken(token, 'wrong-secret', now)).toBeNull();
    expect(verifyManifestProxyToken('not-a-token', SECRET, now)).toBeNull();
    expect(verifyManifestProxyToken('', SECRET, now)).toBeNull();

    const [body, signature] = token.split('.');
    const tampered = `${body.slice(0, -2)}aa.${signature}`;
    expect(verifyManifestProxyToken(tampered, SECRET, now)).toBeNull();
  });

  it('carries sanitized provider headers in manifest tokens', () => {
    const now = 1_700_000_000_000;
    const headers = {
      Referer: 'https://provider.example/',
      'X-Provider-Token': 'abc',
      Host: 'evil.example',
      Cookie: 'session=secret',
      Authorization: 'Bearer secret',
      'Proxy-Authorization': 'Basic c2VjcmV0',
      'X-Injected': 'ok\r\nX-Bad: yes',
      'X-Too-Long': 'x'.repeat(1025),
    };
    const token = signManifestProxyToken(
      'https://moon.goldenkite.top/a.m3u8',
      SECRET,
      TTL,
      now,
      headers,
    );
    expect(verifyManifestProxyToken(token, SECRET, now + 1000)).toEqual({
      url: 'https://moon.goldenkite.top/a.m3u8',
      exp: now + TTL,
      headers: {
        Referer: 'https://provider.example/',
        'X-Provider-Token': 'abc',
      },
    });
  });

  it('canonicalizes trailing-dot hosts when signing tokens', () => {
    const now = 1_700_000_000_000;
    const manifestToken = signManifestProxyToken(
      'https://moon.goldenkite.top./a.m3u8',
      SECRET,
      TTL,
      now,
    );
    expect(verifyManifestProxyToken(manifestToken, SECRET, now)?.url).toBe(
      'https://moon.goldenkite.top/a.m3u8',
    );

    const { store, cleanup } = tempStore();
    try {
      const segmentUrl = signSegmentProxyToken(
        'https://sun2.warmsquare.top./seg/1.ts',
        sun2Entry(store),
        BASE,
        SECRET,
        TTL,
        now,
      );
      expect(decodeToken(segmentUrl)).toMatchObject({
        u: 'https://sun2.warmsquare.top/seg/1.ts',
      });
    } finally {
      cleanup();
    }
  });

  it('embeds compact look-ahead hints for upcoming media segments in segment tokens', () => {
    const { store, cleanup } = tempStore();
    try {
      const now = 1_700_000_000_000;
      const source = [
        '#EXTM3U',
        '#EXT-X-MAP:URI="init/init.mp4"',
        '#EXTINF:6,',
        'seg/1.ts',
        '#EXTINF:6,',
        'seg/2.ts',
        '#EXTINF:6,',
        'seg/3.ts',
        '#EXTINF:6,',
        'seg/4.ts',
        '#EXT-X-ENDLIST',
        '',
      ].join('\n');
      const output = rewriteManifest(
        source,
        'https://sun2.warmsquare.top/r6/master.m3u8',
        BASE,
        SECRET,
        TTL,
        now,
        {
          entry: sun2Entry(store),
          baseUrl: 'https://segments.example',
          secret: SECRET,
          ttlMs: TTL,
          now,
        },
      );
      const lines = output.split('\n');
      const segmentPayload = (index: number): { u: string; n?: Array<{ o: number; s: string }> } => {
        const token = new URL(lines[index] ?? '').searchParams.get('t') ?? '';
        return JSON.parse(
          Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf-8'),
        ) as { u: string; n?: Array<{ o: number; s: string }> };
      };
      const hintUrls = (payload: { u: string; n?: Array<{ o: number; s: string }> }): string[] =>
        (payload.n ?? []).map((hint) => payload.u.slice(0, hint.o) + hint.s);

      const first = segmentPayload(3);
      expect(first.u).toBe('https://sun2.warmsquare.top/r6/seg/1.ts');
      expect(first.n?.[0]).toEqual({ o: 'https://sun2.warmsquare.top/r6/seg/'.length, s: '2.ts' });
      expect(hintUrls(first)).toEqual([
        'https://sun2.warmsquare.top/r6/seg/2.ts',
        'https://sun2.warmsquare.top/r6/seg/3.ts',
      ]);
      expect(hintUrls(segmentPayload(5))).toEqual(['https://sun2.warmsquare.top/r6/seg/4.ts']);
      expect(hintUrls(segmentPayload(7))).toEqual([]);
      expect(segmentPayload(9).n).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it('skips invalid segment prefetch targets and drops oversized hints', () => {
    const { store, cleanup } = tempStore();
    try {
      const entry = sun2Entry(store);
      const current = 'https://sun2.warmsquare.top/r6/seg/1.ts';
      const url = signSegmentProxyToken(
        current,
        entry,
        BASE,
        SECRET,
        TTL,
        Date.now(),
        entry.headers,
        [
          current,
          'http://sun2.warmsquare.top/r6/seg/2.ts',
          'https://user:pass@sun2.warmsquare.top/r6/seg/3.ts',
          'https://sun2.warmsquare.top:8443/r6/seg/4.ts',
          'https://sun2.warmsquare.top/r6/seg/5.ts',
          'https://sun2.warmsquare.top/r6/seg/6.ts',
          'https://sun2.warmsquare.top/r6/seg/7.ts',
        ],
      );
      const payload = decodeToken(url);
      expect(payload.u).toBe(current);
      expect(
        (payload.n as Array<{ o: number; s: string }>).map(
          (hint) => current.slice(0, hint.o) + hint.s,
        ),
      ).toEqual([
        'https://sun2.warmsquare.top/r6/seg/5.ts',
        'https://sun2.warmsquare.top/r6/seg/6.ts',
      ]);

      const paddedHeaders = { Referer: 'https://www.vidy.st/', 'X-Pad': 'x'.repeat(1600) };
      const longCurrent = `https://sun2.warmsquare.top/r6/${'a'.repeat(4000)}.ts`;
      const longNext = `https://sun2.warmsquare.top/zz/${'b'.repeat(4000)}.ts`;
      const now = 1_700_000_000_000;
      const unhinted = signSegmentProxyToken(
        longCurrent,
        entry,
        BASE,
        SECRET,
        TTL,
        now,
        paddedHeaders,
      );
      expect(decodeToken(unhinted).u).toBe(longCurrent);
      const hinted = signSegmentProxyToken(
        longCurrent,
        entry,
        BASE,
        SECRET,
        TTL,
        now,
        paddedHeaders,
        [longNext],
      );
      expect(decodeToken(hinted).n).toBeUndefined();
      expect(hinted).toBe(unhinted);
    } finally {
      cleanup();
    }
  });

  it('rewrites master and media playlists, keeping segments direct', () => {
    const source = [
      '#EXTM3U',
      '# master comment',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="audio/index.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1000',
      'video/index.m3u8',
      '#EXT-X-MAP:URI="init/init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/key.bin"',
      '#EXTINF:6.0,',
      'segments/1.ts',
      '#EXT-X-ENDLIST',
      '',
    ].join('\r\n');

    const output = rewriteManifest(
      source,
      'https://moon.goldenkite.top/master.m3u8',
      BASE,
      SECRET,
      TTL,
      1_700_000_000_000,
    );
    const lines = output.split('\n');
    expect(lines[0]).toBe('#EXTM3U');
    expect(lines[1]).toBe('# master comment');
    expect(lines[2]).toContain('URI="https://gateway.example/proxy/manifest?t=');
    expect(lines[4]).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
    expect(lines[5]).toBe('#EXT-X-MAP:URI="https://moon.goldenkite.top/init/init.mp4"');
    expect(lines[6]).toBe('#EXT-X-KEY:METHOD=AES-128,URI="https://moon.goldenkite.top/keys/key.bin"');
    expect(lines[8]).toBe('https://moon.goldenkite.top/segments/1.ts');
    expect(output).not.toContain('\r');

    const childToken = new URL(lines[4]).searchParams.get('t') ?? '';
    expect(verifyManifestProxyToken(childToken, SECRET, 1_700_000_000_000)?.url).toBe(
      'https://moon.goldenkite.top/video/index.m3u8',
    );
  });

  it('propagates provider headers to nested playlist tokens', () => {
    const now = 1_700_000_000_000;
    const headers = {
      Referer: 'https://provider.example/',
      'X-Provider-Token': 'abc',
    };
    const output = rewriteManifest(
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nvideo/index.m3u8\n',
      'https://moon.goldenkite.top/master.m3u8',
      BASE,
      SECRET,
      TTL,
      now,
      undefined,
      headers,
    );
    const childUrl = output.split('\n')[2];
    expect(verifyManifestProxyToken(new URL(childUrl).searchParams.get('t') ?? '', SECRET, now)).toEqual(
      {
        url: 'https://moon.goldenkite.top/video/index.m3u8',
        exp: now + TTL,
        headers,
      },
    );
  });

  it('proxies an extensionless child URI after EXT-X-STREAM-INF', () => {
    const output = rewriteManifest(
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchild\n',
      'https://moon.goldenkite.top/master.m3u8',
      BASE,
      SECRET,
      TTL,
    );
    expect(output).toContain('https://gateway.example/proxy/manifest?t=');
  });

  it('proxies an inline EXT-X-STREAM-INF URI and does not consume the next segment line', () => {
    const output = rewriteManifest(
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,URI="video/index"\n#EXTINF:6,\nseg/1.ts\n',
      'https://moon.goldenkite.top/master.m3u8',
      BASE,
      SECRET,
      TTL,
    );
    const lines = output.split('\n');
    expect(lines[1]).toContain('URI="https://gateway.example/proxy/manifest?t=');
    expect(lines[3]).toBe('https://moon.goldenkite.top/seg/1.ts');
  });

  it('keeps bare .m3u8 lines on the gateway playlist proxy in full mode', () => {
    const { store, cleanup } = tempStore();
    try {
      const entry = sun2Entry(store);
      const now = 1_700_000_000_000;
      const output = rewriteManifest(
        '#EXTM3U\nvideo/index.m3u8\nseg/1.ts\n',
        'https://sun2.warmsquare.top/r6/master.m3u8',
        BASE,
        SECRET,
        TTL,
        now,
        { entry, baseUrl: BASE, secret: SECRET, ttlMs: TTL, now },
      );
      const lines = output.split('\n');
      expect(lines[1]).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
      expect(lines[2]).toMatch(/^https:\/\/gateway\.example\/proxy\/segment\?t=/);
    } finally {
      cleanup();
    }
  });

  it('rewrites I-frame and rendition playlist URIs but leaves parts direct', () => {
    const output = rewriteManifest(
      [
        '#EXTM3U',
        '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="iframe.m3u8"',
        '#EXT-X-RENDITION-REPORT:URI="rendition.m3u8"',
        '#EXT-X-PART:URI="part.mp4"',
        '',
      ].join('\n'),
      'https://moon.goldenkite.top/master.m3u8',
      BASE,
      SECRET,
      TTL,
    );
    const lines = output.split('\n');
    expect(lines[1]).toContain('URI="https://gateway.example/proxy/manifest?t=');
    expect(lines[2]).toContain('URI="https://gateway.example/proxy/manifest?t=');
    expect(lines[3]).toBe(
      '#EXT-X-PART:URI="https://moon.goldenkite.top/part.mp4"',
    );
  });

  it('domain-separates segment tokens and carries the signed entry match and headers', () => {
    const { store, cleanup } = tempStore();
    try {
      const now = 1_700_000_000_000;
      const entry = sun2Entry(store);
      expect(entry.mode).toBe('full');
      const url = signSegmentProxyToken(
        'https://sun2.warmsquare.top/seg/1.ts',
        entry,
        BASE,
        SECRET,
        TTL,
        now,
      );
      expect(url).toMatch(/^https:\/\/gateway\.example\/proxy\/segment\?t=/);
      const payload = decodeToken(url);
      expect(payload).toMatchObject({
        u: 'https://sun2.warmsquare.top/seg/1.ts',
        m: entry.match,
        h: entry.headers,
        k: 's',
        e: now + TTL,
      });
      expect(verifyManifestProxyToken(new URL(url).searchParams.get('t') ?? '', SECRET, now)).toBeNull();
      expect(() =>
        signSegmentProxyToken('https://sun2.warmsquare.top/seg/1.ts', entry, BASE, SECRET, TTL, now),
      ).not.toThrow();
    } finally {
      cleanup();
    }
  });

  it('rewrites full-mode media segments and init/part bytes but keeps child playlists on the gateway', () => {
    const { store, cleanup } = tempStore();
    try {
      const entry = sun2Entry(store);
      const source = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/child.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1000',
        'video/child',
        '#EXT-X-MAP:URI="init/init.mp4"',
        '#EXT-X-KEY:METHOD=AES-128,URI="keys/key.bin"',
        '#EXTINF:6.0,',
        'seg/1.ts',
        '#EXTINF:6.0,',
        'seg/extensionless',
        '#EXTINF:6.0,',
        'https://other.example/seg.ts',
        '#EXT-X-PART:URI="parts/p1.mp4"',
        '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="parts/p2.mp4"',
        '#EXT-X-ENDLIST',
        '',
      ].join('\r\n');
      const now = 1_700_000_000_000;
      const output = rewriteManifest(
        source,
        'https://sun2.warmsquare.top/r6/master.m3u8',
        BASE,
        SECRET,
        TTL,
        now,
        { entry, baseUrl: BASE, secret: SECRET, ttlMs: TTL, now },
      );
      const lines = output.split('\n');
      expect(lines[1]).toContain('URI="https://gateway.example/proxy/manifest?t=');
      expect(lines[3]).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
      expect(lines[4]).toContain('URI="https://gateway.example/proxy/segment?t=');
      expect(lines[5]).toBe('#EXT-X-KEY:METHOD=AES-128,URI="https://sun2.warmsquare.top/r6/keys/key.bin"');
      expect(lines[7]).toMatch(/^https:\/\/gateway\.example\/proxy\/segment\?t=/);
      expect(lines[9]).toMatch(/^https:\/\/gateway\.example\/proxy\/segment\?t=/);
      expect(lines[11]).toMatch(/^https:\/\/gateway\.example\/proxy\/segment\?t=/);
      expect(decodeToken(lines[11])).toMatchObject({
        u: 'https://other.example/seg.ts',
        m: 'https://other.example/',
      });
      expect(lines[12]).toContain('URI="https://gateway.example/proxy/segment?t=');
      expect(lines[13]).toContain('URI="https://gateway.example/proxy/segment?t=');
      expect(decodeToken(lines[7])).toMatchObject({
        u: 'https://sun2.warmsquare.top/r6/seg/1.ts',
        k: 's',
        m: entry.match,
      });
      expect(output).not.toContain('\r');
    } finally {
      cleanup();
    }
  });

  it('normalizes absolute segment URLs before the prefix check', () => {
    const { store, cleanup } = tempStore();
    try {
      const entry = sun2Entry(store);
      const output = rewriteManifest(
        '#EXTM3U\n#EXTINF:6,\nHTTPS://SUN2.WARMSQUARE.TOP/r6/./seg/1.ts\n',
        'https://sun2.warmsquare.top/r6/master.m3u8',
        BASE,
        SECRET,
        TTL,
        undefined,
        { entry, baseUrl: BASE, secret: SECRET, ttlMs: TTL },
      );
      const lines = output.split('\n');
      expect(lines[2]).toMatch(/^https:\/\/gateway\.example\/proxy\/segment\?t=/);
      expect(decodeToken(lines[2])).toMatchObject({
        u: 'https://sun2.warmsquare.top/r6/seg/1.ts',
        k: 's',
      });
    } finally {
      cleanup();
    }
  });

  it('leaves segments direct in manifest mode and rejects entries with oversized tokens', () => {
    const { store, cleanup } = tempStore();
    try {
      const manifestEntry = store.getEntries().find((item) => item.id === 'vidy-moon');
      if (!manifestEntry) throw new Error('vidy-moon default entry is missing');
      const source = '#EXTM3U\n#EXTINF:6,\nseg/1.ts\n';
      const manifestOutput = rewriteManifest(
        source,
        'https://moon.goldenkite.top/master.m3u8',
        BASE,
        SECRET,
        TTL,
        undefined,
        { entry: manifestEntry, baseUrl: BASE, secret: SECRET, ttlMs: TTL },
      );
      expect(manifestOutput).toContain('https://moon.goldenkite.top/seg/1.ts');
      expect(manifestOutput).not.toContain('/proxy/segment');

      const oversized: ManifestProxyEntry = {
        ...sun2Entry(store),
        headers: {
          'X-Big-1': 'x'.repeat(990),
          'X-Big-2': 'x'.repeat(990),
          'X-Big-3': 'x'.repeat(990),
          'X-Big-4': 'x'.repeat(990),
        },
      };
      const longSegment = `${oversized.match}${'a'.repeat(3950)}.ts`;
      expect(() =>
        signSegmentProxyToken(longSegment, oversized, BASE, SECRET, TTL),
      ).toThrow(/too long/);
      expect(
        rewriteManifest(
          `#EXTM3U\n#EXTINF:6,\n${longSegment}\n`,
          'https://sun2.warmsquare.top/master.m3u8',
          BASE,
          SECRET,
          TTL,
          undefined,
          { entry: oversized, baseUrl: BASE, secret: SECRET, ttlMs: TTL },
        ),
      ).toContain(longSegment);
    } finally {
      cleanup();
    }
  });

  it('finds full entries for signed segment URLs longer than the config URL limit', () => {
    const { store, cleanup } = tempStore();
    try {
      const entries = store.getEntries();
      const longUrl = `https://sun2.warmsquare.top/${'a'.repeat(2100)}.ts`;
      // Default limit now covers signed-token URLs (4096), not just entry prefixes.
      expect(findManifestProxyEntry(longUrl, entries)).toMatchObject({ id: 'vidy-sun2' });
      expect(findManifestProxyEntry(longUrl, entries, { mode: 'full', maxUrlLength: 4096 })).toMatchObject(
        { id: 'vidy-sun2' },
      );
      expect(findManifestProxyEntry(longUrl, entries, { mode: 'manifest', maxUrlLength: 4096 })).toBeNull();
      const tooLongUrl = `https://sun2.warmsquare.top/${'a'.repeat(4100)}.ts`;
      expect(findManifestProxyEntry(tooLongUrl, entries)).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('rewrites only matching stream URLs after merge and preserves hints', () => {
    const { store, cleanup } = tempStore();
    try {
      const matching: StremioStream = {
        name: 'Vidy',
        title: 'Vidy 1080p',
        url: 'https://moon.goldenkite.top/master.m3u8?token=abc',
        behaviorHints: {
          proxyHeaders: { request: { Referer: 'https://www.vidy.st/' } },
          notWebReady: true,
        },
      };
      const other: StremioStream = {
        name: 'Other',
        url: 'https://example.com/video.mp4',
      };
      const external: StremioStream = {
        name: 'External',
        externalUrl: 'https://moon.goldenkite.top/page',
      };
      const merged = mergeAndFilterStreams(
        [{ fleet: 'nuvio', streams: [matching, other, external] }],
        FILTERS,
        100,
        { baseUrl: BASE, secret: SECRET, ttlMs: TTL, store },
      );
      const byName = Object.fromEntries(merged.map((stream) => [stream.name, stream]));
      expect(byName['📠 Vidy']?.url).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
      expect(decodeToken(byName['📠 Vidy']?.url ?? '')).toMatchObject({
        h: { Referer: 'https://www.vidy.st/' },
      });
      expect(byName['📠 Vidy']?.behaviorHints).toMatchObject({
        proxyHeaders: { request: { Referer: 'https://www.vidy.st/' } },
        notWebReady: true,
      });
      expect(byName.Other.url).toBe('https://example.com/video.mp4');
      expect(byName.External.externalUrl).toBe('https://moon.goldenkite.top/page');

      const direct = rewriteManifestStreamUrl(matching, {
        baseUrl: BASE,
        secret: SECRET,
        ttlMs: TTL,
        store,
      });
      expect(direct.url).not.toBe(matching.url);
      expect(rewriteManifestStreamUrl(other, {
        baseUrl: BASE,
        secret: SECRET,
        ttlMs: TTL,
        store,
      })).toBe(other);
    } finally {
      cleanup();
    }
  });

  it('rewrites Origin/worker-gated streams without a store entry and leaves others direct', () => {
    const { store, cleanup } = tempStore();
    try {
      const gated: StremioStream = {
        name: 'VidRock',
        url: 'https://cdn.example.xyz/tv/abc/bigtits.m3u8',
        behaviorHints: {
          proxyHeaders: {
            request: {
              Referer: 'https://vidrock.net/',
              Origin: 'https://vidrock.net',
              'User-Agent': 'Chrome/137',
            },
          },
          notWebReady: true,
        },
      };
      const plain: StremioStream = {
        name: 'Plain',
        url: 'https://example.com/video.m3u8',
        behaviorHints: { proxyHeaders: { request: { Referer: 'https://example.com/' } } },
      };
      const external: StremioStream = {
        name: 'Ext',
        externalUrl: 'https://cdn.example.xyz/page',
        behaviorHints: { proxyHeaders: { request: { Origin: 'https://vidrock.net' } } },
      };
      const opts = { baseUrl: BASE, secret: SECRET, ttlMs: TTL, store };

      const rewritten = rewriteForcedProxyStreamUrl(gated, opts);
      expect(rewritten.url).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
      expect(decodeToken(rewritten.url ?? '')).toMatchObject({
        u: 'https://cdn.example.xyz/tv/abc/bigtits.m3u8',
        h: { Origin: 'https://vidrock.net', Referer: 'https://vidrock.net/' },
      });
      expect(rewriteForcedProxyStreamUrl(plain, opts)).toBe(plain);
      expect(rewriteForcedProxyStreamUrl(external, opts)).toBe(external);

      // Workers.dev HLS utilities 403 non-browser UAs; streamed UA headers
      // alone must trigger the forced rewrite (no Origin involved).
      const workerGated: StremioStream = {
        name: 'Quinox.',
        url: 'https://web-utils.example.workers.dev/hls/eyJ1IjoiYSJ9/master.m3u8',
        behaviorHints: {
          proxyHeaders: { request: { 'User-Agent': 'Chrome/157' } },
          notWebReady: true,
        },
      };
      const workerRewritten = rewriteForcedProxyStreamUrl(workerGated, opts);
      expect(workerRewritten.url).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
      expect(decodeToken(workerRewritten.url ?? '')).toMatchObject({
        u: 'https://web-utils.example.workers.dev/hls/eyJ1IjoiYSJ9/master.m3u8',
        h: { 'User-Agent': 'Chrome/157' },
      });
      // Already-proxied URLs are not double-wrapped.
      expect(rewriteForcedProxyStreamUrl(rewritten, opts).url).toBe(rewritten.url);

      const merged = mergeAndFilterStreams(
        [{ fleet: 'sa7', streams: [gated, plain] }],
        FILTERS,
        100,
        opts,
      );
      const byName = Object.fromEntries(merged.map((stream) => [stream.name, stream]));
      expect(byName['📠 VidRock']?.url).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
      expect(byName['📠 Plain']?.url).toBe('https://example.com/video.m3u8');
    } finally {
      cleanup();
    }
  });

  it('does not force-proxy non-playlist media URLs, but still proxies token endpoints', () => {
    const { store, cleanup } = tempStore();
    try {
      const opts = { baseUrl: BASE, secret: SECRET, ttlMs: TTL, store };
      const gated = (url: string): StremioStream => ({
        name: 'VidRock',
        url,
        behaviorHints: {
          proxyHeaders: { request: { Origin: 'https://vidrock.net' } },
          notWebReady: true,
        },
      });
      for (const url of [
        'https://cdn.example.com/movie.mp4',
        'https://cdn.example.com/movie.mkv?token=abc',
        'https://cdn.example.com/manifest.mpd',
        'https://cdn.example.com/segment.ts',
      ]) {
        expect(rewriteForcedProxyStreamUrl(gated(url), opts).url).toBe(url);
      }
      for (const url of [
        'https://cdn.example.com/master.m3u8',
        'https://cdn.example.com/hls/token/master.m3u8',
        'https://cdn.example.com/range/abc123token',
        'https://cdn.example.com/stream2/some-id/tokenvalue',
      ]) {
        expect(rewriteForcedProxyStreamUrl(gated(url), opts).url).toMatch(
          /^https:\/\/gateway\.example\/proxy\/manifest\?t=/,
        );
      }
      // Entry-matched hosts are exempt from the guard (known playlist
      // hosts, including extensionless Vidy token URLs).
      expect(
        rewriteManifestStreamUrl(gated('https://moon.goldenkite.top/vd/tokenvalue'), opts).url,
      ).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
    } finally {
      cleanup();
    }
  });
});

describe('manifest proxy route', () => {
  it('serves a rewritten playlist with no-store and CORS headers', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(async () =>
        new Response(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\n#EXTINF:6,\nseg.ts\n',
          { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } },
        ),
      );
      const app = makeApp(store, runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch }));
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/vnd.apple.mpegurl');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['access-control-allow-origin']).toBe('*');
      expect(response.text).toContain('URI="https://gateway.example/proxy/manifest?t=');
      expect(response.text).toContain('https://moon.goldenkite.top/seg.ts');
      expect(fetchImpl).toHaveBeenCalledWith(
        'https://moon.goldenkite.top/master.m3u8',
        expect.objectContaining({
          headers: expect.objectContaining({ Referer: 'https://www.vidy.st/' }),
          redirect: 'manual',
        }),
      );
    } finally {
      cleanup();
    }
  });

  it('rewrites full-mode segments only when a segment proxy is configured', async () => {
    const { store, cleanup } = tempStore();
    try {
      const playlistToken = signManifestProxyToken(
        'https://sun2.warmsquare.top/r6/master.m3u8',
        SECRET,
        TTL,
      );
      const path = `/proxy/manifest?t=${encodeURIComponent(playlistToken)}`;
      const fetchImpl = vi.fn(async () =>
        new Response('#EXTM3U\n#EXTINF:6,\nseg/1.ts\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        }),
      );

      const proxied = makeApp(
        store,
        runtime(store, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          segmentProxy: { baseUrl: 'https://segments.example', ttlMs: 3_600_000 },
        }),
      );
      const withProxy = await request(proxied).get(path);
      expect(withProxy.status).toBe(200);
      expect(withProxy.text).toContain('https://segments.example/proxy/segment?t=');
      expect(fetchImpl).toHaveBeenCalledWith(
        'https://sun2.warmsquare.top/r6/master.m3u8',
        expect.objectContaining({
          headers: expect.objectContaining({ Referer: 'https://www.vidy.st/' }),
        }),
      );

      const direct = makeApp(store, runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch }));
      const withoutProxy = await request(direct).get(path);
      expect(withoutProxy.status).toBe(200);
      expect(withoutProxy.text).toContain('https://sun2.warmsquare.top/r6/seg/1.ts');
      expect(withoutProxy.text).not.toContain('/proxy/segment');
    } finally {
      cleanup();
    }
  });

  it('signs cross-host segments of origin-root full entries with their own origin prefix', async () => {
    const { store, cleanup } = tempStore();
    try {
      const segmentRuntime = { segmentProxy: { baseUrl: 'https://segments.example', ttlMs: 3_600_000 } };

      const fetchImpl = vi.fn(
        async () =>
          new Response(
            [
              '#EXTM3U',
              '#EXT-X-VERSION:3',
              '#EXTINF:4,',
              'https://sun2.warmsquare.top/res/seg1.ts',
              '#EXTINF:4,',
              'https://other-cdn.example.net/seg/seg2.ts',
              '#EXTINF:4,',
              'http://other-cdn.example.net/seg/seg3.ts',
              '#EXT-X-ENDLIST',
              '',
            ].join('\n'),
            { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } },
          ),
      );
      const token = signManifestProxyToken('https://sun2.warmsquare.top/r6/master.m3u8', SECRET, TTL);
      const app = makeApp(
        store,
        runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch, ...segmentRuntime }),
      );
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(200);
      const lines = response.text.split('\n');
      const seg1 = lines[3] ?? '';
      const seg2 = lines[5] ?? '';
      const seg3 = lines[7] ?? '';
      expect(seg1).toContain('https://segments.example/proxy/segment?t=');
      expect(decodeToken(seg1)).toMatchObject({
        u: 'https://sun2.warmsquare.top/res/seg1.ts',
        m: 'https://sun2.warmsquare.top/',
        k: 's',
      });
      expect(seg2).toContain('https://segments.example/proxy/segment?t=');
      expect(decodeToken(seg2)).toMatchObject({
        u: 'https://other-cdn.example.net/seg/seg2.ts',
        m: 'https://other-cdn.example.net/',
        h: { Referer: 'https://www.vidy.st/' },
      });
      expect(seg3).toBe('http://other-cdn.example.net/seg/seg3.ts');

      // Path-pinned entries keep their confinement: cross-host and
      // outside-prefix segments stay direct.
      store.add({
        match: 'https://pinned.example.com/res/',
        mode: 'full',
        headers: { Referer: 'https://www.vidy.st/' },
      });
      const pinnedFetch = vi.fn(
        async () =>
          new Response(
            [
              '#EXTM3U',
              '#EXTINF:4,',
              'https://pinned.example.com/res/inside.ts',
              '#EXTINF:4,',
              'https://pinned.example.com/other/outside.ts',
              '#EXTINF:4,',
              'https://other-cdn.example.net/seg2.ts',
              '#EXT-X-ENDLIST',
              '',
            ].join('\n'),
            { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } },
          ),
      );
      const pinnedToken = signManifestProxyToken(
        'https://pinned.example.com/res/master.m3u8',
        SECRET,
        TTL,
      );
      const pinnedApp = makeApp(
        store,
        runtime(store, { fetchImpl: pinnedFetch as unknown as typeof fetch, ...segmentRuntime }),
      );
      const pinned = await request(pinnedApp).get(
        `/proxy/manifest?t=${encodeURIComponent(pinnedToken)}`,
      );
      expect(pinned.status).toBe(200);
      const pinnedLines = pinned.text.split('\n');
      const inside = pinnedLines[2] ?? '';
      expect(inside).toContain('https://segments.example/proxy/segment?t=');
      const insidePayload = decodeToken(inside) as unknown as {
        u: string;
        m: string;
        n?: Array<{ o: number; s: string }>;
      };
      expect(insidePayload).toMatchObject({ m: 'https://pinned.example.com/res/' });
      const hints = (insidePayload.n ?? []).map(
        (hint) => insidePayload.u.slice(0, hint.o) + hint.s,
      );
      expect(hints).not.toContain('https://pinned.example.com/other/outside.ts');
      expect(hints).not.toContain('https://other-cdn.example.net/seg2.ts');
      expect(pinned.text).toContain('https://other-cdn.example.net/seg2.ts');
      expect(pinned.text).toContain('https://pinned.example.com/other/outside.ts');
      expect(pinned.text).toContain('https://other-cdn.example.net/seg2.ts');
    } finally {
      cleanup();
    }
  });

  it('merges token headers with manual entry headers and forwards them to segments', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(async () =>
        new Response(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/child.m3u8"\n#EXTINF:6,\nseg/1.ts\n',
          { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } },
        ),
      );
      const token = signManifestProxyToken(
        'https://sun2.warmsquare.top/r6/master.m3u8',
        SECRET,
        TTL,
        Date.now(),
        {
          Referer: 'https://auto.example/',
          'X-Provider-Token': 'abc',
          Host: 'evil.example',
          Cookie: 'session=secret',
        },
      );
      const app = makeApp(
        store,
        runtime(store, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          segmentProxy: { baseUrl: 'https://segments.example', ttlMs: 3_600_000 },
        }),
      );
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(200);

      const call = fetchImpl.mock.calls[0] as [string, RequestInit];
      const requestHeaders = call[1].headers as Record<string, string>;
      expect(requestHeaders).toMatchObject({
        Referer: 'https://www.vidy.st/',
        'X-Provider-Token': 'abc',
      });
      expect(requestHeaders).not.toHaveProperty('Host');
      expect(requestHeaders).not.toHaveProperty('Cookie');

      const childLine = response.text.split('\n')[1];
      const childUrl = /URI="([^"]+)"/.exec(childLine)?.[1] ?? '';
      expect(decodeToken(childUrl).h).toEqual({
        Referer: 'https://auto.example/',
        'X-Provider-Token': 'abc',
      });

      const segmentUrl = response.text.split('\n')[3];
      expect(decodeToken(segmentUrl)).toMatchObject({
        h: {
          Referer: 'https://www.vidy.st/',
          'X-Provider-Token': 'abc',
        },
      });
    } finally {
      cleanup();
    }
  });

  it('returns HEAD status without a body', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(async () =>
        new Response('#EXTM3U\n', {
          status: 200,
          headers: { 'content-type': 'application/x-mpegURL' },
        }),
      );
      const app = makeApp(store, runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch }));
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      const response = await request(app).head(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(200);
      expect(response.text).toBeFalsy();
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('rejects missing, invalid, and expired tokens; unlisted hosts pass by token', async () => {
    const { store, cleanup } = tempStore();
    try {
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }));
      const missing = await request(app).get('/proxy/manifest');
      expect(missing.status).toBe(400);
      expect(missing.headers['cache-control']).toBe('no-store');
      expect(missing.headers['access-control-allow-origin']).toBe('*');
      const invalid = await request(app).get('/proxy/manifest?t=garbage');
      expect(invalid.status).toBe(403);
      expect(invalid.headers['access-control-allow-origin']).toBe('*');

      const expired = signManifestProxyToken(
        'https://moon.goldenkite.top/master.m3u8',
        SECRET,
        TTL,
        Date.now() - TTL - 1000,
      );
      expect((await request(app).get(`/proxy/manifest?t=${encodeURIComponent(expired)}`)).status).toBe(403);
    } finally {
      cleanup();
    }
  });

  it('serves unlisted hosts by signed token with the token headers (key access)', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(
        async () =>
          new Response('#EXTM3U\n#EXT-X-ENDLIST\n', {
            status: 200,
            headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          }),
      );
      const app = makeApp(store, runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch }));
      const token = signManifestProxyToken('https://evil.example/master.m3u8', SECRET, TTL, Date.now(), {
        Origin: 'https://provider.example',
        Referer: 'https://provider.example/',
      });
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(200);
      expect(response.text).toContain('#EXTM3U');
      const call = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(call[0]).toBe('https://evil.example/master.m3u8');
      expect(call[1].headers).toMatchObject({
        Origin: 'https://provider.example',
        Referer: 'https://provider.example/',
      });

      const head = await request(app).head(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(head.status).toBe(200);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it('rejects unlisted hosts when key access is toggled off, entry hosts still serve', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(
        async () =>
          new Response('#EXTM3U\n#EXT-X-ENDLIST\n', {
            status: 200,
            headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          }),
      );
      const app = makeApp(
        store,
        runtime(store, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          keyAccessEnabled: () => false,
        }),
      );
      const unlisted = signManifestProxyToken('https://evil.example/master.m3u8', SECRET, TTL);
      expect(
        (await request(app).get(`/proxy/manifest?t=${encodeURIComponent(unlisted)}`)).status,
      ).toBe(403);
      expect(fetchImpl).not.toHaveBeenCalled();

      const listed = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      expect(
        (await request(app).get(`/proxy/manifest?t=${encodeURIComponent(listed)}`)).status,
      ).toBe(200);
    } finally {
      cleanup();
    }
  });

  it('does not mint forced tokens for unlisted hosts when key access is off', () => {
    const { store, cleanup } = tempStore();
    try {
      const gated = (url: string): StremioStream => ({
        name: 'VidRock',
        url,
        behaviorHints: {
          proxyHeaders: { request: { Origin: 'https://vidrock.net' } },
          notWebReady: true,
        },
      });
      const opts = {
        baseUrl: BASE,
        secret: SECRET,
        ttlMs: TTL,
        store,
        keyAccessEnabled: () => false,
      };
      expect(
        rewriteForcedProxyStreamUrl(gated('https://cdn.example.xyz/tv/abc/bigtits.m3u8'), opts).url,
      ).toBe('https://cdn.example.xyz/tv/abc/bigtits.m3u8');
      expect(
        rewriteForcedProxyStreamUrl(gated('https://moon.goldenkite.top/master.m3u8'), opts).url,
      ).toMatch(/^https:\/\/gateway\.example\/proxy\/manifest\?t=/);
    } finally {
      cleanup();
    }
  });

  it('keeps key-access segments direct even when a segment Worker is configured', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(
        async () =>
          new Response(
            '#EXTM3U\n#EXTINF:4,\nhttps://evil.example/seg/seg1.ts\n#EXTINF:4,\nhttps://other-cdn.example.net/seg2.ts\n#EXT-X-ENDLIST\n',
            { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } },
          ),
      );
      const token = signManifestProxyToken(
        'https://evil.example/master.m3u8',
        SECRET,
        TTL,
        Date.now(),
        { Origin: 'https://provider.example' },
      );

      // Key-access (no entry) streams are playlist-only: segments stay
      // direct even with a Worker configured. Byte-proxying them regressed
      // redirect-heavy/IP-bound CDNs in live probes (see known-issues).
      const proxied = makeApp(
        store,
        runtime(store, {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          segmentProxy: { baseUrl: 'https://segments.example', ttlMs: 3_600_000 },
        }),
      );
      const withWorker = await request(proxied).get(
        `/proxy/manifest?t=${encodeURIComponent(token)}`,
      );
      expect(withWorker.status).toBe(200);
      expect(withWorker.text).toContain('https://evil.example/seg/seg1.ts');
      expect(withWorker.text).toContain('https://other-cdn.example.net/seg2.ts');
      expect(withWorker.text).not.toContain('/proxy/segment');
    } finally {
      cleanup();
    }
  });

  it('follows key-access redirects and still blocks private targets', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn(async (rawUrl: string) => {
        if (rawUrl.includes('first.example')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://second.example.net/master.m3u8' },
          });
        }
        return new Response('#EXTM3U\n#EXT-X-ENDLIST\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        });
      });
      const app = makeApp(store, runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch }));
      const token = signManifestProxyToken('https://first.example/master.m3u8', SECRET, TTL);
      const redirected = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(redirected.status).toBe(200);
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      fetchImpl.mockClear();
      const privateToken = signManifestProxyToken('https://127.0.0.1/master.m3u8', SECRET, TTL);
      const blocked = await request(app).get(
        `/proxy/manifest?t=${encodeURIComponent(privateToken)}`,
      );
      expect(blocked.status).toBe(502);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('blocks key-access redirects into disabled manifest entries', async () => {
    const { store, cleanup } = tempStore();
    try {
      store.toggle('vidy-moon', false);
      const cancel = vi.fn();
      const fetchImpl = vi.fn(async (rawUrl: string) => {
        if (rawUrl.includes('first.example')) {
          const body = new ReadableStream<Uint8Array>({
            cancel,
          });
          return new Response(body, {
            status: 302,
            headers: { location: 'https://moon.goldenkite.top/master.m3u8' },
          });
        }
        return new Response('#EXTM3U\n#EXT-X-ENDLIST\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        });
      });
      const app = makeApp(store, runtime(store, { fetchImpl: fetchImpl as unknown as typeof fetch }));
      const token = signManifestProxyToken('https://first.example/master.m3u8', SECRET, TTL);
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(502);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await Promise.resolve();
      expect(cancel).toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('rejects disabled entries immediately', async () => {
    const { store, cleanup } = tempStore();
    try {
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      store.toggle('vidy-moon', false);
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }));
      expect((await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`)).status).toBe(403);
    } finally {
      cleanup();
    }
  });

  it('maps upstream failures, non-HLS bodies, and timeouts to gateway errors', async () => {
    const { store, cleanup } = tempStore();
    try {
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      const path = `/proxy/manifest?t=${encodeURIComponent(token)}`;

      const upstream = makeApp(
        store,
        runtime(store, {
          fetchImpl: (async () => new Response('no', { status: 500 })) as typeof fetch,
        }),
      );
      const upstreamResponse = await request(upstream).get(path);
      expect(upstreamResponse.status).toBe(502);
      expect(upstreamResponse.headers['cache-control']).toBe('no-store');
      expect(upstreamResponse.headers['access-control-allow-origin']).toBe('*');

      const nonHls = makeApp(
        store,
        runtime(store, {
          fetchImpl: (async () =>
            new Response('<html>no</html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            })) as typeof fetch,
        }),
      );
      expect((await request(nonHls).get(path)).status).toBe(502);

      const timeout = makeApp(
        store,
        runtime(store, {
          timeoutMs: 10,
          fetchImpl: ((_url: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            })) as unknown as typeof fetch,
        }),
      );
      expect((await request(timeout).get(path)).status).toBe(504);
    } finally {
      cleanup();
    }
  });

  it('rejects manifests above the body cap', async () => {
    const { store, cleanup } = tempStore();
    try {
      const body = `#EXTM3U\n${'x'.repeat(2 * 1024 * 1024)}`;
      const app = makeApp(
        store,
        runtime(store, {
          fetchImpl: (async () =>
            new Response(body, {
              status: 200,
              headers: { 'content-type': 'application/vnd.apple.mpegurl' },
            })) as typeof fetch,
        }),
      );
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(502);
    } finally {
      cleanup();
    }
  });

  it('handles OPTIONS and rejects non-read methods', async () => {
    const { store, cleanup } = tempStore();
    try {
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }));
      const options = await request(app).options('/proxy/manifest');
      expect(options.status).toBe(204);
      expect(options.headers.allow).toBe('GET, HEAD, OPTIONS');

      const post = await request(app).post('/proxy/manifest').send({ t: 'x' });
      expect(post.status).toBe(405);
    } finally {
      cleanup();
    }
  });

  it('rejects hosts that resolve to private addresses', async () => {
    const { store, cleanup } = tempStore();
    try {
      const fetchImpl = vi.fn();
      const app = makeApp(
        store,
        runtime(store, {
          lookupHost: async () => ['127.0.0.1'],
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      );
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      const response = await request(app).get(`/proxy/manifest?t=${encodeURIComponent(token)}`);
      expect(response.status).toBe(502);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('follows allowlisted redirects and rejects off-list ones', async () => {
    const { store, cleanup } = tempStore();
    try {
      const token = signManifestProxyToken('https://moon.goldenkite.top/master.m3u8', SECRET, TTL);
      const path = `/proxy/manifest?t=${encodeURIComponent(token)}`;

      const allowedFetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://moon.goldenkite.top/nested/final.m3u8' },
          }),
        )
        .mockResolvedValueOnce(
          new Response('#EXTM3U\n#EXTINF:6,\nseg.ts\n', {
            status: 200,
            headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          }),
        );
      const allowed = makeApp(store, runtime(store, { fetchImpl: allowedFetch as unknown as typeof fetch }));
      const ok = await request(allowed).get(path);
      expect(ok.status).toBe(200);
      expect(ok.text).toContain('https://moon.goldenkite.top/nested/seg.ts');
      expect(allowedFetch).toHaveBeenCalledTimes(2);

      const offListFetch = vi.fn(async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/final.m3u8' },
        }),
      );
      const offList = makeApp(store, runtime(store, { fetchImpl: offListFetch as unknown as typeof fetch }));
      expect((await request(offList).get(path)).status).toBe(502);
    } finally {
      cleanup();
    }
  });
});

describe('manifest proxy admin endpoints', () => {
  it('adds full-mode entries and switches existing entries between modes', async () => {
    const { store, cleanup } = tempStore();
    try {
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }), 'admin');
      const cookie = await login(app);

      const added = await request(app)
        .post('/admin/api/manifest-proxy/add')
        .set('Cookie', cookie)
        .send({ match: 'https://cdn.example.com/', mode: 'full', headers: { Referer: 'https://example.com/' } });
      expect(added.status).toBe(200);
      expect(added.body.entry.mode).toBe('full');

      const id = added.body.entry.id as string;
      const switched = await request(app)
        .post('/admin/api/manifest-proxy/mode')
        .set('Cookie', cookie)
        .send({ id, mode: 'manifest' });
      expect(switched.status).toBe(200);
      expect(switched.body.entries.find((entry: { id: string }) => entry.id === id).mode).toBe('manifest');

      const invalid = await request(app)
        .post('/admin/api/manifest-proxy/mode')
        .set('Cookie', cookie)
        .send({ id, mode: 'everything' });
      expect(invalid.status).toBe(400);

      const persisted = JSON.parse(fs.readFileSync(path.join(path.dirname(store.getFilePath()), 'manifest-proxy.json'), 'utf8'));
      expect(persisted.entries.find((entry: { id: string }) => entry.id === id).mode).toBe('manifest');
    } finally {
      cleanup();
    }
  });

  it('shows proxy feedback in the proxy tab and clears the add form only on success', async () => {
    const { store, cleanup } = tempStore();
    try {
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }), 'admin');
      const cookie = await login(app);
      const page = await request(app).get('/admin').set('Cookie', cookie);
      expect(page.status).toBe(200);
      expect(page.text).toContain('id="proxy-status"');
      expect(page.text).toContain('function setProxyStatus');
      expect(page.text).toContain('const ok = await proxyAction');
      expect(page.text).toContain('if (!ok) return;');
    } finally {
      cleanup();
    }
  });

  it('maps manifest proxy validation, not-found, and persistence errors to distinct statuses', async () => {
    const { store, cleanup } = tempStore();
    try {
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }), 'admin');
      const cookie = await login(app);

      const suffix = store.add({ match: 'https://example.com/', matchKind: 'suffix' });
      const suffixFull = await request(app)
        .post('/admin/api/manifest-proxy/mode')
        .set('Cookie', cookie)
        .send({ id: suffix.id, mode: 'full' });
      expect(suffixFull.status).toBe(400);
      expect(suffixFull.body.error).toContain('manifest mode');

      const missingToggle = await request(app)
        .post('/admin/api/manifest-proxy/toggle')
        .set('Cookie', cookie)
        .send({ id: 'missing-entry', enabled: false });
      expect(missingToggle.status).toBe(404);

      const addSpy = vi.spyOn(store, 'add').mockImplementationOnce(() => {
        throw new Error('disk full');
      });
      const addFailed = await request(app)
        .post('/admin/api/manifest-proxy/add')
        .set('Cookie', cookie)
        .send({ match: 'https://cdn.example.com/' });
      expect(addFailed.status).toBe(500);
      expect(addFailed.body.error).toBe('Failed to add manifest proxy entry');
      addSpy.mockRestore();

      const removeSpy = vi.spyOn(store, 'remove').mockImplementationOnce(() => {
        throw new Error('disk full');
      });
      const removeFailed = await request(app)
        .post('/admin/api/manifest-proxy/remove')
        .set('Cookie', cookie)
        .send({ id: suffix.id });
      expect(removeFailed.status).toBe(500);
      expect(removeFailed.body.error).toBe('Failed to remove manifest proxy entry');
      removeSpy.mockRestore();
    } finally {
      cleanup();
    }
  });

  it('adds, toggles, removes, and backs up entries', async () => {
    const { dir, store, cleanup } = tempStore();
    try {
      const save = vi.fn().mockResolvedValue({ version: 3 });
      const remote = { isConfigured: () => true, save };
      const app = makeApp(store, runtime(store, { fetchImpl: vi.fn() as unknown as typeof fetch }), 'admin', remote);
      const cookie = await login(app);
      expect(cookie).toContain('us_admin=');

      const list = await request(app).get('/admin/api/manifest-proxy').set('Cookie', cookie);
      expect(list.status).toBe(200);
      expect(list.body.version).toBe(0);
      expect(list.body.entries.map((entry: { id: string }) => entry.id)).toContain('vidy-moon');

      const added = await request(app)
        .post('/admin/api/manifest-proxy/add')
        .set('Cookie', cookie)
        .send({ match: 'https://cdn.example.com/', headers: { Referer: 'https://example.com/' } });
      expect(added.status).toBe(200);
      expect(added.body.version).toBe(1);
      expect(added.body.remoteSaved).toBe(true);
      const addedId = added.body.entry.id;
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          manifestProxy: expect.objectContaining({
            entries: expect.arrayContaining([expect.objectContaining({ id: addedId })]),
          }),
        }),
      );

      const toggled = await request(app)
        .post('/admin/api/manifest-proxy/toggle')
        .set('Cookie', cookie)
        .send({ id: addedId, enabled: false });
      expect(toggled.status).toBe(200);
      expect(toggled.body.entries.find((entry: { id: string }) => entry.id === addedId).enabled).toBe(false);

      const removed = await request(app)
        .post('/admin/api/manifest-proxy/remove')
        .set('Cookie', cookie)
        .send({ id: addedId });
      expect(removed.status).toBe(200);
      expect(removed.body.entries.some((entry: { id: string }) => entry.id === addedId)).toBe(false);

      const invalid = await request(app)
        .post('/admin/api/manifest-proxy/add')
        .set('Cookie', cookie)
        .send({ match: 'http://insecure.example/' });
      expect(invalid.status).toBe(400);

      // Every mutation above auto-saved to Cloudflare; the last snapshot
      // (after the remove) carries manifest-proxy version 3.
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          version: 0,
          fleets: { sa7: {}, nuvio: {}, vega: {} },
          manifestProxy: expect.objectContaining({ version: 3 }),
        }),
      );

      const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'manifest-proxy.json'), 'utf8'));
      expect(persisted.version).toBe(3);
    } finally {
      cleanup();
    }
  });
});
