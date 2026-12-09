import { logger } from '../logger.js';
import { DEFAULT_BRANCH, isSafeBranchName } from './sources.js';

export interface RemoteHead {
  sha: string;
  etag?: string;
}

interface CodebergBranchResponse {
  name?: string;
  commit?: {
    id?: string;
  };
  sha?: string;
}

interface CodebergCommitItem {
  sha?: string;
}

const HEAD_MAX_ATTEMPTS = 3;
const HEAD_RETRY_DELAYS_MS = [250, 750];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

function isRetriableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

const MAX_RETRY_AFTER_MS = 10000;

/** Honor Retry-After (delta-seconds or HTTP-date), capped like worker clients. */
export function retryAfterMs(headers: { get(name: string): string | null }): number | null {
  const raw = headers.get('retry-after')?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Math.min(Number(raw) * 1000, MAX_RETRY_AFTER_MS);
  const when = Date.parse(raw);
  if (Number.isFinite(when)) return Math.max(0, Math.min(when - Date.now(), MAX_RETRY_AFTER_MS));
  return null;
}

interface HeadFetchMeta {
  repo: string;
  endpoint: string;
}

interface HeadFetchOptions {
  failureLevel?: 'warn' | 'debug';
  allowNotModified?: boolean;
}

async function fetchHeadWithRetry(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  meta: HeadFetchMeta,
  options: HeadFetchOptions = {},
): Promise<Response | null> {
  const failureLevel = options.failureLevel ?? 'warn';
  let lastStatus: number | undefined;
  let lastError: string | undefined;
  let nextDelayMs: number | null = null;

  for (let attempt = 1; attempt <= HEAD_MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (res.status === 304 && options.allowNotModified) {
        return res;
      }
      if (res.ok) {
        if (attempt > 1) {
          logger.info('updater.head.resolved', { ...meta, status: res.status, attempt });
        }
        return res;
      }

      lastStatus = res.status;
      lastError = undefined;
      const retryMeta = {
        ...meta,
        status: res.status,
        attempt,
        maxAttempts: HEAD_MAX_ATTEMPTS,
        rateLimitRemaining: res.headers.get('x-ratelimit-remaining') || undefined,
      };

      if (!isRetriableStatus(res.status)) {
        if (failureLevel === 'debug') logger.debug('updater.head.failed', retryMeta);
        else logger.warn('updater.head.failed', retryMeta);
        return null;
      }
      if (attempt >= HEAD_MAX_ATTEMPTS) break;
      nextDelayMs = retryAfterMs(res.headers);
      logger.warn('updater.head.retry', retryMeta);
    } catch (err) {
      lastStatus = undefined;
      lastError = errorMessage(err);
      if (attempt >= HEAD_MAX_ATTEMPTS) break;
      logger.warn('updater.head.retry', {
        ...meta,
        attempt,
        maxAttempts: HEAD_MAX_ATTEMPTS,
        error: lastError,
      });
    } finally {
      clearTimeout(timer);
    }

    const delay = nextDelayMs ?? HEAD_RETRY_DELAYS_MS[Math.min(attempt - 1, HEAD_RETRY_DELAYS_MS.length - 1)];
    nextDelayMs = null;
    await sleep(delay);
  }

  const failureMeta = {
    ...meta,
    status: lastStatus,
    error: lastError,
    attempts: HEAD_MAX_ATTEMPTS,
  };
  if (failureLevel === 'debug') logger.debug('updater.head.failed', failureMeta);
  else logger.warn('updater.head.failed', failureMeta);
  return null;
}

export async function fetchGitHubHead(
  repo: string,
  branch = DEFAULT_BRANCH,
  token?: string,
  timeoutMs = 10000,
  cached?: { etag?: string | null; sha?: string | null },
): Promise<RemoteHead | null> {
  const url = `https://api.github.com/repos/${repo}/commits/${branch}`;
  const headers: Record<string, string> = {
    'accept': 'application/vnd.github.v3+json',
    'user-agent': 'unified-streams-updater',
  };
  if (token) headers['authorization'] = `Bearer ${token}`;
  if (cached?.etag) headers['if-none-match'] = cached.etag;

  const res = await fetchHeadWithRetry(
    url,
    headers,
    timeoutMs,
    { repo, endpoint: 'github.commits' },
    { allowNotModified: true },
  );
  if (!res) return null;
  if (res.status === 304) {
    if (!cached?.sha) return null;
    return { sha: cached.sha, etag: cached.etag ?? undefined };
  }

  try {
    const json = (await res.json()) as { sha?: string };
    if (!json?.sha) {
      logger.warn('updater.head.failed', {
        repo,
        endpoint: 'github.commits',
        status: res.status,
        error: 'missing sha in response',
      });
      return null;
    }
    return {
      sha: json.sha,
      etag: res.headers.get('etag') || undefined,
    };
  } catch (err) {
    logger.warn('updater.head.failed', {
      repo,
      endpoint: 'github.commits',
      status: res.status,
      error: errorMessage(err),
    });
    return null;
  }
}

export async function fetchGitHubDefaultBranch(
  repo: string,
  token?: string,
  timeoutMs = 10000,
): Promise<string | null> {
  const url = `https://api.github.com/repos/${repo}`;
  const headers: Record<string, string> = {
    'accept': 'application/vnd.github.v3+json',
    'user-agent': 'unified-streams-updater',
  };
  if (token) headers['authorization'] = `Bearer ${token}`;

  const res = await fetchHeadWithRetry(
    url,
    headers,
    timeoutMs,
    { repo, endpoint: 'github.repo' },
    { failureLevel: 'debug' },
  );
  if (!res?.ok) return null;

  try {
    const json = (await res.json()) as { default_branch?: string };
    const branch = typeof json.default_branch === 'string' ? json.default_branch.trim() : '';
    if (!branch || !isSafeBranchName(branch)) {
      logger.warn('updater.branch.invalid', {
        repo,
        endpoint: 'github.repo',
        status: res.status,
      });
      return null;
    }
    return branch;
  } catch (err) {
    logger.warn('updater.branch.failed', {
      repo,
      endpoint: 'github.repo',
      status: res.status,
      error: errorMessage(err),
    });
    return null;
  }
}

export async function fetchCodebergDefaultBranch(
  repo: string,
  timeoutMs = 10000,
): Promise<string | null> {
  const url = `https://codeberg.org/api/v1/repos/${repo}`;
  const headers: Record<string, string> = {
    'accept': 'application/json',
    'user-agent': 'unified-streams-updater',
  };

  const res = await fetchHeadWithRetry(
    url,
    headers,
    timeoutMs,
    { repo, endpoint: 'codeberg.repo' },
    { failureLevel: 'debug' },
  );
  if (!res?.ok) return null;

  try {
    const json = (await res.json()) as { default_branch?: string };
    const branch = typeof json.default_branch === 'string' ? json.default_branch.trim() : '';
    if (!branch || !isSafeBranchName(branch)) {
      logger.warn('updater.branch.invalid', {
        repo,
        endpoint: 'codeberg.repo',
        status: res.status,
      });
      return null;
    }
    return branch;
  } catch (err) {
    logger.warn('updater.branch.failed', {
      repo,
      endpoint: 'codeberg.repo',
      status: res.status,
      error: errorMessage(err),
    });
    return null;
  }
}

export async function fetchCodebergHead(
  repo: string,
  branch = DEFAULT_BRANCH,
  timeoutMs = 10000,
  cached?: { etag?: string | null; sha?: string | null },
): Promise<RemoteHead | null> {
  const branchUrl = `https://codeberg.org/api/v1/repos/${repo}/branches/${encodeURIComponent(branch)}`;
  const headers: Record<string, string> = {
    'accept': 'application/json',
    'user-agent': 'unified-streams-updater',
  };
  if (cached?.etag) headers['if-none-match'] = cached.etag;

  const branchRes = await fetchHeadWithRetry(
    branchUrl,
    headers,
    timeoutMs,
    { repo, endpoint: 'codeberg.branch' },
    { failureLevel: 'debug', allowNotModified: true },
  );
  if (branchRes?.status === 304) {
    if (!cached?.sha) return null;
    return { sha: cached.sha, etag: cached.etag ?? undefined };
  }
  if (branchRes?.ok) {
    try {
      const json = (await branchRes.json()) as CodebergBranchResponse;
      const sha = json.commit?.id || json.sha;
      if (sha) {
        return {
          sha,
          etag: branchRes.headers.get('etag') || undefined,
        };
      }
    } catch (err) {
      logger.debug('updater.head.failed', {
        repo,
        endpoint: 'codeberg.branch',
        status: branchRes.status,
        error: errorMessage(err),
      });
    }
  }

  // Fallback: query commits with sha=branch
  const commitsUrl = `https://codeberg.org/api/v1/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&limit=1`;
  const commitsRes = await fetchHeadWithRetry(
    commitsUrl,
    headers,
    timeoutMs,
    { repo, endpoint: 'codeberg.commits' },
    { allowNotModified: true },
  );
  if (commitsRes?.status === 304) {
    if (!cached?.sha) return null;
    return { sha: cached.sha, etag: cached.etag ?? undefined };
  }
  if (!commitsRes?.ok) return null;

  try {
    const commitsJson = (await commitsRes.json()) as CodebergCommitItem[];
    if (Array.isArray(commitsJson) && commitsJson.length > 0 && commitsJson[0]?.sha) {
      return {
        sha: commitsJson[0].sha,
        etag: commitsRes.headers.get('etag') || undefined,
      };
    }
    logger.warn('updater.head.failed', {
      repo,
      endpoint: 'codeberg.commits',
      status: commitsRes.status,
      error: 'missing sha in response',
    });
    return null;
  } catch (err) {
    logger.warn('updater.head.failed', {
      repo,
      endpoint: 'codeberg.commits',
      status: commitsRes.status,
      error: errorMessage(err),
    });
    return null;
  }
}
