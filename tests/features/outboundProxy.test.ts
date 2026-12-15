import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkProxyHealth,
  hostMatchesSuffix,
  ProxyAgentCache,
  proxyUrlWithCredentials,
  resolveProxyUrl,
  type ResidentialProxyConfig,
} from '../../src/core/outboundProxy.js';
import { HttpTransport } from '../../src/fleets/vega/providers/sdk/http.js';
import type { CookieJarApi, LoggerLike } from '../../src/fleets/vega/types.js';

const baseConfig: ResidentialProxyConfig = {
  enabled: true,
  url: 'http://proxy.example:3128',
  username: 'user',
  password: 'p@ss word',
  hosts: undefined,
  timeoutMs: 10_000,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

const cookieJar: CookieJarApi = {
  getCookieHeader: async () => undefined,
  getCookieMap: async () => ({}),
  captureFromResponse: () => undefined,
  mergeRequestHeaders: async (_url, headers) => headers,
  flush: async () => undefined,
};

describe('residential proxy host matching', () => {
  it('matches default label patterns against real provider hosts', () => {
    expect(resolveProxyUrl(baseConfig, 'https://hubcloud.cx/drive/abc')).toBe(baseConfig.url);
    expect(resolveProxyUrl(baseConfig, 'https://new.gdflix.cfd/file/abc')).toBe(baseConfig.url);
    expect(resolveProxyUrl(baseConfig, 'https://www.dotflix.example/share/abc')).toBe(baseConfig.url);
    expect(resolveProxyUrl(baseConfig, 'https://driveseed.org/file/abc')).toBe(baseConfig.url);
  });

  it('does not match unrelated or lookalike hosts', () => {
    expect(resolveProxyUrl(baseConfig, 'https://example.com/watch')).toBeUndefined();
    expect(resolveProxyUrl(baseConfig, 'https://evilhubcloud.cx/watch')).toBeUndefined();
    expect(resolveProxyUrl(baseConfig, 'https://hubcloudcx.evil.example/watch')).toBeUndefined();
  });

  it('accepts full-domain and subdomain overrides', () => {
    const config = { ...baseConfig, hosts: '*.example.com, hubcloud.cx' };
    expect(resolveProxyUrl(config, 'https://a.example.com/x')).toBe(baseConfig.url);
    expect(resolveProxyUrl(config, 'https://hubcloud.cx/x')).toBe(baseConfig.url);
    expect(resolveProxyUrl(config, 'https://notexample.com/x')).toBeUndefined();
  });

  it('proxies every host when the wildcard is configured', () => {
    const config = { ...baseConfig, hosts: '*' };
    expect(resolveProxyUrl(config, 'https://example.com/x')).toBe(baseConfig.url);
    expect(resolveProxyUrl(config, 'https://8.8.8.8/x')).toBe(baseConfig.url);
    expect(resolveProxyUrl(config, 'https://new.gdflix.cfd/x')).toBe(baseConfig.url);
    expect(hostMatchesSuffix('anything.example', '*')).toBe(true);
  });

  it('returns no proxy when disabled or when no URL is configured', () => {
    expect(resolveProxyUrl({ ...baseConfig, enabled: false }, 'https://hubcloud.cx/x')).toBeUndefined();
    expect(resolveProxyUrl({ ...baseConfig, url: undefined }, 'https://hubcloud.cx/x')).toBeUndefined();
  });

  it('matches label patterns without suffix collisions', () => {
    expect(hostMatchesSuffix('hubcloud.cx', 'hubcloud.')).toBe(true);
    expect(hostMatchesSuffix('www.hubcloud.cx', 'hubcloud.')).toBe(true);
    expect(hostMatchesSuffix('evilhubcloud.cx', 'hubcloud.')).toBe(false);
    expect(hostMatchesSuffix('hubcloudcx.evil.example', 'hubcloud.')).toBe(false);
    expect(hostMatchesSuffix('hubcloud.cx.', 'hubcloud.')).toBe(true);
    expect(resolveProxyUrl(baseConfig, 'https://hubcloud.cx./file')).toBe(baseConfig.url);
    expect(resolveProxyUrl(baseConfig, 'https://evilhubcloud.cx./file')).toBeUndefined();
  });
});

describe('residential proxy dispatcher cache', () => {
  it('reuses one agent per proxy URL and skips unmatched hosts', () => {
    const cache = new ProxyAgentCache(baseConfig);
    try {
      const first = cache.resolve('https://hubcloud.cx/file');
      const second = cache.resolve('https://new.gdflix.cfd/file');
      expect(first).toBeDefined();
      expect(second).toBe(first);
      expect(cache.resolve('https://example.com/file')).toBeUndefined();
    } finally {
      cache.close();
    }
  });

  it('does not create agents when disabled or missing a URL', () => {
    const disabled = new ProxyAgentCache({ ...baseConfig, enabled: false });
    const missingUrl = new ProxyAgentCache({ ...baseConfig, url: undefined });
    try {
      expect(disabled.resolve('https://hubcloud.cx/file')).toBeUndefined();
      expect(missingUrl.resolve('https://hubcloud.cx/file')).toBeUndefined();
    } finally {
      disabled.close();
      missingUrl.close();
    }
  });
});

describe('residential proxy credentials', () => {
  it('encodes credentials into the proxy URL', () => {
    expect(proxyUrlWithCredentials(baseConfig.url!, baseConfig.username, baseConfig.password)).toBe(
      'http://user:p%40ss%20word@proxy.example:3128',
    );
    expect(proxyUrlWithCredentials(baseConfig.url!, undefined, undefined)).toBe(baseConfig.url);
    expect(
      proxyUrlWithCredentials('http://old:secret@proxy.example:3128', 'user', 'p@ss word'),
    ).toBe('http://user:p%40ss%20word@proxy.example:3128');
    expect(
      proxyUrlWithCredentials('http://proxy.example:3128/path?x=1', 'user', 'p@ss word'),
    ).toBe('http://user:p%40ss%20word@proxy.example:3128/path?x=1');
  });

  it('checks proxy health status and sanitizes the egress IP', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('denied', { status: 407 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ip: ' 203.0.113.7 ' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    expect((await checkProxyHealth(baseConfig)).ok).toBe(false);
    expect(await checkProxyHealth(baseConfig)).toMatchObject({
      ok: true,
      egressIp: '203.0.113.7',
    });
    const missingIp = await checkProxyHealth(baseConfig);
    expect(missingIp.ok).toBe(true);
    expect(missingIp.egressIp).toBeUndefined();
  });

  it('routes matching native fetch requests through a proxy dispatcher', async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      child: vi.fn(),
    } as unknown as LoggerLike;
    const seen: Array<Record<string, unknown> | undefined> = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(init as Record<string, unknown> | undefined);
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    const transport = new HttpTransport({
      cookieJar,
      logger,
      fetchImpl,
      useCurlCffi: false,
      resolveProxy: (url) => {
        const proxyUrl = resolveProxyUrl(baseConfig, url);
        if (!proxyUrl) return undefined;
        return { url: proxyUrl, username: baseConfig.username, password: baseConfig.password };
      },
    });

    await transport.request({ url: 'https://hubcloud.cx/file' });
    await transport.request({ url: 'https://example.com/file' });

    expect(seen[0]?.dispatcher).toBeDefined();
    expect(seen[1]?.dispatcher).toBeUndefined();
  });
});
