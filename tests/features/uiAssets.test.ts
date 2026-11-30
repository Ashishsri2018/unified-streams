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

  it('enables unknown-value switches when resolution or size is set', () => {
    type Listener = (event: { target?: unknown }) => void;
    interface StubElement {
      value: string;
      textContent: string;
      disabled: boolean;
      hidden: boolean;
      options: Array<{ value: string }>;
      listeners: Record<string, Listener[]>;
      setAttribute(name: string, value: string): void;
      removeAttribute(name: string): void;
      getAttribute(name: string): string | null;
      addEventListener(type: string, listener: Listener): void;
      appendChild(child: unknown): void;
      replaceChildren(): void;
      classList: { add(): void; remove(): void; toggle(): void };
      querySelector(): null;
      closest(): null;
      style: Record<string, string>;
    }
    const makeElement = (): StubElement => ({
      value: '',
      textContent: '',
      disabled: false,
      hidden: false,
      options: [],
      listeners: {},
      setAttribute() {},
      removeAttribute() {},
      getAttribute: () => null,
      addEventListener(type, listener) {
        (this.listeners[type] ??= []).push(listener);
      },
      appendChild() {},
      replaceChildren() {},
      classList: { add() {}, remove() {}, toggle() {} },
      querySelector: () => null,
      closest: () => null,
      style: {},
    });
    const ids = [
      'us-bootstrap', 'minRes', 'maxRes', 'maxSizeGB', 'subtitleLangs',
      'includeUnknownRes', 'includeUnknownSize', 'includeUnknownSubtitleLang',
      'language-editor', 'language-chips',
    ];
    const elements = new Map<string, StubElement>(ids.map((id) => [id, makeElement()]));
    elements.get('us-bootstrap')!.textContent = JSON.stringify({
      baseUrl: 'https://example.test',
      configSource: 'default',
      theme: 'dark',
      sidebar: 'expanded',
      config: {
        v: 2, minRes: null, maxRes: null, maxSizeGB: null,
        subtitleMode: 'all', subtitleLangs: [], backends: ['sa7', 'nuvio', 'vega'],
      },
    });
    const doc = {
      title: '',
      documentElement: makeElement(),
      body: makeElement(),
      getElementById: (id: string) => elements.get(id) ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeElement(),
      createTextNode: (text: string) => ({ textContent: text }),
      addEventListener() {},
      cookie: '',
      visibilityState: 'visible',
      execCommand: () => true,
    };
    const win = {
      location: { hash: '#filters', protocol: 'https:' },
      localStorage: { getItem: () => null, setItem: () => undefined },
      addEventListener() {},
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      isSecureContext: true,
    };
    class AbortControllerStub {
      signal = {};
      abort() {}
    }
    new Function(
      'window', 'document', 'history', 'navigator', 'fetch', 'AbortController', 'TextEncoder', 'btoa', UI_JS,
    )(
      win, doc, { replaceState() {}, pushState() {} }, { clipboard: null },
      () => Promise.resolve({ json: () => Promise.resolve({}) }), AbortControllerStub, TextEncoder, (value: string) => value,
    );

    const unknownRes = elements.get('includeUnknownRes')!;
    const unknownSize = elements.get('includeUnknownSize')!;
    expect(unknownRes.disabled).toBe(true);
    expect(unknownSize.disabled).toBe(true);

    const minRes = elements.get('minRes')!;
    minRes.value = '720';
    for (const listener of minRes.listeners.input ?? []) listener({ target: minRes });
    expect(unknownRes.disabled).toBe(false);

    const maxSize = elements.get('maxSizeGB')!;
    maxSize.value = '5';
    for (const listener of maxSize.listeners.input ?? []) listener({ target: maxSize });
    expect(unknownSize.disabled).toBe(false);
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
