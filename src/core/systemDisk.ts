import fs from 'node:fs';

export interface SystemDisk {
  path: string;
  totalBytes: number | null;
  freeBytes: number | null;
  availableBytes: number | null;
}

const CACHE_TTL_MS = 5000;
let cached: { at: number; path: string; value: SystemDisk } | null = null;

function read(path: string): SystemDisk {
  try {
    const stats = fs.statfsSync(path);
    const blockSize = Number(stats.bsize);
    if (!Number.isFinite(blockSize) || blockSize <= 0) {
      return { path, totalBytes: null, freeBytes: null, availableBytes: null };
    }
    return {
      path,
      totalBytes: Number(stats.blocks) * blockSize,
      freeBytes: Number(stats.bfree) * blockSize,
      availableBytes: Number(stats.bavail) * blockSize,
    };
  } catch {
    return { path, totalBytes: null, freeBytes: null, availableBytes: null };
  }
}

export function readSystemDisk(path: string, now = Date.now()): SystemDisk {
  if (cached && cached.path === path && now - cached.at < CACHE_TTL_MS) return cached.value;
  const value = read(path);
  cached = { at: now, path, value };
  return value;
}
