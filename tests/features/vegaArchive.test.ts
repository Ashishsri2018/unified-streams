import { describe, expect, it, vi } from "vitest";
import { BRANCH_FALLBACK_TTL_MS } from "../../src/core/updater/sources.js";
import type { AppConfig } from "../../src/fleets/vega/config.js";
import { SourceClient, SourceHttpError } from "../../src/fleets/vega/providers/source.js";
import { Updater } from "../../src/fleets/vega/providers/updater.js";
import { createTarGz } from "./testTarballs.js";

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
    dataDir: "/tmp/vega-test",
    providerSource: "owner/repo",
    providerBranch: "main",
    archiveEnabled: true,
    archiveTimeoutMs: 60_000,
    downloadTimeoutMs: 45_000,
    updateConcurrency: 2,
    enabledProviders: [],
    disabledProviders: [],
    runtimeOverrides: {},
    hardDisabledProviders: [],
    adoptUpstreamDisabled: [],
  } as unknown as AppConfig;
}

describe("Vega archive downloads", () => {
  it("resolves the repository default branch when none is configured", async () => {
    const sha = "abc1234def5678";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://api.test/repos/owner/repo") {
        return new Response(JSON.stringify({ default_branch: "master" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      expect(url).toBe("https://api.test/repos/owner/repo/commits/master");
      return new Response(JSON.stringify({ sha }), {
        status: 200,
        headers: { "content-type": "application/json", etag: 'W/"vega-etag"' },
      });
    });
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      apiBaseUrl: "https://api.test",
    });

    await expect(client.resolveHead()).resolves.toEqual({
      notModified: false,
      sha,
      etag: 'W/"vega-etag"',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // The resolved branch is cached after the first lookup.
    await client.resolveHead();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("retries the default-branch lookup after a fallback instead of pinning main", async () => {
    const now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const sha = "abc1234def5678";
    let repoCalls = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://api.test/repos/owner/repo") {
        repoCalls += 1;
        return repoCalls === 1
          ? new Response("forbidden", { status: 403 })
          : new Response(JSON.stringify({ default_branch: "master" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
      }
      expect(url).toBe(
        `https://api.test/repos/owner/repo/commits/${
          repoCalls === 1 ? "main" : "master"
        }`,
      );
      return new Response(JSON.stringify({ sha }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      apiBaseUrl: "https://api.test",
    });

    await client.resolveHead();
    nowSpy.mockReturnValue(now + BRANCH_FALLBACK_TTL_MS + 1);
    await client.resolveHead();
    expect(repoCalls).toBe(2);
    nowSpy.mockRestore();
  });

  it("fetches a tarball from codeload in one request", async () => {
    const archive = await createTarGz({
      "vega-providers-abc/manifest.json": "[]",
      "vega-providers-abc/dist/alpha/posts.js": "module.exports = 1;",
    });
    const fetchImpl = vi.fn(async () => new Response(archive, { status: 200 }));
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "main",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      codeloadBaseUrl: "https://codeload.test",
    });

    const result = await client.fetchArchive("abc1234");

    expect(result.equals(archive)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "https://codeload.test/owner/repo/tar.gz/abc1234",
    );
  });

  it("uses the API tarball endpoint when codeload fails and a token is set", async () => {
    const archive = await createTarGz({
      "vega-providers-abc/manifest.json": "[]",
    });
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      return call === 1
        ? new Response("nope", { status: 404 })
        : new Response(archive, { status: 200 });
    });
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "main",
      token: "token",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      codeloadBaseUrl: "https://codeload.test",
      apiBaseUrl: "https://api.test",
    });

    const result = await client.fetchArchive("abc1234");

    expect(result.equals(archive)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]?.[0]).toBe(
      "https://api.test/repos/owner/repo/tarball/abc1234",
    );
  });

  it("does not retry or warn for optional 404 files", async () => {
    const testLogger = logger();
    const fetchImpl = vi.fn(async () => new Response("missing", { status: 404 }));
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "main",
      logger: testLogger,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(
      client.fetchFile("abc1234", "dist/alpha/settings.js"),
    ).rejects.toBeInstanceOf(SourceHttpError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(testLogger.warn).not.toHaveBeenCalled();
  });

  it("builds snapshot data from the archive without per-file requests", async () => {
    const archive = await createTarGz({
      "vega-providers-abc/manifest.json": JSON.stringify([
        {
          display_name: "Alpha",
          value: "alpha",
          version: "1.0.0",
        },
      ]),
      "vega-providers-abc/urls.json": JSON.stringify({ tmdb: { url: "https://tmdb.test" } }),
      "vega-providers-abc/dist/alpha/posts.js": "// module",
    });
    const source = {
      fetchArchive: vi.fn().mockResolvedValue(archive),
      fetchFile: vi.fn(),
    } as unknown as SourceClient;
    const testLogger = logger();
    const updater = new Updater({
      config: config(),
      logger: testLogger,
      registry: {} as never,
      stateStore: {} as never,
      source,
    });

    const data = await (
      updater as unknown as {
        fetchSnapshotData(target: { sha: string }): Promise<{
          entries: Array<{ value: string }>;
          archiveFiles?: Map<string, Buffer>;
          urls: Record<string, unknown>;
        }>;
      }
    ).fetchSnapshotData({ sha: "abc1234" });

    expect(source.fetchArchive).toHaveBeenCalledWith("abc1234");
    expect(source.fetchFile).not.toHaveBeenCalled();
    expect(data.entries.map((entry) => entry.value)).toEqual(["alpha"]);
    expect(data.urls).toEqual({ tmdb: { url: "https://tmdb.test" } });
    expect(data.archiveFiles?.has("dist/alpha/posts.js")).toBe(true);
    expect(testLogger.info).toHaveBeenCalledWith(
      "provider_archive_downloaded",
      expect.objectContaining({ sha: "abc1234" }),
    );
  });

  it("falls back to manifest and urls requests when the archive is unusable", async () => {
    const archive = await createTarGz({
      "vega-providers-abc/README.md": "no manifest",
    });
    const manifest = JSON.stringify([
      { display_name: "Alpha", value: "alpha", version: "1.0.0" },
    ]);
    const source = {
      fetchArchive: vi.fn().mockResolvedValue(archive),
      fetchFile: vi.fn(async (_sha: string | null, filePath: string) => {
        if (filePath === "manifest.json") return Buffer.from(manifest);
        if (filePath === "urls.json") return Buffer.from("{}");
        throw new Error(`unexpected file ${filePath}`);
      }),
    } as unknown as SourceClient;
    const testLogger = logger();
    const updater = new Updater({
      config: config(),
      logger: testLogger,
      registry: {} as never,
      stateStore: {} as never,
      source,
    });

    const data = await (
      updater as unknown as {
        fetchSnapshotData(target: { sha: string }): Promise<{
          entries: Array<{ value: string }>;
          archiveFiles?: Map<string, Buffer>;
        }>;
      }
    ).fetchSnapshotData({ sha: "abc1234" });

    expect(data.archiveFiles).toBeUndefined();
    expect(data.entries.map((entry) => entry.value)).toEqual(["alpha"]);
    expect(source.fetchFile).toHaveBeenCalledWith("abc1234", "manifest.json");
    expect(source.fetchFile).toHaveBeenCalledWith("abc1234", "urls.json");
    expect(testLogger.warn).toHaveBeenCalledWith(
      "provider_archive_fallback",
      expect.objectContaining({ sha: "abc1234" }),
    );
  });

  it("preserves response size limit errors instead of rewriting them as timeouts", async () => {
    const fetchImpl = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(16));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    });
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "main",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    type RequestFn = (
      url: string,
      init: RequestInit,
      label: string,
      options?: { timeoutMs?: number; maxBytes?: number },
    ) => Promise<unknown>;

    await expect(
      (
        client as unknown as { request: RequestFn }
      ).request("https://api.test/file", {}, "raw", {
        timeoutMs: 1000,
        maxBytes: 8,
      }),
    ).rejects.toThrow(/Response exceeds the 8 byte limit/);
  });

  it("reports request timeouts when the timeout timer fires", async () => {
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error("missing signal"));
            return;
          }
          signal.addEventListener(
            "abort",
            () => reject(signal.reason ?? new Error("aborted")),
            { once: true },
          );
        }),
    );
    const client = new SourceClient({
      repo: "owner/repo",
      branch: "main",
      logger: logger(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    type RequestFn = (
      url: string,
      init: RequestInit,
      label: string,
      options?: { timeoutMs?: number; maxBytes?: number },
    ) => Promise<unknown>;

    await expect(
      (
        client as unknown as { request: RequestFn }
      ).request("https://api.test/file", {}, "raw", {
        timeoutMs: 20,
        maxBytes: 8,
      }),
    ).rejects.toThrow("raw request timed out after 20ms");
  });
});
