import { describe, it, expect, vi } from 'vitest';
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
    expect(UI_CSS).toMatch(/\.chip-button\[aria-pressed="true"\]/);
    expect(UI_CSS).toMatch(/@media \(pointer:coarse\)\{input,select,textarea\{min-height:44px;font-size:16px\}/);
    expect(UI_CSS).toMatch(/@media \(pointer:coarse\)\{\.url-field input\{font-size:16px\}\}/);
    expect(UI_CSS).not.toMatch(/\.grid\{/);
    expect(UI_CSS).toMatch(/\.grid-4\{[^}]*repeat\(4/);
    expect(UI_JS).toContain('[data-action]');
    expect(UI_JS).toContain('SORT_OPTIONS');
    expect(UI_JS).toContain("sortBy");
    expect(UI_JS).not.toContain('\n');
    expect(UI_JS).toContain('[&<>\\x22\\x27]');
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

  it('keeps saved settings when a config-bearing URL is prefilled', () => {
    const setItem = vi.fn();
    const element = {
      setAttribute() {},
      removeAttribute() {},
      getAttribute: () => null,
      addEventListener() {},
      appendChild() {},
      replaceChildren() {},
      classList: { add() {}, remove() {}, toggle() {} },
      style: {},
      value: '',
      textContent: '',
      hidden: false,
      options: [],
    };
    const bootstrap = {
      ...element,
      textContent: JSON.stringify({
        baseUrl: 'https://example.test',
        configSource: 'url',
        theme: 'dark',
        sidebar: 'expanded',
        initialTab: 'overview',
        config: {
          v: 2, minRes: 1080, maxRes: null, maxSizeGB: null,
          subtitleMode: 'all', subtitleLangs: [], backends: ['sa7', 'nuvio', 'vega'],
        },
      }),
    };
    const doc = {
      title: '',
      documentElement: { ...element },
      body: { ...element },
      getElementById: (id: string) => (id === 'us-bootstrap' ? bootstrap : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ ...element }),
      createTextNode: (text: string) => ({ textContent: text }),
      addEventListener() {},
      cookie: '',
      visibilityState: 'visible',
      execCommand: () => true,
    };
    const win = {
      location: { hash: '', protocol: 'https:' },
      localStorage: {
        getItem: () => JSON.stringify({
          v: 2, minRes: null, maxRes: 720, maxSizeGB: null,
          subtitleMode: 'all', subtitleLangs: [], backends: ['vega'],
        }),
        setItem,
      },
      addEventListener() {},
      setTimeout: (callback: () => void) => {
        callback();
        return 1;
      },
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
      win,
      doc,
      { replaceState() {}, pushState() {} },
      { clipboard: null },
      () => Promise.resolve({ json: () => Promise.resolve({}) }),
      AbortControllerStub,
      TextEncoder,
      (value: string) => value,
    );

    expect(setItem).not.toHaveBeenCalled();
  });

  it('opens the bootstrap tab and keeps removed status panels hidden', async () => {
    interface NodeStub {
      tag: string;
      className: string;
      textContent: string;
      hidden: boolean;
      value: string;
      children: NodeStub[];
      attributes: Record<string, string>;
      setAttribute(name: string, value: string): void;
      getAttribute(name: string): string | null;
      removeAttribute(name: string): void;
      appendChild(child: NodeStub): void;
      replaceChildren(...children: NodeStub[]): void;
      addEventListener(): void;
      classList: { add(): void; remove(): void; toggle(): void };
      closest(): null;
      querySelector(): null;
      style: Record<string, string>;
      options: Array<{ value: string }>;
    }
    const makeNode = (tag = 'div'): NodeStub => ({
      tag,
      className: '',
      textContent: '',
      hidden: false,
      value: '',
      children: [],
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      appendChild(child) {
        this.children.push(child);
      },
      replaceChildren(...children) {
        this.children = children;
      },
      addEventListener() {},
      classList: { add() {}, remove() {}, toggle() {} },
      closest: () => null,
      querySelector: () => null,
      style: {},
      options: [],
    });
    const overviewPanel = makeNode('section');
    overviewPanel.setAttribute('data-panel', 'overview');
    const statusPanel = makeNode('section');
    statusPanel.setAttribute('data-panel', 'status');
    statusPanel.hidden = true;
    const statusRows = makeNode('tbody');
    const bootstrap = makeNode('script');
    bootstrap.textContent = JSON.stringify({
      baseUrl: 'https://example.test',
      configSource: 'default',
      theme: 'dark',
      sidebar: 'expanded',
      initialTab: 'overview',
      config: {
        v: 2, minRes: null, maxRes: null, maxSizeGB: null,
        subtitleMode: 'all', subtitleLangs: [], backends: ['sa7', 'nuvio', 'vega'],
      },
    });
    const elements = new Map<string, NodeStub>([
      ['us-bootstrap', bootstrap],
      ['status-rows', statusRows],
    ]);
    const doc = {
      title: '',
      documentElement: makeNode(),
      body: makeNode(),
      getElementById: (id: string) => elements.get(id) ?? null,
      querySelector: () => null,
      querySelectorAll: (selector: string) =>
        selector === '[data-panel]' ? [overviewPanel, statusPanel] : [],
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      addEventListener() {},
      cookie: '',
      visibilityState: 'visible',
      execCommand: () => true,
    };
    const win = {
      location: { hash: '', protocol: 'https:' },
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
    const report = {
      status: 'ok',
      checkedAt: new Date().toISOString(),
      metrics: { requests: 100, cacheHits: 50 },
      providers: {
        total: 1,
        stats: [{
          component: 'sa7',
          id: 'p1',
          state: 'closed',
          calls: 2,
          ok: 2,
          empty: 0,
          errors: 0,
          timeouts: 0,
          responseRate: 0.95,
          yieldRate: 0.5,
          avgMs: 12,
          lastError: null,
        }],
      },
      components: [],
    };
    new Function(
      'window', 'document', 'history', 'navigator', 'fetch', 'AbortController', 'TextEncoder', 'btoa', UI_JS,
    )(
      win,
      doc,
      { replaceState() {}, pushState() {} },
      { clipboard: null },
      () => Promise.resolve({ json: () => Promise.resolve(report) }),
      AbortControllerStub,
      TextEncoder,
      (value: string) => value,
    );
    for (let index = 0; index < 6; index += 1) await Promise.resolve();

    expect(overviewPanel.hidden).toBe(false);
    expect(statusPanel.hidden).toBe(true);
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
