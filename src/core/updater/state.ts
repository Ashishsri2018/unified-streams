import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '../atomicFile.js';
import { WorkerSnapshot } from '../telemetry.js';

export interface UpdaterState {
  sha: string | null;
  etag: string | null;
  fetchedAt: number | null;
  lastCheck: number | null;
  lastSuccess: number | null;
  nextRun: number | null;
  lastError: string | null;
  // forkPatches.FORK_PATCH_EPOCH recorded at last successful install.
  // Absent/0 in pre-patch state files, which reads as stale.
  forkPatchEpoch: number;
}

const DEFAULT_STATE: UpdaterState = {
  sha: null,
  etag: null,
  fetchedAt: null,
  lastCheck: null,
  lastSuccess: null,
  nextRun: null,
  lastError: null,
  forkPatchEpoch: 0,
};

export class UpdaterStateStore {
  private readonly filePath: string;
  private state: UpdaterState;

  constructor(dataDir: string, fleet: string) {
    this.filePath = path.join(dataDir, `${fleet}-updater-state.json`);
    this.state = this.load();
  }

  private load(): UpdaterState {
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const merged = { ...DEFAULT_STATE, ...(parsed as Partial<UpdaterState>) };
          if (!Number.isInteger(merged.forkPatchEpoch) || merged.forkPatchEpoch < 0) {
            merged.forkPatchEpoch = 0;
          }
          return merged;
        }
      } catch {
        // Fall back to default
      }
    }
    return { ...DEFAULT_STATE };
  }

  get(): UpdaterState {
    return { ...this.state };
  }

  update(patch: Partial<UpdaterState>): void {
    this.state = { ...this.state, ...patch };
    try {
      writeFileAtomicSync(this.filePath, JSON.stringify(this.state, null, 2));
    } catch {
      // Ignore write failures in read-only setups
    }
  }

  toSnapshot(refreshing = false): WorkerSnapshot {
    const fetchedAtStr = this.state.fetchedAt ? new Date(this.state.fetchedAt).toISOString() : null;
    const ageMs = this.state.fetchedAt ? Math.max(0, Date.now() - this.state.fetchedAt) : null;

    return {
      sha: this.state.sha,
      fetchedAt: fetchedAtStr,
      ageMs,
      refreshing,
      lastError: this.state.lastError,
    };
  }
}
