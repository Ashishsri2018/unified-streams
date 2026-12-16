import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/fleets/vega/config.js";
import type {
  ProviderSnapshot,
  UpstreamProviderEntry,
} from "../../src/fleets/vega/types.js";
import {
  parseManifest,
  Updater,
} from "../../src/fleets/vega/providers/updater.js";
import {
  emptyState,
  StateStore,
} from "../../src/fleets/vega/providers/state.js";

function logger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function config(dataDir: string): AppConfig {
  return {
    dataDir,
    providerSource: "owner/repo",
    enabledProviders: [],
    disabledProviders: [],
    runtimeOverrides: {},
    hardDisabledProviders: [],
    adoptUpstreamDisabled: [],
    updateConcurrency: 2,
    updateIntervalMinHours: 20,
    updateIntervalMaxHours: 24,
  } as unknown as AppConfig;
}

function entry(value: string): UpstreamProviderEntry {
  return { display_name: value, value, version: "1", disabled: false };
}

async function writeProviderModules(rootDir: string, provider: string): Promise<void> {
  const dir = path.join(rootDir, provider);
  await mkdir(dir, { recursive: true });
  const modules: Record<string, string> = {
    posts: "getSearchPosts",
    meta: "getMeta",
    stream: "getStream",
  };
  for (const [moduleName, exportName] of Object.entries(modules)) {
    const header = `// @vega-provider ${provider}\n// @vega-version 1\n`;
    await writeFile(
      path.join(dir, `${moduleName}.js`),
      `${header}exports.${exportName} = function () { return []; };\n`,
    );
  }
}

describe("Vega updater state", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("ignores manifest source metadata entries when parsing providers", () => {
    const entries = parseManifest(
      Buffer.from(
        JSON.stringify([
          { type: "source", name: "Zenda-Cross", disabled: true },
          { display_name: "Alpha", value: "alpha", version: "1.0.0" },
        ]),
      ),
    );

    expect(entries.map((entry) => entry.value)).toEqual(["alpha"]);
  });

  it("clears a stale install summary when a valid snapshot is activated", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-updater-"));
    dirs.push(dataDir);

    const testLogger = logger();
    const stateStore = new StateStore({
      providerRoot: path.join(dataDir, "providers", "owner"),
      logger: testLogger,
    });
    await stateStore.save({
      ...emptyState(),
      activeSha: "abc1234",
      lastError: "1/2 provider(s) failed to install",
    });

    const registry = { activate: vi.fn() };
    const updater = new Updater({
      config: config(dataDir),
      logger: testLogger,
      registry: registry as never,
      stateStore,
      source: {} as never,
    });
    const entries = [entry("a"), entry("missing")];
    const snapshot: ProviderSnapshot = {
      sha: "abc1234",
      rootDir: path.join(dataDir, "providers", "owner", "abc1234"),
      urls: {},
      bundles: new Map([["a", {} as never]]),
      entries,
      createdAt: Date.now(),
    };

    await (
      updater as unknown as {
        activateLoadedSnapshot(
          snapshot: ProviderSnapshot,
          entries: UpstreamProviderEntry[],
        ): Promise<void>;
      }
    ).activateLoadedSnapshot(snapshot, entries);

    expect(stateStore.get().lastError).toBeNull();
    expect(stateStore.get().providers).toEqual({
      a: expect.objectContaining({ status: "active", error: null }),
    });
    expect(registry.activate).toHaveBeenCalledWith(snapshot);
  });

  it("drops pending providers whose modules are absent at the active SHA", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-updater-"));
    dirs.push(dataDir);

    const testLogger = logger();
    const providerRoot = path.join(dataDir, "providers", "owner");
    const snapshotDir = path.join(providerRoot, "abc1234");
    const entries = [entry("missing")];
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(
      path.join(snapshotDir, "manifest.json"),
      JSON.stringify(entries),
    );

    const stateStore = new StateStore({ providerRoot, logger: testLogger });
    await stateStore.save({
      ...emptyState(),
      activeSha: "abc1234",
      providers: {
        missing: {
          sha: "abc1234",
          version: "1",
          installedAt: new Date().toISOString(),
          status: "pending",
          error: "missing is missing required module posts.js",
        },
      },
    });

    const registry = { activate: vi.fn() };
    const updater = new Updater({
      config: config(dataDir),
      logger: testLogger,
      registry: registry as never,
      stateStore,
      source: {} as never,
    });
    const active: ProviderSnapshot = {
      sha: "abc1234",
      rootDir: snapshotDir,
      urls: {},
      bundles: new Map(),
      entries,
      createdAt: Date.now(),
    };

    await (
      updater as unknown as {
        handleUnchanged(
          active: ProviderSnapshot,
          target: { sha: string },
          reason: string,
          startedAt: number,
        ): Promise<unknown>;
      }
    ).handleUnchanged(active, { sha: "abc1234" }, "test", Date.now());

    expect(stateStore.get().lastError).toBeNull();
    expect(stateStore.get().providers).toEqual({});
  });

  it("keeps non-pending manifest entries when retrying pending providers", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-updater-"));
    dirs.push(dataDir);

    const testLogger = logger();
    const providerRoot = path.join(dataDir, "providers", "owner");
    const snapshotDir = path.join(providerRoot, "abc1234");
    const entries = [entry("a"), entry("b")];
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(
      path.join(snapshotDir, "manifest.json"),
      JSON.stringify(entries),
    );

    const stateStore = new StateStore({ providerRoot, logger: testLogger });
    await stateStore.save({
      ...emptyState(),
      activeSha: "abc1234",
      providers: {
        b: {
          sha: "abc1234",
          version: "1",
          installedAt: new Date().toISOString(),
          status: "pending",
          error: "download failed",
        },
      },
    });

    const registry = { activate: vi.fn() };
    const updater = new Updater({
      config: config(dataDir),
      logger: testLogger,
      registry: registry as never,
      stateStore,
      source: {} as never,
    });
    (
      updater as unknown as {
        retryProvider: () => Promise<{ bundle: unknown; bytes: number }>;
      }
    ).retryProvider = vi.fn(async () => ({ bundle: { entry: entries[1] }, bytes: 1 }));
    const active: ProviderSnapshot = {
      sha: "abc1234",
      rootDir: snapshotDir,
      urls: {},
      bundles: new Map([["a", {} as never]]),
      entries,
      createdAt: Date.now(),
    };

    await (
      updater as unknown as {
        handleUnchanged(
          active: ProviderSnapshot,
          target: { sha: string },
          reason: string,
          startedAt: number,
        ): Promise<unknown>;
      }
    ).handleUnchanged(active, { sha: "abc1234" }, "test", Date.now());

    const activated = registry.activate.mock.calls[0]?.[0] as ProviderSnapshot;
    expect(activated.entries.map((item) => item.value)).toEqual(["a", "b"]);
    expect(Array.from(activated.bundles.keys())).toEqual(["a", "b"]);
  });

  it("isolates non-missing provider module errors while loading a snapshot from disk", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-updater-"));
    dirs.push(dataDir);

    const testLogger = logger();
    const providerRoot = path.join(dataDir, "providers", "owner");
    const snapshotDir = path.join(providerRoot, "abc1234");
    const entries = [entry("a"), entry("bad")];
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(
      path.join(snapshotDir, "manifest.json"),
      JSON.stringify(entries),
    );
    await writeFile(path.join(snapshotDir, "urls.json"), "{}");
    await writeProviderModules(snapshotDir, "a");
    await writeProviderModules(snapshotDir, "bad");
    await writeFile(
      path.join(snapshotDir, "bad", "posts.js"),
      "// @vega-provider bad\n// @vega-version 1\nexports.getSearchPosts = ;\n",
    );

    const updater = new Updater({
      config: config(dataDir),
      logger: testLogger,
      registry: { activate: vi.fn() } as never,
      stateStore: new StateStore({ providerRoot, logger: testLogger }),
      source: {} as never,
    });

    const loaded = await (
      updater as unknown as {
        loadSnapshotFromDisk(sha: string): Promise<{
          snapshot: ProviderSnapshot;
        } | null>;
      }
    ).loadSnapshotFromDisk("abc1234");

    expect(loaded).not.toBeNull();
    expect(loaded?.snapshot.bundles.has("a")).toBe(true);
    expect(loaded?.snapshot.bundles.has("bad")).toBe(false);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_snapshot_entry_unavailable",
      expect.objectContaining({ provider: "bad" }),
    );
  });

  it("reloads manifest entries after stripping dead settings flags", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-updater-"));
    dirs.push(dataDir);

    const testLogger = logger();
    const providerRoot = path.join(dataDir, "providers", "owner");
    const snapshotDir = path.join(providerRoot, "abc1234");
    const entries = [{ ...entry("animesalt"), hasSettings: true }];
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(
      path.join(snapshotDir, "manifest.json"),
      JSON.stringify(entries),
    );
    await writeFile(path.join(snapshotDir, "urls.json"), "{}");
    await writeProviderModules(snapshotDir, "animesalt");

    const updater = new Updater({
      config: config(dataDir),
      logger: testLogger,
      registry: { activate: vi.fn() } as never,
      stateStore: new StateStore({ providerRoot, logger: testLogger }),
      source: {} as never,
    });

    const loaded = await (
      updater as unknown as {
        loadSnapshotFromDisk(sha: string): Promise<{
          snapshot: ProviderSnapshot;
          entries: UpstreamProviderEntry[];
        } | null>;
      }
    ).loadSnapshotFromDisk("abc1234");

    expect(loaded?.entries[0]?.hasSettings).toBe(false);
    expect(loaded?.snapshot.entries[0]?.hasSettings).toBe(false);
  });

  it("loads available providers when a manifest entry has no modules", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-updater-"));
    dirs.push(dataDir);

    const testLogger = logger();
    const providerRoot = path.join(dataDir, "providers", "owner");
    const snapshotDir = path.join(providerRoot, "abc1234");
    const entries = [entry("a"), entry("missing")];
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(
      path.join(snapshotDir, "manifest.json"),
      JSON.stringify(entries),
    );
    await writeFile(path.join(snapshotDir, "urls.json"), "{}");
    await writeProviderModules(snapshotDir, "a");

    const stateStore = new StateStore({ providerRoot, logger: testLogger });
    const updater = new Updater({
      config: config(dataDir),
      logger: testLogger,
      registry: { activate: vi.fn() } as never,
      stateStore,
      source: {} as never,
    });

    const loaded = await (
      updater as unknown as {
        loadSnapshotFromDisk(sha: string): Promise<{
          snapshot: ProviderSnapshot;
          entries: UpstreamProviderEntry[];
        } | null>;
      }
    ).loadSnapshotFromDisk("abc1234");

    expect(loaded?.snapshot.bundles.has("a")).toBe(true);
    expect(loaded?.snapshot.bundles.has("missing")).toBe(false);
    expect(loaded?.entries.map((value) => value.value)).toEqual([
      "a",
      "missing",
    ]);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_snapshot_entry_unavailable",
      expect.objectContaining({ provider: "missing" }),
    );
  });
});
