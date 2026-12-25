import {
  BRANCH_FALLBACK_TTL_MS,
  BRANCH_RESOLUTION_TTL_MS,
  DEFAULT_BRANCH,
  isSafeBranchName,
} from "../../../core/updater/sources.js";
import type { LoggerLike } from "../types.js";
import { randomInt, sleep } from "../util/concurrency.js";
import { nativeFetch } from "../util/nativeFetch.js";

export interface SourceClientOptions {
  repo: string;
  branch: string;
  token?: string | null;
  logger: LoggerLike;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  downloadTimeoutMs?: number;
  archiveTimeoutMs?: number;
  apiBaseUrl?: string;
  rawBaseUrl?: string;
  codeloadBaseUrl?: string;
}

const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_RAW_BASE = "https://raw.githubusercontent.com";
const DEFAULT_CODELOAD_BASE = "https://codeload.github.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
const DEFAULT_ARCHIVE_TIMEOUT_MS = 60_000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const REQUEST_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 250;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function retryDelay(attempt: number): number {
  return RETRY_BASE_DELAY_MS * 2 ** (attempt - 1) + randomInt(0, 100);
}

export class SourceHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "SourceHttpError";
    this.status = status;
  }
}

function encodePath(value: string): string {
  return value
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function joinBase(base: string, ...suffixes: string[]): string {
  return `${base.replace(/\/+$/, "")}/${suffixes.join("/")}`;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class SourceClient {
  private readonly repo: string;
  private readonly branch: string;
  private readonly token: string | null;
  private readonly logger: LoggerLike;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly archiveTimeoutMs: number;
  private readonly apiBase: string;
  private readonly rawBase: string;
  private readonly codeloadBase: string;
  private resolvedBranch: { branch: string; expiresAt: number } | null = null;

  constructor(options: SourceClientOptions) {
    this.repo = options.repo;
    this.branch = options.branch;
    this.token = options.token ?? null;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? nativeFetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    this.archiveTimeoutMs = options.archiveTimeoutMs ?? DEFAULT_ARCHIVE_TIMEOUT_MS;
    this.apiBase = options.apiBaseUrl ?? DEFAULT_API_BASE;
    this.rawBase = options.rawBaseUrl ?? DEFAULT_RAW_BASE;
    this.codeloadBase = options.codeloadBaseUrl ?? DEFAULT_CODELOAD_BASE;
  }

  async resolveHead(
    currentEtag?: string | null,
  ): Promise<
    | { notModified: true; sha: string | null }
    | { notModified: false; sha: string; etag: string | null }
  > {
    const url = joinBase(
      this.apiBase,
      "repos",
      encodePath(this.repo),
      "commits",
      encodeURIComponent(await this.getBranch()),
    );
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "vega-stremio-addon",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (currentEtag) headers["If-None-Match"] = currentEtag;

    const { response, body } = await this.request(url, { headers }, "github-head");
    if (response.status === 304) {
      this.logger.debug("source_head_not_modified");
      return { notModified: true, sha: null };
    }
    if (!response.ok) {
      throw new SourceHttpError(
        `GitHub API request failed with status ${response.status}`,
        response.status,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(body.toString("utf8")));
    } catch {
      throw new Error("GitHub API returned invalid JSON");
    }
    if (!isRecord(parsed) || typeof parsed.sha !== "string" || parsed.sha.length === 0) {
      throw new Error("GitHub API response is missing a commit sha");
    }
    const etag = response.headers.get("etag");
    return { notModified: false, sha: parsed.sha, etag };
  }

  async fetchArchive(sha: string | null): Promise<Buffer> {
    const ref = sha ?? (await this.getBranch());
    const codeloadUrl = sha
      ? joinBase(this.codeloadBase, encodePath(this.repo), "tar.gz", encodeURIComponent(sha))
      : joinBase(
          this.codeloadBase,
          encodePath(this.repo),
          "tar.gz",
          "refs",
          "heads",
          encodePath(ref),
        );
    const urls = [codeloadUrl];
    if (this.token) {
      urls.push(
        joinBase(
          this.apiBase,
          "repos",
          encodePath(this.repo),
          "tarball",
          encodeURIComponent(ref),
        ),
      );
    }

    let lastError: unknown;
    for (const [urlIndex, url] of urls.entries()) {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const headers: Record<string, string> = {
            Accept: "application/octet-stream, application/gzip, */*",
            "User-Agent": "vega-stremio-addon",
          };
          if (this.token) headers.Authorization = `Bearer ${this.token}`;
          const { response, body } = await this.request(
            url,
            { headers },
            "provider-archive",
            { timeoutMs: this.archiveTimeoutMs, maxBytes: MAX_ARCHIVE_BYTES },
          );
          if (!response.ok) {
            throw new SourceHttpError(
              `Archive download failed with status ${response.status}`,
              response.status,
            );
          }
          return body;
        } catch (error) {
          lastError = error;
          if (error instanceof SourceHttpError && !isRetryableStatus(error.status)) {
            break;
          }
          if (attempt >= 2) break;
          await sleep(retryDelay(attempt));
        }
      }
      if (urlIndex === 0 && !this.token) break;
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Archive download failed");
  }

  async fetchFile(sha: string | null, filePath: string): Promise<Buffer> {
    const encodedPath = encodePath(filePath);
    let url: string;
    if (sha) {
      url = joinBase(
        this.rawBase,
        encodePath(this.repo),
        encodeURIComponent(sha),
        encodedPath,
      );
    } else {
      const branch = await this.getBranch();
      const branchPath = branch
        .split("/")
        .filter((segment) => segment.length > 0)
        .map((segment) => encodeURIComponent(segment))
        .join("/");
      url = `${joinBase(
        this.rawBase,
        encodePath(this.repo),
        "refs",
        "heads",
        branchPath,
        encodedPath,
      )}?t=${Date.now()}`;
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
      try {
        const { response, body } = await this.request(
          url,
          { headers: {} },
          "raw",
          { timeoutMs: this.downloadTimeoutMs, maxBytes: MAX_FILE_BYTES },
        );
        if (!response.ok) {
          throw new SourceHttpError(
            `Raw download failed with status ${response.status} for ${filePath}`,
            response.status,
          );
        }
        return body;
      } catch (error) {
        lastError = error;
        if (error instanceof SourceHttpError && !isRetryableStatus(error.status)) {
          throw error;
        }
        if (attempt >= REQUEST_ATTEMPTS) break;
        this.logger.warn("source_raw_retry", {
          file: filePath,
          attempt,
          attempts: REQUEST_ATTEMPTS,
          error: error instanceof Error ? error.message : String(error),
        });
        await sleep(retryDelay(attempt));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`Raw download failed for ${filePath}`);
  }

  async fetchJson<T>(sha: string | null, filePath: string): Promise<T> {
    const body = await this.fetchFile(sha, filePath);
    try {
      return JSON.parse(stripBom(body.toString("utf8"))) as T;
    } catch {
      throw new Error(`Invalid JSON in ${filePath}`);
    }
  }

  private async getBranch(): Promise<string> {
    if (this.branch) return this.branch;
    const now = Date.now();
    if (this.resolvedBranch && this.resolvedBranch.expiresAt > now) {
      return this.resolvedBranch.branch;
    }
    const resolved = await this.resolveDefaultBranch();
    const branch = resolved ?? DEFAULT_BRANCH;
    this.resolvedBranch = {
      branch,
      expiresAt:
        now + (resolved ? BRANCH_RESOLUTION_TTL_MS : BRANCH_FALLBACK_TTL_MS),
    };
    return branch;
  }

  /**
   * Resolves the repository's default branch so a repo that renames it (or
   * uses `master`) is followed without pinning PROVIDER_BRANCH. Successful
   * lookups are cached briefly; failures fall back to `main` and are retried
   * sooner.
   */
  private async resolveDefaultBranch(): Promise<string | null> {
    const url = joinBase(this.apiBase, "repos", encodePath(this.repo));
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "vega-stremio-addon",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    try {
      const { response, body } = await this.requestWithRetry(
        url,
        { headers },
        "github-repo",
      );
      if (response.ok) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(stripBom(body.toString("utf8")));
        } catch {
          parsed = null;
        }
        const branch = isRecord(parsed) && typeof parsed.default_branch === "string"
          ? parsed.default_branch.trim()
          : "";
        if (branch && isSafeBranchName(branch)) {
          this.logger.info("source_branch_resolved", { repo: this.repo, branch });
          return branch;
        }
        this.logger.warn("source_branch_invalid", {
          repo: this.repo,
          status: response.status,
        });
      } else {
        this.logger.warn("source_branch_failed", {
          repo: this.repo,
          status: response.status,
        });
      }
    } catch (error) {
      this.logger.warn("source_branch_failed", {
        repo: this.repo,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this.logger.warn("source_branch_fallback", {
      repo: this.repo,
      branch: DEFAULT_BRANCH,
    });
    return null;
  }

  private async requestWithRetry(
    url: string,
    init: RequestInit,
    label: string,
    options: { timeoutMs?: number; maxBytes?: number } = {},
  ): Promise<{ response: Response; body: Buffer }> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
      try {
        const result = await this.request(url, init, label, options);
        if (!isRetryableStatus(result.response.status)) return result;
        lastError = new SourceHttpError(
          `${label} request failed with status ${result.response.status}`,
          result.response.status,
        );
        if (attempt >= REQUEST_ATTEMPTS) return result;
      } catch (error) {
        lastError = error;
        if (attempt >= REQUEST_ATTEMPTS) throw error;
      }
      this.logger.warn("source_request_retry", {
        label,
        attempt,
        attempts: REQUEST_ATTEMPTS,
        error: lastError instanceof Error ? lastError.message : String(lastError),
      });
      await sleep(retryDelay(attempt));
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`${label} request failed`);
  }

  private async request(
    url: string,
    init: RequestInit,
    label: string,
    options: { timeoutMs?: number; maxBytes?: number } = {},
  ): Promise<{ response: Response; body: Buffer }> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const maxBytes = options.maxBytes ?? MAX_FILE_BYTES;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`${label} request timed out`));
    }, timeoutMs);
    timer.unref?.();

    try {
      const response = await this.fetchImpl(url, {
        ...init,
        redirect: "follow",
        signal: controller.signal,
      });
      if (response.status === 304) {
        await response.body?.cancel().catch(() => undefined);
        return { response, body: Buffer.alloc(0) };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { response, body: Buffer.alloc(0) };
      }

      const contentLength = Number(response.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Response exceeds the ${maxBytes} byte limit`);
      }

      if (!response.body) {
        const body = Buffer.from(await response.arrayBuffer());
        if (body.length > maxBytes) {
          throw new Error(`Response exceeds the ${maxBytes} byte limit`);
        }
        return { response, body };
      }

      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            controller.abort(new Error("Response size limit exceeded"));
            await reader.cancel().catch(() => undefined);
            throw new Error(`Response exceeds the ${maxBytes} byte limit`);
          }
          chunks.push(Buffer.from(value));
        }
      }
      return { response, body: Buffer.concat(chunks, total) };
    } catch (error) {
      if (timedOut) {
        throw new Error(`${label} request timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
