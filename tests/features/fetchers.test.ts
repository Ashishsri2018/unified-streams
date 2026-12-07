import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchCodebergDefaultBranch, fetchCodebergHead, fetchGitHubDefaultBranch, fetchGitHubHead } from '../../src/core/updater/fetchers.js';
import { logger } from '../../src/core/logger.js';

describe('updater fetchers', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('fetchCodebergHead', () => {
    it('resolves branch head sha via Codeberg /branches/:branch endpoint', async () => {
      const mockSha = '264ad4b096cd0f8d62b2c249dd9595e31a6f9b3b2e9e61266dea6a9db30a98e1';
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        expect(String(url)).toBe('https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin/branches/main');
        return new Response(
          JSON.stringify({
            name: 'main',
            commit: { id: mockSha },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: 'W/"test-etag"' },
          },
        );
      });

      const head = await fetchCodebergHead('eclipsia/nuvio-plugin', 'main');
      expect(head).not.toBeNull();
      expect(head?.sha).toBe(mockSha);
      expect(head?.etag).toBe('W/"test-etag"');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('falls back to /commits?sha=:branch query when /branches/:branch returns 404', async () => {
      const mockSha = 'abcdef1234567890abcdef1234567890abcdef12';
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = String(url);
        if (urlStr.includes('/branches/')) {
          return new Response('404 Not Found', { status: 404 });
        }
        if (urlStr.includes('/commits?sha=')) {
          return new Response(
            JSON.stringify([{ sha: mockSha }]),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        return new Response('bad request', { status: 400 });
      });

      const head = await fetchCodebergHead('eclipsia/nuvio-plugin', 'main');
      expect(head).not.toBeNull();
      expect(head?.sha).toBe(mockSha);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('returns null when both branch and commit endpoints fail', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response('Internal Server Error', { status: 500 });
      });

      const head = await fetchCodebergHead('eclipsia/nuvio-plugin', 'main');
      expect(head).toBeNull();
    });

    it('returns null on malformed json or missing commit id', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response('invalid json', { status: 200, headers: { 'content-type': 'application/json' } });
      });

      const head = await fetchCodebergHead('eclipsia/nuvio-plugin', 'main');
      expect(head).toBeNull();
    });

    it('returns null when fetch aborts or times out', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        throw new DOMException('The operation was aborted', 'AbortError');
      });

      const head = await fetchCodebergHead('eclipsia/nuvio-plugin', 'main');
      expect(head).toBeNull();
    });
  });

  describe('fetchCodebergDefaultBranch', () => {
    it('resolves the repository default branch', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        expect(String(url)).toBe('https://codeberg.org/api/v1/repos/eclipsia/nuvio-plugin');
        return new Response(JSON.stringify({ name: 'nuvio-plugin', default_branch: 'pages' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      await expect(fetchCodebergDefaultBranch('eclipsia/nuvio-plugin')).resolves.toBe('pages');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('returns null when the repository metadata request fails', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response('not found', { status: 404 });
      });

      await expect(fetchCodebergDefaultBranch('eclipsia/missing')).resolves.toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid default branch value', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response(JSON.stringify({ default_branch: '../evil' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      await expect(fetchCodebergDefaultBranch('eclipsia/nuvio-plugin')).resolves.toBeNull();
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'updater.branch.invalid',
        expect.objectContaining({ repo: 'eclipsia/nuvio-plugin' }),
      );
    });
  });

  describe('fetchGitHubDefaultBranch', () => {
    it('resolves the repository default branch', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        expect(String(url)).toBe('https://api.github.com/repos/SA7ANI/cb-providers');
        return new Response(JSON.stringify({ default_branch: 'master' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      await expect(fetchGitHubDefaultBranch('SA7ANI/cb-providers')).resolves.toBe('master');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('returns null when the repository metadata request fails', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response('not found', { status: 404 });
      });

      await expect(fetchGitHubDefaultBranch('Zenda-Cross/missing')).resolves.toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid default branch value', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response(JSON.stringify({ default_branch: 'bad branch' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      await expect(fetchGitHubDefaultBranch('Zenda-Cross/vega-providers')).resolves.toBeNull();
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'updater.branch.invalid',
        expect.objectContaining({ repo: 'Zenda-Cross/vega-providers' }),
      );
    });
  });

  describe('fetchGitHubHead', () => {
    it('resolves commit head sha via GitHub API', async () => {
      const mockSha = '1111222233334444555566667777888899990000';
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        expect(String(url)).toBe('https://api.github.com/repos/test/repo/commits/main');
        const headers = init?.headers as Record<string, string>;
        expect(headers?.['authorization']).toBe('Bearer my-token');
        return new Response(
          JSON.stringify({ sha: mockSha }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: 'W/"gh-etag"' },
          },
        );
      });

      const head = await fetchGitHubHead('test/repo', 'main', 'my-token');
      expect(head).not.toBeNull();
      expect(head?.sha).toBe(mockSha);
      expect(head?.etag).toBe('W/"gh-etag"');
    });

    it('sends If-None-Match and reuses the cached sha on 304', async () => {
      const cachedSha = 'aaaabbbbccccddddeeeeffff0000111122223333';
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers?.['if-none-match']).toBe('W/"gh-etag"');
        return new Response(null, { status: 304, headers: { etag: 'W/"gh-etag"' } });
      });

      const head = await fetchGitHubHead('test/repo', 'main', undefined, 10000, {
        etag: 'W/"gh-etag"',
        sha: cachedSha,
      });
      expect(head?.sha).toBe(cachedSha);
      expect(head?.etag).toBe('W/"gh-etag"');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('returns null when GitHub API fails without retrying permanent statuses', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response('404', { status: 404 });
      });

      const head = await fetchGitHubHead('test/repo', 'main');
      expect(head).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'updater.head.failed',
        expect.objectContaining({ repo: 'test/repo', status: 404 }),
      );
    });

    it('retries transient GitHub failures in-run and logs the HTTP status', async () => {
      const mockSha = 'aaaabbbbccccddddeeeeffff0000111122223333';
      let calls = 0;
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        calls += 1;
        if (calls === 1) return new Response('bad gateway', { status: 502 });
        return new Response(JSON.stringify({ sha: mockSha }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const head = await fetchGitHubHead('test/repo', 'main');
      expect(head?.sha).toBe(mockSha);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'updater.head.retry',
        expect.objectContaining({ repo: 'test/repo', status: 502, attempt: 1 }),
      );
    });

    it('returns null after exhausting retries for transient GitHub failures', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response('rate limited', { status: 429 });
      });

      const head = await fetchGitHubHead('test/repo', 'main');
      expect(head).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'updater.head.failed',
        expect.objectContaining({ repo: 'test/repo', status: 429, attempts: 3 }),
      );
    });
  });
});
