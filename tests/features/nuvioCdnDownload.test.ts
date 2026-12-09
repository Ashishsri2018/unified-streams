import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseNuvioManifest } from '../../src/fleets/nuvio/nuvio/manifest.js';
import { SnapshotManager } from '../../src/fleets/nuvio/nuvio/snapshot.js';
import { CodebergClient, CodebergHttpError } from '../../src/fleets/nuvio/source/codeberg.js';
import type { AppConfig } from '../../src/fleets/nuvio/types.js';

function logger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'us-nuvio-cdn-'));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const SCRAPER_JS = `
async function getStreams() { return []; }
module.exports = { getStreams };
`;

function manifestBytes(scrapers: Array<Record<string, unknown>>): Buffer {
  return Buffer.from(JSON.stringify({ name: 'Nuvio', version: '1', scrapers }));
}

describe('Nuvio CDN manifest downloads', () => {
  it('preserves absolute CDN urls while normalizing the on-disk filename', () => {
    const manifest = parseNuvioManifest(manifestBytes([
      { id: 'goodone', filename: 'https://cdn.example.org/providers/goodone.js', supportedTypes: ['movie'] },
      { id: 'localone', filename: 'providers/localone.js', supportedTypes: ['movie'] },
      { id: 'httpone', filename: 'http://cdn.example.org/providers/httpone.js', supportedTypes: ['movie'] },
    ]));
    const byId = Object.fromEntries(manifest.scrapers.map((s) => [s.id, s]));
    expect(byId.goodone?.filename).toBe('providers/goodone.js');
    expect(byId.goodone?.url).toBe('https://cdn.example.org/providers/goodone.js');
    expect(byId.localone?.url).toBeUndefined();
    expect(byId.httpone?.filename).toBe('providers/httpone.js');
    expect(byId.httpone?.url).toBeUndefined();
  });

  it('fetchRemoteFile rejects unsafe urls without fetching', async () => {
    const fetchImpl = vi.fn(async () => new Response('x', { status: 200 }));
    const client = new CodebergClient({
      source: 'eclipsia/nuvio-plugin', branch: 'pages', logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.fetchRemoteFile('http://cdn.example.org/providers/a.js')).rejects.toThrow('Unsafe remote URL');
    await expect(client.fetchRemoteFile('https://127.0.0.1/providers/a.js')).rejects.toThrow('Unsafe remote URL');
    await expect(client.fetchRemoteFile('https://169.254.169.254/latest/meta-data')).rejects.toThrow('Unsafe remote URL');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('snapshot refresh follows CDN urls and tolerates permanent-404 files only', async () => {
    const sha = 'e'.repeat(40);
    const client = {
      resolveHead: vi.fn(async () => sha),
      fetchArchive: vi.fn(async () => { throw new Error('no archive'); }),
      fetchFile: vi.fn(async (_sha: string | null, filePath: string) => {
        if (filePath === 'manifest.json') {
          return manifestBytes([
            { id: 'goodone', filename: 'https://cdn.example.org/providers/goodone.js', supportedTypes: ['movie'] },
            { id: 'goneone', filename: 'https://cdn.example.org/providers/goneone.js', supportedTypes: ['movie'] },
          ]);
        }
        throw new CodebergHttpError(`Raw download failed with status 404 for ${filePath}`, 404);
      }),
      fetchRemoteFile: vi.fn(async (url: string) => {
        if (url.endsWith('/goodone.js')) return Buffer.from(SCRAPER_JS);
        throw new CodebergHttpError(`Remote download failed with status 404 for ${url}`, 404);
      }),
    };
    const config = {
      source: 'eclipsia/nuvio-plugin', branch: 'pages', pinnedSha: null,
      updateIntervalHours: 20, updateOnStart: true,
      cacheDir: tmpDir(), bundledDir: null,
      downloadConcurrency: 2, archiveEnabled: false,
      archiveTimeoutMs: 60000, downloadTimeoutMs: 45000, httpTimeoutMs: 15000,
      enabledScrapers: [], disabledScrapers: [], runtimeOverrides: {}, scraperSettings: {},
      tmdbApiKey: undefined, proxyEnabled: false, residentialProxyEnabled: false,
      hardDisabledProviders: [], adoptUpstreamDisabled: [], selectionVersion: 1,
    } as unknown as AppConfig;
    const manager = new SnapshotManager(config, logger(), client as never);
    const snap = await manager.refresh(true);
    expect(snap?.sha).toBe(sha);
    expect(snap?.entries.map((e) => e.id)).toEqual(['goodone', 'goneone']);
    expect(snap?.scrapers.map((s) => s.entry.id)).toEqual(['goodone']);
    expect(client.fetchFile).not.toHaveBeenCalledWith(sha, 'providers/goodone.js');
  });

  it('snapshot refresh still fails when a download fails transiently (429)', async () => {
    const sha = 'f'.repeat(40);
    const client = {
      resolveHead: vi.fn(async () => sha),
      fetchArchive: vi.fn(async () => { throw new Error('no archive'); }),
      fetchFile: vi.fn(async (_sha: string | null, filePath: string) => {
        if (filePath === 'manifest.json') {
          return manifestBytes([
            { id: 'goodone', filename: 'https://cdn.example.org/providers/goodone.js', supportedTypes: ['movie'] },
          ]);
        }
        throw new CodebergHttpError('raw 404', 404);
      }),
      fetchRemoteFile: vi.fn(async () => {
        throw new CodebergHttpError('Remote download failed with status 429', 429);
      }),
    };
    const config = {
      source: 'eclipsia/nuvio-plugin', branch: 'pages', pinnedSha: null,
      updateIntervalHours: 20, updateOnStart: true,
      cacheDir: tmpDir(), bundledDir: null,
      downloadConcurrency: 2, archiveEnabled: false,
      archiveTimeoutMs: 60000, downloadTimeoutMs: 45000, httpTimeoutMs: 15000,
      enabledScrapers: [], disabledScrapers: [], runtimeOverrides: {}, scraperSettings: {},
      tmdbApiKey: undefined, proxyEnabled: false, residentialProxyEnabled: false,
      hardDisabledProviders: [], adoptUpstreamDisabled: [], selectionVersion: 1,
    } as unknown as AppConfig;
    const manager = new SnapshotManager(config, logger(), client as never);
    await expect(manager.refresh(true)).resolves.toBeNull();
  });
});
