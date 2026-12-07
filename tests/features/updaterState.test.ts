import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UpdaterStateStore } from '../../src/core/updater/state.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-state-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('UpdaterStateStore', () => {
  it('starts from defaults including an empty etag', () => {
    const store = new UpdaterStateStore(tempDir(), 'sa7');
    expect(store.get()).toMatchObject({ sha: null, etag: null, lastError: null });
  });

  it('persists and reloads the etag validator', () => {
    const dir = tempDir();
    const store = new UpdaterStateStore(dir, 'sa7');
    store.update({ sha: 'a'.repeat(40), etag: 'W/"etag-1"' });

    const reloaded = new UpdaterStateStore(dir, 'sa7');
    expect(reloaded.get().sha).toBe('a'.repeat(40));
    expect(reloaded.get().etag).toBe('W/"etag-1"');
  });

  it('loads legacy state files without an etag field', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'nuvio-updater-state.json'),
      JSON.stringify({
        sha: 'b'.repeat(40),
        fetchedAt: 1,
        lastCheck: 2,
        lastSuccess: 3,
        nextRun: 4,
        lastError: null,
      }),
    );

    const store = new UpdaterStateStore(dir, 'nuvio');
    expect(store.get().sha).toBe('b'.repeat(40));
    expect(store.get().etag).toBeNull();
  });
});
