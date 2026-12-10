import { describe, it, expect, vi, beforeEach } from 'vitest';

const { statfsSync } = vi.hoisted(() => ({ statfsSync: vi.fn() }));

vi.mock('node:fs', () => ({ default: { statfsSync } }));

import { readSystemDisk } from '../../src/core/systemDisk.js';

describe('readSystemDisk', () => {
  beforeEach(() => {
    statfsSync.mockReset();
  });

  it('returns total, free, and available bytes', () => {
    statfsSync.mockReturnValue({ bsize: 4096, blocks: 100, bfree: 40, bavail: 30 });

    expect(readSystemDisk('/data-a', 1_000)).toEqual({
      path: '/data-a',
      totalBytes: 409600,
      freeBytes: 163840,
      availableBytes: 122880,
      usedBytes: null,
    });
  });

  it('returns nulls when statfs fails', () => {
    statfsSync.mockImplementation(() => {
      throw new Error('missing');
    });

    expect(readSystemDisk('/missing', 1_000)).toEqual({
      path: '/missing',
      totalBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedBytes: null,
    });
  });

  it('caches results per path', () => {
    statfsSync.mockReturnValue({ bsize: 1024, blocks: 10, bfree: 5, bavail: 4 });

    readSystemDisk('/cached', 1_000);
    readSystemDisk('/cached', 2_000);

    expect(statfsSync).toHaveBeenCalledTimes(1);
  });
});
