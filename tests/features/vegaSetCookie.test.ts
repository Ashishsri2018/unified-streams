import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProviderContext,
  installGlobalFetch,
  vegaNetworkStorage,
} from '../../src/fleets/vega/providers/sdk/context.js';
import { createNetworkTracker } from '../../src/core/networkClassifier.js';
import { BROWSER_UA } from '../../src/core/browser.js';
import { CookieJar } from '../../src/fleets/vega/providers/sdk/cookieJar.js';
import { HttpTransport } from '../../src/fleets/vega/providers/sdk/http.js';
import type {
  CookieJarApi,
  HttpTransportApi,
  LoggerLike,
} from '../../src/fleets/vega/types.js';

function transportWithCookies(setCookies: string[]): HttpTransportApi {
  return {
    request: vi.fn().mockResolvedValue({
      status: 200,
      statusText: 'OK',
      url: 'https://example.com/page',
      headers: { 'content-type': 'text/html', 'set-cookie': setCookies.join(', ') },
      setCookies,
      body: Buffer.from('<html></html>'),
    }),
  } as unknown as HttpTransportApi;
}

function makeCookieJar(): { jar: CookieJarApi; captureFromResponse: ReturnType<typeof vi.fn> } {
  const captureFromResponse = vi.fn();
  return {
    captureFromResponse,
    jar: {
      captureFromResponse,
      getCookieHeader: vi.fn(async () => undefined),
      getCookieMap: vi.fn(async () => ({})),
      mergeRequestHeaders: vi.fn(async (_url: string, headers: Record<string, string>) => headers),
      flush: vi.fn(async () => undefined),
    } as unknown as CookieJarApi,
  };
}

const { jar: cookieJar } = makeCookieJar();
const logger: LoggerLike = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-webview-cookie-'));
  dirs.push(dir);
  return dir;
}

describe('Vega SDK set-cookie normalization', () => {
  it('exposes set-cookie as an array through axios so .map() works', async () => {
    const context = createProviderContext({
      transport: transportWithCookies(['a=1; Path=/', 'b=2; Path=/']),
      kvStore: {} as never,
      cookieJar,
      logger,
    });

    const response = await context.axios.get('https://example.com/page');
    const setCookie = response.headers['set-cookie'];

    expect(Array.isArray(setCookie)).toBe(true);
    expect(setCookie).toEqual(['a=1; Path=/', 'b=2; Path=/']);
  });

  it('exposes individual cookies through the fetch shim getSetCookie()', async () => {
    const originalFetch = globalThis.fetch;
    try {
      installGlobalFetch({
        transport: transportWithCookies(['a=1; Path=/', 'b=2; Path=/']),
        cookieJar,
        logger,
        getActiveUrls: () => null,
      });

      const response = await vegaNetworkStorage.run(
        createNetworkTracker(),
        async () => (await fetch('https://example.com/page')) as Response,
      );
      expect(response.headers.getSetCookie()).toEqual([
        'a=1; Path=/',
        'b=2; Path=/',
      ]);
      expect(response.headers.get('set-cookie')).toBe('a=1; Path=/, b=2; Path=/');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('uses an injected browser web view and captures its cookie string', async () => {
    const { jar, captureFromResponse } = makeCookieJar();
    const result = {
      url: 'https://vixsrc.to/embed/1',
      data: '<html>player</html>',
      cookies: 'cf_clearance=abc; session=1',
      userAgent: 'test-browser',
    };
    const openWebView = vi.fn(async () => result);
    const context = createProviderContext({
      transport: transportWithCookies([]),
      kvStore: {} as never,
      cookieJar: jar,
      logger,
      openWebView,
    });

    await expect(
      context.openWebView('https://vixsrc.to/embed/1', { waitForCookie: 'cf_clearance' }),
    ).resolves.toEqual(result);
    expect(openWebView).toHaveBeenCalledWith('https://vixsrc.to/embed/1', {
      waitForCookie: 'cf_clearance',
    });
    expect(captureFromResponse).toHaveBeenCalledWith('https://vixsrc.to/embed/1', [
      'cf_clearance=abc',
      'session=1',
    ]);
  });

  it('sends cookies captured from a structured browser result on later requests', async () => {
    const jar = await CookieJar.open({
      filePath: path.join(tempDir(), 'cookies.json'),
      logger,
    });
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('<html>ok</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    );
    const transport = new HttpTransport({
      cookieJar: jar,
      logger,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      useCurlCffi: false,
    });
    const openWebView = vi.fn(async () => ({
      url: 'https://vixsrc.to/embed/1',
      data: '<html>player</html>',
      cookies: 'cf_clearance=abc; session=1',
      userAgent: BROWSER_UA,
      cookieRecords: [
        {
          name: 'cf_clearance',
          value: 'abc',
          domain: 'vixsrc.to',
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 600,
          secure: true,
          httpOnly: true,
        },
      ],
    }));
    const context = createProviderContext({
      transport,
      kvStore: {} as never,
      cookieJar: jar,
      logger,
      openWebView,
    });

    expect(context.commonHeaders['User-Agent']).toBe(BROWSER_UA);
    await context.openWebView('https://vixsrc.to/embed/1', {
      waitForCookie: 'cf_clearance',
    });
    await context.axios.get('https://vixsrc.to/page');

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(headers.Cookie).toContain('cf_clearance=abc');
  });

  it('keeps the WAF_REQUIRED fallback when no browser is injected', async () => {
    const context = createProviderContext({
      transport: transportWithCookies([]),
      kvStore: {} as never,
      cookieJar,
      logger,
    });

    await expect(context.openWebView('https://vixsrc.to/embed/1')).rejects.toMatchObject({
      code: 'WAF_REQUIRED',
    });
  });
});
