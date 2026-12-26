import { describe, it, expect, vi } from 'vitest';
import { createNetworkTracker } from '../../src/core/networkClassifier.js';
import {
  createProviderFetch,
  guardProviderResponse,
  MAX_PROVIDER_RESPONSE_BYTES,
  scraperNetworkStorage,
} from '../../src/fleets/nuvio/nuvio/loader.js';
import { gramCinemaLazyFetch } from '../../src/fleets/nuvio/nuvio/gramCinemaLazy.js';
import { stripVixsrcH } from '../../src/fleets/nuvio/nuvio/kethraxFetch.js';

function makeResponse(
  url: string,
  headers: Record<string, string>,
  body: BodyInit = '<html>ok</html>',
  status = 200,
): Response {
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, 'url', { value: url, configurable: true });
  return response;
}

describe('Nuvio provider response guard', () => {
  it('blocks oversized responses before a provider can read them', () => {
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    const response = makeResponse(url, {
      'content-type': 'text/html; charset=UTF-8',
      'content-length': '2427569820',
    });

    expect(() => guardProviderResponse(response, url)).toThrow(/blocked oversized response/);
  });

  it('blocks binary content types', () => {
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    const response = makeResponse(url, { 'content-type': 'application/octet-stream' });

    expect(() => guardProviderResponse(response, url)).toThrow(/blocked binary response/);
  });

  it('allows the KissKH Episode JSON-in-PNG endpoint', async () => {
    const url =
      'https://kisskh.ovh/api/DramaList/Episode/49526.png?err=false&ts=&time=&kkey=KEY';
    const payload = JSON.stringify({
      Video: 'https://hls09.cdnvideo11.shop/hls09/ep.1.720.m3u8',
      Type: 1,
    });
    const response = makeResponse(url, { 'content-type': 'image/png' }, payload);

    const guarded = guardProviderResponse(response, url);

    expect(guarded.url).toBe(url);
    expect(await guarded.json()).toEqual({
      Video: 'https://hls09.cdnvideo11.shop/hls09/ep.1.720.m3u8',
      Type: 1,
    });
  });

  it('keeps image and media responses blocked outside the KissKH Episode PNG endpoint', () => {
    const pngUrl = 'https://kisskh.ovh/api/DramaList/Episode/49526.jpg';
    expect(() =>
      guardProviderResponse(
        makeResponse(pngUrl, { 'content-type': 'image/png' }, '{"Video":"https://x"}'),
        pngUrl,
      ),
    ).toThrow(/blocked binary response/);

    const episodeUrl =
      'https://kisskh.ovh/api/DramaList/Episode/49526.png?err=false&ts=&time=&kkey=KEY';
    for (const contentType of ['video/mp4', 'application/octet-stream']) {
      expect(() =>
        guardProviderResponse(
          makeResponse(episodeUrl, { 'content-type': contentType }, new Uint8Array(8)),
          episodeUrl,
        ),
      ).toThrow(/blocked binary response/);
    }

    const redirectedUrl = 'https://cdn.example/real.png';
    expect(() =>
      guardProviderResponse(
        makeResponse(redirectedUrl, { 'content-type': 'image/png' }, '{"Video":"https://x"}'),
        episodeUrl,
      ),
    ).toThrow(/blocked binary response/);
  });

  it('keeps the body cap on the KissKH Episode JSON-in-PNG endpoint', async () => {
    const url = 'https://kisskh.ovh/api/DramaList/Episode/49526.png?err=false&ts=&time=&kkey=KEY';
    const oversized = makeResponse(
      url,
      { 'content-type': 'image/png', 'content-length': '20000000' },
      '{"Video":"https://x"}',
    );
    expect(() => guardProviderResponse(oversized, url)).toThrow(/blocked oversized response/);

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    const guarded = guardProviderResponse(
      makeResponse(url, { 'content-type': 'image/png' }, body),
      url,
      { maxBytes: 8 },
    );
    await expect(guarded.text()).rejects.toThrow(/blocked oversized response/);
  });

  it('allows a small bounded 206 range probe for binary media', () => {
    const url = 'https://cdn.example/Steps.2026.1080p.WEB-DL.mkv?sig=1';
    const response = makeResponse(
      url,
      { 'content-type': 'application/octet-stream', 'content-length': '100' },
      new Uint8Array(100),
      206,
    );

    expect(() =>
      guardProviderResponse(response, url, { rangeHeader: 'bytes=0-99' }),
    ).not.toThrow();
  });

  it('blocks range probes that are open-ended, oversized, or not a 206', () => {
    const url = 'https://cdn.example/Steps.2026.1080p.WEB-DL.mkv?sig=1';
    const headers = { 'content-type': 'application/octet-stream', 'content-length': '100' };

    expect(() =>
      guardProviderResponse(makeResponse(url, headers, new Uint8Array(100), 206), url, {
        rangeHeader: 'bytes=0-',
      }),
    ).toThrow(/blocked binary response/);
    expect(() =>
      guardProviderResponse(makeResponse(url, headers, new Uint8Array(100), 206), url, {
        rangeHeader: 'bytes=0-1048577',
      }),
    ).toThrow(/blocked binary response/);
    expect(() =>
      guardProviderResponse(makeResponse(url, headers, new Uint8Array(100)), url, {
        rangeHeader: 'bytes=0-99',
      }),
    ).toThrow(/blocked binary response/);
  });

  it('blocks media files by final redirect path', () => {
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    const finalUrl =
      'https://t3oc.example.r2.cloudflarestorage.com/Steps.2026.1080p.WEB-DL.mkv?sig=1';
    const response = makeResponse(finalUrl, { 'content-type': 'text/plain; charset=UTF-8' });

    expect(() => guardProviderResponse(response, url)).toThrow(/blocked media\/archive response/);
  });

  it('allows normal HTML pages and preserves the response URL', async () => {
    const url = 'https://new15.hdhub4u.cl/steps-2026-webrip-hindi-full-movie/';
    const response = makeResponse(url, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': '2400',
    });
    const guarded = guardProviderResponse(response, url);

    expect(guarded.url).toBe(url);
    expect(await guarded.text()).toBe('<html>ok</html>');
  });

  it('enforces the cap on chunked bodies with no declared length', async () => {
    const url = 'https://example.com/page';
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    const response = makeResponse(url, { 'content-type': 'text/plain' }, body);
    const onOverflow = vi.fn();

    const guarded = guardProviderResponse(response, url, { maxBytes: 8, onOverflow });

    await expect(guarded.text()).rejects.toThrow(/blocked oversized response/);
    expect(onOverflow).toHaveBeenCalledTimes(1);
  });

  it('enforces the cap when a declared length under-reports the body', async () => {
    const url = 'https://example.com/page';
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    const response = makeResponse(
      url,
      { 'content-type': 'text/plain', 'content-length': '1' },
      body,
    );

    const guarded = guardProviderResponse(response, url, { maxBytes: 8 });
    await expect(guarded.text()).rejects.toThrow(/blocked oversized response/);
  });

  it('passes normal HTML through and records a successful network attempt', async () => {
    const tracker = createNetworkTracker();
    const url = 'https://new15.hdhub4u.cl/steps-2026-webrip-hindi-full-movie/';
    const fakeFetch = (async () =>
      makeResponse(url, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': '18',
      })) as unknown as typeof fetch;

    await scraperNetworkStorage.run({ tracker }, async () => {
      const providerFetch = createProviderFetch(5000, fakeFetch);
      const response = await providerFetch(url);
      expect(await response.text()).toBe('<html>ok</html>');
    });

    expect(tracker.attempts).toHaveLength(1);
    expect(tracker.attempts[0]).toMatchObject({ url, ok: true, status: 200 });
  });

  it('records a blocked provider fetch as a failed network attempt', async () => {
    const tracker = createNetworkTracker();
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    const fakeFetch = (async () =>
      makeResponse(url, {
        'content-type': 'text/html',
        'content-length': '2427569820',
      })) as unknown as typeof fetch;

    await scraperNetworkStorage.run({ tracker }, async () => {
      const providerFetch = createProviderFetch(5000, fakeFetch);
      await expect(providerFetch(url)).rejects.toThrow(/blocked oversized response/);
    });

    expect(tracker.attempts).toHaveLength(1);
    expect(tracker.attempts[0]).toMatchObject({
      url,
      ok: false,
      error: expect.stringMatching(/blocked oversized response/),
    });
  });

  it('uses a 16 MiB safety ceiling', () => {
    expect(MAX_PROVIDER_RESPONSE_BYTES).toBe(16 * 1024 * 1024);
  });

  it('intercepts GramCinema genLink calls with a synthetic URL', async () => {
    const fileId = 'AgADrwsAAsZloEc';
    const fakeFetch = vi.fn();
    const providerFetch = createProviderFetch(
      5000,
      fakeFetch as unknown as typeof fetch,
      gramCinemaLazyFetch,
    );

    const response = await providerFetch(
      `https://tga-hd.api.hashhackers.com/genLink?type=mix_media&id=${fileId}`,
    );

    expect(await response.json()).toEqual({
      success: true,
      url: `https://cdn1.apranet.eu.org/dl/${fileId}/lazy.mkv`,
    });
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it('leaves non-GramCinema requests to the network', async () => {
    const fakeFetch = vi.fn(async () => new Response('ok'));
    const providerFetch = createProviderFetch(
      5000,
      fakeFetch as unknown as typeof fetch,
      gramCinemaLazyFetch,
    );

    const response = await providerFetch('https://example.test/genLink?type=mix_media&id=abc');

    expect(await response.text()).toBe('ok');
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('strips h from VixSrc playlist requests while keeping guards and telemetry', async () => {
    const tracker = createNetworkTracker();
    const original = 'https://vixsrc.to/playlist/240126?token=abc&expires=123&h=1&lang=en';
    const expected = 'https://vixsrc.to/playlist/240126?token=abc&expires=123&lang=en';
    const fakeFetch = vi.fn(async () =>
      makeResponse(expected, { 'content-type': 'application/vnd.apple.mpegurl' }),
    );

    await scraperNetworkStorage.run({ tracker }, async () => {
      const providerFetch = createProviderFetch(
        5000,
        fakeFetch as unknown as typeof fetch,
        undefined,
        stripVixsrcH,
      );
      const response = await providerFetch(original);
      expect(await response.text()).toBe('<html>ok</html>');
    });

    expect(fakeFetch).toHaveBeenCalledWith(expected, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(tracker.attempts).toHaveLength(1);
    expect(tracker.attempts[0]).toMatchObject({ url: expected, ok: true, status: 200 });
  });

  it('leaves unrelated URLs unchanged with the VixSrc rewrite active', async () => {
    const original = 'https://example.test/playlist/1?h=1';
    const fakeFetch = vi.fn(async () => new Response('ok'));
    const providerFetch = createProviderFetch(
      5000,
      fakeFetch as unknown as typeof fetch,
      undefined,
      stripVixsrcH,
    );

    const response = await providerFetch(original);

    expect(await response.text()).toBe('ok');
    expect(fakeFetch).toHaveBeenCalledWith(original, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
});
