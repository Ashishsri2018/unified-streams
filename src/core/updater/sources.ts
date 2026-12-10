/**
 * Shared upstream-source policy for the gateway updater and the Nuvio/Vega
 * snapshot clients.
 *
 * The scheduler and both fleet clients resolve a repository's default branch
 * independently, so they must agree on defaults, caching, fallback behaviour
 * and branch-name validation. Keep those rules here instead of duplicating
 * them in each client.
 */

/** Branch used when the upstream repository cannot be resolved. */
export const DEFAULT_BRANCH = 'main';

/** How long a successfully resolved default branch is trusted. */
export const BRANCH_RESOLUTION_TTL_MS = 60 * 60 * 1000;

/**
 * A failed lookup falls back to DEFAULT_BRANCH, but only briefly: the next
 * update check or snapshot refresh should retry instead of staying pinned to
 * `main` for the lifetime of the process.
 */
export const BRANCH_FALLBACK_TTL_MS = 5 * 60 * 1000;

/** Canonical upstream repositories; env vars may override them per fleet. */
export const DEFAULT_SOURCE_REPOS = {
  sa7: 'SA7ANI/cb-providers',
  nuvio: 'eclipsia/nuvio-plugin',
  vega: 'Zenda-Cross/vega-providers',
} as const;

/** Public web URL for a fleet's upstream repo (Nuvio lives on Codeberg). */
export function sourceRepoUrl(fleet: 'sa7' | 'nuvio' | 'vega', repo: string): string {
  const host = fleet === 'nuvio' ? 'codeberg.org' : 'github.com';
  return `https://${host}/${repo}`;
}

/**
 * Branch names are interpolated into URL path segments, so accept only a
 * conservative character set with non-empty, non-relative segments.
 */
export function isSafeBranchName(value: string): boolean {
  if (value.length === 0 || value.length > 200) return false;
  return value.split('/').every(
    (segment) =>
      segment.length > 0 &&
      segment !== '.' &&
      segment !== '..' &&
      /^[A-Za-z0-9_.-]+$/.test(segment),
  );
}
