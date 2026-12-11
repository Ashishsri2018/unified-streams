import { AsyncLocalStorage } from "node:async_hooks";
import axios, { AxiosError, AxiosHeaders } from "axios";
import type {
  AxiosAdapter,
  AxiosInstance,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios";
import * as cheerio from "cheerio";
import {
  BROWSER_CH_UA,
  BROWSER_UA,
  type WebViewOpener,
  type WebViewResult,
} from "../../../../core/browser.js";
import type { NetworkTracker } from "../../../../core/networkClassifier.js";
import type {
  CookieJarApi,
  HttpRequestOptions,
  HttpResponseData,
  HttpTransportApi,
  KVStoreApi,
  LoggerLike,
  ProviderContextLike,
  UrlsSnapshot,
} from "../../types.js";
import { createWafSolver, type WafSolveOptions } from "./waf.js";

export const vegaNetworkStorage = new AsyncLocalStorage<NetworkTracker>();
export const vegaDeadlineStorage = new AsyncLocalStorage<number>();

const COMMON_HEADERS: Record<string, string> = {
  "User-Agent": BROWSER_UA,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "Accept-Language": "en-US,en;q=0.9",
  "sec-ch-ua": BROWSER_CH_UA,
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
  "Cache-Control": "max-age=0",
};

const SNAPSHOT_PATH_OWNER = "zenda-cross";
const SNAPSHOT_PATH_REPO = "vega-providers";
const RAW_GITHUB_HOST = "raw.githubusercontent.com";

interface TransportResponseInit {
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  setCookies?: string[];
  body: Buffer;
}

class ResponseHeaders {
  private readonly map = new Map<string, string>();
  private readonly setCookies: string[];

  constructor(headers: Record<string, string>, setCookies: string[] = []) {
    for (const [key, value] of Object.entries(headers)) {
      this.map.set(key.toLowerCase(), value);
    }
    this.setCookies = setCookies;
  }

  get(name: string): string | null {
    if (name.toLowerCase() === "set-cookie" && this.setCookies.length > 0) {
      return this.setCookies.join(", ");
    }
    return this.map.get(name.toLowerCase()) ?? null;
  }

  getSetCookie(): string[] {
    return [...this.setCookies];
  }

  has(name: string): boolean {
    return this.map.has(name.toLowerCase());
  }

  entries(): IterableIterator<[string, string]> {
    return this.map.entries();
  }

  keys(): IterableIterator<string> {
    return this.map.keys();
  }

  values(): IterableIterator<string> {
    return this.map.values();
  }

  forEach(callback: (value: string, key: string, parent: ResponseHeaders) => void): void {
    for (const [key, value] of this.map) callback(value, key, this);
  }
}

class TransportResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly headers: ResponseHeaders;
  private readonly rawBody: Buffer;
  private bodyStream: ReadableStream<Uint8Array> | null = null;
  private used = false;

  constructor(init: TransportResponseInit) {
    this.status = init.status;
    this.statusText = init.statusText;
    this.url = init.url;
    this.headers = new ResponseHeaders(init.headers, init.setCookies);
    this.rawBody = init.body;
    this.ok = init.status >= 200 && init.status < 300;
  }

  get bodyUsed(): boolean {
    return this.used;
  }

  get body(): ReadableStream<Uint8Array> {
    if (!this.bodyStream) {
      const bytes = new Uint8Array(this.rawBody.byteLength);
      bytes.set(this.rawBody);
      this.bodyStream = new Blob([bytes]).stream() as ReadableStream<Uint8Array>;
    }
    return this.bodyStream;
  }

  clone(): TransportResponse {
    return new TransportResponse({
      status: this.status,
      statusText: this.statusText,
      url: this.url,
      headers: Object.fromEntries(this.headers.entries()),
      setCookies: this.headers.getSetCookie(),
      body: Buffer.from(this.rawBody),
    });
  }

  async text(): Promise<string> {
    this.used = true;
    return this.rawBody.toString("utf8");
  }

  async json<T = unknown>(): Promise<T> {
    this.used = true;
    return JSON.parse(this.rawBody.toString("utf8")) as T;
  }

  async buffer(): Promise<Buffer> {
    this.used = true;
    return Buffer.from(this.rawBody);
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    this.used = true;
    const copy = new ArrayBuffer(this.rawBody.byteLength);
    new Uint8Array(copy).set(this.rawBody);
    return copy;
  }

  async bytes(): Promise<Uint8Array> {
    this.used = true;
    return new Uint8Array(this.rawBody);
  }
}

let previousServedUrls: UrlsSnapshot | null = null;

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

function isSnapshotUrl(url: URL): boolean {
  if (url.hostname.toLowerCase() !== RAW_GITHUB_HOST) return false;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 4) return false;
  return (
    parts[0]?.toLowerCase() === SNAPSHOT_PATH_OWNER &&
    parts[1]?.toLowerCase() === SNAPSHOT_PATH_REPO &&
    parts[parts.length - 1]?.toLowerCase() === "urls.json"
  );
}

function mergeWithPrevious(current: UrlsSnapshot): UrlsSnapshot {
  const merged: UrlsSnapshot = { ...current };
  if (previousServedUrls) {
    for (const [key, value] of Object.entries(previousServedUrls)) {
      if (!Object.prototype.hasOwnProperty.call(merged, key)) merged[key] = value;
    }
  }
  previousServedUrls = { ...merged };
  return merged;
}

function headerRecord(source: RequestInit["headers"]): Record<string, string> {
  const result: Record<string, string> = {};
  if (!source) return result;
  if (source instanceof Headers) {
    source.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }
  if (Array.isArray(source)) {
    for (const [key, value] of source) result[String(key)] = String(value);
    return result;
  }
  for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
    if (value === undefined || value === null) continue;
    result[key] = Array.isArray(value) ? value.map(String).join(", ") : String(value);
  }
  return result;
}

async function bodyFromInit(
  body: RequestInit["body"],
): Promise<string | Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  throw new TypeError("Unsupported fetch request body type");
}

function fetchInit(options: {
  transport: HttpTransportApi;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string | Buffer;
  signal?: AbortSignal;
  redirect: "follow" | "manual";
}): Promise<TransportResponse> {
  const request: HttpRequestOptions = {
    url: options.url,
    method: options.method,
    headers: options.headers,
    redirect: options.redirect,
  };
  if (options.body !== undefined) request.body = options.body;
  if (options.signal) request.signal = options.signal;
  return options.transport.request(request).then((response) => new TransportResponse(response));
}

function combineBaseUrl(config: InternalAxiosRequestConfig): string {
  const url = config.url ?? "";
  if (!config.baseURL || /^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;
  return `${config.baseURL.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`;
}

function formatParam(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
}

function appendParams(url: string, params: unknown): string {
  if (params === undefined || params === null) return url;
  const search = new URLSearchParams();
  if (params instanceof URLSearchParams) {
    params.forEach((value, key) => search.append(key, value));
  } else if (typeof params === "object") {
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item === undefined || item === null) continue;
          search.append(key, formatParam(item));
        }
      } else {
        search.append(key, formatParam(value));
      }
    }
  }
  if ([...search.keys()].length === 0) return url;
  try {
    const parsed = new URL(url);
    search.forEach((value, key) => parsed.searchParams.append(key, value));
    return parsed.toString();
  } catch {
    return `${url}${url.includes("?") ? "&" : "?"}${search.toString()}`;
  }
}

function axiosHeaderRecord(headers: InternalAxiosRequestConfig["headers"]): Record<string, string> {
  const result: Record<string, string> = {};
  const source =
    headers && typeof (headers as { toJSON?: () => unknown }).toJSON === "function"
      ? ((headers as { toJSON: () => Record<string, unknown> }).toJSON() ?? {})
      : (headers as unknown as Record<string, unknown>);
  for (const [key, value] of Object.entries(source ?? {})) {
    if (value === undefined || value === null) continue;
    result[key] = Array.isArray(value) ? value.map(String).join(", ") : String(value);
  }
  return result;
}

function setHeaderIfMissing(headers: Record<string, string>, name: string, value: string): void {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) return;
  }
  headers[name] = value;
}

function axiosData(
  data: unknown,
  headers: Record<string, string>,
): string | Buffer | undefined {
  if (data === undefined || data === null) return undefined;
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof URLSearchParams) {
    setHeaderIfMissing(headers, "Content-Type", "application/x-www-form-urlencoded");
    return data.toString();
  }
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === "object") {
    setHeaderIfMissing(headers, "Content-Type", "application/json");
    return JSON.stringify(data);
  }
  return String(data);
}

function axiosErrorCode(error: unknown, aborted: boolean): string {
  const candidate = error as { name?: string; code?: string } | null;
  if (candidate?.name === "TimeoutError" || candidate?.code === "ETIMEDOUT") {
    return "ETIMEDOUT";
  }
  if (aborted || candidate?.name === "AbortError" || candidate?.code === "ABORT_ERR") {
    return "ERR_CANCELED";
  }
  return "ERR_NETWORK";
}

function redirectTargetFromLocation(location: string): string | null {
  try {
    const redirector = new URL(location);
    const target = redirector.searchParams.get("url");
    if (!target) return null;
    const resolved = new URL(target);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function normalizeResourceUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

function looksLikeChallengeHtml(html: string): boolean {
  return /cf-chl|just a moment|enable javascript and cookies|attention required/i.test(html);
}

function isCloudflareChallengeResponse(response: HttpResponseData): boolean {
  if (response.status !== 403) return false;
  const mitigated = (response.headers["cf-mitigated"] ?? "").toLowerCase();
  if (mitigated.includes("challenge")) return true;
  const server = (response.headers["server"] ?? "").toLowerCase();
  const cloudflare =
    server.includes("cloudflare") || Boolean(response.headers["cf-ray"] || mitigated);
  const contentType = (response.headers["content-type"] ?? "").toLowerCase();
  if (!cloudflare || !contentType.includes("text/html")) return false;
  return looksLikeChallengeHtml(response.body.subarray(0, 8192).toString("utf8"));
}

function browserDataMatchesTarget(targetUrl: string, result: WebViewResult): boolean {
  if (!result.data || result.data.length < 32) return false;
  if (looksLikeChallengeHtml(result.data.slice(0, 8192))) return false;
  const expected = normalizeResourceUrl(targetUrl);
  const actual = normalizeResourceUrl(result.url);
  return Boolean(expected && actual && expected === actual);
}

interface AdapterWafHooks {
  solve(url: string, options: WafSolveOptions): Promise<WebViewResult>;
}

function createAxiosAdapter(
  transport: HttpTransportApi,
  waf?: AdapterWafHooks,
): AxiosAdapter {
  return async (config): Promise<AxiosResponse> => {
    const headers = axiosHeaderRecord(config.headers);
    const data = axiosData(config.data, headers);
    const url = appendParams(combineBaseUrl(config), config.params);
    const signal = config.signal as AbortSignal | undefined;

    const request: HttpRequestOptions = {
      url,
      method: (config.method ?? "GET").toUpperCase(),
      headers,
      redirect: config.maxRedirects === 0 ? "manual" : "follow",
    };
    if (data !== undefined) request.body = data;
    if (config.timeout && config.timeout > 0) request.timeoutMs = config.timeout;
    if (signal) request.signal = signal;

    const tracker = vegaNetworkStorage.getStore();
    const startedAt = Date.now();
    let response;
    try {
      response = await transport.request(request);
      if (tracker) {
        tracker.record({
          url,
          status: response.status,
          ok: response.status >= 200 && response.status < 400,
          isTimeout: false,
          durationMs: Date.now() - startedAt,
        });
      }
    } catch (error) {
      if (tracker) {
        const isTimeout =
          error instanceof Error &&
          (error.name === "TimeoutError" ||
            error.name === "AbortError" ||
            error.message.toLowerCase().includes("timeout") ||
            error.message.toLowerCase().includes("abort"));
        tracker.record({
          url,
          ok: false,
          isTimeout,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startedAt,
        });
      }
      const code = axiosErrorCode(error, Boolean((signal as { aborted?: boolean })?.aborted));
      const message = error instanceof Error ? error.message : String(error);
      throw new AxiosError(message, code, config, {}, undefined);
    }

    if (
      waf &&
      request.method === "GET" &&
      response.status === 403 &&
      config.responseType !== "arraybuffer" &&
      config.responseType !== "stream" &&
      isCloudflareChallengeResponse(response)
    ) {
      try {
        const deadlineAt = vegaDeadlineStorage.getStore();
        const wafResult = await waf.solve(url, {
          headers,
          signal,
          timeoutMs: 30_000,
          waitForCookie: "cf_clearance",
          force: true,
          ...(deadlineAt !== undefined ? { deadlineAt } : {}),
        });
        if (browserDataMatchesTarget(url, wafResult)) {
          if (tracker) {
            tracker.record({
              url,
              status: 200,
              ok: true,
              isTimeout: false,
              durationMs: Date.now() - startedAt,
            });
          }
          return {
            data: wafResult.data,
            status: 200,
            statusText: "OK",
            headers: AxiosHeaders.from({ "content-type": "text/html; charset=utf-8" }),
            config,
            request: {},
          };
        }
        const retryStartedAt = Date.now();
        response = await transport.request(request);
        if (tracker) {
          tracker.record({
            url,
            status: response.status,
            ok: response.status >= 200 && response.status < 400,
            isTimeout: false,
            durationMs: Date.now() - retryStartedAt,
          });
        }
      } catch (error) {
        if (signal?.aborted) {
          const code = axiosErrorCode(error, true);
          const message = error instanceof Error ? error.message : String(error);
          throw new AxiosError(message, code, config, {}, undefined);
        }
        // Keep the original 403 so providers can apply their own WAF handling.
      }
    }

    const contentType = response.headers["content-type"] ?? "";
    const responseType = config.responseType;
    let responseData: unknown;
    if (responseType === "arraybuffer" || responseType === "stream") {
      responseData = Buffer.from(response.body);
    } else {
      const text = response.body.toString("utf8");
      if (responseType === "json" || contentType.toLowerCase().includes("application/json")) {
        try {
          responseData = text.length > 0 ? JSON.parse(text) : text;
        } catch {
          responseData = text;
        }
      } else {
        responseData = text;
      }
    }

    const responseHeaders: Record<string, string | string[]> = { ...response.headers };
    if (request.redirect === "manual" && response.status >= 300 && response.status < 400) {
      const location = responseHeaders["location"];
      const target =
        typeof location === "string" ? redirectTargetFromLocation(location) : null;
      if (target) responseHeaders["location"] = target;
    }
    if (response.setCookies && response.setCookies.length > 0) {
      responseHeaders["set-cookie"] = response.setCookies;
    }

    const axiosResponse: AxiosResponse = {
      data: responseData,
      status: response.status,
      statusText: response.statusText,
      headers: AxiosHeaders.from(responseHeaders),
      config,
      request: {},
    };

    const validateStatus = config.validateStatus ?? ((status: number) => status >= 200 && status < 300);
    if (!validateStatus(response.status)) {
      throw new AxiosError(
        `Request failed with status code ${response.status}`,
        response.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST",
        config,
        {},
        axiosResponse,
      );
    }
    return axiosResponse;
  };
}

function cookieLinesFromWebView(result: WebViewResult): string[] {
  if (result.cookieRecords && result.cookieRecords.length > 0) {
    return result.cookieRecords
      .filter((cookie) => Boolean(cookie.name))
      .map((cookie) => {
        const parts = [`${cookie.name}=${cookie.value}`];
        if (cookie.domain) parts.push(`Domain=${cookie.domain}`);
        if (cookie.path) parts.push(`Path=${cookie.path}`);
        if (
          cookie.expires !== undefined &&
          Number.isFinite(cookie.expires) &&
          cookie.expires > 0
        ) {
          parts.push(`Expires=${new Date(cookie.expires * 1000).toUTCString()}`);
        }
        if (cookie.secure) parts.push("Secure");
        if (cookie.httpOnly) parts.push("HttpOnly");
        return parts.join("; ");
      });
  }

  return result.cookies
    .split(";")
    .map((part) => part.trim())
    .filter((part) => {
      const equals = part.indexOf("=");
      return equals > 0 && !/\s/.test(part.slice(0, equals));
    });
}

function hostFromUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

export function createProviderContext(options: {
  transport: HttpTransportApi;
  kvStore: KVStoreApi;
  cookieJar: CookieJarApi;
  logger: LoggerLike;
  openWebView?: WebViewOpener;
}): ProviderContextLike {
  const fallbackOpenWebView: WebViewOpener = async (): Promise<WebViewResult> => {
    const error = new Error("WAF_REQUIRED: browser solver unavailable") as Error & {
      code?: string;
    };
    error.code = "WAF_REQUIRED";
    throw error;
  };
  const baseOpenWebView = options.openWebView ?? fallbackOpenWebView;
  const captureOpenWebView: WebViewOpener = async (url, webViewOptions) => {
    const result = await baseOpenWebView(url, webViewOptions);
    const setCookies = cookieLinesFromWebView(result);
    if (setCookies.length > 0) {
      try {
        options.cookieJar.captureFromResponse(result.url || url, setCookies);
      } catch (error) {
        options.logger.warn("webview.cookie_capture_failed", {
          host: hostFromUrl(result.url || url),
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    }
    return result;
  };

  const wafSolver = options.openWebView
    ? createWafSolver({
        openWebView: captureOpenWebView,
        logger: options.logger,
      })
    : null;

  const openWebView: WebViewOpener = async (url, webViewOptions) => {
    if (!wafSolver) return captureOpenWebView(url, webViewOptions);
    const deadlineAt = vegaDeadlineStorage.getStore();
    const solveOptions: WafSolveOptions = {
      ...(webViewOptions as WafSolveOptions | undefined),
      ...(deadlineAt !== undefined ? { deadlineAt } : {}),
    };
    return wafSolver.open(url, solveOptions);
  };

  const axiosInstance: AxiosInstance = axios.create({
    adapter: createAxiosAdapter(
      options.transport,
      wafSolver
        ? {
            solve: (url, solveOptions) => {
              const deadlineAt = vegaDeadlineStorage.getStore();
              return wafSolver.open(url, {
                ...solveOptions,
                ...(deadlineAt !== undefined ? { deadlineAt } : {}),
              });
            },
          }
        : undefined,
    ),
  });

  return {
    axios: axiosInstance,
    commonHeaders: { ...COMMON_HEADERS },
    cheerio,
    openWebView,
    kvStore: options.kvStore,
    getCookies: (url: string) => options.cookieJar.getCookieMap(url),
  };
}

export function installGlobalFetch(options: {
  transport: HttpTransportApi;
  cookieJar: CookieJarApi;
  logger: LoggerLike;
  getActiveUrls: () => UrlsSnapshot | null;
}): void {
  previousServedUrls = null;

  const globalRecord = globalThis as typeof globalThis & {
    providerGlobal?: unknown;
  };
  if (!globalRecord.providerGlobal) globalRecord.providerGlobal = globalThis;

  const currentFetch = globalThis.fetch;
  const baseFetch =
    (currentFetch as typeof fetch & { __vegaBaseFetch?: typeof fetch })
      .__vegaBaseFetch ?? currentFetch;

  const shim = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<TransportResponse | Response> => {
    if (!vegaNetworkStorage.getStore()) {
      return baseFetch(input, init);
    }

    const request = typeof Request !== "undefined" && input instanceof Request ? input : null;
    const rawUrl = request ? request.url : input instanceof URL ? input.toString() : String(input);
    const parsedUrl = new URL(rawUrl);

    if (isLoopbackHost(parsedUrl.hostname)) {
      return baseFetch(input, init);
    }

    if (isSnapshotUrl(parsedUrl)) {
      const active = options.getActiveUrls();
      if (active !== null) {
        const merged = mergeWithPrevious(active);
        return new TransportResponse({
          status: 200,
          statusText: "OK",
          url: rawUrl,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify(merged)),
        });
      }
    }

    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const headers = init?.headers
      ? headerRecord(init.headers)
      : request
        ? headerRecord(request.headers)
        : {};
    const redirect =
      (init?.redirect ?? request?.redirect) === "manual" ? "manual" : "follow";
    const signal = init?.signal ?? request?.signal ?? undefined;

    let body: string | Buffer | undefined;
    if (init?.body !== undefined) {
      body = await bodyFromInit(init.body);
    } else if (request && method !== "GET" && method !== "HEAD" && !request.bodyUsed) {
      const buffer = Buffer.from(await request.arrayBuffer());
      body = buffer.length > 0 ? buffer : undefined;
    }

    const tracker = vegaNetworkStorage.getStore();
    const startedAt = Date.now();
    try {
      const response = await fetchInit({
        transport: options.transport,
        url: rawUrl,
        method,
        headers,
        body,
        signal: signal ?? undefined,
        redirect,
      });
      if (tracker) {
        tracker.record({
          url: rawUrl,
          status: response.status,
          ok: response.status >= 200 && response.status < 400,
          isTimeout: false,
          durationMs: Date.now() - startedAt,
        });
      }
      return response;
    } catch (error) {
      if (tracker) {
        const isTimeout =
          error instanceof Error &&
          (error.name === "TimeoutError" ||
            error.name === "AbortError" ||
            error.message.toLowerCase().includes("timeout") ||
            error.message.toLowerCase().includes("abort"));
        tracker.record({
          url: rawUrl,
          ok: false,
          isTimeout,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startedAt,
        });
      }
      throw error;
    }
  };

  Object.defineProperty(shim, "__vegaBaseFetch", {
    value: baseFetch,
    enumerable: false,
  });
  globalThis.fetch = shim as unknown as typeof fetch;
}

export function clearProviderUrlCache(): void {
  delete (globalThis as typeof globalThis & {
    __vegaProviderBaseUrlCache__?: unknown;
  }).__vegaProviderBaseUrlCache__;
}
