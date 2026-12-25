import { z } from 'zod';
import type { Browser, BrowserContext } from 'playwright';
import { isPrivateHostname } from './manifestProxyConfig.js';
import { redactString, sanitizeUrl } from './redact.js';

export interface WebViewCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  secure?: boolean;
  httpOnly?: boolean;
}

export interface WebViewResult {
  url: string;
  data: string;
  cookies: string;
  userAgent: string;
  cookieRecords?: WebViewCookie[];
}

export type WebViewOpener = (
  url: string,
  options?: Record<string, unknown>,
) => Promise<WebViewResult>;

export type BrowserLauncher = () => Promise<Browser>;

export type WebViewWarningHandler = (
  event: string,
  fields?: Record<string, unknown>,
) => void;

export interface WebViewOpenerOptions {
  onWarning?: WebViewWarningHandler;
  resolveProxy?: (url: string) => { url: string; username?: string; password?: string } | undefined;
}

const BROWSER_CHROME_VERSION = '155';
export const BROWSER_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${BROWSER_CHROME_VERSION}.0.0.0 Safari/537.36`;
export const BROWSER_CH_UA = `"Google Chrome";v="${BROWSER_CHROME_VERSION}", "Chromium";v="${BROWSER_CHROME_VERSION}", "Not_A Brand";v="24"`;
const MAX_URL_LENGTH = 2048;
const MAX_DATA_LENGTH = 2 * 1024 * 1024;
const MAX_COOKIE_LENGTH = 4096;
const MAX_HEADER_VALUE = 1024;
const SAFE_HEADER_NAME = /^[A-Za-z0-9-]+$/;
const BLOCKED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'upgrade',
]);

const WebViewOptionsSchema = z.object({
  title: z.string().trim().max(200).optional(),
  description: z.string().trim().max(500).optional(),
  headers: z
    .record(z.string(), z.string())
    .refine((value) => Object.keys(value).length <= 20, 'too many headers')
    .optional(),
  waitForCookie: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  force: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
});

function rejected(message: string): Error {
  return new Error(`WEBVIEW_REJECTED: ${message}`);
}

function wafUnavailable(): Error {
  const error = new Error('WAF_REQUIRED: browser solver unavailable') as Error & { code?: string };
  error.code = 'WAF_REQUIRED';
  return error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > MAX_URL_LENGTH) {
    throw rejected('invalid URL');
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw rejected('invalid URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw rejected('URL must use https without credentials');
  }
  if (isPrivateHostname(url.hostname)) {
    throw rejected('URL host must be public');
  }
  return url;
}

function sanitizeHeaders(raw: Record<string, string> | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw) return headers;
  for (const [rawName, rawValue] of Object.entries(raw)) {
    const name = rawName.trim();
    const key = name.toLowerCase();
    if (!SAFE_HEADER_NAME.test(name) || BLOCKED_HEADERS.has(key)) continue;
    const value = rawValue.trim();
    if (!value || value.length > MAX_HEADER_VALUE || /[\r\n\0]/.test(value)) continue;
    headers[name] = value;
  }
  return headers;
}

// Module-global cap: fleet openers are independent instances sharing one
// Chromium, so the semaphore must live outside createWebViewOpener.
const MAX_CONCURRENT_CONTEXTS = 4;
let activeContexts = 0;
type ContextWaiter = { resume: () => void; timer?: NodeJS.Timeout };
const contextWaiters: ContextWaiter[] = [];

function deadlineExceeded(): Error {
  const error = wafUnavailable();
  error.name = 'WebViewDeadlineError';
  return error;
}

function isDeadlineExceeded(error: unknown): boolean {
  return error instanceof Error && error.name === 'WebViewDeadlineError';
}

/** Playwright operations are bounded individually by one shared deadline. */
async function beforeDeadline<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    // Promise.race below handles late rejection; preserve that behavior when
    // the deadline expired between the preceding await and this operation.
    void operation.catch(() => undefined);
    throw deadlineExceeded();
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(deadlineExceeded()), remaining);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function acquireContextSlot(deadline: number): Promise<void> {
  if (activeContexts < MAX_CONCURRENT_CONTEXTS) {
    activeContexts += 1;
    return;
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw deadlineExceeded();
  await new Promise<void>((resolve, reject) => {
    const waiter: ContextWaiter = {
      resume: () => {
        clearTimeout(waiter.timer);
        resolve();
      },
      timer: setTimeout(() => {
        const index = contextWaiters.indexOf(waiter);
        if (index >= 0) contextWaiters.splice(index, 1);
        reject(deadlineExceeded());
      }, remaining),
    };
    contextWaiters.push(waiter);
  });
}

function releaseContextSlot(): void {
  const next = contextWaiters.shift();
  if (next) {
    next.resume();
    return;
  }
  activeContexts = Math.max(0, activeContexts - 1);
}

export function createWebViewOpener(
  launch: BrowserLauncher,
  options: WebViewOpenerOptions = {},
): WebViewOpener {
  const warn = options.onWarning ?? (() => undefined);
  const resolveProxy = options.resolveProxy;
  return async (rawUrl, rawOptions) => {
    const target = validateUrl(rawUrl);
    const options = WebViewOptionsSchema.parse(rawOptions ?? {});
    const timeoutMs = options.timeoutMs ?? 30000;
    const headers = sanitizeHeaders(options.headers);
    const deadline = Date.now() + timeoutMs;

    let browser: Browser;
    try {
      browser = await beforeDeadline(launch(), deadline);
    } catch (error) {
      warn('webview_launch_failed', {
        host: target.host,
        reason: redactString(errorMessage(error)),
      });
      if (isDeadlineExceeded(error)) {
        warn('webview_deadline_exceeded', { host: target.host });
        throw error;
      }
      throw wafUnavailable();
    }

    const proxy = resolveProxy?.(target.href);
    let context: BrowserContext | undefined;
    let timedOut = false;
    await acquireContextSlot(deadline);
    try {
      const creatingContext = browser.newContext({
        userAgent: BROWSER_UA,
        ...(Object.keys(headers).length > 0 ? { extraHTTPHeaders: headers } : {}),
        ...(proxy
          ? { proxy: { server: proxy.url, username: proxy.username, password: proxy.password } }
          : {}),
      });
      try {
        context = await beforeDeadline(creatingContext, deadline);
      } catch (error) {
        // A late context was created outside our tracked operation; close it
        // rather than leaking it when the driver eventually responds.
        void creatingContext
          .then((lateContext) => lateContext.close())
          .catch(() => undefined);
        throw error;
      }
      const page = await beforeDeadline(context.newPage(), deadline);
      // Block private/non-http(s) hosts before load, including redirect
      // targets: validating only page.url() after goto still fetches them.
      if (typeof page.route === 'function') {
        await beforeDeadline(
          page.route('**/*', (route) => {
            try {
              const requestUrl = new URL(route.request().url());
              if (requestUrl.protocol !== 'https:' && requestUrl.protocol !== 'http:') {
                void route.abort().catch(() => undefined);
                return;
              }
              if (isPrivateHostname(requestUrl.hostname)) {
                void route.abort().catch(() => undefined);
                return;
              }
            } catch {
              void route.abort().catch(() => undefined);
              return;
            }
            void route.continue().catch(() => undefined);
          }),
          deadline,
        );
      }
      let response: { status(): number } | null;
      try {
        response = await beforeDeadline(
          page.goto(target.href, {
            waitUntil: 'domcontentloaded',
            timeout: Math.max(1, deadline - Date.now()),
          }),
          deadline,
        );
      } catch (error) {
        warn('webview_navigation_failed', {
          url: sanitizeUrl(target.href),
          reason: redactString(errorMessage(error)),
        });
        if (isDeadlineExceeded(error)) throw error;
        throw wafUnavailable();
      }
      if (!response) {
        warn('webview_no_response', { host: target.host });
      }

      const finalUrl = validateUrl(page.url());
      if (options.waitForCookie) {
        let cookieFound = false;
        while (Date.now() < deadline) {
          const cookies = await beforeDeadline(context.cookies(finalUrl.href), deadline);
          if (cookies.some((cookie) => cookie.name === options.waitForCookie)) {
            cookieFound = true;
            break;
          }
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))),
          );
        }
        if (!cookieFound) {
          warn('webview_cookie_timeout', { host: target.host, cookie: options.waitForCookie });
        }
      }

      const data = (await beforeDeadline(page.content(), deadline)).slice(0, MAX_DATA_LENGTH);
      const cookieRecords = await beforeDeadline(context.cookies(finalUrl.href), deadline);
      const cookies = cookieRecords
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join('; ')
        .slice(0, MAX_COOKIE_LENGTH);
      return {
        url: finalUrl.href,
        data,
        cookies,
        userAgent: BROWSER_UA,
        cookieRecords,
      };
    } catch (error) {
      timedOut = isDeadlineExceeded(error);
      if (timedOut) warn('webview_deadline_exceeded', { host: target.host });
      throw error;
    } finally {
      if (context) {
        // close() also asks Playwright to cancel pending operations. Once the
        // deadline has passed, release the semaphore immediately: a broken
        // driver that ignores close() must not exhaust all four shared slots.
        const closing = context.close().catch(() => undefined);
        if (!timedOut) await beforeDeadline(closing, deadline).catch(() => undefined);
      }
      releaseContextSlot();
    }
  };
}

let browserPromise: Promise<Browser> | null = null;

export async function launchChromium(): Promise<Browser> {
  if (!browserPromise) {
    const pending = (async () => {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      browser.on('disconnected', () => {
        if (browserPromise === pending) browserPromise = null;
      });
      return browser;
    })().catch((error: unknown) => {
      browserPromise = null;
      throw error;
    });
    browserPromise = pending;
  }
  return browserPromise;
}

export const openWebView: WebViewOpener = createWebViewOpener(launchChromium);

export async function closeBrowser(): Promise<void> {
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  const browser = await pending.catch(() => null);
  if (browser) await browser.close().catch(() => undefined);
}
