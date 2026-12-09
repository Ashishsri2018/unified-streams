import { describe, it, expect } from 'vitest';
import type { Request, Response } from 'express';
import {
  ADMIN_COOKIE,
  parseCookies,
  sessionToken,
  isAuthenticated,
  verifyAdminToken,
  setSessionCookie,
  clearSessionCookie,
  sameOrigin,
} from '../../src/addon/adminAuth.js';

const ADMIN_TOKEN = 'test-admin-token-abc123';

interface StubRequest {
  headers: Record<string, string | undefined>;
  secure?: boolean;
  header(name: string): string | undefined;
}

function makeRequest(
  headers: Record<string, string | undefined>,
  secure = false,
): Request {
  const req: StubRequest = {
    headers,
    secure,
    header(name: string) {
      return headers[name.toLowerCase()];
    },
  };
  return req as unknown as Request;
}

interface StubResponse {
  headers: Record<string, string>;
  setHeader(name: string, value: string): void;
}

function makeResponse(): { res: Response; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const res: StubResponse = {
    headers,
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  };
  return { res: res as unknown as Response, headers };
}

describe('parseCookies', () => {
  it('returns empty object for missing header', () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('')).toEqual({});
  });

  it('parses simple and multiple cookies', () => {
    expect(parseCookies('a=1; b=2')).toEqual({ a: '1', b: '2' });
  });

  it('skips malformed segments', () => {
    expect(parseCookies('novalue; =empty; ok=yes')).toEqual({ ok: 'yes' });
  });

  it('keeps values containing = signs', () => {
    expect(parseCookies('tok=abc=def=')).toEqual({ tok: 'abc=def=' });
  });

  it('trims whitespace around keys and values', () => {
    expect(parseCookies('  key  =  value  ')).toEqual({ key: 'value' });
  });
});

describe('sessionToken', () => {
  it('is deterministic for the same admin token', () => {
    expect(sessionToken(ADMIN_TOKEN)).toBe(sessionToken(ADMIN_TOKEN));
  });

  it('differs for different admin tokens', () => {
    expect(sessionToken(ADMIN_TOKEN)).not.toBe(sessionToken('other-token'));
  });

  it('embeds a signed expiry alongside the HMAC', () => {
    expect(sessionToken(ADMIN_TOKEN)).toMatch(/^\d+\.[0-9a-f]{64}$/);
  });

  it('rejects expired session cookies server-side', () => {
    const now = 1_700_000_000_000;
    const req = makeRequest({ cookie: `${ADMIN_COOKIE}=${sessionToken(ADMIN_TOKEN, now)}` });
    expect(isAuthenticated(req, ADMIN_TOKEN, now + 1000)).toBe(true);
    expect(isAuthenticated(req, ADMIN_TOKEN, now + 13 * 60 * 60 * 1000)).toBe(false);
  });

  it('rejects legacy bare-HMAC cookies without expiry', () => {
    const req = makeRequest({ cookie: `${ADMIN_COOKIE}=${'a'.repeat(64)}` });
    expect(isAuthenticated(req, ADMIN_TOKEN)).toBe(false);
  });
});

describe('verifyAdminToken', () => {
  it('accepts the exact token', () => {
    expect(verifyAdminToken(ADMIN_TOKEN, ADMIN_TOKEN)).toBe(true);
  });

  it('rejects wrong token, empty string, and non-strings', () => {
    expect(verifyAdminToken('wrong', ADMIN_TOKEN)).toBe(false);
    expect(verifyAdminToken('', ADMIN_TOKEN)).toBe(false);
    expect(verifyAdminToken(undefined, ADMIN_TOKEN)).toBe(false);
    expect(verifyAdminToken(123, ADMIN_TOKEN)).toBe(false);
  });

  it('rejects tokens of different length without throwing', () => {
    expect(() => verifyAdminToken('short', ADMIN_TOKEN)).not.toThrow();
    expect(verifyAdminToken('short', ADMIN_TOKEN)).toBe(false);
  });
});

describe('isAuthenticated', () => {
  it('rejects when no admin token is configured', () => {
    const req = makeRequest({ cookie: `${ADMIN_COOKIE}=${sessionToken(ADMIN_TOKEN)}` });
    expect(isAuthenticated(req, undefined)).toBe(false);
    expect(isAuthenticated(req, '')).toBe(false);
  });

  it('accepts a valid session cookie', () => {
    const req = makeRequest({ cookie: `${ADMIN_COOKIE}=${sessionToken(ADMIN_TOKEN)}` });
    expect(isAuthenticated(req, ADMIN_TOKEN)).toBe(true);
  });

  it('rejects a forged or stale cookie value', () => {
    const req = makeRequest({ cookie: `${ADMIN_COOKIE}=deadbeef` });
    expect(isAuthenticated(req, ADMIN_TOKEN)).toBe(false);
  });

  it('rejects when the cookie is missing but others exist', () => {
    const req = makeRequest({ cookie: 'other=1; session=x' });
    expect(isAuthenticated(req, ADMIN_TOKEN)).toBe(false);
  });

  it('rejects when there is no cookie header at all', () => {
    expect(isAuthenticated(makeRequest({}), ADMIN_TOKEN)).toBe(false);
  });
});

describe('setSessionCookie / clearSessionCookie', () => {
  it('sets an HttpOnly SameSite=Strict cookie with the session token', () => {
    const { res, headers } = makeResponse();
    setSessionCookie(makeRequest({}), res, ADMIN_TOKEN);
    const value = headers['Set-Cookie'];
    expect(value).toMatch(new RegExp(`${ADMIN_COOKIE}=\\d+\\.[0-9a-f]{64}`));
    expect(value).toContain('HttpOnly');
    expect(value).toContain('SameSite=Strict');
    expect(value).toContain('Path=/');
    expect(value).toContain('Max-Age=43200');
    expect(value).not.toContain('Secure');
  });

  it('adds Secure when x-forwarded-proto is https', () => {
    const { res, headers } = makeResponse();
    setSessionCookie(makeRequest({ 'x-forwarded-proto': 'https' }), res, ADMIN_TOKEN);
    expect(headers['Set-Cookie']).toContain('Secure');
  });

  it('adds Secure when req.secure is true and no forwarded proto', () => {
    const { res, headers } = makeResponse();
    setSessionCookie(makeRequest({}, true), res, ADMIN_TOKEN);
    expect(headers['Set-Cookie']).toContain('Secure');
  });

  it('uses the first x-forwarded-proto entry', () => {
    const { res, headers } = makeResponse();
    setSessionCookie(makeRequest({ 'x-forwarded-proto': 'https, http' }), res, ADMIN_TOKEN);
    expect(headers['Set-Cookie']).toContain('Secure');
    const other = makeResponse();
    setSessionCookie(makeRequest({ 'x-forwarded-proto': 'http, https' }), other.res, ADMIN_TOKEN);
    expect(other.headers['Set-Cookie']).not.toContain('Secure');
  });

  it('clears the cookie with empty value and Max-Age=0', () => {
    const { res, headers } = makeResponse();
    clearSessionCookie(makeRequest({}), res);
    const value = headers['Set-Cookie'];
    expect(value).toContain(`${ADMIN_COOKIE}=`);
    expect(value).toContain('Max-Age=0');
    expect(value).toContain('HttpOnly');
  });
});

describe('sameOrigin', () => {
  it('allows sec-fetch-site same-origin or none', () => {
    expect(
      sameOrigin(makeRequest({ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example' })),
    ).toBe(true);
    expect(sameOrigin(makeRequest({ 'sec-fetch-site': 'none' }))).toBe(true);
  });

  it('allows requests without an origin header', () => {
    expect(sameOrigin(makeRequest({ host: 'addon.local' }))).toBe(true);
  });

  it('matches origin host against the host header', () => {
    const req = makeRequest({ origin: 'http://addon.local:7000', host: 'addon.local' });
    expect(sameOrigin(req)).toBe(true);
  });

  it('matches origin host against x-forwarded-host', () => {
    const req = makeRequest({
      origin: 'https://public.example.com',
      host: 'localhost',
      'x-forwarded-host': 'public.example.com',
    });
    expect(sameOrigin(req)).toBe(true);
  });

  it('rejects cross-origin requests', () => {
    const req = makeRequest({ origin: 'https://evil.example', host: 'addon.local' });
    expect(sameOrigin(req)).toBe(false);
  });

  it('rejects unparseable origins', () => {
    const req = makeRequest({ origin: 'not a url', host: 'addon.local' });
    expect(sameOrigin(req)).toBe(false);
  });

  it('normalizes trailing dots and ports on both sides', () => {
    const req = makeRequest({
      origin: 'http://public.example.com.',
      host: 'PUBLIC.EXAMPLE.COM:8080',
    });
    expect(sameOrigin(req)).toBe(true);
  });
});