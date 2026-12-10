import fs from 'node:fs';
import path from 'node:path';
import { resolveSnapshotDir, type AppEnv } from './env.js';
import { DEFAULT_SOURCE_REPOS } from './updater/sources.js';

/**
 * Disk layout: DATA_DIR (the persistent volume) holds only the small JSON
 * stores that cannot be re-derived (gateway config stores, updater state,
 * Vega kv/cookies). Provider snapshots are regenerable — seeded from the
 * bundled baselines and refreshed by the updater — so they live under
 * SNAPSHOT_DIR (ephemeral container disk in production, DATA_DIR itself
 * when SNAPSHOT_DIR is unset, e.g. local dev).
 */
export function ensureFleetDirs(env: AppEnv): void {
  const snapshotDir = resolveSnapshotDir(env);
  const dirs = [
    env.DATA_DIR,
    path.join(env.DATA_DIR, 'vega'),
    snapshotDir,
    path.join(snapshotDir, 'sa7'),
    path.join(snapshotDir, 'nuvio'),
    path.join(snapshotDir, 'vega'),
    path.join(snapshotDir, 'tmp'),
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  const vegaOwner = (env.VEGA_SOURCE ?? DEFAULT_SOURCE_REPOS.vega).split('/')[0] ?? 'Zenda-Cross';
  const vegaTarget = path.join(snapshotDir, 'vega', 'providers', vegaOwner);
  if (!fs.existsSync(vegaTarget)) {
    const distBaseline = path.resolve(process.cwd(), 'dist/fleets/vega/providers-baseline/Zenda-Cross');
    const srcBaseline = path.resolve(process.cwd(), 'src/fleets/vega/providers-baseline/Zenda-Cross');
    const baseline = fs.existsSync(distBaseline) ? distBaseline : srcBaseline;
    if (fs.existsSync(baseline)) {
      fs.mkdirSync(path.dirname(vegaTarget), { recursive: true });
      fs.cpSync(baseline, vegaTarget, { recursive: true });
    }
  }

  const sa7Target = path.join(snapshotDir, 'sa7', 'cb-providers');
  if (!fs.existsSync(path.join(sa7Target, 'manifest.json'))) {
    const distSa7 = path.resolve(process.cwd(), 'dist/fleets/sa7/vendor/cb-providers');
    const srcSa7 = path.resolve(process.cwd(), 'src/fleets/sa7/vendor/cb-providers');
    const bundled = fs.existsSync(distSa7) ? distSa7 : srcSa7;
    if (fs.existsSync(bundled)) {
      fs.mkdirSync(sa7Target, { recursive: true });
      fs.cpSync(bundled, sa7Target, { recursive: true });
    }
  }

  // One-time migration for volumes created before the snapshot split: drop
  // the regenerable snapshot trees left under DATA_DIR so they stop being
  // billed. Everything else (JSON stores, Vega kv/cookies) is kept.
  if (snapshotDir !== path.resolve(env.DATA_DIR)) {
    removeBestEffort(path.join(env.DATA_DIR, 'sa7', 'cb-providers'));
    removeBestEffort(path.join(env.DATA_DIR, 'nuvio'));
    removeBestEffort(path.join(env.DATA_DIR, 'vega', 'providers'));
    const sa7Dir = path.join(env.DATA_DIR, 'sa7');
    try {
      for (const name of fs.readdirSync(sa7Dir)) {
        if (name.startsWith('.cb-providers.')) {
          removeBestEffort(path.join(sa7Dir, name));
        }
      }
    } catch {
      // DATA_DIR/sa7 may not exist on a fresh volume; nothing to sweep.
    }
    // Recreate the (now snapshot-free) nuvio dir the volume layout expects.
    fs.mkdirSync(path.join(env.DATA_DIR, 'nuvio'), { recursive: true });
  }
}

function removeBestEffort(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // Best-effort sweep: a failed removal only leaves regenerable bytes behind.
  }
}
