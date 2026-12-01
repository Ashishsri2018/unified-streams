import { describe, expect, it, vi } from 'vitest';
import { createProviderContext } from '../../src/fleets/vega/providers/sdk/context.js';
import type {
  CookieJarApi,
  HttpTransportApi,
  LoggerLike,
} from '../../src/fleets/vega/types.js';

const cookieJar = {} as CookieJarApi;
const logger = {} as LoggerLike;

function transportSpy(): {
  request: ReturnType<typeof vi.fn>;
  transport: HttpTransportApi;
} {
  const request = vi.fn().mockImplementation(async (options: { redirect?: string }) =>
    options.redirect === 'manual'
      ? {
          status: 302,
          statusText: 'Found',
          url: 'https://example.com/download',
          headers: {
            location:
              'https://redirect.example/?url=https%3A%2F%2Fcdn.example.com%2Ffile.mkv&via=abc&cached=1',
          },
          setCookies: [],
          body: Buffer.alloc(0),
        }
      : {
          status: 200,
          statusText: 'OK',
          url: 'https://cdn.example.com/file.mkv',
          headers: { 'content-type': 'video/x-matroska' },
          setCookies: [],
          body: Buffer.alloc(0),
        },
  );
  return { request, transport: { request } as unknown as HttpTransportApi };
}

describe('Vega axios adapter redirect handling', () => {
  it('honors maxRedirects: 0 so providers can inspect the Location header', async () => {
    const { request, transport } = transportSpy();
    const context = createProviderContext({
      transport,
      kvStore: {} as never,
      cookieJar,
      logger,
    });

    const response = await context.axios.get('https://example.com/download', {
      maxRedirects: 0,
      validateStatus: () => true,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toMatchObject({ redirect: 'manual' });
    expect(response.headers['location']).toBe('https://cdn.example.com/file.mkv');
  });

  it('leaves non-redirector Location headers unchanged', async () => {
    const request = vi.fn().mockResolvedValue({
      status: 302,
      statusText: 'Found',
      url: 'https://example.com/download',
      headers: { location: 'https://cdn.example.com/file.mkv' },
      setCookies: [],
      body: Buffer.alloc(0),
    });
    const context = createProviderContext({
      transport: { request } as unknown as HttpTransportApi,
      kvStore: {} as never,
      cookieJar,
      logger,
    });

    const response = await context.axios.get('https://example.com/download', {
      maxRedirects: 0,
      validateStatus: () => true,
    });

    expect(response.headers['location']).toBe('https://cdn.example.com/file.mkv');
  });

  it('keeps following redirects when maxRedirects is not zero', async () => {
    const { request, transport } = transportSpy();
    const context = createProviderContext({
      transport,
      kvStore: {} as never,
      cookieJar,
      logger,
    });

    await context.axios.get('https://example.com/download');

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toMatchObject({ redirect: 'follow' });
  });
});
