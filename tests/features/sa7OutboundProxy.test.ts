import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  axiosProxyConfig,
  createDispatcherResolver,
  hostMatchesSuffix,
  proxyUrlWithCredentials,
  resolveProxyUrl,
} = require('../../src/fleets/sa7/lib/outbound-proxy.js');
const { createConfig } = require('../../src/fleets/sa7/config.js');

const baseConfig = {
  residentialProxyEnabled: true,
  residentialProxyUrl: 'http://proxy.example:3128',
  residentialProxyUsername: 'user',
  residentialProxyPassword: 'p@ss word',
  residentialProxyHosts: 'hubcloud.,gdflix.',
  residentialProxyTimeoutMs: 10_000,
};

describe('SA7 residential proxy config', () => {
  it('reads proxy settings from the fleet environment', () => {
    const config = createConfig({
      RESIDENTIAL_PROXY_ENABLED: 'true',
      RESIDENTIAL_PROXY_URL: 'http://proxy.example:3128',
      RESIDENTIAL_PROXY_USERNAME: 'proxy-user',
      RESIDENTIAL_PROXY_PASSWORD: 'proxy-pass',
      RESIDENTIAL_PROXY_HOSTS: '*',
      RESIDENTIAL_PROXY_TIMEOUT_MS: '5000',
    });

    expect(config.residentialProxyEnabled).toBe(true);
    expect(config.residentialProxyUrl).toBe('http://proxy.example:3128');
    expect(config.residentialProxyUsername).toBe('proxy-user');
    expect(config.residentialProxyPassword).toBe('proxy-pass');
    expect(config.residentialProxyHosts).toBe('*');
    expect(config.residentialProxyTimeoutMs).toBe(5000);
  });

  it('defaults to disabled when the environment has no proxy', () => {
    const config = createConfig({});
    expect(config.residentialProxyEnabled).toBe(false);
    expect(config.residentialProxyUrl).toBe('');
  });
});

describe('SA7 residential proxy matching', () => {
  it('matches WAF label patterns and wildcards', () => {
    expect(hostMatchesSuffix('hubcloud.cx', 'hubcloud.')).toBe(true);
    expect(hostMatchesSuffix('www.hubcloud.cx', 'hubcloud.')).toBe(true);
    expect(hostMatchesSuffix('evilhubcloud.cx', 'hubcloud.')).toBe(false);
    expect(hostMatchesSuffix('anything.example', '*')).toBe(true);
    expect(hostMatchesSuffix('hubcloud.cx.', 'hubcloud.')).toBe(true);
    expect(hostMatchesSuffix('evilhubcloud.cx.', 'hubcloud.')).toBe(false);
    expect(resolveProxyUrl(baseConfig, 'https://hubcloud.cx./file')).toBe(baseConfig.residentialProxyUrl);
  });

  it('resolves matching URLs and leaves unrelated hosts alone', () => {
    expect(resolveProxyUrl(baseConfig, 'https://hubcloud.cx/file')).toBe(baseConfig.residentialProxyUrl);
    expect(resolveProxyUrl(baseConfig, 'https://new.gdflix.cfd/file')).toBe(baseConfig.residentialProxyUrl);
    expect(resolveProxyUrl(baseConfig, 'https://example.com/file')).toBeUndefined();
    expect(
      resolveProxyUrl({ ...baseConfig, residentialProxyHosts: '*' }, 'https://example.com/file'),
    ).toBe(baseConfig.residentialProxyUrl);
  });

  it('ignores disabled config and empty host lists', () => {
    expect(
      resolveProxyUrl({ ...baseConfig, residentialProxyEnabled: false }, 'https://hubcloud.cx/file'),
    ).toBeUndefined();
    expect(
      resolveProxyUrl({ ...baseConfig, residentialProxyHosts: '' }, 'https://hubcloud.cx/file'),
    ).toBeUndefined();
  });
});

describe('SA7 residential proxy transports', () => {
  it('builds an axios proxy config with credentials', () => {
    expect(axiosProxyConfig(baseConfig, 'https://hubcloud.cx/file')).toEqual({
      protocol: 'http',
      host: 'proxy.example',
      port: 3128,
      auth: { username: 'user', password: 'p@ss word' },
    });
  });

  it('skips axios proxying for socks URLs', () => {
    expect(
      axiosProxyConfig(
        { ...baseConfig, residentialProxyUrl: 'socks5://proxy.example:1080' },
        'https://hubcloud.cx/file',
      ),
    ).toBeUndefined();
  });

  it('encodes credentials into the proxy URL', () => {
    expect(
      proxyUrlWithCredentials(
        baseConfig.residentialProxyUrl,
        baseConfig.residentialProxyUsername,
        baseConfig.residentialProxyPassword,
      ),
    ).toBe('http://user:p%40ss%20word@proxy.example:3128');
    expect(
      proxyUrlWithCredentials(
        'http://old:secret@proxy.example:3128',
        baseConfig.residentialProxyUsername,
        baseConfig.residentialProxyPassword,
      ),
    ).toBe('http://user:p%40ss%20word@proxy.example:3128');
  });

  it('caches one dispatcher per proxy URL', () => {
    const resolve = createDispatcherResolver(baseConfig);
    const first = resolve('https://hubcloud.cx/file');
    const second = resolve('https://new.gdflix.cfd/file');
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(resolve('https://example.com/file')).toBeUndefined();
  });
});
