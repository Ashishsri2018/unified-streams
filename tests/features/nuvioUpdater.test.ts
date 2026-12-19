import { afterEach, describe, expect, it, vi } from "vitest";
import { SnapshotManager } from "../../src/fleets/nuvio/nuvio/snapshot.js";
import { CodebergClient } from "../../src/fleets/nuvio/source/codeberg.js";
import { BRANCH_FALLBACK_TTL_MS } from "../../src/core/updater/sources.js";
import type {
  AppConfig,
  NuvioScraperEntry,
  NuvioSnapshot,
} from "../../src/fleets/nuvio/types.js";

function logger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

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

function snapshot(sha: string): NuvioSnapshot {
  return {
    sha,
    fetchedAt: Date.now(),
    scrapers: [],
    entries: [],
    dir: "/tmp/nuvio-test",
    providerIds: [],
  };
}

describe("Codeberg head resolution", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the head from the branch endpoint", async () => {
    const sha = "c4927541b8302f0606b0b9b4f32c624689cf72407e97e16c7008ad162637fa80";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(
        "https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin/branches/main",
      );
      return new Response(JSON.stringify({ name: "main", commit: { id: sha } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = new CodebergClient({
      source: "eclipsia/nuvio-plugin",
      branch: "main",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.resolveHead()).resolves.toBe(sha);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("resolves the repository default branch when none is configured", async () => {
    const sha = "edab4fb64216e12228d94cbd5da629f9f4acb42134e6d623054da90d1b01ae86";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin") {
        return new Response(JSON.stringify({ default_branch: "pages" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      expect(url).toBe(
        "https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin/branches/pages",
      );
      return new Response(JSON.stringify({ name: "pages", commit: { id: sha } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = new CodebergClient({
      source: "eclipsia/nuvio-plugin",
      branch: "",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.resolveHead()).resolves.toBe(sha);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // The resolved branch is cached after the first lookup.
    await client.resolveHead();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("falls back to main when the default branch cannot be resolved", async () => {
    const sha = "a63b59bf7ddd1fe9f6d8d53f76ed587bbebe0a51a56aca6facde5c01ed353096";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin") {
        return new Response("forbidden", { status: 403 });
      }
      expect(url).toBe(
        "https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin/branches/main",
      );
      return new Response(JSON.stringify({ name: "main", commit: { id: sha } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = new CodebergClient({
      source: "eclipsia/nuvio-plugin",
      branch: "",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.resolveHead()).resolves.toBe(sha);
  });

  it("retries the default-branch lookup after a fallback instead of pinning main", async () => {
    const now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const sha = "a63b59bf7ddd1fe9f6d8d53f76ed587bbebe0a51a56aca6facde5c01ed353096";
    let repoCalls = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin") {
        repoCalls += 1;
        return repoCalls === 1
          ? new Response("forbidden", { status: 403 })
          : new Response(JSON.stringify({ default_branch: "pages" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
      }
      expect(url).toBe(
        `https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin/branches/${
          repoCalls === 1 ? "main" : "pages"
        }`,
      );
      return new Response(JSON.stringify({ name: "main", commit: { id: sha } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = new CodebergClient({
      source: "eclipsia/nuvio-plugin",
      branch: "",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.resolveHead()).resolves.toBe(sha);
    nowSpy.mockReturnValue(now + BRANCH_FALLBACK_TTL_MS + 1);
    await expect(client.resolveHead()).resolves.toBe(sha);
    expect(repoCalls).toBe(2);
  });

  it("falls back to the commits endpoint when the branch endpoint is unavailable", async () => {
    const sha = "a63b59bf7ddd1fe9f6d8d53f76ed587bbebe0a51a56aca6facde5c01ed353096";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/branches/")) {
        return new Response("not found", { status: 404 });
      }
      if (url.includes("/commits?sha=main&limit=1")) {
        return new Response(JSON.stringify([{ sha }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected", { status: 400 });
    });
    const client = new CodebergClient({
      source: "eclipsia/nuvio-plugin",
      branch: "main",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.resolveHead()).resolves.toBe(sha);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("Nuvio snapshot refresh coordination", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits for an in-flight non-forced refresh before forcing a network refresh", async () => {
    const manager = new SnapshotManager(config(), logger(), {} as CodebergClient);
    const internals = manager as unknown as {
      runRefresh(force: boolean): Promise<NuvioSnapshot | null>;
    };
    const oldSnapshot = snapshot("a".repeat(64));
    const latestSnapshot = snapshot("b".repeat(64));
    let releaseFirst!: (value: NuvioSnapshot) => void;
    const firstRun = new Promise<NuvioSnapshot>((resolve) => {
      releaseFirst = resolve;
    });
    const runRefresh = vi
      .spyOn(internals, "runRefresh")
      .mockImplementationOnce(() => firstRun)
      .mockResolvedValueOnce(latestSnapshot);

    const initial = manager.refresh(false);
    const reload = manager.refresh(true);
    expect(runRefresh).toHaveBeenCalledTimes(1);

    releaseFirst(oldSnapshot);
    await expect(initial).resolves.toBe(oldSnapshot);
    await expect(reload).resolves.toBe(latestSnapshot);
    expect(runRefresh).toHaveBeenNthCalledWith(2, true);
  });

  it("schedules one forced refresh for a stale snapshot", async () => {
    vi.useFakeTimers();
    const manager = new SnapshotManager(config(), logger(), {} as CodebergClient);
    const stale = snapshot("c".repeat(64));
    stale.fetchedAt = Date.now() - 25 * 3_600_000;
    const internals = manager as unknown as {
      snapshot: NuvioSnapshot | null;
      refresh(force: boolean): Promise<NuvioSnapshot | null>;
    };
    internals.snapshot = stale;
    const refresh = vi.spyOn(internals, "refresh").mockResolvedValue(stale);

    await Promise.all([manager.ensure(), manager.ensure(), manager.ensure()]);
    expect(refresh).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(true);
  });
});

describe("Nuvio upstream-disabled provider selection", () => {
  function scraper(id: string, enabled = true): NuvioScraperEntry {
    return {
      id,
      name: id,
      description: null,
      version: "1.0.0",
      author: null,
      supportedTypes: ["movie", "tv"],
      filename: `providers/${id}.js`,
      enabled,
      formats: [],
      contentLanguage: [],
      hasSettings: false,
      disabledPlatforms: [],
    };
  }

  function selectionConfig(): AppConfig {
    return {
      ...config(),
      enabledScrapers: [],
      disabledScrapers: [],
      runtimeOverrides: {},
      hardDisabledProviders: [],
      adoptUpstreamDisabled: [],
      selectionVersion: 0,
      scraperSettings: {},
      tmdbApiKey: undefined,
      residentialProxyEnabled: false,
    } as unknown as AppConfig;
  }

  it("stays inactive by default and honors only per-id opt-in", () => {
    const cfg = selectionConfig();
    const manager = new SnapshotManager(cfg, logger(), {} as CodebergClient);
    const entries = [scraper("on"), scraper("off", false)];
    (
      manager as unknown as {
        snapshot: NuvioSnapshot;
      }
    ).snapshot = {
      sha: "a".repeat(40),
      fetchedAt: Date.now(),
      scrapers: [],
      entries,
      dir: "/tmp/nuvio-test",
      providerIds: entries.map((entry) => entry.id),
    };
    const activeIds = () =>
      (
        manager as unknown as {
          enabledEntries(items: NuvioScraperEntry[]): NuvioScraperEntry[];
        }
      )
        .enabledEntries(entries)
        .map((entry) => entry.id);
    const catalogById = () =>
      Object.fromEntries(
        manager.getCatalog().providers.map((provider) => [provider.id, provider]),
      );

    expect(activeIds()).toEqual(["on"]);
    expect(catalogById().off).toMatchObject({
      enabled: false,
      upstreamEnabled: false,
      adopted: false,
    });

    cfg.runtimeOverrides = { "*": true };
    expect(activeIds()).toEqual(["on"]);
    expect(catalogById().off.enabled).toBe(false);

    cfg.runtimeOverrides = { OFF: true };
    expect(activeIds()).toEqual(["on", "off"]);
    expect(catalogById().off).toMatchObject({
      enabled: true,
      upstreamEnabled: false,
      adopted: false,
    });

    cfg.adoptUpstreamDisabled = ["off"];
    cfg.runtimeOverrides = { off: false };
    expect(activeIds()).toEqual(["on"]);
    expect(catalogById().off).toMatchObject({
      enabled: false,
      upstreamEnabled: false,
      adopted: true,
    });

    cfg.runtimeOverrides = { off: true };
    expect(activeIds()).toEqual(["on", "off"]);
  });
});
