import { describe, it, expect, vi } from 'vitest';
import type { Browser } from 'playwright';
import { createWebViewOpener, type BrowserLauncher } from '../../src/core/browser.js';

function makeHarness(cookieResult: Array<{ name: string; value: string }>) {
  const page = {
    url: vi.fn(() => 'https://vixsrc.to/embed/240126'),
    goto: vi.fn(async () => ({ status: () => 200 })),
    content: vi.fn(async () => '<html>player</html>'),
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
});
