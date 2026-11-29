import { describe, it, expect } from 'vitest';
import request from 'supertest';
import express from 'express';
import { handleUiCss, handleUiJs, UI_CSS, UI_JS, UI_CSS_VERSION, UI_JS_VERSION } from '../../src/addon/ui/assets.js';

describe('shared UI assets', () => {
  const app = express();
  app.get('/ui/app.css', handleUiCss);
  app.head('/ui/app.css', handleUiCss);
  app.get('/ui/app.js', handleUiJs);
  app.head('/ui/app.js', handleUiJs);

  it('export stable, hashed, dependency-free bundles', () => {
    expect(UI_CSS).toContain('--accent:#a9c2ff');
    expect(UI_CSS).toContain(':root[data-theme="light"]');
    expect(UI_CSS_VERSION).toMatch(/^[0-9a-f]{8}$/);
    expect(UI_CSS).toMatch(/\.switch\{[^}]*min-height:0/);
    expect(UI_CSS).toMatch(/\.help\{[^}]*min-height:0/);
    expect(UI_CSS).toMatch(/\.chip button\{min-height:0/);
    expect(UI_JS).toContain('[data-action]');
    expect(UI_JS_VERSION).toMatch(/^[0-9a-f]{8}$/);
    expect(UI_JS).not.toContain('import ');
  });

  it('serves CSS and JS with immutable cache headers and ETags', async () => {
    for (const route of ['/ui/app.css', '/ui/app.js']) {
      const res = await request(app).get(route);
      expect(res.status).toBe(200);
      expect(res.text.length).toBeGreaterThan(100);
      expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(res.headers.etag).toBeTruthy();
    }
    const css = await request(app).get('/ui/app.css');
    expect(css.headers['content-type']).toContain('text/css');
    expect(css.headers.etag).toBe(`"${UI_CSS_VERSION}"`);
    const js = await request(app).get('/ui/app.js');
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.headers.etag).toBe(`"${UI_JS_VERSION}"`);
  });

  it('initializes against a minimal DOM without throwing', () => {
    const noop = () => undefined;
    const element = {
      setAttribute: noop,
      removeAttribute: noop,
      getAttribute: () => null,
      addEventListener: noop,
      appendChild: noop,
      replaceChildren: noop,
      classList: { toggle: noop },
      style: { setProperty: noop },
      value: '',
      textContent: '',
      hidden: false,
    };
    const doc = {
      documentElement: { ...element, setAttribute: noop },
      body: element,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: noop,
      createElement: () => ({ ...element }),
      cookie: '',
      execCommand: () => true,
      visibilityState: 'visible',
    };
    const win = {
      location: { hash: '', protocol: 'https:' },
      localStorage: { getItem: () => null, setItem: noop },
      addEventListener: noop,
      setTimeout: () => 1,
      clearTimeout: noop,
      setInterval: () => 1,
      clearInterval: noop,
      isSecureContext: true,
    };
    class AbortControllerStub {
      signal = {};
      abort() {}
    }
    const fetchStub = () => Promise.resolve({ json: () => Promise.resolve({}) });
    const run = new Function(
      'window',
      'document',
      'history',
      'navigator',
      'fetch',
      'AbortController',
      'TextEncoder',
      'btoa',
      UI_JS,
    );
    expect(() =>
      run(
        win,
        doc,
        { replaceState: noop, pushState: noop },
        { clipboard: null },
        fetchStub,
        AbortControllerStub,
        TextEncoder,
        (value: string) => value,
      ),
    ).not.toThrow();
  });

  it('supports HEAD and conditional GET', async () => {
    const head = await request(app).head('/ui/app.css');
    expect(head.status).toBe(200);
    expect(head.text).toBeFalsy();
    expect(head.headers['cache-control']).toContain('immutable');

    const conditional = await request(app)
      .get('/ui/app.js')
      .set('If-None-Match', `"${UI_JS_VERSION}"`);
    expect(conditional.status).toBe(304);
    expect(conditional.text).toBeFalsy();
  });
});
