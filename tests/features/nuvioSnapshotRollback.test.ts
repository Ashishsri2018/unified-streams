import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SnapshotManager } from "../../src/fleets/nuvio/nuvio/snapshot.js";
import type { AppConfig, NuvioSnapshot } from "../../src/fleets/nuvio/types.js";
import type { CodebergClient } from "../../src/fleets/nuvio/source/codeberg.js";

const SCRAPER_JS = `
async function getStreams() { return []; }
module.exports = { getStreams };
`;

function logger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

const tempDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-nuvio-rollback-"));
  tempDirs.push(dir);
  return dir;
}

function scraper(id = "alpha") {
  return {
    id,
    name: id,
    filename: `providers/${id}.js`,
    supportedTypes: ["movie"],
    enabled: true,
  };
}

function manifestBytes(id = "alpha"): Buffer {
  return Buffer.from(
    JSON.stringify({ name: "Nuvio", version: "1", scrapers: [scraper(id)] }),
  );
}

function writeSnapshotAt(
  dir: string,
  options: { providerId?: string; manifestText?: string; writeProvider?: boolean } = {},
): void {
  const providerId = options.providerId ?? "alpha";
  fs.mkdirSync(path.join(dir, "providers"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    options.manifestText ?? manifestBytes(providerId).toString("utf8"),
  );
  if (options.writeProvider !== false) {
    fs.writeFileSync(
      path.join(dir, "providers", `${providerId}.js`),
      SCRAPER_JS,
    );
  }
}

function writeSnapshotDir(
  cacheDir: string,
  sha: string,
  options: { providerId?: string; manifestText?: string } = {},
): string {
  const dir = path.join(cacheDir, sha);
  writeSnapshotAt(dir, options);
  return dir;
}

function writeState(cacheDir: string, state: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(cacheDir, "state.json"),
    JSON.stringify(state),
  );
}

function readState(cacheDir: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(cacheDir, "state.json"), "utf8"),
  ) as Record<string, unknown>;
}

function snapshotConfig(
  cacheDir: string,
  overrides: Record<string, unknown> = {},
): AppConfig {
  return {
    source: "eclipsia/nuvio-plugin",
    branch: "pages",
    pinnedSha: null,
    updateIntervalHours: 20,
    updateOnStart: true,
    cacheDir,
    bundledDir: null,
    downloadConcurrency: 2,
    archiveEnabled: false,
    archiveTimeoutMs: 60_000,
    downloadTimeoutMs: 45_000,
    httpTimeoutMs: 15_000,
    enabledScrapers: [],
    disabledScrapers: [],
    runtimeOverrides: {},
    scraperSettings: {},
    tmdbApiKey: undefined,
    proxyEnabled: false,
    residentialProxyEnabled: false,
    hardDisabledProviders: [],
    adoptUpstreamDisabled: [],
    selectionVersion: 1,
    ...overrides,
  } as unknown as AppConfig;
}

function downloadClient(sha: string, providerId = "alpha") {
  const manifest = manifestBytes(providerId);
  return {
    resolveHead: vi.fn(async () => sha),
    fetchArchive: vi.fn(async () => {
      throw new Error("no archive");
    }),
    fetchFile: vi.fn(async (_sha: string | null, filePath: string) => {
      if (filePath === "manifest.json") return manifest;
      if (filePath === `providers/${providerId}.js`) {
        return Buffer.from(SCRAPER_JS);
      }
      throw new Error(`unexpected file ${filePath}`);
    }),
    fetchRemoteFile: vi.fn(),
  };
}

function failingClient() {
  return {
    resolveHead: vi.fn(async () => {
      throw new Error("head offline");
    }),
    fetchArchive: vi.fn(async () => {
      throw new Error("archive offline");
    }),
    fetchFile: vi.fn(async () => {
      throw new Error("network down");
    }),
    fetchRemoteFile: vi.fn(async () => {
      throw new Error("network down");
    }),
  };
}

interface ManagerInternals {
  snapshot: NuvioSnapshot | null;
  readState(): Promise<Record<string, unknown> | null>;
  loadFromDisk(
    requireFresh: boolean,
    expectedSha?: string,
  ): Promise<NuvioSnapshot | null>;
}

function internals(manager: SnapshotManager): ManagerInternals {
  return manager as unknown as ManagerInternals;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Nuvio snapshot rollback", () => {
  const shaA = "a".repeat(40);
  const shaB = "b".repeat(40);
  const shaC = "c".repeat(40);

  it("retains the previous snapshot across updates and cleans older directories", async () => {
    const cacheDir = tmpDir();
    const client = downloadClient(shaA);
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      logger(),
      client as unknown as CodebergClient,
    );
    fs.mkdirSync(path.join(cacheDir, "stale1234"), { recursive: true });

    const first = await manager.refresh(true);
    expect(first?.sha).toBe(shaA);
    expect(readState(cacheDir)).toMatchObject({ sha: shaA });
    expect(readState(cacheDir).previousSha).toBeUndefined();
    expect(fs.existsSync(path.join(cacheDir, "stale1234"))).toBe(false);

    client.resolveHead.mockResolvedValue(shaB);
    const second = await manager.refresh(true);
    expect(second?.sha).toBe(shaB);
    expect(fs.existsSync(path.join(cacheDir, shaA))).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, shaB))).toBe(true);
    expect(readState(cacheDir)).toMatchObject({
      sha: shaB,
      previousSha: shaA,
      previousFetchedAt: first?.fetchedAt,
    });

    client.resolveHead.mockResolvedValue(shaC);
    const third = await manager.refresh(true);
    expect(third?.sha).toBe(shaC);
    expect(fs.existsSync(path.join(cacheDir, shaA))).toBe(false);
    expect(fs.existsSync(path.join(cacheDir, shaB))).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, shaC))).toBe(true);
    expect(readState(cacheDir)).toMatchObject({
      sha: shaC,
      previousSha: shaB,
      previousFetchedAt: second?.fetchedAt,
    });
  });

  it("falls back to the previous snapshot when the active directory is corrupt", async () => {
    const cacheDir = tmpDir();
    writeSnapshotDir(cacheDir, shaA);
    writeSnapshotDir(cacheDir, shaB, { manifestText: "{broken", writeProvider: false });
    const previousFetchedAt = Date.now() - 60_000;
    writeState(cacheDir, {
      sha: shaB,
      fetchedAt: Date.now(),
      previousSha: shaA,
      previousFetchedAt,
    });
    const testLogger = logger();
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      testLogger,
      {} as CodebergClient,
    );

    const loaded = await manager.refresh(false);

    expect(loaded?.sha).toBe(shaA);
    expect(readState(cacheDir)).toEqual({
      sha: shaA,
      fetchedAt: previousFetchedAt,
    });
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_snapshot_fallback_previous",
      { sha: shaA, failedSha: shaB },
    );
    expect(manager.getHealth()).toMatchObject({
      status: "ok",
      sha: shaA,
      lastError: null,
    });
  });

  it("honors expectedShas, freshness, and malformed previous metadata", async () => {
    const cacheDir = tmpDir();
    writeSnapshotDir(cacheDir, shaA);
    writeSnapshotDir(cacheDir, shaB, { manifestText: "{broken", writeProvider: false });
    const staleFetchedAt =
      Date.now() - 25 * 3_600_000;
    writeState(cacheDir, {
      sha: shaB,
      fetchedAt: Date.now(),
      previousSha: shaA,
      previousFetchedAt: staleFetchedAt,
    });
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      logger(),
      {} as CodebergClient,
    );

    await expect(internals(manager).loadFromDisk(true)).resolves.toBeNull();
    await expect(internals(manager).loadFromDisk(false, shaB)).resolves.toBeNull();
    const loaded = await internals(manager).loadFromDisk(false, shaA);
    expect(loaded?.sha).toBe(shaA);
    expect(readState(cacheDir)).toEqual({
      sha: shaA,
      fetchedAt: staleFetchedAt,
    });

    const metadataDir = tmpDir();
    writeSnapshotDir(metadataDir, shaA);
    const fetchedAt = Date.now();
    writeState(metadataDir, {
      sha: shaA,
      fetchedAt,
      previousSha: shaA,
      previousFetchedAt: fetchedAt - 1_000,
    });
    const metadataManager = new SnapshotManager(
      snapshotConfig(metadataDir),
      logger(),
      {} as CodebergClient,
    );
    await expect(internals(metadataManager).readState()).resolves.toEqual({
      sha: shaA,
      fetchedAt,
    });

    writeState(metadataDir, {
      sha: shaA,
      fetchedAt,
      previousSha: "short",
      previousFetchedAt: "not-a-number",
    });
    await expect(internals(metadataManager).readState()).resolves.toEqual({
      sha: shaA,
      fetchedAt,
    });

    writeState(metadataDir, {
      sha: shaA,
      fetchedAt,
      previousSha: shaB,
      previousFetchedAt: 123,
    });
    await expect(internals(metadataManager).readState()).resolves.toEqual({
      sha: shaA,
      fetchedAt,
      previousSha: shaB,
      previousFetchedAt: 123,
    });

    writeSnapshotDir(metadataDir, shaA, { manifestText: "{broken", writeProvider: false });
    writeState(metadataDir, {
      sha: shaA,
      fetchedAt,
      previousSha: "short",
      previousFetchedAt: "not-a-number",
    });
    await expect(internals(metadataManager).loadFromDisk(false)).resolves.toBeNull();
  });

  it("preserves previous metadata when reusing a disk snapshot for the same SHA", async () => {
    const cacheDir = tmpDir();
    writeSnapshotDir(cacheDir, shaA);
    writeSnapshotDir(cacheDir, shaB);
    const previousFetchedAt = Date.now() - 120_000;
    const oldFetchedAt = Date.now() - 25 * 3_600_000;
    writeState(cacheDir, {
      sha: shaB,
      fetchedAt: oldFetchedAt,
      previousSha: shaA,
      previousFetchedAt,
    });
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      logger(),
      downloadClient(shaB) as unknown as CodebergClient,
    );

    const refreshed = await manager.refresh(true);

    expect(refreshed?.sha).toBe(shaB);
    const persisted = readState(cacheDir);
    expect(persisted.sha).toBe(shaB);
    expect(Number(persisted.fetchedAt)).toBeGreaterThan(oldFetchedAt);
    expect(persisted).toMatchObject({
      previousSha: shaA,
      previousFetchedAt,
    });
    expect(fs.existsSync(path.join(cacheDir, shaA))).toBe(true);
  });

  it("preserves previous metadata when reusing the in-memory active snapshot", async () => {
    const cacheDir = tmpDir();
    writeSnapshotDir(cacheDir, shaA);
    const oldFetchedAt = Date.now() - 120_000;
    const previousFetchedAt = Date.now() - 240_000;
    writeState(cacheDir, {
      sha: shaB,
      fetchedAt: oldFetchedAt,
      previousSha: shaA,
      previousFetchedAt,
    });
    const testLogger = logger();
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      testLogger,
      downloadClient(shaB) as unknown as CodebergClient,
    );
    internals(manager).snapshot = {
      sha: shaB,
      fetchedAt: oldFetchedAt,
      scrapers: [],
      entries: [],
      dir: path.join(cacheDir, shaB),
      providerIds: [],
    };

    const refreshed = await manager.refresh(true);

    expect(refreshed?.sha).toBe(shaB);
    expect(Number(refreshed?.fetchedAt)).toBeGreaterThan(oldFetchedAt);
    const persisted = readState(cacheDir);
    expect(persisted.sha).toBe(shaB);
    expect(persisted).toMatchObject({
      previousSha: shaA,
      previousFetchedAt,
    });
    expect(testLogger.info).toHaveBeenCalledWith("nuvio_snapshot_reused", {
      sha: shaB,
      source: "active",
    });
    expect(fs.existsSync(path.join(cacheDir, shaA))).toBe(true);
  });

  it("repairs a corrupt snapshot on network refresh while preserving the previous snapshot", async () => {
    const cacheDir = tmpDir();
    writeSnapshotDir(cacheDir, shaA);
    writeSnapshotDir(cacheDir, shaB, { manifestText: "{broken", writeProvider: false });
    const oldFetchedAt = Date.now() - 25 * 3_600_000;
    const previousFetchedAt = Date.now() - 48 * 3_600_000;
    writeState(cacheDir, {
      sha: shaB,
      fetchedAt: oldFetchedAt,
      previousSha: shaA,
      previousFetchedAt,
    });
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      logger(),
      downloadClient(shaB) as unknown as CodebergClient,
    );

    const repaired = await manager.refresh(true);

    expect(repaired?.sha).toBe(shaB);
    const persisted = readState(cacheDir);
    expect(persisted.sha).toBe(shaB);
    expect(Number(persisted.fetchedAt)).toBeGreaterThan(oldFetchedAt);
    expect(persisted).toMatchObject({
      previousSha: shaA,
      previousFetchedAt,
    });
    expect(fs.existsSync(path.join(cacheDir, shaA))).toBe(true);
    expect(
      JSON.parse(
        fs.readFileSync(path.join(cacheDir, shaB, "manifest.json"), "utf8"),
      ),
    ).toMatchObject({ scrapers: [{ id: "alpha" }] });
    expect(manager.getHealth()).toMatchObject({
      status: "ok",
      sha: shaB,
      lastError: null,
    });
  });

  it("keeps the active snapshot and reports degraded health when refresh fails", async () => {
    const cacheDir = tmpDir();
    const testLogger = logger();
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      testLogger,
      failingClient() as unknown as CodebergClient,
    );
    const active: NuvioSnapshot = {
      sha: shaA,
      fetchedAt: Date.now(),
      scrapers: [],
      entries: [],
      dir: path.join(cacheDir, shaA),
      providerIds: [],
    };
    internals(manager).snapshot = active;

    const result = await manager.refresh(true);

    expect(result).toBe(active);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_snapshot_refresh_failed_keeping_active",
      { error: expect.stringContaining("network down") },
    );
    expect(manager.getHealth()).toMatchObject({
      status: "degraded",
      sha: shaA,
      lastError: expect.stringContaining("network down"),
    });
  });

  it("falls back to a disk snapshot on refresh failure and reports degraded health", async () => {
    const cacheDir = tmpDir();
    writeSnapshotDir(cacheDir, shaA);
    writeState(cacheDir, { sha: shaA, fetchedAt: Date.now() });
    const testLogger = logger();
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir),
      testLogger,
      failingClient() as unknown as CodebergClient,
    );

    const result = await manager.refresh(true);

    expect(result?.sha).toBe(shaA);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_snapshot_refresh_failed_using_disk",
      { error: expect.stringContaining("network down") },
    );
    expect(manager.getHealth()).toMatchObject({
      status: "degraded",
      sha: shaA,
      lastError: expect.stringContaining("network down"),
    });
  });

  it("falls back to a bundled snapshot on refresh failure and reports degraded health", async () => {
    const base = tmpDir();
    const cacheDir = path.join(base, "cache");
    const bundledDir = path.join(base, "bundled");
    fs.mkdirSync(cacheDir, { recursive: true });
    writeSnapshotAt(bundledDir);
    writeState(bundledDir, { sha: shaA, fetchedAt: Date.now() });
    const testLogger = logger();
    const manager = new SnapshotManager(
      snapshotConfig(cacheDir, { bundledDir }),
      testLogger,
      failingClient() as unknown as CodebergClient,
    );

    const result = await manager.refresh(true);

    expect(result?.sha).toBe(shaA);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_snapshot_refresh_failed_using_bundled",
      { error: expect.stringContaining("network down") },
    );
    expect(manager.getHealth()).toMatchObject({
      status: "degraded",
      sha: shaA,
      lastError: expect.stringContaining("network down"),
    });
  });

  it("reports error health when no fallback snapshot is available", async () => {
    const testLogger = logger();
    const manager = new SnapshotManager(
      snapshotConfig(tmpDir()),
      testLogger,
      failingClient() as unknown as CodebergClient,
    );

    await expect(manager.refresh(true)).resolves.toBeNull();
    expect(testLogger.error).toHaveBeenCalledWith(
      "nuvio_snapshot_refresh_failed",
      { error: expect.stringContaining("network down") },
    );
    expect(manager.getHealth()).toMatchObject({
      status: "error",
      sha: null,
      lastError: expect.stringContaining("network down"),
    });
  });
});
