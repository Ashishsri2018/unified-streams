import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  AppConfig,
  HealthReport,
  LoadedScraper,
  LoggerLike,
  NuvioManifest,
  NuvioScraperEntry,
  NuvioSnapshot,
} from "../types.js";
import {
  findDepartedProviderIds,
  isProviderEnabledWithOverrides,
  isUpstreamDisabledProviderEnabled,
  normalizeProviderOverrides,
} from "../../../core/policy.js";
import { isAdoptedUpstreamDisabled } from "../../../core/providerPolicy.js";
import type { ProviderCatalogResponse } from "../../../core/contract.js";
import {
  computeProviderChanges,
  reconcileProviderStates,
  type ProviderChangeMap,
  type ProviderReconciliationResult,
  type ProviderVersion,
} from "../../../core/providerChanges.js";
import { CodebergHttpError, computeSnapshotSha, CodebergClient } from "../source/codeberg.js";
import {
  createWebViewOpener,
  launchChromium,
  type WebViewOpener,
} from "../../../core/browser.js";
import {
  ProxyAgentCache,
  resolveProxyUrl,
  type ResidentialProxyConfig,
} from "../../../core/outboundProxy.js";
import { readTarGz } from "../../../core/tarball.js";
import { mapLimit, mapLimitSettled, randomInt, sleep } from "../util/concurrency.js";
import {
  ensureDir,
  fileExists,
  fsyncDir,
  listDirs,
  readJsonFile,
  removeDir,
  writeFileAtomic,
  writeJsonAtomic,
} from "../util/fs.js";
import { loadScraper, logScraperFailure } from "./loader.js";
import { parseNuvioManifest } from "./manifest.js";

const MAX_PROVIDER_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_TOTAL_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{6,79}$/;
const TEMP_MARKER = ".tmp-";
const MISSING_MARKER = "missing.json";

export type SnapshotSource = "disk" | "bundled" | "network";

interface PreviousSnapshotState {
  sha: string;
  fetchedAt: number;
}

interface DiskState extends PreviousSnapshotState {
  previousSha?: string;
  previousFetchedAt?: number;
}

interface SnapshotData {
  manifestBytes: Buffer;
  manifest: NuvioManifest;
  entries: NuvioScraperEntry[];
  files: Map<string, Buffer>;
  failed: number;
}

interface LoadResult {
  entry: NuvioScraperEntry;
  scraper?: LoadedScraper;
  error?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validPreviousSnapshot(
  sha: unknown,
  fetchedAt: unknown,
  activeSha?: string,
): PreviousSnapshotState | null {
  if (typeof sha !== "string" || !SNAPSHOT_ID.test(sha)) return null;
  if (sha === activeSha) return null;
  if (typeof fetchedAt !== "number" || !Number.isFinite(fetchedAt)) return null;
  return { sha, fetchedAt };
}

export class SnapshotManager {
  private snapshot: NuvioSnapshot | null = null;
  private inflight: Promise<NuvioSnapshot | null> | null = null;
  private inflightForce = false;
  private refreshScheduled = false;
  private lastError: string | null = null;
  private refreshing = false;
  private selectionVersion: number;
  private snapshotChain: Promise<void> = Promise.resolve();
  private readonly loadErrors = new Map<string, string>();
  private baselineVersions: ProviderVersion[] | null = null;
  private providerChanges: ProviderChangeMap = {};
  private reconciliation: ProviderReconciliationResult = {
    added: [],
    removed: [],
    stateChanged: [],
  };
  private readonly proxyAgents: ProxyAgentCache;
  private readonly openWebView: WebViewOpener;

  constructor(
    private readonly config: AppConfig,
    private readonly logger: LoggerLike,
    private readonly client: CodebergClient,
  ) {
    this.selectionVersion = config.selectionVersion;
    const proxy: ResidentialProxyConfig = {
      enabled: config.residentialProxyEnabled === true,
      url: config.residentialProxyUrl ?? undefined,
      username: config.residentialProxyUsername ?? undefined,
      password: config.residentialProxyPassword ?? undefined,
      hosts: config.residentialProxyHosts ?? undefined,
      timeoutMs: config.residentialProxyTimeoutMs ?? 10_000,
    };
    this.proxyAgents = new ProxyAgentCache(proxy);
    this.openWebView = createWebViewOpener(launchChromium, {
      onWarning: (event, fields) => this.logger.warn(event, fields),
      resolveProxy: (url) => {
        const proxyUrl = resolveProxyUrl(proxy, url);
        if (!proxyUrl) return undefined;
        return {
          url: proxyUrl,
          username: proxy.username,
          password: proxy.password,
        };
      },
    });
  }

  private resolveProxyDispatcher(url: string) {
    return this.proxyAgents.resolve(url);
  }

  private isEnabled(id: string): boolean {
    return isProviderEnabledWithOverrides(
      id,
      {
        enabled: this.config.enabledScrapers,
        disabled: this.config.disabledScrapers,
      },
      this.config.runtimeOverrides,
      this.config.hardDisabledProviders,
    );
  }

  private isAdopted(id: string): boolean {
    return isAdoptedUpstreamDisabled(id, {
      adoptUpstreamDisabled: this.config.adoptUpstreamDisabled,
    });
  }

  private isUpstreamAllowed(entry: NuvioScraperEntry): boolean {
    return isUpstreamDisabledProviderEnabled(entry.id, entry.enabled, {
      adoptUpstreamDisabled: this.config.adoptUpstreamDisabled,
      overrides: this.config.runtimeOverrides,
    });
  }

  private enabledEntries(entries: NuvioScraperEntry[]): NuvioScraperEntry[] {
    return entries.filter(
      (entry) => this.isUpstreamAllowed(entry) && this.isEnabled(entry.id),
    );
  }

  getCatalog(): ProviderCatalogResponse {
    const snapshot = this.snapshot;
    const loaded = new Set(
      (snapshot?.scrapers ?? []).map((scraper) => scraper.entry.id.toLowerCase()),
    );
    const loadedHasSettings = new Map(
      (snapshot?.scrapers ?? []).map((scraper) => [
        scraper.entry.id.toLowerCase(),
        scraper.hasSettings,
      ]),
    );
    const entries = snapshot?.entries ?? [];
    const known = new Set(entries.map((entry) => entry.id.toLowerCase()));
    const hard = new Set(this.config.hardDisabledProviders.map((id) => id.toLowerCase()));
    const providers = entries.map((entry) => {
      const key = entry.id.toLowerCase();
      const change = this.providerChanges[key];
      return {
        id: entry.id,
        name: entry.name || entry.id,
        types: entry.supportedTypes,
        enabled: this.isUpstreamAllowed(entry) && this.isEnabled(entry.id),
        upstreamEnabled: entry.enabled,
        adopted: this.isAdopted(entry.id),
        // Manifest hasSettings mismatches are common; prefer the derived
        // flag from the evaluated module when the scraper is loaded.
        hasSettings: loadedHasSettings.get(key) ?? entry.hasSettings,
        loaded: loaded.has(key),
        locked: hard.has(key),
        missing: false,
        lastError: this.loadErrors.get(key) ?? null,
        version: entry.version || "",
        isNew: change?.isNew ?? false,
        updated: change?.updated ?? false,
        previousVersion: change?.previousVersion ?? null,
      };
    });
    for (const rawId of Object.keys(this.config.runtimeOverrides)) {
      if (rawId === "*") continue;
      const key = rawId.toLowerCase();
      if (known.has(key)) continue;
      providers.push({
        id: rawId,
        name: rawId,
        types: ["movie", "tv"],
        enabled: false,
        upstreamEnabled: false,
        adopted: false,
        hasSettings: false,
        loaded: false,
        locked: hard.has(key),
        missing: true,
        lastError: "provider not present in snapshot",
        version: "",
        isNew: false,
        updated: false,
        previousVersion: null,
      });
    }
    return {
      fleet: "nuvio",
      version: this.selectionVersion,
      providers,
      reconciliation: this.reconciliation,
    };
  }

  private withSnapshotLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.snapshotChain.then(task);
    this.snapshotChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async applySelection(
    overrides: Record<string, boolean>,
    version: number,
  ): Promise<ProviderCatalogResponse> {
    return this.withSnapshotLock(() => this.applySelectionInternal(overrides, version));
  }

  private async applySelectionInternal(
    overrides: Record<string, boolean>,
    version: number,
  ): Promise<ProviderCatalogResponse> {
    const normalized = Object.fromEntries(normalizeProviderOverrides(overrides));
    this.config.runtimeOverrides = normalized;
    this.config.selectionVersion = version;
    this.selectionVersion = version;

    const snapshot = this.snapshot;
    if (!snapshot) return this.getCatalog();

    const desired = this.enabledEntries(snapshot.entries);
    const desiredIds = new Set(desired.map((entry) => entry.id.toLowerCase()));
    const current = new Map(snapshot.scrapers.map((scraper) => [scraper.entry.id.toLowerCase(), scraper]));
    const next = snapshot.scrapers.filter((scraper) => desiredIds.has(scraper.entry.id.toLowerCase()));

    for (const entry of desired) {
      const key = entry.id.toLowerCase();
      if (current.has(key)) {
        this.loadErrors.delete(key);
        continue;
      }
      this.loadErrors.delete(key);
      try {
        const code = await fs.readFile(path.join(snapshot.dir, entry.filename), "utf8");
        const scraper = await loadScraper({
          entry,
          code,
          tmdbApiKey: this.config.tmdbApiKey,
          envSettings: this.config.scraperSettings[entry.id] ?? {},
          fetchTimeoutMs: this.config.httpTimeoutMs,
          openWebView: this.openWebView,
          resolveProxyDispatcher: (url) => this.resolveProxyDispatcher(url),
          logger: this.logger,
        });
        next.push(scraper);
      } catch (error) {
        const message = errorMessage(error);
        this.loadErrors.set(key, message);
        logScraperFailure(this.logger, entry, new Error(message));
      }
    }

    this.snapshot = { ...snapshot, scrapers: next };
    this.logger.info("nuvio_selection_applied", {
      version,
      enabled: next.length,
      total: snapshot.entries.length,
    });
    return this.getCatalog();
  }

  getSnapshot(): NuvioSnapshot | null {
    return this.snapshot;
  }

  getHealth(): HealthReport {
    const snapshot = this.snapshot;
    const status: HealthReport["status"] = snapshot
      ? this.lastError
        ? "degraded"
        : "ok"
      : this.lastError
        ? "error"
        : "degraded";
    return {
      status,
      sha: snapshot?.sha ?? null,
      fetchedAt: snapshot ? new Date(snapshot.fetchedAt).toISOString() : null,
      scraperCount: snapshot?.scrapers.length ?? 0,
      lastError: this.lastError,
      refreshing: this.refreshing,
    };
  }

  async ensure(): Promise<NuvioSnapshot | null> {
    if (this.snapshot) {
      if (!this.isFresh(this.snapshot.fetchedAt) && !this.refreshing) {
        this.scheduleRefresh();
      }
      return this.snapshot;
    }
    return this.refresh(false);
  }

  async refresh(force: boolean): Promise<NuvioSnapshot | null> {
    if (this.inflight) {
      if (!force || this.inflightForce) return this.inflight;
      await this.inflight.catch(() => undefined);
      return this.refresh(true);
    }

    const task = (async () => {
      this.refreshing = true;
      try {
        return await this.runRefresh(force);
      } finally {
        this.refreshing = false;
        this.inflight = null;
        this.inflightForce = false;
      }
    })();
    this.inflight = task;
    this.inflightForce = force;
    return task;
  }

  private async runRefresh(force: boolean): Promise<NuvioSnapshot | null> {
    try {
      const fast = force
        ? null
        : await this.withSnapshotLock(async () => {
            const fresh = await this.loadFromDisk(true);
            if (fresh) {
              return {
                snapshot: this.activate(fresh, "disk"),
                scheduleRefresh: false,
              };
            }
            const bundled = await this.loadBundled(false);
            if (bundled && this.matchesPin(bundled.sha)) {
              const active = this.activate(bundled, "bundled");
              return {
                snapshot: active,
                scheduleRefresh: !this.isFresh(bundled.fetchedAt),
              };
            }

            if (this.config.updateOnStart === false) {
              const disk = await this.loadFromDisk(false);
              if (disk && this.matchesPin(disk.sha)) {
                return {
                  snapshot: this.activate(disk, "disk"),
                  scheduleRefresh: false,
                };
              }
              const bundled = await this.loadBundled(false);
              if (bundled && this.matchesPin(bundled.sha)) {
                return {
                  snapshot: this.activate(bundled, "bundled"),
                  scheduleRefresh: false,
                };
              }
              return { snapshot: this.snapshot, scheduleRefresh: false };
            }

            return null;
          });
      if (fast) {
        if (fast.scheduleRefresh) this.scheduleRefresh();
        return fast.snapshot;
      }

      const diskState = await this.readState();
      let targetSha: string;
      let fetchSha: string | null;
      let data: SnapshotData | null = null;

      if (this.config.pinnedSha) {
        targetSha = this.config.pinnedSha;
        fetchSha = targetSha;
      } else {
        try {
          targetSha = await this.client.resolveHead();
          fetchSha = targetSha;
        } catch (error) {
          this.logger.warn("nuvio_head_failed", { error: errorMessage(error) });
          data = await this.downloadSnapshot(null);
          targetSha = computeSnapshotSha([
            data.manifestBytes,
            ...data.files.values(),
          ]);
          fetchSha = null;
        }
      }

      const reused = await this.withSnapshotLock(async () => {
        if (diskState?.sha === targetSha) {
          const disk = await this.loadFromDisk(false, targetSha);
          if (disk) {
            const refreshed: NuvioSnapshot = { ...disk, fetchedAt: Date.now() };
            const previous = await this.readPreservedPrevious(targetSha);
            await this.writeState(targetSha, refreshed.fetchedAt, previous);
            return this.activate(refreshed, "disk");
          }
        }

        if (this.snapshot && this.snapshot.sha === targetSha) {
          const active: NuvioSnapshot = { ...this.snapshot, fetchedAt: Date.now() };
          this.snapshot = active;
          this.lastError = null;
          const previous = await this.readPreservedPrevious(targetSha);
          await this.writeState(targetSha, active.fetchedAt, previous);
          this.logger.info("nuvio_snapshot_reused", {
            sha: targetSha,
            source: "active",
          });
          return active;
        }
        return null;
      });
      if (reused) return reused;

      const snapshotData = data ?? (await this.downloadSnapshot(fetchSha));
      return await this.withSnapshotLock(async () => {
        const enabledCount = this.enabledEntries(snapshotData.manifest.scrapers).length;
        const scrapers = await this.evaluateSnapshot(snapshotData);
        if (enabledCount > 0 && scrapers.length === 0) {
          throw new Error("no scrapers could be loaded from the new snapshot");
        }

        await this.persist(targetSha, snapshotData);
        const previous = await this.previousSnapshotForPersist(
          targetSha,
          diskState,
        );
        const snapshot: NuvioSnapshot = {
          sha: targetSha,
          fetchedAt: Date.now(),
          scrapers,
          entries: snapshotData.manifest.scrapers,
          dir: this.snapshotDir(targetSha),
          providerIds: snapshotData.manifest.scrapers.map((entry) => entry.id),
        };
        await this.writeState(targetSha, snapshot.fetchedAt, previous);
        this.activate(snapshot, "network");
        await this.cleanupSnapshots(targetSha, previous ? previous.sha : null);
        return snapshot;
      });
    } catch (error) {
      const message = errorMessage(error);
      return this.withSnapshotLock(async () => {
        if (this.snapshot) {
          this.lastError = message;
          this.logger.warn("nuvio_snapshot_refresh_failed_keeping_active", {
            error: message,
          });
          return this.snapshot;
        }
        const disk = await this.loadFromDisk(false);
        if (disk) {
          this.logger.warn("nuvio_snapshot_refresh_failed_using_disk", {
            error: message,
          });
          const active = this.activate(disk, "disk");
          this.lastError = message;
          return active;
        }
        const bundled = await this.loadBundled(false);
        if (bundled) {
          this.logger.warn("nuvio_snapshot_refresh_failed_using_bundled", {
            error: message,
          });
          const active = this.activate(bundled, "bundled");
          this.lastError = message;
          return active;
        }
        this.lastError = message;
        this.logger.error("nuvio_snapshot_refresh_failed", {
          error: this.lastError,
        });
        return this.snapshot;
      });
    }
  }

  private matchesPin(sha: string): boolean {
    return !this.config.pinnedSha || sha.startsWith(this.config.pinnedSha);
  }

  private scheduleRefresh(): void {
    // UPDATE_ON_START=false: no boot/staleness-driven network refresh;
    // explicit reloads (gateway scheduler) still call refresh(true).
    if (this.config.updateOnStart === false) return;
    if (this.refreshScheduled) return;
    this.refreshScheduled = true;
    const timer = setTimeout(() => {
      this.refreshScheduled = false;
      void this.refresh(true).catch(() => undefined);
    }, 0);
    timer.unref?.();
  }

  private activate(
    snapshot: NuvioSnapshot,
    source: SnapshotSource,
  ): NuvioSnapshot {
    this.warnDepartedProviders(this.snapshot, snapshot, source);
    this.updateProviderChanges(snapshot.entries ?? []);
    const toStates = (entries: NuvioScraperEntry[] | undefined) =>
      (entries ?? []).map((entry) => ({
        id: entry.id,
        upstreamEnabled: entry.enabled,
      }));
    this.reconciliation = reconcileProviderStates(
      this.snapshot ? toStates(this.snapshot.entries) : null,
      toStates(snapshot.entries),
    );
    const { added, removed, stateChanged } = this.reconciliation;
    if (added.length > 0 || removed.length > 0 || stateChanged.length > 0) {
      this.logger.info("nuvio_providers_reconciled", {
        added: added.length,
        addedProviders: added,
        removed: removed.length,
        removedProviders: removed,
        stateChanged: stateChanged.length,
        stateChanges: stateChanged,
      });
    }
    this.snapshot = snapshot;
    this.lastError = null;
    this.logger.info("nuvio_snapshot_activated", {
      source,
      sha: snapshot.sha,
      scrapers: snapshot.scrapers.length,
      fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
    });
    return snapshot;
  }

  private updateProviderChanges(entries: NuvioScraperEntry[]): void {
    const versions = entries.map((entry) => ({
      id: entry.id,
      version: entry.version,
    }));
    if (!this.baselineVersions || this.baselineVersions.length === 0) {
      this.baselineVersions = versions;
      this.providerChanges = {};
      return;
    }
    this.providerChanges = computeProviderChanges(this.baselineVersions, versions);
  }

  private warnDepartedProviders(
    previous: NuvioSnapshot | null,
    next: NuvioSnapshot,
    source: SnapshotSource,
  ): void {
    if (!previous) return;
    const departed = findDepartedProviderIds(
      previous.providerIds ?? [],
      next.providerIds,
      {
        enabled: this.config.enabledScrapers,
        disabled: this.config.disabledScrapers,
      },
    );
    if (departed.length === 0) return;
    this.logger.warn("nuvio_providers_missing", {
      providers: departed,
      previousSha: previous.sha,
      sha: next.sha,
      source,
    });
  }

  private isFresh(fetchedAt: number): boolean {
    return Date.now() - fetchedAt < this.config.updateIntervalHours * 3_600_000;
  }

  private async downloadSnapshot(fetchSha: string | null): Promise<SnapshotData> {
    if (this.config.archiveEnabled) {
      try {
        return await this.downloadSnapshotFromArchive(fetchSha);
      } catch (error) {
        this.logger.warn("nuvio_archive_fallback", {
          sha: fetchSha ?? "branch",
          error: errorMessage(error),
        });
      }
    }
    return this.downloadSnapshotFromFiles(fetchSha);
  }

  private async downloadSnapshotFromArchive(
    fetchSha: string | null,
  ): Promise<SnapshotData> {
    const startedAt = Date.now();
    const archive = await this.client.fetchArchive(fetchSha);
    const archiveFiles = await readTarGz(archive, {
      select: (relativePath) =>
        relativePath === "manifest.json" ||
        relativePath.startsWith("providers/"),
      maxEntries: 1_000,
      maxFileBytes: MAX_MANIFEST_BYTES,
      maxTotalBytes: MAX_ARCHIVE_TOTAL_BYTES,
      maxCompressedBytes: MAX_ARCHIVE_BYTES,
    });

    const manifestBytes = archiveFiles.get("manifest.json");
    if (!manifestBytes) throw new Error("archive is missing manifest.json");
    if (manifestBytes.length > MAX_MANIFEST_BYTES) {
      throw new Error("manifest.json exceeds the size limit");
    }
    const manifest = parseNuvioManifest(manifestBytes);
    const entries = manifest.scrapers;
    if (entries.length === 0) {
      throw new Error("manifest.json has no scrapers");
    }

    const files = new Map<string, Buffer>();
    let bytes = 0;
    for (const entry of entries) {
      const buffer = archiveFiles.get(entry.filename);
      if (!buffer) throw new Error(`archive is missing ${entry.filename}`);
      if (buffer.length < 1 || buffer.length > MAX_PROVIDER_BYTES) {
        throw new Error(
          `${entry.filename} has invalid size (${buffer.length} bytes)`,
        );
      }
      files.set(entry.filename, buffer);
      bytes += buffer.length;
    }

    this.logger.info("nuvio_archive_downloaded", {
      sha: fetchSha ?? "branch",
      downloaded: files.size,
      bytes,
      durationMs: Date.now() - startedAt,
    });

    return {
      manifestBytes,
      manifest,
      entries,
      files,
      failed: 0,
    };
  }

  private async downloadSnapshotFromFiles(
    fetchSha: string | null,
  ): Promise<SnapshotData> {
    const manifestBytes = await this.client.fetchFile(fetchSha, "manifest.json");
    if (manifestBytes.length > MAX_MANIFEST_BYTES) {
      throw new Error("manifest.json exceeds the size limit");
    }
    const manifest = parseNuvioManifest(manifestBytes);
    const entries = manifest.scrapers;
    if (entries.length === 0) {
      throw new Error("manifest.json has no scrapers");
    }

    interface DownloadResult {
      entry: NuvioScraperEntry;
      buffer: Buffer;
    }

    const files = new Map<string, Buffer>();
    const failures = new Map<string, unknown>();
    let bytes = 0;
    const download = async (entry: NuvioScraperEntry): Promise<DownloadResult> => {
      // Upstream manifests now point at CDN URLs and git branches contain no
      // provider files; prefer the manifest URL over Codeberg raw paths.
      const buffer =
        entry.url && typeof this.client.fetchRemoteFile === "function"
          ? await this.client.fetchRemoteFile(entry.url)
          : await this.client.fetchFile(fetchSha, entry.filename);
      if (buffer.length < 1 || buffer.length > MAX_PROVIDER_BYTES) {
        throw new Error(
          `${entry.filename} has invalid size (${buffer.length} bytes)`,
        );
      }
      return { entry, buffer };
    };
    const collect = (
      items: readonly NuvioScraperEntry[],
      results: Array<PromiseSettledResult<DownloadResult>>,
    ): void => {
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        const entry = items[index];
        if (!entry) continue;
        if (result.status === "fulfilled") {
          files.set(result.value.entry.filename, result.value.buffer);
          bytes += result.value.buffer.length;
          failures.delete(entry.filename);
        } else {
          failures.set(entry.filename, result.reason);
        }
      }
    };

    const results = await mapLimitSettled(
      entries,
      this.config.downloadConcurrency,
      download,
    );
    collect(entries, results);

    const missing = entries.filter((entry) => !files.has(entry.filename));
    if (missing.length > 0) {
      this.logger.info("nuvio_providers_download_retry", {
        sha: fetchSha ?? "branch",
        failed: missing.length,
        total: entries.length,
      });
      await sleep(500 + randomInt(0, 250));
      const retryResults = await mapLimitSettled(
        missing,
        Math.min(this.config.downloadConcurrency, Math.max(1, missing.length)),
        download,
      );
      collect(missing, retryResults);
    }

    const stillMissing = entries.filter((entry) => !files.has(entry.filename));
    if (stillMissing.length > 0) {
      for (const entry of stillMissing) {
        logScraperFailure(
          this.logger,
          entry,
          failures.get(entry.filename) ?? new Error("download failed"),
        );
      }
      // Upstream manifest/CDN skew: a file that 404s on its canonical URL is
      // permanently absent at this sha. Exclude those scrapers (they show as
      // load failures in the catalog) instead of failing the whole snapshot
      // and staying on a stale snapshot forever. Transient failures (429,
      // 5xx, network) still fail the download so a partial snapshot is
      // never cemented as current.
      const isPermanent404 = (entry: NuvioScraperEntry): boolean => {
        const reason = failures.get(entry.filename);
        return reason instanceof CodebergHttpError && reason.status === 404;
      };
      const transientMissing = stillMissing.filter((entry) => !isPermanent404(entry));
      if (transientMissing.length > 0) {
        throw new Error(
          `snapshot download incomplete (${stillMissing.length}/${entries.length} files failed)`,
        );
      }
      this.logger.warn("nuvio_providers_missing_permanent", {
        sha: fetchSha ?? "branch",
        missing: stillMissing.map((entry) => entry.id),
      });
    }

    this.logger.info("nuvio_providers_downloaded", {
      sha: fetchSha ?? "branch",
      downloaded: files.size,
      failed: stillMissing.length,
      bytes,
    });

    return {
      manifestBytes,
      manifest,
      entries,
      files,
      failed: stillMissing.length,
    };
  }

  private async evaluateSnapshot(data: SnapshotData): Promise<LoadedScraper[]> {
    const compileEntries = this.enabledEntries(data.manifest.scrapers);
    const results = await mapLimit<SnapshotData["entries"][number], LoadResult>(
      compileEntries,
      this.config.downloadConcurrency,
      async (entry) => {
        const buffer = data.files.get(entry.filename);
        if (!buffer) {
          return { entry, error: "provider file missing" };
        }
        try {
          const scraper = await loadScraper({
            entry,
            code: buffer.toString("utf8"),
            tmdbApiKey: this.config.tmdbApiKey,
            envSettings: this.config.scraperSettings[entry.id] ?? {},
            fetchTimeoutMs: this.config.httpTimeoutMs,
            openWebView: this.openWebView,
            resolveProxyDispatcher: (url) => this.resolveProxyDispatcher(url),
          logger: this.logger,
          });
          return { entry, scraper };
        } catch (error) {
          return { entry, error: errorMessage(error) };
        }
      },
    );

    this.loadErrors.clear();
    const scrapers: LoadedScraper[] = [];
    for (const result of results) {
      if (result.scraper) {
        scrapers.push(result.scraper);
      } else {
        const error = result.error ?? "provider load failed";
        this.loadErrors.set(result.entry.id.toLowerCase(), error);
        logScraperFailure(this.logger, result.entry, new Error(error));
      }
    }

    this.logger.info("nuvio_providers_loaded", {
      loaded: scrapers.length,
      failed: results.length - scrapers.length,
    });
    return scrapers;
  }

  private async loadFromDisk(
    requireFresh: boolean,
    expectedSha?: string,
  ): Promise<NuvioSnapshot | null> {
    const state = await this.readState();
    if (!state) return null;
    if (!SNAPSHOT_ID.test(state.sha)) return null;

    const candidates: Array<{
      state: PreviousSnapshotState;
      previous: boolean;
    }> = [{ state, previous: false }];
    const previous = this.previousFromState(state);
    if (previous) {
      candidates.push({ state: previous, previous: true });
    }

    for (const candidate of candidates) {
      const candidateState = candidate.state;
      if (expectedSha && candidateState.sha !== expectedSha) continue;
      if (requireFresh && !this.isFresh(candidateState.fetchedAt)) continue;
      const loaded = await this.loadFromDirectory(
        this.snapshotDir(candidateState.sha),
        candidateState.sha,
        candidateState.fetchedAt,
      );
      if (!loaded) continue;
      if (candidate.previous) {
        await this.writeState(candidateState.sha, candidateState.fetchedAt);
        this.logger.warn("nuvio_snapshot_fallback_previous", {
          sha: candidateState.sha,
          failedSha: state.sha,
        });
      }
      return loaded;
    }
    return null;
  }

  private previousFromState(
    state: DiskState | null | undefined,
  ): PreviousSnapshotState | null {
    if (!state) return null;
    return validPreviousSnapshot(
      state.previousSha,
      state.previousFetchedAt,
      state.sha,
    );
  }

  private async readPreservedPrevious(
    activeSha: string,
  ): Promise<PreviousSnapshotState | null> {
    const state = await this.readState();
    const previous = this.previousFromState(state);
    if (!previous || previous.sha === activeSha) return null;
    return previous;
  }

  private async previousSnapshotForPersist(
    targetSha: string,
    diskState: DiskState | null,
  ): Promise<PreviousSnapshotState | null> {
    const candidates: PreviousSnapshotState[] = [];
    if (this.snapshot) {
      candidates.push({
        sha: this.snapshot.sha,
        fetchedAt: this.snapshot.fetchedAt,
      });
    }
    if (diskState) {
      candidates.push({ sha: diskState.sha, fetchedAt: diskState.fetchedAt });
    }

    const seen = new Set<string>([targetSha]);
    for (const candidate of candidates) {
      if (seen.has(candidate.sha)) continue;
      seen.add(candidate.sha);
      const valid = validPreviousSnapshot(
        candidate.sha,
        candidate.fetchedAt,
        targetSha,
      );
      if (!valid) continue;
      if (await fileExists(this.snapshotDir(valid.sha))) return valid;
    }

    if (diskState && diskState.sha === targetSha) {
      const kept = this.previousFromState(diskState);
      if (kept && (await fileExists(this.snapshotDir(kept.sha)))) {
        return kept;
      }
    }
    return null;
  }

  private async loadBundled(
    requireFresh: boolean,
  ): Promise<NuvioSnapshot | null> {
    const dir = this.config.bundledDir;
    if (!dir) return null;

    let state: DiskState | null = null;
    try {
      const value = await readJsonFile<unknown>(path.join(dir, "state.json"));
      if (
        isRecord(value) &&
        typeof value.sha === "string" &&
        SNAPSHOT_ID.test(value.sha) &&
        typeof value.fetchedAt === "number" &&
        Number.isFinite(value.fetchedAt)
      ) {
        state = { sha: value.sha, fetchedAt: value.fetchedAt };
      }
    } catch {
      return null;
    }
    if (!state) return null;
    if (requireFresh && !this.isFresh(state.fetchedAt)) return null;

    return this.loadFromDirectory(dir, state.sha, state.fetchedAt);
  }

  private async loadFromDirectory(
    dir: string,
    sha: string,
    fetchedAt: number,
  ): Promise<NuvioSnapshot | null> {
    try {
      const manifestBytes = await fs.readFile(path.join(dir, "manifest.json"));
      const manifest = parseNuvioManifest(manifestBytes);
      const entries = manifest.scrapers;
      const files = new Map<string, Buffer>();
      for (const entry of entries) {
        try {
          const buffer = await fs.readFile(path.join(dir, entry.filename));
          if (buffer.length < 1 || buffer.length > MAX_PROVIDER_BYTES) continue;
          files.set(entry.filename, buffer);
        } catch {
          continue;
        }
      }
      const expectedMissing = await this.readMissingMarker(dir);
      const missing = entries.filter((entry) => !files.has(entry.filename));
      const unexpectedMissing = missing.filter(
        (entry) => !expectedMissing.has(entry.filename),
      );
      if (unexpectedMissing.length > 0) {
        this.logger.warn("nuvio_snapshot_incomplete", {
          sha,
          missing: missing.length,
          unexpected: unexpectedMissing.length,
          total: entries.length,
        });
        return null;
      }

      const data: SnapshotData = {
        manifestBytes,
        manifest,
        entries,
        files,
        failed: 0,
      };
      const enabledCount = this.enabledEntries(manifest.scrapers).length;
      const scrapers = await this.evaluateSnapshot(data);
      if (enabledCount > 0 && scrapers.length === 0) return null;

      this.logger.info("nuvio_snapshot_loaded_from_directory", {
        dir,
        sha,
        scrapers: scrapers.length,
      });
      return {
        sha,
        fetchedAt,
        scrapers,
        entries: manifest.scrapers,
        dir,
        providerIds: manifest.scrapers.map((entry) => entry.id),
      };
    } catch (error) {
      this.logger.warn("nuvio_snapshot_disk_load_failed", {
        sha,
        error: errorMessage(error),
      });
      return null;
    }
  }

  private async readMissingMarker(dir: string): Promise<Set<string>> {
    try {
      const value = await readJsonFile<unknown>(
        path.join(dir, MISSING_MARKER),
      );
      if (!Array.isArray(value)) return new Set();
      return new Set(
        value.filter(
          (filename): filename is string => typeof filename === "string",
        ),
      );
    } catch {
      return new Set();
    }
  }

  private async persist(sha: string, data: SnapshotData): Promise<void> {
    const destination = this.snapshotDir(sha);
    const staging = `${destination}${TEMP_MARKER}${randomInt(0, 0x7fffffff).toString(36)}`;
    let backup: string | null = null;
    await removeDir(staging);
    await ensureDir(staging);
    try {
      for (const [filename, buffer] of data.files) {
        const target = path.join(staging, filename);
        await ensureDir(path.dirname(target));
        await writeFileAtomic(target, buffer);
      }
      const missing = data.manifest.scrapers
        .filter((entry) => !data.files.has(entry.filename))
        .map((entry) => entry.filename);
      await writeFileAtomic(
        path.join(staging, "manifest.json"),
        data.manifestBytes,
      );
      await writeJsonAtomic(path.join(staging, MISSING_MARKER), missing);
      await fsyncDir(staging);
      if (await fileExists(destination)) {
        backup = `${destination}${TEMP_MARKER}old-${randomInt(0, 0x7fffffff).toString(36)}`;
        await fs.rename(destination, backup);
      }
      await fs.rename(staging, destination);
      await fsyncDir(this.config.cacheDir);
    } catch (error) {
      await removeDir(staging).catch(() => undefined);
      if (backup) {
        await fs.rename(backup, destination).catch((restoreError: unknown) => {
          this.logger.warn("nuvio_snapshot_restore_failed", {
            sha,
            error: errorMessage(restoreError),
          });
        });
      }
      throw error;
    }
    if (backup) {
      await removeDir(backup).catch((error: unknown) => {
        this.logger.warn("nuvio_snapshot_backup_cleanup_failed", {
          sha,
          error: errorMessage(error),
        });
      });
    }
  }

  private async readState(): Promise<DiskState | null> {
    try {
      const value = await readJsonFile<unknown>(this.statePath());
      if (!isRecord(value)) return null;
      if (typeof value.sha !== "string" || !SNAPSHOT_ID.test(value.sha)) return null;
      if (typeof value.fetchedAt !== "number" || !Number.isFinite(value.fetchedAt)) {
        return null;
      }
      const state: DiskState = { sha: value.sha, fetchedAt: value.fetchedAt };
      const previous = validPreviousSnapshot(
        value.previousSha,
        value.previousFetchedAt,
        value.sha,
      );
      if (previous) {
        state.previousSha = previous.sha;
        state.previousFetchedAt = previous.fetchedAt;
      }
      return state;
    } catch {
      return null;
    }
  }

  private async writeState(
    sha: string,
    fetchedAt: number,
    previous?: PreviousSnapshotState | null,
  ): Promise<void> {
    const state: Record<string, unknown> = { sha, fetchedAt };
    const valid = previous
      ? validPreviousSnapshot(previous.sha, previous.fetchedAt, sha)
      : null;
    if (valid) {
      state.previousSha = valid.sha;
      state.previousFetchedAt = valid.fetchedAt;
    }
    await writeJsonAtomic(this.statePath(), state);
  }

  private async cleanupSnapshots(
    currentSha: string,
    previousSha?: string | null,
  ): Promise<void> {
    const keep = new Set<string>([currentSha]);
    if (previousSha === undefined) {
      const state = await this.readState();
      const previous = this.previousFromState(state);
      if (previous) keep.add(previous.sha);
    } else if (previousSha) {
      keep.add(previousSha);
    }
    for (const name of await listDirs(this.config.cacheDir)) {
      if (keep.has(name)) continue;
      if (name.includes(TEMP_MARKER)) {
        await removeDir(path.join(this.config.cacheDir, name)).catch(() => undefined);
        continue;
      }
      if (!SNAPSHOT_ID.test(name)) continue;
      await removeDir(path.join(this.config.cacheDir, name)).catch(() => undefined);
    }
  }

  private statePath(): string {
    return path.join(this.config.cacheDir, "state.json");
  }

  private snapshotDir(sha: string): string {
    return path.join(this.config.cacheDir, sha);
  }
}
