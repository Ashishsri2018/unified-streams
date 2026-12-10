import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureFleetDirs } from '../../src/core/fleetBootstrap.js';
import type { AppEnv } from '../../src/core/env.js';

// ensureFleetDirs resolves bundled baselines from process.cwd(), so these
// tests run against the repo root and must not depend on dist/ contents.

function makeEnv(dataDir: string, snapshotDir?: string): AppEnv {
  return { DATA_DIR: dataDir, SNAPSHOT_DIR: snapshotDir } as AppEnv;
}

describe('ensureFleetDirs', () => {
  let dir: string;
  const cwd = process.cwd();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleetboot-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    process.chdir(cwd);
  });

  it('creates the data dir and all fleet subdirectories', () => {
    const dataDir = path.join(dir, 'fresh-data');
    ensureFleetDirs(makeEnv(dataDir));

    for (const sub of ['', 'sa7', 'nuvio', 'vega', 'tmp']) {
      expect(fs.existsSync(path.join(dataDir, sub))).toBe(true);
    }
  });

  it('is idempotent on an existing tree', () => {
    const dataDir = path.join(dir, 'data2');
    ensureFleetDirs(makeEnv(dataDir));
    // Plant a marker file to prove nothing is wiped on re-run
    fs.writeFileSync(path.join(dataDir, 'marker.txt'), 'keep');
    expect(() => ensureFleetDirs(makeEnv(dataDir))).not.toThrow();
    expect(fs.readFileSync(path.join(dataDir, 'marker.txt'), 'utf-8')).toBe('keep');
  });

  it('seeds the SA7 provider copy from the bundled vendor snapshot', () => {
    process.chdir(cwd); // baseline resolution uses cwd
    const dataDir = path.join(dir, 'data3');
    ensureFleetDirs(makeEnv(dataDir));

    const target = path.join(dataDir, 'sa7', 'cb-providers');
    const srcBundled = path.join(cwd, 'src/fleets/sa7/vendor/cb-providers');
    const distBundled = path.join(cwd, 'dist/fleets/sa7/vendor/cb-providers');
    const bundled = fs.existsSync(distBundled) ? distBundled : srcBundled;

    if (fs.existsSync(path.join(bundled, 'manifest.json'))) {
      expect(fs.existsSync(path.join(target, 'manifest.json'))).toBe(true);
      const seeded = JSON.parse(
        fs.readFileSync(path.join(target, 'manifest.json'), 'utf-8'),
      ) as { name?: string };
      expect(seeded.name).toBe('CB Provider Repo');
    } else {
      // No bundled snapshot in this checkout: target simply stays absent.
      expect(fs.existsSync(target)).toBe(false);
    }
  });

  it('does not re-seed SA7 when the target already has a manifest', () => {
    const dataDir = path.join(dir, 'data4');
    const target = path.join(dataDir, 'sa7', 'cb-providers');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'manifest.json'), '{"version":"custom"}');

    ensureFleetDirs(makeEnv(dataDir));
    const kept = JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf-8'));
    expect(kept.version).toBe('custom');
  });

  it('seeds snapshots into SNAPSHOT_DIR and sweeps legacy volume snapshot trees', () => {
    process.chdir(cwd);
    const dataDir = path.join(dir, 'volume');
    const snapshotDir = path.join(dir, 'ephemeral');

    // Legacy layout from before the split: snapshots under DATA_DIR.
    fs.mkdirSync(path.join(dataDir, 'sa7', 'cb-providers'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'sa7', 'cb-providers', 'manifest.json'), '{"legacy":true}');
    fs.mkdirSync(path.join(dataDir, 'nuvio', 'abc123'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'nuvio', 'state.json'), '{}');
    fs.mkdirSync(path.join(dataDir, 'vega', 'providers', 'Zenda-Cross', 'oldsha'), { recursive: true });
    // Volume stores that must survive the sweep.
    fs.writeFileSync(path.join(dataDir, 'vega', 'kv.json'), '{"keep":true}');
    fs.writeFileSync(path.join(dataDir, 'vega', 'cookies.json'), '{}');

    ensureFleetDirs(makeEnv(dataDir, snapshotDir));

    expect(fs.existsSync(path.join(snapshotDir, 'sa7', 'cb-providers', 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'sa7', 'cb-providers'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'nuvio', 'abc123'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'nuvio'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'vega', 'providers'))).toBe(false);
    expect(fs.readFileSync(path.join(dataDir, 'vega', 'kv.json'), 'utf-8')).toContain('keep');
    expect(fs.existsSync(path.join(dataDir, 'vega', 'cookies.json'))).toBe(true);

    const srcBaseline = path.join(cwd, 'src/fleets/vega/providers-baseline/Zenda-Cross');
    if (fs.existsSync(srcBaseline)) {
      expect(fs.existsSync(path.join(snapshotDir, 'vega', 'providers', 'Zenda-Cross'))).toBe(true);
    }
  });

  it('seeds the Vega Zenda-Cross baseline when missing', () => {
    process.chdir(cwd);
    const dataDir = path.join(dir, 'data5');
    ensureFleetDirs(makeEnv(dataDir));

    const target = path.join(dataDir, 'vega', 'providers', 'Zenda-Cross');
    const srcBundled = path.join(cwd, 'src/fleets/vega/providers-baseline/Zenda-Cross');
    const distBundled = path.join(cwd, 'dist/fleets/vega/providers-baseline/Zenda-Cross');
    const bundled = fs.existsSync(distBundled) ? distBundled : srcBundled;

    if (fs.existsSync(bundled)) {
      expect(fs.existsSync(target)).toBe(true);
      // Copied baseline must include the vendored commit directory
      const entries = fs.readdirSync(target);
      expect(entries.some((name) => fs.statSync(path.join(target, name)).isDirectory())).toBe(true);
    } else {
      expect(fs.existsSync(target)).toBe(false);
    }
  });
});