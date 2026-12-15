import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MANIFEST_PROXY_ENTRIES,
  createManifestProxyStore,
  findManifestProxyEntry,
  isPrivateHostname,
  normalizeManifestProxyMatch,
  normalizeManifestProxySuffixMatch,
} from '../../src/core/manifestProxyConfig.js';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-proxy-'));
  const store = createManifestProxyStore({ dataDir: dir });
  store.load();
  return {
    dir,
    store,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('manifest proxy config', () => {
  it('merges built-in entries with an empty local file', () => {
    const { store, cleanup } = tempStore();
    try {
      const entries = store.getEntries();
      expect(entries.map((entry) => entry.id)).toEqual(
        DEFAULT_MANIFEST_PROXY_ENTRIES.map((entry) => entry.id),
      );
      expect(entries.filter((entry) => entry.id !== 'vidy-reno').every((entry) => entry.enabled)).toBe(true);
      expect(entries.find((entry) => entry.id === 'vidy-sun2')).toMatchObject({ mode: 'full' });
      expect(entries.find((entry) => entry.id === 'vidy-reno')).toMatchObject({
        mode: 'full',
        enabled: false,
      });
      expect(entries[0].headers.Referer).toBe('https://www.vidy.st/');
      expect(
        findManifestProxyEntry('https://MOON.goldenkite.top/master.m3u8', entries),
      ).toMatchObject({ id: 'vidy-moon' });
      expect(
        findManifestProxyEntry('https://moon.goldenkite.top./master.m3u8', entries),
      ).toMatchObject({ id: 'vidy-moon' });
    } finally {
      cleanup();
    }
  });

  it('normalizes matches and rejects unsafe URLs', () => {
    expect(normalizeManifestProxyMatch('https://Example.com')).toBe('https://example.com/');
    expect(normalizeManifestProxyMatch('https://Example.com./')).toBe('https://example.com/');
    expect(normalizeManifestProxyMatch('https://example.com/path')).toBe(
      'https://example.com/path/',
    );
    expect(() => normalizeManifestProxyMatch('http://example.com/')).toThrow(/https/);
    expect(() => normalizeManifestProxyMatch('https://user:pass@example.com/')).toThrow(
      /credentials/,
    );
    expect(() => normalizeManifestProxyMatch('https://example.com:8443/')).toThrow(/port/);
    expect(() => normalizeManifestProxyMatch('https://example.com/?a=1')).toThrow(/query/);
    expect(() => normalizeManifestProxyMatch('https://127.0.0.1/')).toThrow(/public/);
    expect(() => normalizeManifestProxyMatch('https://[::ffff:7f00:1]/')).toThrow(/public/);
    expect(() => normalizeManifestProxyMatch('https://localhost/')).toThrow(/public/);
  });

  it('derives suffix domains from pasted stream URLs, stripping token paths', () => {
    expect(
      normalizeManifestProxySuffixMatch(
        'https://onlinecoursecreator.site/yNu577H1U/plc/dV0soHMvBrTHzSxobVU7zK8Opxp5PDJeClqhmUN2Q-token',
      ),
    ).toBe('https://onlinecoursecreator.site/');
    expect(
      normalizeManifestProxySuffixMatch('https://source.jordanblackwell.bid/playlist/xyz/video_4k.m3u8?t=1'),
    ).toBe('https://jordanblackwell.bid/');
    expect(normalizeManifestProxySuffixMatch('*.example.com/some/path')).toBe('https://example.com/');
    expect(normalizeManifestProxySuffixMatch('cdn.example.co.uk/a/master.m3u8')).toBe(
      'https://example.co.uk/',
    );
    expect(
      normalizeManifestProxySuffixMatch('https://source.example.com./playlist/xyz/video.m3u8'),
    ).toBe('https://example.com/');
    // Shared platforms keep the full worker host, never the platform itself.
    expect(
      normalizeManifestProxySuffixMatch('https://web-utils.abc123.workers.dev/hls/token/master.m3u8'),
    ).toBe('https://web-utils.abc123.workers.dev/');
    expect(() => normalizeManifestProxySuffixMatch('https://workers.dev/someone')).toThrow(
      /shared platform/,
    );
    expect(() => normalizeManifestProxySuffixMatch('http://example.com/stream.m3u8')).toThrow(
      /https/,
    );
    expect(() => normalizeManifestProxySuffixMatch('https://127.0.0.1/stream.m3u8')).toThrow(
      /public/,
    );
  });

  it('suffix entries match subdomains, lose to longer prefixes, and stay manifest-only', () => {
    const { dir, store, cleanup } = tempStore();
    try {
      const suffix = store.add({
        match: 'https://source.example.com/playlist/token/video_4k.m3u8?sig=1',
        matchKind: 'suffix',
      });
      expect(suffix).toMatchObject({ match: 'https://example.com/', matchKind: 'suffix', mode: 'manifest' });
      const prefix = store.add({ match: 'https://cdn.example.com/hls/', matchKind: 'prefix' });
      const entries = store.getEntries();
      expect(findManifestProxyEntry('https://cdn.example.com/hls/a.m3u8', entries)?.id).toBe(prefix.id);
      expect(findManifestProxyEntry('https://other.example.com/a.m3u8', entries)?.id).toBe(suffix.id);
      expect(findManifestProxyEntry('https://other.example.com./a.m3u8', entries)?.id).toBe(suffix.id);
      expect(findManifestProxyEntry('https://example.com/a.m3u8', entries)?.id).toBe(suffix.id);
      expect(findManifestProxyEntry('https://evilexample.com/a.m3u8', entries)).toBeNull();
      expect(findManifestProxyEntry('https://example.com.evil.com/a.m3u8', entries)).toBeNull();

      expect(() =>
        store.add({ match: 'https://other.example.net/', matchKind: 'suffix', mode: 'full' }),
      ).toThrow(/manifest mode/);
      expect(() => store.setMode(suffix.id, 'full')).toThrow(/manifest mode/);
      expect(() => store.add({ match: 'https://example.com/', matchKind: 'suffix' })).toThrow(
        /already exists/,
      );
      // The same origin as a prefix entry is a distinct entry kind.
      expect(store.add({ match: 'https://example.com/', matchKind: 'prefix' }).matchKind).toBe(
        'prefix',
      );

      store.toggle(suffix.id, false);
      expect(findManifestProxyEntry('https://other.example.com/a.m3u8', store.getEntries())).toBeNull();
      expect(
        findManifestProxyEntry('https://other.example.com/a.m3u8', store.getEntries(), {
          includeDisabled: true,
        })?.id,
      ).toBe(suffix.id);

      const reloaded = createManifestProxyStore({ dataDir: dir });
      reloaded.load();
      expect(
        reloaded.getEntries().find((item) => item.id === suffix.id),
      ).toMatchObject({ match: 'https://example.com/', matchKind: 'suffix', enabled: false });
    } finally {
      cleanup();
    }
  });

  it('flags private hosts and literals', () => {
    expect(isPrivateHostname('127.0.0.1')).toBe(true);
    expect(isPrivateHostname('10.0.0.1')).toBe(true);
    expect(isPrivateHostname('172.20.0.1')).toBe(true);
    expect(isPrivateHostname('192.168.1.1')).toBe(true);
    expect(isPrivateHostname('169.254.1.1')).toBe(true);
    expect(isPrivateHostname('[::1]')).toBe(true);
    expect(isPrivateHostname('fd00::1')).toBe(true);
    expect(isPrivateHostname('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateHostname('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateHostname('::7f00:1')).toBe(true);
    expect(isPrivateHostname('::127.0.0.1')).toBe(true);
    expect(isPrivateHostname('ff02::1')).toBe(true);
    expect(isPrivateHostname('::ffff:808:808')).toBe(false);
    expect(isPrivateHostname('printer.local')).toBe(true);
    expect(isPrivateHostname('printer.local.')).toBe(true);
    expect(isPrivateHostname('localhost.')).toBe(true);
    expect(isPrivateHostname('127.0.0.1.')).toBe(true);
    expect(isPrivateHostname('example.com')).toBe(false);
    expect(isPrivateHostname('example.com.')).toBe(false);
  });

  it('adds, persists, toggles, and removes custom entries', () => {
    const { dir, store, cleanup } = tempStore();
    try {
      const entry = store.add({
        match: 'https://cdn.example.com/hls',
        headers: { Referer: 'https://example.com/' },
      });
      expect(entry.match).toBe('https://cdn.example.com/hls/');
      expect(store.getVersion()).toBe(1);
      expect(findManifestProxyEntry('https://cdn.example.com/hls/master.m3u8', store.getEntries()))
        .toMatchObject({ id: entry.id });

      const reloaded = createManifestProxyStore({ dataDir: dir });
      reloaded.load();
      expect(reloaded.getVersion()).toBe(1);
      expect(reloaded.getEntries().some((item) => item.id === entry.id)).toBe(true);

      store.toggle(entry.id, false);
      expect(store.getVersion()).toBe(2);
      expect(
        findManifestProxyEntry('https://cdn.example.com/hls/master.m3u8', store.getEntries()),
      ).toBeNull();

      store.remove(entry.id);
      expect(store.getVersion()).toBe(3);
      expect(store.getEntries().some((item) => item.id === entry.id)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('disables a built-in entry instead of deleting it', () => {
    const { store, cleanup } = tempStore();
    try {
      const removed = store.remove('vidy-moon');
      expect(removed).toMatchObject({ id: 'vidy-moon', enabled: false });
      expect(
        findManifestProxyEntry('https://moon.goldenkite.top/master.m3u8', store.getEntries()),
      ).toBeNull();

      store.toggle('vidy-moon', true);
      expect(
        findManifestProxyEntry('https://moon.goldenkite.top/master.m3u8', store.getEntries()),
      ).toMatchObject({ id: 'vidy-moon' });
    } finally {
      cleanup();
    }
  });

  it('rejects duplicate matches and unsafe headers', () => {
    const { store, cleanup } = tempStore();
    try {
      expect(() => store.add({ match: 'https://moon.goldenkite.top/' })).toThrow(/already exists/);
      expect(() =>
        store.add({
          match: 'https://cdn.example.com/',
          headers: { Host: 'evil.example' },
        }),
      ).toThrow(/not allowed/);
      expect(() =>
        store.add({
          match: 'https://cdn.example.com/',
          headers: { Referer: 'https://example.com/\r\nX: y' },
        }),
      ).toThrow(/invalid characters/);
    } finally {
      cleanup();
    }
  });

  it('uses the longest matching enabled prefix', () => {
    const { store, cleanup } = tempStore();
    try {
      const broad = store.add({ match: 'https://cdn.example.com/' });
      const narrow = store.add({ match: 'https://cdn.example.com/private/' });
      expect(
        findManifestProxyEntry('https://cdn.example.com/private/a.m3u8', store.getEntries())?.id,
      ).toBe(narrow.id);
      expect(
        findManifestProxyEntry('https://cdn.example.com/public/a.m3u8', store.getEntries())?.id,
      ).toBe(broad.id);
      store.toggle(narrow.id, false);
      expect(
        findManifestProxyEntry('https://cdn.example.com/private/a.m3u8', store.getEntries())?.id,
      ).toBe(broad.id);
    } finally {
      cleanup();
    }
  });

  it('accepts mode on add and switches modes on existing entries', () => {
    const { store, cleanup } = tempStore();
    try {
      const added = store.add({ match: 'https://cdn.example.com/', mode: 'full' });
      expect(added.mode).toBe('full');
      expect(() => store.add({ match: 'https://other.example.com/', mode: 'everything' })).toThrow(
        /invalid proxy mode/,
      );
      expect(() => store.setMode(added.id, 'everything' as never)).toThrow(/invalid proxy mode/);
      expect(store.setMode(added.id, 'manifest')).toMatchObject({ mode: 'manifest' });
      expect(store.getVersion()).toBe(2);
      expect(
        findManifestProxyEntry('https://cdn.example.com/a.m3u8', store.getEntries(), {
          mode: 'manifest',
        }),
      ).toMatchObject({ id: added.id });
      expect(
        findManifestProxyEntry('https://cdn.example.com/a.m3u8', store.getEntries(), { mode: 'full' }),
      ).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('blocks headers that would override the segment Worker request', () => {
    const { store, cleanup } = tempStore();
    try {
      for (const name of [
        'Range',
        'Accept-Encoding',
        'Content-Encoding',
        'Authorization',
        'Proxy-Authorization',
      ]) {
        expect(() =>
          store.add({ match: 'https://cdn.example.com/', headers: { [name]: 'identity' } }),
        ).toThrow(/not allowed/);
      }
    } finally {
      cleanup();
    }
  });

  it('ignores corrupt local files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-proxy-'));
    try {
      fs.writeFileSync(path.join(dir, 'manifest-proxy.json'), '{not json');
      const warnings: string[] = [];
      const store = createManifestProxyStore({
        dataDir: dir,
        onWarning: (message) => warnings.push(message),
      });
      store.load();
      expect(store.getVersion()).toBe(0);
      expect(store.getEntries()).toHaveLength(DEFAULT_MANIFEST_PROXY_ENTRIES.length);
      expect(warnings[0]).toContain('manifest proxy config ignored');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
