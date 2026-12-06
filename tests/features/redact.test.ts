import { describe, it, expect } from 'vitest';
import {
  sanitizeUrl,
  redactString,
  redactObject,
} from '../../src/core/redact.js';

describe('sanitizeUrl', () => {
  it('strips query strings that may carry tokens', () => {
    expect(sanitizeUrl('https://cdn.example.com/video.mp4?token=abc&sig=xyz')).toBe(
      'https://cdn.example.com/video.mp4?__REDACTED__',
    );
  });

  it('keeps origin and pathname when there is no query', () => {
    expect(sanitizeUrl('https://cdn.example.com/video.mp4')).toBe(
      'https://cdn.example.com/video.mp4',
    );
  });

  it('handles invalid URLs by stripping the query by index', () => {
    expect(sanitizeUrl('not a url?token=secret')).toBe('not a url?__REDACTED__');
    expect(sanitizeUrl('not a url')).toBe('not a url');
  });

  it('handles empty strings', () => {
    expect(sanitizeUrl('')).toBe('');
  });
});

describe('redactString', () => {
  it('redacts bearer tokens', () => {
    expect(redactString('Authorization: Bearer abc.def.ghi')).toContain('[REDACTED]');
    expect(redactString('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def.ghi');
  });

  it('redacts api keys, tokens, passwords and secrets', () => {
    expect(redactString('api_key="sk-12345"')).not.toContain('sk-12345');
    expect(redactString('token=abcdef')).not.toContain('abcdef');
    expect(redactString('password: hunter2')).not.toContain('hunter2');
    expect(redactString('secret=xyz789')).not.toContain('xyz789');
  });

  it('redacts cf_clearance and session id cookies', () => {
    const out = redactString('cf_clearance=ABC123; session_id=DEF456');
    expect(out).not.toContain('ABC123');
    expect(out).not.toContain('DEF456');
  });

  it('leaves ordinary strings untouched', () => {
    expect(redactString('https://example.com/movie.mp4')).toBe('https://example.com/movie.mp4');
  });
});

describe('redactObject', () => {
  it('masks sensitive keys case-insensitively', () => {
    const out = redactObject({
      Password: 'hunter2',
      TOKEN: 'abc',
      Authorization: 'Bearer xyz',
      drm: { kid: 'k1', clearkeys: 'c1' },
    });
    expect(out['Password']).toBe('[REDACTED]');
    expect(out['TOKEN']).toBe('[REDACTED]');
    expect(out['Authorization']).toBe('[REDACTED]');
    expect(out['drm']).toBe('[REDACTED]');
  });

  it('sanitizes url/link keyed values', () => {
    const out = redactObject({
      streamUrl: 'https://cdn.example.com/v.mp4?token=abc',
      infoLink: 'https://site.example/page?id=1',
    });
    expect(out['streamUrl']).toBe('https://cdn.example.com/v.mp4?__REDACTED__');
    expect(out['infoLink']).toBe('https://site.example/page?__REDACTED__');
  });

  it('handles circular references without throwing', () => {
    const obj: Record<string, unknown> = { name: 'x' };
    obj['self'] = obj;
    expect(() => redactObject(obj)).not.toThrow();
    const out = redactObject(obj);
    expect(out['self']).toBe('[Circular]');
  });

  it('passes through primitives and null', () => {
    expect(redactObject(null)).toBeNull();
    expect(redactObject(42)).toBe(42);
    expect(redactObject(true)).toBe(true);
    expect(redactObject('plain')).toBe('plain');
  });

  it('redacts strings nested in arrays', () => {
    const out = redactObject({ items: ['password=abc', 'fine'] });
    const items = out['items'] as string[];
    expect(items[0]).not.toContain('abc');
    expect(items[1]).toBe('fine');
  });

  it('recurses into nested objects', () => {
    const out = redactObject({
      provider: { url: 'https://a.example/x?token=t1', nested: { cookie: 'c=1' } },
    });
    const provider = out['provider'] as Record<string, unknown>;
    expect(provider['url']).toContain('__REDACTED__');
    expect(provider['nested']).toEqual({ cookie: '[REDACTED]' });
  });
});