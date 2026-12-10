import fs from 'node:fs';
import path from 'node:path';

export interface SystemDisk {
  path: string;
  totalBytes: number | null;
  freeBytes: number | null;
  availableBytes: number | null;
  usedBytes: number | null;
}

const CACHE_TTL_MS = 5000;
let cached: { at: number; path: string; value: SystemDisk } | null = null;

function read(path: string): SystemDisk {
  try {
    const stats = fs.statfsSync(path);
    const blockSize = Number(stats.bsize);
    if (!Number.isFinite(blockSize) || blockSize <= 0) {
      return { path, totalBytes: null, freeBytes: null, availableBytes: null, usedBytes: null };
    }
    return {
      path,
      totalBytes: Number(stats.blocks) * blockSize,
      freeBytes: Number(stats.bfree) * blockSize,
      availableBytes: Number(stats.bavail) * blockSize,
      usedBytes: null,
    };
  } catch {
    return { path, totalBytes: null, freeBytes: null, availableBytes: null, usedBytes: null };
  }
}

export function readSystemDisk(path: string, now = Date.now()): SystemDisk {
  if (cached && cached.path === path && now - cached.at < CACHE_TTL_MS) return cached.value;
  const value = read(path);
  cached = { at: now, path, value };
  return value;
}

const MAX_WALK_ENTRIES = 20000;
let usageCache: { at: number; path: string; value: number | null } | null = null;
let usageInflight: { path: string; promise: Promise<number | null> } | null = null;

async function walkDir(dir: string, budget: { entries: number }): Promise<number> {
  let total = 0;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (budget.entries <= 0) break;
    budget.entries -= 1;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await walkDir(full, budget);
    } else if (entry.isFile()) {
      try {
        total += (await fs.promises.stat(full)).size;
      } catch {
        // Deleted between listing and stat; ignore.
      }
    }
    // Symlinks and special files are not counted.
  }
  return total;
}

/** Total bytes of regular files under `dir` (the DATA_DIR stores). Cached 5s. */
export async function readDataDirUsage(dir: string, now = Date.now()): Promise<number | null> {
  if (usageCache && usageCache.path === dir && now - usageCache.at < CACHE_TTL_MS) {
    return usageCache.value;
  }
  if (usageInflight && usageInflight.path === dir) return usageInflight.promise;
  const promise = (async (): Promise<number | null> => {
    try {
      await fs.promises.stat(dir);
    } catch {
      return null;
    }
    return walkDir(dir, { entries: MAX_WALK_ENTRIES });
  })();
  usageInflight = { path: dir, promise };
  try {
    const value = await promise;
    usageCache = { at: Date.now(), path: dir, value };
    return value;
  } finally {
    if (usageInflight?.promise === promise) usageInflight = null;
  }
}
