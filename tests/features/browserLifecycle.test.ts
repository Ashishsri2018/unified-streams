import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Browser } from 'playwright';

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));

vi.mock('playwright', () => ({ chromium: { launch } }));

interface FakeBrowser {
  browser: Browser;
  disconnect: () => void;
  close: ReturnType<typeof vi.fn>;
}

function fakeBrowser(): FakeBrowser {
  let onDisconnect: (() => void) | undefined;
  const close = vi.fn(async () => undefined);
  const browser = {
    on: vi.fn((event: string, handler: () => void) => {
      if (event === 'disconnected') onDisconnect = handler;
      return browser;
    }),
    close,
  } as unknown as Browser;
  return {
    browser,
    disconnect: () => onDisconnect?.(),
    close,
  };
}

describe('shared Chromium lifecycle', () => {
  beforeEach(() => {
    vi.resetModules();
    launch.mockReset();
  });

  it('replaces a Chromium instance after it disconnects', async () => {
    const first = fakeBrowser();
    const second = fakeBrowser();
    launch.mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser);

    const { launchChromium, closeBrowser } = await import('../../src/core/browser.js');
    expect(await launchChromium()).toBe(first.browser);

    first.disconnect();

    expect(await launchChromium()).toBe(second.browser);
    expect(launch).toHaveBeenCalledTimes(2);
    await closeBrowser();
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('retries a failed launch instead of caching the rejection', async () => {
    const first = fakeBrowser();
    launch
      .mockRejectedValueOnce(new Error('launch failed'))
      .mockResolvedValueOnce(first.browser);

    const { launchChromium, closeBrowser } = await import('../../src/core/browser.js');
    await expect(launchChromium()).rejects.toThrow('launch failed');
    expect(await launchChromium()).toBe(first.browser);
    expect(launch).toHaveBeenCalledTimes(2);
    await closeBrowser();
  });

  it('does not clear a newer browser when an old instance disconnects', async () => {
    const first = fakeBrowser();
    const second = fakeBrowser();
    launch.mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser);

    const { launchChromium, closeBrowser } = await import('../../src/core/browser.js');
    await launchChromium();
    first.disconnect();
    expect(await launchChromium()).toBe(second.browser);

    first.disconnect();

    expect(await launchChromium()).toBe(second.browser);
    expect(launch).toHaveBeenCalledTimes(2);
    await closeBrowser();
  });
});
