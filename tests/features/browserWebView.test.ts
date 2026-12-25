import { describe, it, expect, vi } from 'vitest';
import type { Browser } from 'playwright';
import { createWebViewOpener, type BrowserLauncher } from '../../src/core/browser.js';

type FakeRoute = {
  request: () => { url: () => string };
  abort: () => Promise<void>;
  continue: () => Promise<void>;
};

function makeHarness(cookieResult: Array<{ name: string; value: string }>) {
  const page = {
    url: vi.fn(() => 'https://vixsrc.to/embed/240126'),
    goto: vi.fn(async () => ({ status: () => 200 })),
    content: vi.fn(async () => '<html>player</html>'),
    route: vi.fn(
      async (_pattern: string, _handler: (route: FakeRoute) => void) => {},
    ),
  };
  const context = {
    newPage: vi.fn(async () => page),
    cookies: vi.fn(async () => cookieResult),
    close: vi.fn(async () => undefined),
  };
  const browser = { newContext: vi.fn(async () => context) };
  const launch = vi.fn(async () => browser as unknown as Browser);
  return { page, context, browser, launch };
}

describe('provider web view helper', () => {
  it('returns page data and cookies with sanitized headers', async () => {
    const { page, context, browser, launch } = makeHarness([
      { name: 'cf_clearance', value: 'clearance-value' },
    ]);

    const result = await createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
      waitForCookie: 'cf_clearance',
      headers: { Referer: 'https://vixsrc.to/', Cookie: 'secret=1' },
      timeoutMs: 1000,
    });

    expect(result).toEqual({
      url: 'https://vixsrc.to/embed/240126',
      data: '<html>player</html>',
      cookies: 'cf_clearance=clearance-value',
      userAgent: expect.stringContaining('Chrome/155'),
      cookieRecords: [{ name: 'cf_clearance', value: 'clearance-value' }],
    });
    expect(browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({
        userAgent: expect.stringContaining('Chrome/155'),
        extraHTTPHeaders: { Referer: 'https://vixsrc.to/' },
      }),
    );
    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('polls until the requested cookie appears', async () => {
    const cookies = [{ name: 'cf_clearance', value: 'clearance-value' }];
    const { context, launch } = makeHarness([]);
    context.cookies.mockResolvedValueOnce([]).mockResolvedValue(cookies);

    const result = await createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
      waitForCookie: 'cf_clearance',
      timeoutMs: 3000,
    });

    expect(result.cookies).toBe('cf_clearance=clearance-value');
    expect(context.cookies.mock.calls.length).toBeGreaterThan(1);
  });

  it('rejects private and non-https URLs before launching', async () => {
    const { launch } = makeHarness([]);
    const opener = createWebViewOpener(launch);

    await expect(opener('http://127.0.0.1/admin')).rejects.toThrow(/WEBVIEW_REJECTED/);
    await expect(opener('https://localhost/embed')).rejects.toThrow(/WEBVIEW_REJECTED/);
    expect(launch).not.toHaveBeenCalled();
  });

  it('times out page extraction and does not await hung context cleanup', async () => {
    vi.useFakeTimers();
    try {
      const { page, context, launch } = makeHarness([]);
      page.content.mockReturnValue(new Promise<string>(() => undefined));
      context.close.mockReturnValue(new Promise<void>(() => undefined));

      const pending = createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
        timeoutMs: 1000,
      });
      const assertion = expect(pending).rejects.toMatchObject({ code: 'WAF_REQUIRED' });
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(context.close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires queued callers and releases all slots after operation timeouts', async () => {
    vi.useFakeTimers();
    try {
      const assertions: Promise<void>[] = [];
      for (let i = 0; i < 4; i += 1) {
        const { page, launch } = makeHarness([]);
        page.content.mockReturnValue(new Promise<string>(() => undefined));
        const pending = createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
          timeoutMs: 1000,
        });
        assertions.push(expect(pending).rejects.toMatchObject({ code: 'WAF_REQUIRED' }));
      }
      const { launch: queuedLaunch } = makeHarness([]);
      const queued = createWebViewOpener(queuedLaunch)('https://vixsrc.to/embed/240126', {
        timeoutMs: 1000,
      });
      assertions.push(expect(queued).rejects.toMatchObject({ code: 'WAF_REQUIRED' }));

      await vi.advanceTimersByTimeAsync(1000);
      await Promise.all(assertions);
      const { launch } = makeHarness([]);
      const recovered = await createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
        timeoutMs: 1000,
      });
      expect(recovered.data).toBe('<html>player</html>');
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a context that arrives after its creation times out', async () => {
    vi.useFakeTimers();
    try {
      const { context, browser, launch } = makeHarness([]);
      let resolveContext!: (value: typeof context) => void;
      browser.newContext.mockReturnValue(
        new Promise<typeof context>((resolve) => {
          resolveContext = resolve;
        }),
      );
      const pending = createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
        timeoutMs: 1000,
      });
      const assertion = expect(pending).rejects.toMatchObject({ code: 'WAF_REQUIRED' });
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;

      resolveContext(context);
      await vi.advanceTimersByTimeAsync(0);
      expect(context.close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to WAF_REQUIRED when no browser can launch', async () => {
    const launch = vi.fn(async (): Promise<Browser> => {
      throw new Error('chromium missing');
    }) as unknown as BrowserLauncher;

    await expect(createWebViewOpener(launch)('https://vixsrc.to/embed/240126')).rejects.toMatchObject({
      code: 'WAF_REQUIRED',
    });
  });

  it('logs a redacted launch failure reason', async () => {
    const onWarning = vi.fn();
    const launch = vi.fn(async (): Promise<Browser> => {
      throw new Error('launch failed at https://x.test/?token=abc&cf_clearance=secret');
    }) as unknown as BrowserLauncher;

    await expect(
      createWebViewOpener(launch, { onWarning })('https://vixsrc.to/embed/240126'),
    ).rejects.toMatchObject({ code: 'WAF_REQUIRED' });

    expect(onWarning).toHaveBeenCalledWith(
      'webview_launch_failed',
      expect.objectContaining({
        host: 'vixsrc.to',
        reason: expect.not.stringContaining('token=abc'),
      }),
    );
  });

  it('preserves deadline errors when browser launch times out', async () => {
    vi.useFakeTimers();
    try {
      const launch = vi.fn(() => new Promise<Browser>(() => undefined));
      const onWarning = vi.fn();
      const pending = createWebViewOpener(launch, { onWarning })(
        'https://vixsrc.to/embed/240126',
        { timeoutMs: 1000 },
      );
      const assertion = expect(pending).rejects.toMatchObject({
        code: 'WAF_REQUIRED',
        name: 'WebViewDeadlineError',
      });
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(onWarning).toHaveBeenCalledWith(
        'webview_launch_failed',
        expect.objectContaining({ host: 'vixsrc.to' }),
      );
      expect(onWarning).toHaveBeenCalledWith('webview_deadline_exceeded', {
        host: 'vixsrc.to',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves deadline errors when navigation times out', async () => {
    vi.useFakeTimers();
    try {
      const { page, launch } = makeHarness([]);
      page.goto.mockReturnValue(
        new Promise<{ status(): number }>(() => undefined),
      );
      const onWarning = vi.fn();
      const pending = createWebViewOpener(launch, { onWarning })(
        'https://vixsrc.to/embed/240126',
        { timeoutMs: 1000 },
      );
      const assertion = expect(pending).rejects.toMatchObject({
        code: 'WAF_REQUIRED',
        name: 'WebViewDeadlineError',
      });
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(onWarning).toHaveBeenCalledWith(
        'webview_navigation_failed',
        expect.objectContaining({ url: 'https://vixsrc.to/embed/240126' }),
      );
      expect(onWarning).toHaveBeenCalledWith('webview_deadline_exceeded', {
        host: 'vixsrc.to',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores rejected route abort and continue promises', async () => {
    const { page, launch } = makeHarness([]);
    let handler: ((route: FakeRoute) => void) | undefined;
    page.route.mockImplementation(async (_pattern, fn) => {
      handler = fn;
    });
    await createWebViewOpener(launch)('https://vixsrc.to/embed/240126', {
      timeoutMs: 1000,
    });
    if (!handler) throw new Error('route handler was not registered');

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const blocked: FakeRoute = {
        request: () => ({ url: () => 'http://127.0.0.1/private' }),
        abort: vi.fn(() => Promise.reject(new Error('route abort failed'))),
        continue: vi.fn(() => Promise.resolve()),
      };
      const allowed: FakeRoute = {
        request: () => ({ url: () => 'https://example.com/page' }),
        abort: vi.fn(() => Promise.resolve()),
        continue: vi.fn(() => Promise.reject(new Error('route continue failed'))),
      };
      handler(blocked);
      handler(allowed);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(blocked.abort).toHaveBeenCalledTimes(1);
      expect(allowed.continue).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
