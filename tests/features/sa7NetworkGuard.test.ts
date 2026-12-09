import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const require = createRequire(import.meta.url);
const {
  assertSafeSa7Response,
  createTracker,
  sa7NetworkStorage,
  MAX_SAFE_RANGE_PROBE_BYTES,
  MAX_SAFE_RESPONSE_BYTES,
} = require('../../src/fleets/sa7/lib/tracker.js');

function response(
  url: string,
  headers: Record<string, string>,
  status = 200,
) {
  return { headers: new Headers(headers), url, status };
}

describe('SA7 response guard', () => {
  it('blocks media downloads advertised with a huge content-length', () => {
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(url, {
          'content-type': 'text/html; charset=UTF-8',
          'content-length': '2427569820',
        }),
      ),
    ).toThrow(/blocked oversized response/);
  });

  it('blocks binary content types even without a content-length', () => {
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(url, { 'content-type': 'application/octet-stream' }),
      ),
    ).toThrow(/blocked binary response/);
  });

  it('blocks media files by final redirect URL', () => {
    const url = 'https://hubcloud.mov/drive/t3dl.php?id=h1atrhmmprbntnt';
    const finalUrl =
      'https://t3oc.example.r2.cloudflarestorage.com/Steps.2026.1080p.WEB-DL.mkv?sig=1';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(finalUrl, { 'content-type': 'text/plain; charset=UTF-8' }),
      ),
    ).toThrow(/blocked media\/archive response/);
  });

  it('allows ordinary HTML and JSON pages', () => {
    const html = 'https://new15.hdhub4u.cl/steps-2026-webrip-hindi-full-movie/';
    expect(() =>
      assertSafeSa7Response(
        html,
        response(html, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': '240000',
        }),
      ),
    ).not.toThrow();

    const json = 'https://api.example.com/search?q=steps';
    expect(() =>
      assertSafeSa7Response(
        json,
        response(json, {
          'content-type': 'application/json',
          'content-length': '1200',
        }),
      ),
    ).not.toThrow();
  });

  it('allows HLS playlist text responses', () => {
    const url = 'https://cdn.example.com/master.m3u8';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(url, {
          'content-type': 'application/vnd.apple.mpegurl',
          'content-length': '800',
        }),
      ),
    ).not.toThrow();
  });

  it('uses a 16 MiB safety ceiling', () => {
    expect(MAX_SAFE_RESPONSE_BYTES).toBe(16 * 1024 * 1024);
  });

  it('allows bounded Range probes for binary media', () => {
    const url =
      'https://round-bread-fe41.cfjn.workers.dev/Show.S01E01.1080p.mkv';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(
          url,
          {
            'content-type': 'application/octet-stream',
            'content-length': '101',
            'content-range': 'bytes 0-100/5000000000',
          },
          206,
        ),
        { rangeHeader: 'bytes=0-100' },
      ),
    ).not.toThrow();
  });

  it('still blocks binary responses without a bounded Range request', () => {
    const url = 'https://round-bread-fe41.cfjn.workers.dev/video.mkv';
    const headers = {
      'content-type': 'application/octet-stream',
      'content-length': '101',
    };

    expect(() =>
      assertSafeSa7Response(url, response(url, headers, 206)),
    ).toThrow(/blocked binary response/);
    expect(() =>
      assertSafeSa7Response(url, response(url, headers, 206), {
        rangeHeader: 'bytes=0-',
      }),
    ).toThrow(/blocked binary response/);
  });

  it('does not treat a full 200 binary response as a range probe', () => {
    const url = 'https://round-bread-fe41.cfjn.workers.dev/video.mkv';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(
          url,
          {
            'content-type': 'application/octet-stream',
            'content-length': '101',
          },
          200,
        ),
        { rangeHeader: 'bytes=0-100' },
      ),
    ).toThrow(/blocked binary response/);
  });

  it('blocks range probes with missing or oversized bodies', () => {
    const url = 'https://round-bread-fe41.cfjn.workers.dev/video.mkv';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(
          url,
          {
            'content-type': 'application/octet-stream',
            'content-range': 'bytes 0-100/5000000000',
          },
          206,
        ),
        { rangeHeader: 'bytes=0-100' },
      ),
    ).toThrow(/blocked binary response/);

    const oversized = MAX_SAFE_RANGE_PROBE_BYTES + 1;
    expect(() =>
      assertSafeSa7Response(
        url,
        response(
          url,
          {
            'content-type': 'application/octet-stream',
            'content-length': String(oversized),
          },
          206,
        ),
        { rangeHeader: 'bytes=0-100' },
      ),
    ).toThrow(/blocked binary response/);
  });

  it('lets bounded Range media probes through the fetch hook', async () => {
    const server = createServer((request, res) => {
      expect(request.headers.range).toBe('bytes=0-100');
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': '10',
        'content-range': 'bytes 0-9/100',
      });
      res.end('0123456789');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const tracker = createTracker();

    try {
      await sa7NetworkStorage.run(tracker, async () => {
        const res = await fetch(`http://127.0.0.1:${port}/Show.S01E01.mkv`, {
          headers: { Range: 'bytes=0-100' },
        });
        expect(res.status).toBe(206);
        await res.arrayBuffer();
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    expect(tracker.attempts).toHaveLength(1);
    expect(tracker.attempts[0]).toMatchObject({ status: 206, ok: true });
  });
});

describe('SA7 response guard media-path rule', () => {
  it('allows textual interstitials served at media-looking download urls', () => {
    const url = 'https://floral-dawn.example.workers.dev/download/Movie.2024.1080p.mkv';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(url, { 'content-type': 'text/html; charset=utf-8', 'content-length': '12000' }),
      ),
    ).not.toThrow();
  });

  it('still blocks media paths with no textual content-type', () => {
    const url = 'https://floral-dawn.example.workers.dev/file.zip';
    expect(() =>
      assertSafeSa7Response(url, response(url, { 'content-length': '12000' })),
    ).toThrow(/blocked media\/archive response/);
  });

  it('still blocks binary bodies at media paths', () => {
    const url = 'https://floral-dawn.example.workers.dev/Movie.2024.mkv';
    expect(() =>
      assertSafeSa7Response(
        url,
        response(url, { 'content-type': 'video/x-matroska', 'content-length': '12000' }),
      ),
    ).toThrow(/blocked binary response/);
  });
});
