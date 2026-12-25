import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const config = require('../../src/fleets/sa7/config.js');
const providers = require('../../src/fleets/sa7/providers.js');
const { createSa7Handlers } = require('../../src/fleets/sa7/worker.js');

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa7-fallback-'));
  tempDirs.push(dir);
  return dir;
}

function writeSnapshot(
  root: string,
  sha: string,
  ids: string[],
  options: { manifestText?: string } = {},
): void {
  const providersDir = path.join(root, 'providers');
  fs.mkdirSync(providersDir, { recursive: true });
  if (options.manifestText !== undefined) {
    fs.writeFileSync(path.join(root, 'manifest.json'), options.manifestText);
  } else {
    fs.writeFileSync(
      path.join(root, 'manifest.json'),
      JSON.stringify({
        manifestVersion: 1,
        providers: ids.map((id) => ({
          id,
          filename: `providers/${id}.js`,
        })),
      }),
    );
  }
  fs.writeFileSync(path.join(root, 'UPSTREAM_COMMIT'), `${sha}\n`);
  for (const id of ids) {
    fs.writeFileSync(
      path.join(providersDir, `${id}.js`),
      'exports.getStreams = async () => [];\n',
    );
  }
}

function rootPair(): { base: string; primary: string; previous: string } {
  const base = tempDir();
  const primary = path.join(base, 'cb-providers');
  return { base, primary, previous: `${primary}.previous` };
}

function response() {
  return {
    statusCode: 0,
    body: '',
    writeHead(status: number) {
      this.statusCode = status;
      return this;
    },
    end(chunk?: string) {
      this.body = chunk ?? '';
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SA7 snapshot rollback', () => {
  const previousSha = 'a'.repeat(40);

  const fallbackCases: Array<{
    name: string;
    breakPrimary: (primary: string) => void;
  }> = [
    {
      name: 'malformed primary manifest',
      breakPrimary: (primary) => {
        writeSnapshot(primary, 'b'.repeat(40), [], {
          manifestText: '{not json',
        });
      },
    },
    {
      name: 'empty primary manifest',
      breakPrimary: (primary) => {
        writeSnapshot(primary, 'b'.repeat(40), [], {
          manifestText: JSON.stringify({ manifestVersion: 1, providers: [] }),
        });
      },
    },
    {
      name: 'primary manifest whose only provider cannot load',
      breakPrimary: (primary) => {
        writeSnapshot(primary, 'b'.repeat(40), ['broken']);
        fs.writeFileSync(
          path.join(primary, 'providers', 'broken.js'),
          'exports.notGetStreams = true;\n',
        );
      },
    },
    {
      name: 'missing primary manifest',
      breakPrimary: (primary) => {
        writeSnapshot(primary, 'b'.repeat(40), []);
        fs.rmSync(path.join(primary, 'manifest.json'));
      },
    },
  ];

  for (const testCase of fallbackCases) {
    it(`falls back to the previous snapshot on ${testCase.name}`, () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { primary, previous } = rootPair();
      writeSnapshot(previous, previousSha, ['prevfine']);
      writeSnapshot(primary, 'b'.repeat(40), ['primaryfine']);

      config.apply({
        PROVIDER_MANIFEST: path.join(primary, 'manifest.json'),
        PROVIDER_DIR: path.join(primary, 'providers'),
      });
      testCase.breakPrimary(primary);
      const registry = providers.reloadProviders();

      expect(registry.map((provider: { id: string }) => provider.id)).toEqual([
        'prevfine',
      ]);
      expect(providers.getSnapshotInfo()).toEqual({
        sha: previousSha,
        stale: true,
        source: 'previous',
        root: previous,
      });
      expect(providers.getCatalog().providers).toEqual([
        expect.objectContaining({
          id: 'prevfine',
          loaded: true,
          enabled: true,
        }),
      ]);
      expect(
        warn.mock.calls.some(([message]) =>
          String(message).includes('primary snapshot unusable'),
        ),
      ).toBe(true);
    });
  }

  it('returns to the primary snapshot after it is repaired', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { primary, previous } = rootPair();
    const primarySha = 'b'.repeat(40);
    writeSnapshot(previous, previousSha, ['prevfine']);
    writeSnapshot(primary, primarySha, [], { manifestText: '{broken' });

    config.apply({
      PROVIDER_MANIFEST: path.join(primary, 'manifest.json'),
      PROVIDER_DIR: path.join(primary, 'providers'),
    });
    expect(
      providers.reloadProviders().map((provider: { id: string }) => provider.id),
    ).toEqual(['prevfine']);
    expect(providers.getSnapshotInfo().source).toBe('previous');

    writeSnapshot(primary, primarySha, ['repaired']);
    const repaired = providers.reloadProviders();

    expect(repaired.map((provider: { id: string }) => provider.id)).toEqual([
      'repaired',
    ]);
    expect(providers.getSnapshotInfo()).toEqual({
      sha: primarySha,
      stale: false,
      source: 'primary',
      root: primary,
    });
    expect(
      providers
        .getCatalog()
        .providers.map((provider: { id: string }) => provider.id),
    ).toEqual(['repaired']);
    expect(warn.mock.calls.length).toBeGreaterThan(0);
  });

  it('rebuilds the active source for selection and falls back if it fails', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { primary, previous } = rootPair();
    writeSnapshot(primary, 'b'.repeat(40), ['alpha', 'beta']);
    writeSnapshot(previous, previousSha, ['prevonly']);

    config.apply({
      PROVIDER_MANIFEST: path.join(primary, 'manifest.json'),
      PROVIDER_DIR: path.join(primary, 'providers'),
    });
    providers.reloadProviders();

    const filtered = providers.applyRuntimeSelection({ alpha: false }, 3);
    expect(filtered.version).toBe(3);
    expect(
      Object.fromEntries(
        filtered.providers.map(
          (provider: { id: string; enabled: boolean; loaded: boolean }) => [
            provider.id,
            { enabled: provider.enabled, loaded: provider.loaded },
          ],
        ),
      ),
    ).toEqual({
      alpha: { enabled: false, loaded: false },
      beta: { enabled: true, loaded: true },
    });
    expect(providers.getSnapshotInfo().source).toBe('primary');

    fs.writeFileSync(path.join(primary, 'manifest.json'), '{broken');
    const fallback = providers.applyRuntimeSelection({}, 4);
    expect(fallback.version).toBe(4);
    expect(
      fallback.providers.map((provider: { id: string }) => provider.id),
    ).toEqual(['prevonly']);
    expect(providers.getSnapshotInfo()).toMatchObject({
      sha: previousSha,
      stale: true,
      source: 'previous',
    });
  });

  it('rejects reload when neither primary nor previous is usable', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { primary, previous } = rootPair();
    writeSnapshot(previous, previousSha, ['prevfine']);
    writeSnapshot(primary, 'b'.repeat(40), [], { manifestText: '{broken' });

    config.apply({
      PROVIDER_MANIFEST: path.join(primary, 'manifest.json'),
      PROVIDER_DIR: path.join(primary, 'providers'),
    });
    providers.reloadProviders();
    fs.rmSync(path.join(previous, 'manifest.json'));

    expect(() => providers.reloadProviders()).toThrow();
  });

  it('reports stale snapshot info through worker health and reload handlers', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { primary, previous } = rootPair();
    writeSnapshot(previous, previousSha, ['prevfine']);
    writeSnapshot(primary, 'b'.repeat(40), [], { manifestText: '{broken' });
    const env = {
      PROVIDER_MANIFEST: path.join(primary, 'manifest.json'),
      PROVIDER_DIR: path.join(primary, 'providers'),
    };

    const handlers = createSa7Handlers(env);
    providers.reloadProviders();

    const healthRes = response();
    handlers.handlers.health(
      { method: 'GET', headers: {} },
      healthRes,
      'req-health',
    );
    expect(healthRes.statusCode).toBe(200);
    const health = JSON.parse(healthRes.body);
    expect(health).toMatchObject({
      ok: true,
      status: 'ok',
      snapshot: {
        sha: previousSha,
        stale: true,
      },
    });

    const reloadRes = response();
    handlers.handlers.reload(
      { method: 'POST', headers: {} },
      reloadRes,
      'req-reload',
    );
    expect(reloadRes.statusCode).toBe(200);
    expect(JSON.parse(reloadRes.body)).toMatchObject({
      ok: true,
      sha: previousSha,
      stale: true,
    });

    fs.rmSync(path.join(previous, 'manifest.json'));
    const failedRes = response();
    handlers.handlers.reload(
      { method: 'POST', headers: {} },
      failedRes,
      'req-failed',
    );
    expect(failedRes.statusCode).toBe(500);
    expect(JSON.parse(failedRes.body)).toMatchObject({ ok: false });
  });
});
