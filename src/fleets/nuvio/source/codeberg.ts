import { createHash } from "node:crypto";
import {
  BRANCH_FALLBACK_TTL_MS,
  BRANCH_RESOLUTION_TTL_MS,
  DEFAULT_BRANCH,
  isSafeBranchName,
} from "../../../core/updater/sources.js";
import { isPrivateHostname } from "../../../core/manifestProxyConfig.js";
import type { LoggerLike } from "../types.js";
import { randomInt, sleep } from "../util/concurrency.js";
import { nativeFetch } from "../util/nativeFetch.js";

const DEFAULT_API_BASE = "https://codeberg.org/api/v1";
const DEFAULT_WEB_BASE = "https://codeberg.org";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
const DEFAULT_ARCHIVE_TIMEOUT_MS = 60_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const REQUEST_ATTEMPTS = 3;
const ARCHIVE_ATTEMPTS = 2;
const RETRY_BASE_DELAY_MS = 250;

export interface CodebergClientOptions {
  source: string;
  branch: string;
  logger: LoggerLike;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  downloadTimeoutMs?: number;
  archiveTimeoutMs?: number;
  apiBaseUrl?: string;
  webBaseUrl?: string;
}

export class CodebergHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "CodebergHttpError";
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

function isSafePath(value: string): boolean {
  if (value.length === 0 || value.startsWith("/")) return false;
  const segments = value.split("/");
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      /^[A-Za-z0-9_.-]+$/.test(segment),
  );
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

function parseBranchHead(body: Buffer): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(body.toString("utf8")));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const commit = isRecord(parsed.commit) ? parsed.commit : null;
  if (commit && typeof commit.id === "string" && commit.id.length > 0) {
    return commit.id;
  }
  if (typeof parsed.sha === "string" && parsed.sha.length > 0) return parsed.sha;
  return null;
}

interface RawResponse {
  status: number;
  ok: boolean;
  body: Buffer;
  retryAfterMs?: number;
}

interface RequestOptions {
  timeoutMs?: number;
  maxBytes?: number;
  attempts?: number;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(10_000, seconds * 1000);
  }
  const timestamp = Date.parse(value);
  if (Number.isFinite(timestamp)) {
    return Math.min(10_000, Math.max(0, timestamp - Date.now()));
  }
  return undefined;
}

function retryDelay(attempt: number, retryAfterMs?: number): number {
  const base = retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
  return base + randomInt(0, 100);
}

export class CodebergClient {
  private readonly source: string;
  private readonly branch: string;
  private readonly logger: LoggerLike;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly archiveTimeoutMs: number;
  private readonly apiBase: string;
  private readonly webBase: string;
  private resolvedBranch: { branch: string; expiresAt: number } | null = null;

  constructor(options: CodebergClientOptions) {
    this.source = options.source;
    this.branch = options.branch;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? nativeFetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    this.archiveTimeoutMs = options.archiveTimeoutMs ?? DEFAULT_ARCHIVE_TIMEOUT_MS;
    this.apiBase = options.apiBaseUrl ?? DEFAULT_API_BASE;
    this.webBase = options.webBaseUrl ?? DEFAULT_WEB_BASE;
  }

  async resolveHead(): Promise<string> {
    const branch = await this.getBranch();
    const branchUrl = joinBase(
      this.apiBase,
      "repos",
      encodePath(this.source),
      "branches",
      encodeURIComponent(branch),
    );
    try {
      const { response, body } = await this.requestWithRetry(branchUrl, "head");
      if (response.ok) {
        const sha = parseBranchHead(body);
        if (sha) return sha;
        this.logger.warn("codeberg_head_invalid", {
          endpoint: "branch",
          status: response.status,
        });
      } else if (response.status !== 404) {
        this.logger.warn("codeberg_head_failed", {
          endpoint: "branch",
          status: response.status,
        });
      }
    } catch (error) {
      this.logger.warn("codeberg_head_failed", {
        endpoint: "branch",
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const commitsUrl = `${joinBase(
      this.apiBase,
      "repos",
      encodePath(this.source),
      "commits",
    )}?sha=${encodeURIComponent(branch)}&limit=1`;
    const { response, body } = await this.requestWithRetry(commitsUrl, "head");
    if (!response.ok) {
      throw new CodebergHttpError(
        `Codeberg API request failed with status ${response.status}`,
        response.status,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(body.toString("utf8")));
    } catch {
      throw new Error("Codeberg API returned invalid JSON");
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("Codeberg API returned an empty commit list");
    }
    const first = parsed[0];
    if (!isRecord(first) || typeof first.sha !== "string" || first.sha.length === 0) {
      throw new Error("Codeberg API response is missing a commit sha");
    }
    return first.sha;
  }

  async fetchArchive(sha: string | null): Promise<Buffer> {
    const branch = sha ? null : await this.getBranch();
    const url = sha
      ? joinBase(
          this.apiBase,
          "repos",
          encodePath(this.source),
          "archive",
          `${encodeURIComponent(sha)}.tar.gz`,
        )
      : joinBase(
          this.webBase,
          encodePath(this.source),
          "archive",
          `${encodePath(branch ?? "")}.tar.gz`,
        );
    const { response, body } = await this.requestWithRetry(url, "archive", {
      timeoutMs: this.archiveTimeoutMs,
      maxBytes: MAX_ARCHIVE_BYTES,
      attempts: ARCHIVE_ATTEMPTS,
    });
    if (!response.ok) {
      throw new CodebergHttpError(
        `Archive download failed with status ${response.status}`,
        response.status,
      );
    }
    return body;
  }

  async fetchFile(sha: string | null, filePath: string): Promise<Buffer> {
    if (!isSafePath(filePath)) {
      throw new Error(`Unsafe Codeberg path: ${filePath}`);
    }
    const encodedPath = encodePath(filePath);
    let url: string;
    if (sha) {
      url = joinBase(
        this.webBase,
        encodePath(this.source),
        "raw",
        "commit",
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
      url = joinBase(
        this.webBase,
        encodePath(this.source),
        "raw",
        "branch",
        branchPath,
        encodedPath,
      );
    }

    const { response, body } = await this.requestWithRetry(url, "raw", {
      timeoutMs: this.downloadTimeoutMs,
      maxBytes: MAX_FILE_BYTES,
      attempts: REQUEST_ATTEMPTS,
    });
    if (!response.ok) {
      throw new CodebergHttpError(
        `Raw download failed with status ${response.status} for ${filePath}`,
        response.status,
      );
    }
    return body;
  }

  /**
   * Fetch a provider file from the absolute URL in the upstream manifest
   * (CDN-hosted since upstream stopped committing provider files to git).
   * Same retry/size discipline as raw fetches, plus an SSRF guard: https
   * only, no credentials, public hostname.
   */
  async fetchRemoteFile(url: string): Promise<Buffer> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`Unsafe remote URL: ${url}`);
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      isPrivateHostname(parsed.hostname)
    ) {
      throw new Error(`Unsafe remote URL: ${url}`);
    }
    const { response, body } = await this.requestWithRetry(parsed.href, "raw", {
      timeoutMs: this.downloadTimeoutMs,
      maxBytes: MAX_FILE_BYTES,
      attempts: REQUEST_ATTEMPTS,
    });
    if (!response.ok) {
      throw new CodebergHttpError(
        `Remote download failed with status ${response.status} for ${parsed.href}`,
        response.status,
      );
    }
    return body;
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
   * Resolves the repository's default branch so a repo that switches its
   * default (e.g. eclipsia/nuvio-plugin now defaults to `pages`) is followed
   * without pinning NUVIO_BRANCH. Successful lookups are cached briefly;
   * failures fall back to `main` and are retried sooner.
   */
  private async resolveDefaultBranch(): Promise<string | null> {
    const url = joinBase(this.apiBase, "repos", encodePath(this.source));
    try {
      const { response, body } = await this.requestWithRetry(url, "repo");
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
          this.logger.info("codeberg_branch_resolved", {
            source: this.source,
            branch,
          });
          return branch;
        }
        this.logger.warn("codeberg_branch_invalid", {
          source: this.source,
          status: response.status,
        });
      } else {
        this.logger.warn("codeberg_branch_failed", {
          source: this.source,
          status: response.status,
        });
      }
    } catch (error) {
      this.logger.warn("codeberg_branch_failed", {
        source: this.source,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this.logger.warn("codeberg_branch_fallback", {
      source: this.source,
      branch: DEFAULT_BRANCH,
    });
    return null;
  }

  private async requestWithRetry(
    url: string,
    label: string,
    options: RequestOptions = {},
  ): Promise<{ response: { ok: boolean; status: number }; body: Buffer }> {
    const attempts = options.attempts ?? REQUEST_ATTEMPTS;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const result = await this.requestOnce(url, label, options);
        if (isRetryableStatus(result.status)) {
          if (attempt < attempts) {
            await sleep(retryDelay(attempt, result.retryAfterMs));
            continue;
          }
          throw new CodebergHttpError(
            `Codeberg ${label} request failed with status ${result.status}`,
            result.status,
          );
        }
        return {
          response: { ok: result.ok, status: result.status },
          body: result.body,
        };
      } catch (error) {
        lastError = error;
        if (error instanceof CodebergHttpError && !isRetryableStatus(error.status)) {
          throw error;
        }
        if (attempt >= attempts) break;
        this.logger.warn("codeberg_request_retry", {
          label,
          attempt,
          attempts,
          error: error instanceof Error ? error.message : String(error),
        });
        await sleep(retryDelay(attempt));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`Codeberg ${label} request failed`);
  }

  private async requestOnce(
    url: string,
    label: string,
    options: RequestOptions = {},
  ): Promise<RawResponse> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const maxBytes = options.maxBytes ?? MAX_FILE_BYTES;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`${label} request timed out`));
    }, timeoutMs);
    timer.unref?.();

    try {
      const response = await this.fetchImpl(url, {
        headers: {
          Accept:
            label === "archive"
              ? "application/octet-stream, application/gzip, */*"
              : "application/json, text/plain, */*",
          "User-Agent": "nuvio-stremio-addon",
        },
        redirect: "follow",
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return {
          status: response.status,
          ok: false,
          body: Buffer.alloc(0),
          retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
        };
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
        return { status: response.status, ok: true, body };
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
      return {
        status: response.status,
        ok: true,
        body: Buffer.concat(chunks, total),
      };
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`${label} request timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function computeSnapshotSha(parts: Buffer[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update(Buffer.from([0]));
  }
  return `branch-${hash.digest("hex").slice(0, 16)}`;
}
