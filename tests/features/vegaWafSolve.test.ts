import { describe, expect, it, vi } from 'vitest';
import { createWafSolver } from '../../src/fleets/vega/providers/sdk/waf.js';
import {
  createProviderContext,
  vegaDeadlineStorage,
} from '../../src/fleets/vega/providers/sdk/context.js';
import { BROWSER_UA } from '../../src/core/browser.js';
import type {
  CookieJarApi,
  HttpTransportApi,
  LoggerLike,
} from '../../src/fleets/vega/types.js';

const logger: LoggerLike = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

function makeCookieJar(): CookieJarApi {
  return {
    captureFromResponse: vi.fn(),
    getCookieHeader: vi.fn(async () => undefined),
    getCookieMap: vi.fn(async () => ({})),
    mergeRequestHeaders: vi.fn(async (_url: string, headers: Record<string, string>) => headers),
    flush: vi.fn(async () => undefined),
  };
}

function webViewResult(url: string, data = '<html><body>player</body></html>') {
  return {
    url,
    data,
    cookies: 'cf_clearance=abc',
    userAgent: BROWSER_UA,
    cookieRecords: [
      {
        name: 'cf_clearance',
        value: 'abc',
        domain: new URL(url).hostname,
        path: '/',
        expires: Math.floor(Date.now() / 1000) + 600,
        secure: true,
        httpOnly: true,
      },
    ],
  };
}

function challengeResponse(url: string) {
  return {
    status: 403,
    statusText: 'Forbidden',
    url,
    headers: { server: 'cloudflare', 'content-type': 'text/html' },
    body: Buffer.from(
      '<html><title>Just a moment...</title><div id="cf-chl"></div></html>',
    ),
  };
}

describe('Vega WAF solve coordinator', () => {
  it('single-flights concurrent solves and reuses the cached result', async () => {
    const openWebView = vi.fn(async (url: string) => webViewResult(url));
    const solver = createWafSolver({ openWebView, logger });
    const url = 'https://hubcloud.cx/drive/abc';

    const [first, second] = await Promise.all([
      solver.open(url),
      solver.open(url),
    ]);
    const third = await solver.open(url);

    expect(openWebView).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(third).toBe(first);
    expect(solver.stats()).toMatchObject({ solves: 1, cacheHits: 2 });
  });

  it('uses browser-rendered HTML when the solved URL matches the target', async () => {
    const target = 'https://hubcloud.cx/drive/abc';
    const transport = {
      request: vi.fn().mockResolvedValue(challengeResponse(target)),
    } as unknown as HttpTransportApi;
    const openWebView = vi.fn(async () => webViewResult(target));

    const context = createProviderContext({
      transport,
      kvStore: {} as never,
      cookieJar: makeCookieJar(),
      logger,
      openWebView,
    });

    const response = await context.axios.get(target);

    expect(response.data).toContain('player');
    expect(transport.request).toHaveBeenCalledTimes(1);
    expect(openWebView).toHaveBeenCalledWith(
      target,
      expect.objectContaining({ waitForCookie: 'cf_clearance', force: true }),
    );
  });

  it('retries the transport after solving when the browser landed elsewhere', async () => {
    const target = 'https://hubcloud.cx/drive/abc';
    const transport = {
      request: vi
        .fn()
        .mockResolvedValueOnce(challengeResponse(target))
        .mockResolvedValueOnce({
          status: 200,
          statusText: 'OK',
          url: target,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from('<html><body>network</body></html>'),
        }),
    } as unknown as HttpTransportApi;
    const openWebView = vi.fn(async () => webViewResult('https://hubcloud.cx/'));

    const context = createProviderContext({
      transport,
      kvStore: {} as never,
      cookieJar: makeCookieJar(),
      logger,
      openWebView,
    });

    const response = await context.axios.get(target);

    expect(response.data).toContain('network');
    expect(transport.request).toHaveBeenCalledTimes(2);
  });

  it('does not solve ordinary 403 responses', async () => {
    const target = 'https://example.com/private';
    const transport = {
      request: vi.fn().mockResolvedValue({
        status: 403,
        statusText: 'Forbidden',
        url: target,
        headers: { server: 'nginx', 'content-type': 'text/html' },
        body: Buffer.from('<html>forbidden</html>'),
      }),
    } as unknown as HttpTransportApi;
    const openWebView = vi.fn(async () => webViewResult(target));

    const context = createProviderContext({
      transport,
      kvStore: {} as never,
      cookieJar: makeCookieJar(),
      logger,
      openWebView,
    });

    await expect(context.axios.get(target)).rejects.toMatchObject({
      response: { status: 403 },
    });
    expect(openWebView).not.toHaveBeenCalled();
  });

  it('refuses to start a solve with too little request budget left', async () => {
    const target = 'https://hubcloud.cx/drive/abc';
    const openWebView = vi.fn(async () => webViewResult(target));
    const context = createProviderContext({
      transport: { request: vi.fn() } as unknown as HttpTransportApi,
      kvStore: {} as never,
      cookieJar: makeCookieJar(),
      logger,
      openWebView,
    });

    await expect(
      vegaDeadlineStorage.run(Date.now() + 1_000, () =>
        context.openWebView(target),
      ),
    ).rejects.toMatchObject({ code: 'WAF_DEADLINE' });
    expect(openWebView).not.toHaveBeenCalled();
  });
});

describe('Vega WAF solve coordinator (shared-solve resilience)', () => {
  it('leader abort does not discard the shared solve or its cached result', async () => {
    let resolveWebView: ((v: ReturnType<typeof webViewResult>) => void) | undefined;
    const openWebView = vi.fn(
      (url: string) =>
        new Promise<ReturnType<typeof webViewResult>>((resolve) => {
          resolveWebView = resolve;
          void url;
        }),
    );
    const solver = createWafSolver({ openWebView, logger });
    const url = 'https://vcloud.my/watch/abc';
    const leader = new AbortController();
    const leaderPromise = solver.open(url, { signal: leader.signal });
    const followerPromise = solver.open(url);
    leader.abort();
    await expect(leaderPromise).rejects.toMatchObject({ name: 'AbortError' });
    resolveWebView!(webViewResult(url));
    const follower = await followerPromise;
    expect(follower.url).toBe(url);
    const third = await solver.open(url);
    expect(third).toBe(follower);
    expect(openWebView).toHaveBeenCalledTimes(1);
  });

  it('caches shared failures per origin for 30s, then retries', async () => {
    let nowMs = 1_000_000;
    const openWebView = vi
      .fn()
      .mockRejectedValueOnce(new Error('navigation failed'))
      .mockResolvedValueOnce(webViewResult('https://vcloud.my/b'));
    const solver = createWafSolver({ openWebView, logger, now: () => nowMs });
    await expect(solver.open('https://vcloud.my/a')).rejects.toThrow('navigation failed');
    await expect(solver.open('https://vcloud.my/other')).rejects.toThrow('navigation failed');
    expect(openWebView).toHaveBeenCalledTimes(1);
    nowMs += 31_000;
    const retried = await solver.open('https://vcloud.my/b');
    expect(retried.url).toBe('https://vcloud.my/b');
    expect(openWebView).toHaveBeenCalledTimes(2);
  });

  it('concurrent callers for different urls on one origin still solve their own url', async () => {
    const openWebView = vi.fn(async (url: string) => webViewResult(url));
    const solver = createWafSolver({ openWebView, logger });
    const [a, b] = await Promise.all([
      solver.open('https://vcloud.my/a'),
      solver.open('https://vcloud.my/b'),
    ]);
    expect(a.url).toBe('https://vcloud.my/a');
    expect(b.url).toBe('https://vcloud.my/b');
    expect(openWebView).toHaveBeenCalledTimes(2);
  });
});
