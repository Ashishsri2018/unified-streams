import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SnapshotManager } from "../../src/fleets/nuvio/nuvio/snapshot.js";
import type { AppConfig } from "../../src/fleets/nuvio/types.js";
import type { CodebergClient } from "../../src/fleets/nuvio/source/codeberg.js";
import { createTarGz } from "./testTarballs.js";

const manifest = JSON.stringify({
  scrapers: [
    {
      id: "alpha",
      name: "Alpha",
      filename: "providers/alpha.js",
      enabled: true,
    },
  ],
});

function config(): AppConfig {
  return {
    updateIntervalHours: 20,
    downloadConcurrency: 2,
    pinnedSha: null,
    archiveEnabled: true,
    archiveTimeoutMs: 60_000,
    downloadTimeoutMs: 45_000,
    httpTimeoutMs: 15_000,
    bundledDir: null,
  } as unknown as AppConfig;
}

function logger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe("Nuvio archive snapshots", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  it("downloads the manifest and providers from one archive request", async () => {
    const archive = await createTarGz({
      "nuvio-plugin/manifest.json": manifest,
      "nuvio-plugin/providers/alpha.js": "module.exports = 1;",
    });
    const client = {
      fetchArchive: vi.fn().mockResolvedValue(archive),
      fetchFile: vi.fn(),
    } as unknown as CodebergClient;
    const manager = new SnapshotManager(config(), logger(), client);

    const result = await (
      manager as unknown as {
        downloadSnapshot(sha: string | null): Promise<{
          files: Map<string, Buffer>;
          entries: Array<{ filename: string }>;
        }>;
      }
    ).downloadSnapshot("abc1234");

    expect(client.fetchArchive).toHaveBeenCalledWith("abc1234");
    expect(client.fetchFile).not.toHaveBeenCalled();
    expect(result.files.get("providers/alpha.js")?.toString("utf8")).toBe(
      "module.exports = 1;",
    );
    expect(result.entries.map((entry) => entry.filename)).toEqual([
      "providers/alpha.js",
    ]);
  });

  it("falls back to per-file downloads when the archive fails", async () => {
    const client = {
      fetchArchive: vi.fn().mockRejectedValue(new Error("archive unavailable")),
      fetchFile: vi.fn(async (_sha: string | null, filePath: string) => {
        if (filePath === "manifest.json") return Buffer.from(manifest);
        if (filePath === "providers/alpha.js") {
          return Buffer.from("module.exports = 2;");
        }
        throw new Error(`unexpected file ${filePath}`);
      }),
    } as unknown as CodebergClient;
    const testLogger = logger();
    const manager = new SnapshotManager(config(), testLogger, client);

    const result = await (
      manager as unknown as {
        downloadSnapshot(sha: string | null): Promise<{
          files: Map<string, Buffer>;
        }>;
      }
    ).downloadSnapshot("abc1234");

    expect(client.fetchArchive).toHaveBeenCalledTimes(1);
    expect(client.fetchFile).toHaveBeenCalledWith("abc1234", "manifest.json");
    expect(client.fetchFile).toHaveBeenCalledWith(
      "abc1234",
      "providers/alpha.js",
    );
    expect(result.files.get("providers/alpha.js")?.toString("utf8")).toBe(
      "module.exports = 2;",
    );
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_archive_fallback",
      expect.objectContaining({ sha: "abc1234" }),
    );
  });

  it("rejects an incomplete on-disk snapshot", async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), "nuvio-snapshot-"));
    tempDirs.push(dir);
    await fs.writeFile(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        scrapers: [
          {
            id: "alpha",
            name: "Alpha",
            filename: "providers/alpha.js",
            enabled: true,
          },
          {
            id: "beta",
            name: "Beta",
            filename: "providers/beta.js",
            enabled: true,
          },
        ],
      }),
    );
    await fs.mkdir(path.join(dir, "providers"));
    await fs.writeFile(
      path.join(dir, "providers", "alpha.js"),
      "module.exports = 1;",
    );

    const testLogger = logger();
    const manager = new SnapshotManager(
      config(),
      testLogger,
      {} as CodebergClient,
    );
    const result = await (
      manager as unknown as {
        loadFromDirectory(
          dir: string,
          sha: string,
          fetchedAt: number,
        ): Promise<unknown>;
      }
    ).loadFromDirectory(dir, "abc1234", Date.now());

    expect(result).toBeNull();
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_snapshot_incomplete",
      expect.objectContaining({ missing: 1, total: 2 }),
    );
  });

  it("rejects missing files that are not listed in the missing marker", async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), "nuvio-snapshot-"));
    tempDirs.push(dir);
    await fs.writeFile(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        scrapers: [
          {
            id: "alpha",
            name: "Alpha",
            filename: "providers/alpha.js",
            enabled: true,
          },
          {
            id: "beta",
            name: "Beta",
            filename: "providers/beta.js",
            enabled: true,
          },
        ],
      }),
    );
    await fs.writeFile(
      path.join(dir, "missing.json"),
      JSON.stringify(["providers/alpha.js"]),
    );

    const testLogger = logger();
    const manager = new SnapshotManager(
      config(),
      testLogger,
      {} as CodebergClient,
    );
    const result = await (
      manager as unknown as {
        loadFromDirectory(
          dir: string,
          sha: string,
          fetchedAt: number,
        ): Promise<unknown>;
      }
    ).loadFromDirectory(dir, "abc1234", Date.now());

    expect(result).toBeNull();
    expect(testLogger.warn).toHaveBeenCalledWith(
      "nuvio_snapshot_incomplete",
      expect.objectContaining({ missing: 2, unexpected: 1, total: 2 }),
    );
  });
});
