import { describe, expect, it, vi } from 'vitest';
import { HttpTransport } from '../../src/fleets/vega/providers/sdk/http.js';
import type { CookieJarApi, LoggerLike } from '../../src/fleets/vega/types.js';

const cookieJar: CookieJarApi = {
  getCookieHeader: async () => undefined,
  getCookieMap: async () => ({}),
  captureFromResponse: () => undefined,
  mergeRequestHeaders: async (_url, headers) => headers,
  flush: async () => undefined,
};

describe('Vega HTTP transport curl-cffi fallback', () => {
  it('falls back to native fetch without a warning when curl-cffi-node is not installed', async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      child: vi.fn(),
    } as unknown as LoggerLike;
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));

    const transport = new HttpTransport({
      cookieJar,
      logger,
      fetchImpl,
      useCurlCffi: true,
    });

    const response = await transport.request({ url: 'https://example.com/data' });

    expect(response.status).toBe(200);
    expect(await response.body.toString()).toBe('ok');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith('http.curl_cffi_unavailable', {
      error: 'Error',
    });
  });
});
