import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { updateSa7Providers, FetchLike } from '../../src/core/updater/sa7.js';
import { createTarGz } from './testTarballs.js';

describe('SA7 upstream provider updater', () => {
  const tmpDir = path.join(process.cwd(), '.data-test-sa7-updater');
  const sha = 'a'.repeat(40);

  function manifestFor(filenames: string[]): string {
    return JSON.stringify({
      manifestVersion: 1,
      providers: filenames.map((filename) => ({ id: filename, filename })),
    });
  }

  function fetchFrom(files: Record<string, string>): FetchLike {
    return vi.fn(async (url: string) => {
      const match = Object.entries(files).find(([suffix]) => url.endsWith(suffix));
      if (!match) return new Response('not found', { status: 404 });
      return new Response(match[1], { status: 200 });
    }) as unknown as FetchLike;
  }

  afterEach(() => {
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('downloads manifest and providers into the data directory atomically', async () => {
    const fetchImpl = fetchFrom({
      '/manifest.json': manifestFor(['providers/a.js', 'providers/b.js', 'providers/b.js']),
      '/providers/a.js': 'module.exports = "a";',
      '/providers/b.js': 'module.exports = "b";',
    });

    const result = await updateSa7Providers({
      dataDir: tmpDir,
      sha,
      fetchImpl,
      concurrency: 2,
    });

    expect(result.changed).toBe(true);
    expect(result.providerCount).toBe(2);
    expect(result.root).toBe(path.join(tmpDir, 'sa7', 'cb-providers'));
    expect(fs.readFileSync(path.join(result.root, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(sha);
    expect(fs.readFileSync(path.join(result.root, 'providers', 'a.js'), 'utf-8')).toBe('module.exports = "a";');
    expect(fs.readFileSync(path.join(result.root, 'providers', 'b.js'), 'utf-8')).toBe('module.exports = "b";');
  });


  it('installs from a single tarball request', async () => {
    const archive = await createTarGz({
      [`cb-providers-${sha}/manifest.json`]: manifestFor([
        'providers/a.js',
        'providers/b.js',
      ]),
      [`cb-providers-${sha}/providers/a.js`]: 'module.exports = "a";',
      [`cb-providers-${sha}/providers/b.js`]: 'module.exports = "b";',
      [`cb-providers-${sha}/LICENSE`]: 'MIT',
    });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/tar.gz/')) return new Response(archive, { status: 200 });
      return new Response('not found', { status: 404 });
    }) as unknown as FetchLike;

    const result = await updateSa7Providers({ dataDir: tmpDir, sha, fetchImpl });

    expect(result.changed).toBe(true);
    expect(result.providerCount).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(result.root, 'providers', 'a.js'), 'utf-8')).toBe(
      'module.exports = "a";',
    );
    expect(fs.readFileSync(path.join(result.root, 'LICENSE'), 'utf-8')).toBe('MIT');
  });

  it('falls back to per-file downloads when the archive is incomplete', async () => {
    const archive = await createTarGz({
      [`cb-providers-${sha}/manifest.json`]: manifestFor([
        'providers/a.js',
        'providers/b.js',
      ]),
      [`cb-providers-${sha}/providers/a.js`]: 'module.exports = "archive-a";',
    });
    const files: Record<string, string> = {
      '/manifest.json': manifestFor(['providers/a.js', 'providers/b.js']),
      '/providers/a.js': 'module.exports = "raw-a";',
      '/providers/b.js': 'module.exports = "raw-b";',
    };
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/tar.gz/')) return new Response(archive, { status: 200 });
      const match = Object.entries(files).find(([suffix]) => url.endsWith(suffix));
      if (!match) return new Response('not found', { status: 404 });
      return new Response(match[1], { status: 200 });
    }) as unknown as FetchLike;

    const result = await updateSa7Providers({ dataDir: tmpDir, sha, fetchImpl });

    expect(result.providerCount).toBe(2);
    expect(fs.readFileSync(path.join(result.root, 'providers', 'a.js'), 'utf-8')).toBe(
      'module.exports = "raw-a";',
    );
    expect(fs.readFileSync(path.join(result.root, 'providers', 'b.js'), 'utf-8')).toBe(
      'module.exports = "raw-b";',
    );
  });

  it('skips network work when the requested SHA is already installed', async () => {
    await updateSa7Providers({
      dataDir: tmpDir,
      sha,
      fetchImpl: fetchFrom({
        '/manifest.json': manifestFor(['providers/a.js']),
        '/providers/a.js': 'module.exports = "a";',
      }),
    });

    const failingFetch = vi.fn(async () => {
      throw new Error('network should not be used');
    }) as unknown as FetchLike;

    const result = await updateSa7Providers({ dataDir: tmpDir, sha, fetchImpl: failingFetch });
    expect(result.changed).toBe(false);
    expect(result.providerCount).toBe(1);
    expect(failingFetch).not.toHaveBeenCalled();
  });

  it('keeps the previous install when an update fails part-way through', async () => {
    const initialFetch = fetchFrom({
      '/manifest.json': manifestFor(['providers/a.js']),
      '/providers/a.js': 'module.exports = "old";',
    });
    const initial = await updateSa7Providers({ dataDir: tmpDir, sha, fetchImpl: initialFetch });

    const nextSha = 'b'.repeat(40);
    await expect(
      updateSa7Providers({
        dataDir: tmpDir,
        sha: nextSha,
        fetchImpl: fetchFrom({
          '/manifest.json': manifestFor(['providers/a.js', 'providers/missing.js']),
          '/providers/a.js': 'module.exports = "new";',
        }),
      }),
    ).rejects.toThrow('HTTP 404');

    expect(fs.readFileSync(path.join(initial.root, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(sha);
    expect(fs.readFileSync(path.join(initial.root, 'providers', 'a.js'), 'utf-8')).toBe('module.exports = "old";');
  });

  it('force reinstalls the same SHA and applies fork patches', async () => {
    const unpatched = 'const stag = `Season ${seasonNum}`;';
    const root = path.join(tmpDir, 'sa7', 'cb-providers');
    fs.mkdirSync(path.join(root, 'providers'), { recursive: true });
    fs.writeFileSync(path.join(root, 'manifest.json'), manifestFor(['providers/moviesdrive.js']));
    fs.writeFileSync(path.join(root, 'UPSTREAM_COMMIT'), `${sha}\n`);
    fs.writeFileSync(path.join(root, 'providers', 'moviesdrive.js'), unpatched);

    const fetchImpl = fetchFrom({
      '/manifest.json': manifestFor(['providers/moviesdrive.js']),
      '/providers/moviesdrive.js': unpatched,
    });

    const skipped = await updateSa7Providers({ dataDir: tmpDir, sha, fetchImpl });
    expect(skipped.changed).toBe(false);
    expect(fs.readFileSync(path.join(root, 'providers', 'moviesdrive.js'), 'utf-8')).toBe(unpatched);

    const forced = await updateSa7Providers({ dataDir: tmpDir, sha, fetchImpl, force: true });
    expect(forced.changed).toBe(true);
    expect(fs.readFileSync(path.join(root, 'providers', 'moviesdrive.js'), 'utf-8')).toContain(
      'const stag = `Season\\s*0*${seasonNum}(?!\\d)`;',
    );
  });

  it('retains the previous snapshot on successful updates and keeps it across failed fetches', async () => {
    const root = path.join(tmpDir, 'sa7', 'cb-providers');
    const previous = path.join(tmpDir, 'sa7', 'cb-providers.previous');
    const shaA = 'a'.repeat(40);
    const shaB = 'b'.repeat(40);
    const shaC = 'c'.repeat(40);

    await updateSa7Providers({
      dataDir: tmpDir,
      sha: shaA,
      fetchImpl: fetchFrom({
        '/manifest.json': manifestFor(['providers/a.js']),
        '/providers/a.js': 'module.exports = "a-old";',
      }),
    });
    expect(fs.existsSync(previous)).toBe(false);

    await updateSa7Providers({
      dataDir: tmpDir,
      sha: shaB,
      fetchImpl: fetchFrom({
        '/manifest.json': manifestFor(['providers/b.js']),
        '/providers/b.js': 'module.exports = "b-new";',
      }),
    });
    expect(fs.readFileSync(path.join(root, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(shaB);
    expect(fs.readFileSync(path.join(previous, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(shaA);
    expect(fs.readFileSync(path.join(previous, 'providers', 'a.js'), 'utf-8')).toBe(
      'module.exports = "a-old";',
    );
    expect(fs.existsSync(path.join(previous, 'providers', 'b.js'))).toBe(false);

    await expect(
      updateSa7Providers({
        dataDir: tmpDir,
        sha: shaC,
        fetchImpl: fetchFrom({
          '/manifest.json': manifestFor(['providers/c.js']),
        }),
      }),
    ).rejects.toThrow('HTTP 404');
    expect(fs.readFileSync(path.join(root, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(shaB);
    expect(fs.readFileSync(path.join(previous, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(shaA);
    expect(fs.readFileSync(path.join(previous, 'providers', 'a.js'), 'utf-8')).toBe(
      'module.exports = "a-old";',
    );

    await updateSa7Providers({
      dataDir: tmpDir,
      sha: shaC,
      fetchImpl: fetchFrom({
        '/manifest.json': manifestFor(['providers/c.js']),
        '/providers/c.js': 'module.exports = "c";',
      }),
    });
    expect(fs.readFileSync(path.join(root, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(shaC);
    expect(fs.readFileSync(path.join(previous, 'UPSTREAM_COMMIT'), 'utf-8').trim()).toBe(shaB);
    expect(fs.readFileSync(path.join(previous, 'providers', 'b.js'), 'utf-8')).toBe(
      'module.exports = "b-new";',
    );
    expect(fs.existsSync(path.join(previous, 'providers', 'a.js'))).toBe(false);
  });

  it('rejects unsafe provider paths from the upstream manifest', async () => {
    await expect(
      updateSa7Providers({
        dataDir: tmpDir,
        sha,
        fetchImpl: fetchFrom({
          '/manifest.json': manifestFor(['../escape.js']),
        }),
      }),
    ).rejects.toThrow('Unsafe provider filename');
  });
});
