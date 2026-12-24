import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import segmentProxyWorker from '../../cloudflare/segment-proxy/src/index.js';
import { signManifestProxyToken, signSegmentProxyToken } from '../../src/addon/manifestProxy.js';
import type { ManifestProxyEntry } from '../../src/core/manifestProxyConfig.js';

interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface WorkerLike {
  fetch(req: Request, env: Record<string, string>, ctx?: WorkerContext): Promise<Response>;
}

const worker = segmentProxyWorker as WorkerLike;
const SECRET = 'worker-test-secret';
const MATCH = 'https://sun2.warmsquare.top/';
const ORIGIN = 'https://segments.example';
const TTL = 3_600_000;

const ENTRY: ManifestProxyEntry = {
  id: 'sun2',
  match: MATCH,
  mode: 'full',
  enabled: true,
  headers: {
    Referer: 'https://www.vidy.st/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  },
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-11-30T00:00:00.000Z',
};

const ENV = { MANIFEST_PROXY_SECRET: SECRET };

function tokenUrl(token: string): string {
  return `${ORIGIN}/proxy/segment?t=${encodeURIComponent(token)}`;
}

function signedToken(u = `${MATCH}seg/1.ts`, headers = ENTRY.headers): string {
  const url = signSegmentProxyToken(u, { ...ENTRY, headers }, ORIGIN, SECRET, TTL);
  return new URL(url).searchParams.get('t') ?? '';
}

function hintedToken(
  u: string,
  nextUrls: string[],
  headers = ENTRY.headers,
): string {
  const url = signSegmentProxyToken(
    u,
    { ...ENTRY, headers },
    ORIGIN,
    SECRET,
    TTL,
    Date.now(),
    headers,
    nextUrls,
  );
  return new URL(url).searchParams.get('t') ?? '';
}

function hintFor(current: string, next: string): { o: number; s: string } {
  let o = 0;
  while (o < current.length && o < next.length && current[o] === next[o]) o += 1;
  return { o, s: next.slice(o) };
}

function rawToken(payload: Record<string, unknown>, secret = SECRET): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    u: `${MATCH}seg/1.ts`,
    e: Date.now() + TTL,
    m: MATCH,
    h: { Referer: 'https://www.vidy.st/' },
    k: 's',
    ...overrides,
  };
}

function invoke(
  token: string | null,
  init?: RequestInit,
  env: Record<string, string> = ENV,
  ctx?: WorkerContext,
): Promise<Response> {
  const url = token === null ? `${ORIGIN}/proxy/segment` : tokenUrl(token);
  return worker.fetch(new Request(url, init), env, ctx);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('segment proxy Worker', () => {
  it('forwards signed headers and a valid Range, then streams 206 with CORS', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('0123456789', {
        status: 206,
        headers: {
          'content-type': 'video/mp2t',
          'content-range': 'bytes 0-9/100',
          'accept-ranges': 'bytes',
          'set-cookie': 'secret=1',
          'content-encoding': 'gzip',
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await invoke(signedToken(), {
      headers: {
        Range: 'bytes=0-9',
        Cookie: 'client=secret',
        Authorization: 'Bearer client',
        'User-Agent': 'client-agent',
      },
    });

    expect(response.status).toBe(206);
    expect(await response.text()).toBe('0123456789');
    expect(response.headers.get('content-type')).toBe('video/mp2t');
    expect(response.headers.get('content-range')).toBe('bytes 0-9/100');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(response.headers.has('content-encoding')).toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${MATCH}seg/1.ts`);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      headers: {
        Referer: 'https://www.vidy.st/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        Range: 'bytes=0-9',
      },
    });
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('cookie');
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('authorization');
    expect(fetchMock.mock.calls[0][1].signal).toBeDefined();
  });

  it('rejects tampered, expired, wrong-kind, and off-prefix tokens', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const token = signedToken();
    const tampered = `${token.slice(0, -2)}aa`;

    expect((await invoke(tampered)).status).toBe(403);
    expect((await invoke(rawToken(validPayload({ e: Date.now() - 1 })))).status).toBe(403);
    expect((await invoke(signManifestProxyToken(`${MATCH}seg/1.ts`, SECRET, TTL))).status).toBe(403);
    expect((await invoke(rawToken(validPayload({ u: 'https://evil.example/seg.ts' })))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects unsafe signed headers and oversized tokens', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect((await invoke(rawToken(validPayload({ h: { Authorization: 'Bearer x' } })))).status).toBe(403);
    expect((await invoke(rawToken(validPayload({ h: { Referer: 'x\r\nHost: evil' } })))).status).toBe(403);
    const many: Record<string, string> = {};
    for (let i = 0; i < 21; i += 1) many[`X-Test-${i}`] = 'v';
    expect((await invoke(rawToken(validPayload({ h: many })))).status).toBe(403);
    const huge: Record<string, string> = {};
    for (let i = 0; i < 5; i += 1) huge[`X-Big-${i}`] = 'x'.repeat(1000);
    expect((await invoke(rawToken(validPayload({ h: huge })))).status).toBe(403);
    expect((await invoke(rawToken(validPayload({ u: `${MATCH}${'a'.repeat(5000)}` })))).status).toBe(403);
    expect((await invoke('a'.repeat(9000))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prefetches hinted upcoming segments on GET with the same signed headers', async () => {
    const tasks: Promise<unknown>[] = [];
    const ctx: WorkerContext = {
      waitUntil(promise) {
        tasks.push(promise);
      },
    };
    let pulled = 0;
    const current = `${MATCH}seg/1.ts`;
    const nextA = `${MATCH}seg/2.ts`;
    const nextB = `${MATCH}seg/3.ts`;
    const fetchMock = vi.fn(async (input: string) => {
      if (input === nextA) {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            if (pulled === 1) controller.enqueue(new TextEncoder().encode('prefetched'));
            else controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      return new Response('current', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await invoke(hintedToken(current, [nextA, nextB]), undefined, ENV, ctx);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('current');
    expect(tasks.length).toBeGreaterThanOrEqual(1);
    await Promise.all(tasks);

    const byUrl = new Map(fetchMock.mock.calls.map((call) => [call[0] as string, call[1] as RequestInit]));
    expect([...byUrl.keys()].sort()).toEqual([current, nextA, nextB].sort());
    for (const call of fetchMock.mock.calls) {
      expect(call[1]).toMatchObject({
        method: 'GET',
        redirect: 'manual',
        headers: {
          Referer: 'https://www.vidy.st/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        },
      });
    }
    expect(pulled).toBeGreaterThanOrEqual(2);
  });

  it('ignores off-prefix prefetch hints even when the token is signed', async () => {
    const tasks: Promise<unknown>[] = [];
    const current = 'https://pinned.example/res/one.ts';
    const inside = 'https://pinned.example/res/two.ts';
    const outsidePath = 'https://pinned.example/direct/two.ts';
    const outsideHost = 'https://outside.example/two.ts';
    const fetchMock = vi.fn(async () => new Response('current', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const token = rawToken(
      validPayload({
        u: current,
        m: 'https://pinned.example/res/',
        n: [outsidePath, outsideHost, inside].map((url) => hintFor(current, url)),
      }),
    );

    const response = await invoke(token, undefined, ENV, {
      waitUntil(promise) {
        tasks.push(promise);
      },
    });
    expect(response.status).toBe(200);
    await Promise.all(tasks);
    expect(fetchMock.mock.calls.map((call) => call[0]).sort()).toEqual([current, inside].sort());
    const hintCall = fetchMock.mock.calls.find((call) => call[0] === inside);
    expect(hintCall?.[1]).toMatchObject({
      headers: { Referer: 'https://www.vidy.st/' },
    });
  });

  it('does not prefetch for HEAD requests or when no waitUntil context is provided', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const token = hintedToken(`${MATCH}seg/1.ts`, [`${MATCH}seg/2.ts`]);
    const tasks: Promise<unknown>[] = [];
    const response = await invoke(token, { method: 'HEAD' }, ENV, {
      waitUntil(promise) {
        tasks.push(promise);
      },
    });
    expect(response.status).toBe(200);
    expect(tasks).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const noContext = await invoke(token);
    expect(noContext.status).toBe(200);
    expect(await noContext.text()).toBe('');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ignores malformed hints and prefetches at most two upcoming segments', async () => {
    const tasks: Promise<unknown>[] = [];
    const current = `${MATCH}seg/1.ts`;
    const nextA = `${MATCH}seg/2.ts`;
    const nextB = `${MATCH}seg/3.ts`;
    const nextC = `${MATCH}seg/4.ts`;
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const token = rawToken(
      validPayload({
        u: current,
        n: [
          null,
          'bad',
          { o: -1, s: 'x' },
          { o: 1.5, s: 'x' },
          { o: 9999, s: 'x' },
          { o: 0, s: '' },
          { o: 0, s: 'http://sun2.warmsquare.top/seg.ts' },
          hintFor(current, current),
          { o: 0, s: 'https://user:pass@sun2.warmsquare.top/seg.ts' },
          { o: 0, s: `https://sun2.warmsquare.top/${'x'.repeat(4100)}` },
          hintFor(current, nextA),
          hintFor(current, nextB),
          hintFor(current, nextC),
        ],
      }),
    );
    const response = await invoke(token, undefined, ENV, {
      waitUntil(promise) {
        tasks.push(promise);
      },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    await Promise.all(tasks);
    const urls = fetchMock.mock.calls.map((call) => call[0] as string).sort();
    expect(urls).toEqual([current, nextA, nextB].sort());
  });

  it('ignores non-200 prefetches and confines redirects to the signed prefix', async () => {
    const tasks: Promise<unknown>[] = [];
    const current = `${MATCH}seg/1.ts`;
    const nextA = `${MATCH}seg/2.ts`;
    const nextB = `${MATCH}seg/3.ts`;
    const warm = `${MATCH}warm.ts`;
    const fetchMock = vi.fn(async (input: string) => {
      if (input === nextA) return new Response('missing', { status: 404 });
      if (input === nextB) {
        return new Response(null, { status: 302, headers: { location: '/warm.ts' } });
      }
      if (input === warm) return new Response('warm', { status: 200 });
      return new Response('current', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await invoke(hintedToken(current, [nextA, nextB]), undefined, ENV, {
      waitUntil(promise) {
        tasks.push(promise);
      },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('current');
    await Promise.all(tasks);
    const urls = fetchMock.mock.calls.map((call) => call[0] as string).sort();
    expect(urls).toEqual([current, nextA, nextB, warm].sort());

    const offOriginTasks: Promise<unknown>[] = [];
    const offOriginFetch = vi.fn(async (input: string) => {
      if (input === nextA) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/seg.ts' },
        });
      }
      return new Response('ok', { status: 200 });
    });
    vi.stubGlobal('fetch', offOriginFetch);
    const offOrigin = await invoke(hintedToken(current, [nextA]), undefined, ENV, {
      waitUntil(promise) {
        offOriginTasks.push(promise);
      },
    });
    expect(offOrigin.status).toBe(200);
    expect(await offOrigin.text()).toBe('ok');
    await Promise.all(offOriginTasks);
    expect(offOriginFetch.mock.calls.map((call) => call[0] as string).sort()).toEqual(
      [current, nextA].sort(),
    );
  });

  it('ignores invalid and multi-range client headers', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const token = signedToken();

    expect((await invoke(token, { headers: { Range: 'bytes=0-1,2-3' } })).status).toBe(200);
    expect((await invoke(token, { headers: { Range: 'nonsense' } })).status).toBe(200);
    for (const call of fetchMock.mock.calls) {
      expect(call[1].headers).not.toHaveProperty('Range');
    }
  });

  it('follows in-prefix redirects and rejects off-prefix or excessive ones', async () => {
    const token = signedToken();
    const redirect = () =>
      new Response(null, { status: 302, headers: { location: '/next.ts' } });

    const allowedFetch = vi
      .fn()
      .mockResolvedValueOnce(redirect())
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', allowedFetch);
    const ok = await invoke(token);
    expect(ok.status).toBe(200);
    expect(allowedFetch).toHaveBeenCalledTimes(2);
    expect(allowedFetch.mock.calls[1][0]).toBe(`${MATCH}next.ts`);

    const offPrefixFetch = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'https://evil.example/seg.ts' } }),
    );
    vi.stubGlobal('fetch', offPrefixFetch);
    expect((await invoke(token)).status).toBe(502);

    const loopFetch = vi.fn(async () => redirect());
    vi.stubGlobal('fetch', loopFetch);
    expect((await invoke(token)).status).toBe(502);
    expect(loopFetch).toHaveBeenCalledTimes(3);
  });

  it('maps upstream errors to 502 and timeouts to 504 with CORS', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    const upstream = await invoke(signedToken());
    expect(upstream.status).toBe(502);
    expect(upstream.headers.get('access-control-allow-origin')).toBe('*');

    vi.useFakeTimers();
    let signalCalled: () => void = () => {};
    const fetchCalled = new Promise<void>((resolve) => {
      signalCalled = resolve;
    });
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          signalCalled();
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    vi.stubGlobal('fetch', hangingFetch);
    const pending = invoke(signedToken());
    await fetchCalled;
    expect(hangingFetch).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await pending).status).toBe(504);
  }, 20_000);

  it('does not send a body for HEAD requests and cancels the upstream body', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })));
    const response = await invoke(signedToken(), { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(await response.text()).toBe('');
    await Promise.resolve();
    expect(cancel).toHaveBeenCalled();
  });

  it('cancels discarded upstream bodies on redirects and error statuses', async () => {
    const redirectCancel = vi.fn();
    const redirectBody = new ReadableStream<Uint8Array>({ cancel: redirectCancel });
    const redirectFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(redirectBody, { status: 302, headers: { location: '/next.ts' } }),
      )
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', redirectFetch);
    expect((await invoke(signedToken())).status).toBe(200);
    await Promise.resolve();
    expect(redirectCancel).toHaveBeenCalled();

    const errorCancel = vi.fn();
    const errorBody = new ReadableStream<Uint8Array>({ cancel: errorCancel });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(errorBody, { status: 404 })));
    expect((await invoke(signedToken())).status).toBe(502);
    await Promise.resolve();
    expect(errorCancel).toHaveBeenCalled();
  });

  it('aborts a stalled streaming body when the upstream timeout expires', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a'));
      },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })));

    const response = await invoke(signedToken());
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('expected a response body');
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('a');

    const stalled = expect(reader.read()).rejects.toThrow(/deadline|timeout|abort/i);
    await vi.advanceTimersByTimeAsync(20_000);
    await stalled;
    expect(cancel).toHaveBeenCalled();
  }, 20_000);

  it('streams the upstream body without buffering it', async () => {
    const chunks = [new TextEncoder().encode('a'), new TextEncoder().encode('b')];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));

    const response = await invoke(signedToken());
    expect(response.body).toBeInstanceOf(ReadableStream);
    expect(await response.text()).toBe('ab');
  });

  it('handles OPTIONS, method errors, missing token, wrong path, and missing secret', async () => {
    const options = await worker.fetch(
      new Request(`${ORIGIN}/proxy/segment`, { method: 'OPTIONS' }),
      ENV,
    );
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-headers')).toBe('Range');

    const post = await invoke(signedToken(), { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD, OPTIONS');

    expect((await invoke(null)).status).toBe(400);
    const wrongPath = await worker.fetch(new Request(`${ORIGIN}/other`), ENV);
    expect(wrongPath.status).toBe(404);
    expect((await invoke(signedToken(), undefined, {})).status).toBe(503);
    expect((await invoke('bad', undefined, {})).status).toBe(503);
  });
});
