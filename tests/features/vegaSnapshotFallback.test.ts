import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/fleets/vega/config.js";
import type {
  ProviderSnapshot,
  UpstreamProviderEntry,
} from "../../src/fleets/vega/types.js";
import { Updater } from "../../src/fleets/vega/providers/updater.js";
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

function config(
  dataDir: string,
  overrides: Record<string, unknown> = {},
): AppConfig {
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
    updateOnStart: false,
    ...overrides,
  } as unknown as AppConfig;
}

function entry(value: string): UpstreamProviderEntry {
  return { display_name: value, value, version: "1", disabled: false };
}

async function writeProviderModules(
  snapshotDir: string,
  provider: string,
): Promise<void> {
  const dir = path.join(snapshotDir, provider);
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

async function writeSnapshot(
  snapshotDir: string,
  options: {
    providers?: string[];
    omitModules?: string[];
    manifestText?: string;
  } = {},
): Promise<void> {
  const providers = options.providers ?? ["alpha"];
  await mkdir(snapshotDir, { recursive: true });
  await writeFile(
    path.join(snapshotDir, "manifest.json"),
    options.manifestText ?? JSON.stringify(providers.map(entry)),
  );
  await writeFile(path.join(snapshotDir, "urls.json"), "{}");
  for (const provider of providers) {
    if ((options.omitModules ?? []).includes(provider)) continue;
    await writeProviderModules(snapshotDir, provider);
  }
}

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("Vega snapshot fallback", () => {
  const shaA = "aaaaaaa";
  const shaB = "bbbbbbb";

  async function setup(
    stateOverrides: Record<string, unknown> = {},
    configOverrides: Record<string, unknown> = {},
  ) {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "vega-fallback-"));
    tempDirs.push(dataDir);
    const providerRoot = path.join(dataDir, "providers", "owner");
    const dirA = path.join(providerRoot, shaA);
    const dirB = path.join(providerRoot, shaB);
    await mkdir(providerRoot, { recursive: true });
    const testLogger = logger();
    const stateStore = new StateStore({ providerRoot, logger: testLogger });
    await stateStore.save({
      ...emptyState(),
      activeSha: shaB,
      previousSha: shaA,
      ...stateOverrides,
    });
    const registry = { activate: vi.fn() };
    const updater = new Updater({
      config: config(dataDir, configOverrides),
      logger: testLogger,
      registry: registry as never,
      stateStore,
      source: {} as never,
    });
    return { testLogger, stateStore, registry, updater, dirA, dirB, dataDir };
  }

  function activatedSnapshot(registry: { activate: ReturnType<typeof vi.fn> }) {
    return registry.activate.mock.calls[0]?.[0] as ProviderSnapshot | undefined;
  }

  it("promotes the previous snapshot and removes the failed directory on preloadFromDisk", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup();
    await writeSnapshot(dirA);
    await writeSnapshot(dirB, { omitModules: ["alpha"] });

    const preloaded = await updater.preloadFromDisk();

    expect(preloaded).toBe(true);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      { failedSha: shaB, sha: shaA },
    );
    const snapshot = activatedSnapshot(registry);
    expect(snapshot?.sha).toBe(shaA);
    expect(snapshot?.rootDir).toBe(dirA);
    expect(Array.from(snapshot?.bundles.keys() ?? [])).toEqual(["alpha"]);
    expect(stateStore.get()).toMatchObject({
      activeSha: shaA,
      previousSha: null,
      lastError: null,
      providers: {
        alpha: {
          sha: shaA,
          version: "1",
          status: "active",
          error: null,
        },
      },
    });
    expect(existsSync(dirA)).toBe(true);
    expect(existsSync(dirB)).toBe(false);
  });

  it("falls back during bootstrap when the active snapshot is unusable", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup();
    await writeSnapshot(dirA);
    await writeSnapshot(dirB, { manifestText: "{broken" });

    await updater.bootstrap();

    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      { failedSha: shaB, sha: shaA },
    );
    expect(activatedSnapshot(registry)?.sha).toBe(shaA);
    expect(stateStore.get()).toMatchObject({
      activeSha: shaA,
      previousSha: null,
    });
    expect(existsSync(dirA)).toBe(true);
    expect(existsSync(dirB)).toBe(false);
  });

  it("falls back when a pinned providerSha is unusable during bootstrap", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup(
        { activeSha: null, previousSha: shaA },
        { providerSha: shaB },
      );
    await writeSnapshot(dirA);
    await writeSnapshot(dirB, { manifestText: "{broken" });

    await updater.bootstrap();

    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      { failedSha: shaB, sha: shaA },
    );
    expect(activatedSnapshot(registry)?.sha).toBe(shaA);
    expect(stateStore.get()).toMatchObject({
      activeSha: shaA,
      previousSha: null,
    });
    expect(existsSync(dirB)).toBe(false);
  });

  it("keeps both active and previous snapshots when the primary is usable", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup();
    await writeSnapshot(dirA);
    await writeSnapshot(dirB);

    const preloaded = await updater.preloadFromDisk();

    expect(preloaded).toBe(true);
    expect(activatedSnapshot(registry)?.sha).toBe(shaB);
    expect(testLogger.warn).not.toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      expect.anything(),
    );
    expect(stateStore.get()).toMatchObject({
      activeSha: shaB,
      previousSha: shaA,
      lastError: null,
    });
    expect(existsSync(dirA)).toBe(true);
    expect(existsSync(dirB)).toBe(true);
  });

  it("accepts a partially loaded primary snapshot", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup();
    await writeSnapshot(dirA);
    await writeSnapshot(dirB, {
      providers: ["alpha", "missing"],
      omitModules: ["missing"],
    });

    const preloaded = await updater.preloadFromDisk();

    expect(preloaded).toBe(true);
    const snapshot = activatedSnapshot(registry);
    expect(snapshot?.sha).toBe(shaB);
    expect(Array.from(snapshot?.bundles.keys() ?? [])).toEqual(["alpha"]);
    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_snapshot_entry_unavailable",
      expect.objectContaining({ provider: "missing" }),
    );
    expect(testLogger.warn).not.toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      expect.anything(),
    );
    expect(stateStore.get()).toMatchObject({
      activeSha: shaB,
      previousSha: shaA,
      lastError: null,
    });
    expect(Object.keys(stateStore.get().providers)).toEqual(["alpha"]);
  });

  it("accepts a zero-bundle snapshot when every provider is disabled", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup({}, { disabledProviders: ["alpha"] });
    await writeSnapshot(dirA);
    await writeSnapshot(dirB, { omitModules: ["alpha"] });

    const preloaded = await updater.preloadFromDisk();

    expect(preloaded).toBe(true);
    expect(activatedSnapshot(registry)?.sha).toBe(shaB);
    expect(testLogger.warn).not.toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      expect.anything(),
    );
    expect(stateStore.get()).toMatchObject({
      activeSha: shaB,
      previousSha: shaA,
      lastError: null,
      providers: {},
    });
    expect(existsSync(dirA)).toBe(true);
  });

  it("refuses fallback when the previous snapshot is unsafe or missing", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup({ previousSha: "../escape" });
    await writeSnapshot(dirB, { omitModules: ["alpha"] });
    await mkdir(dirA, { recursive: true });

    await expect(updater.preloadFromDisk()).resolves.toBe(false);
    expect(registry.activate).not.toHaveBeenCalled();
    expect(testLogger.warn).not.toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      expect.anything(),
    );

    await stateStore.save({
      ...stateStore.get(),
      previousSha: shaA,
    });
    await expect(updater.preloadFromDisk()).resolves.toBe(false);
    expect(registry.activate).not.toHaveBeenCalled();
  });

  it("refuses fallback when the previous snapshot is also unusable", async () => {
    const { testLogger, stateStore, registry, updater, dirA, dirB } =
      await setup();
    await writeSnapshot(dirA, { omitModules: ["alpha"] });
    await writeSnapshot(dirB, { omitModules: ["alpha"] });

    await expect(updater.preloadFromDisk()).resolves.toBe(false);

    expect(registry.activate).not.toHaveBeenCalled();
    expect(testLogger.warn).not.toHaveBeenCalledWith(
      "provider_snapshot_fallback_previous",
      expect.anything(),
    );
    expect(stateStore.get()).toMatchObject({
      activeSha: shaB,
      previousSha: shaA,
    });
  });
});
