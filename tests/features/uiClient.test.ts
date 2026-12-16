import { describe, expect, it, vi } from 'vitest';
import { UI_JS } from '../../src/addon/ui/assets.js';

type Listener = (event: { target?: unknown; preventDefault?: () => void }) => void;

class FakeElement {
  tag: string;
  className = '';
  textContent = '';
  innerHTML = '';
  value = '';
  hidden = false;
  disabled = false;
  checked = false;
  options: FakeElement[] = [];
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  style: Record<string, string> = {};
  parent: FakeElement | null = null;
  classList = {
    add: () => undefined,
    remove: () => undefined,
    toggle: () => undefined,
  };

  constructor(tag = 'div') {
    this.tag = tag;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  addEventListener(type: string, listener: Listener): void {
    (this.listeners[type] ??= []).push(listener);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    if (this.tag === 'select' && child.tag === 'option') this.options.push(child);
    return child;
  }

  replaceChildren(...children: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = children;
    for (const child of children) child.parent = this;
    if (this.tag === 'select') this.options = children.filter((child) => child.tag === 'option');
  }

  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
      this.parent.options = this.parent.options.filter((child) => child !== this);
      this.parent = null;
    }
  }

  closest(selector: string): FakeElement | null {
    if (selector === '[data-action]' && this.attributes['data-action']) return this;
    return this.parent ? this.parent.closest(selector) : null;
  }

  querySelector(): null {
    return null;
  }

  querySelectorAll(): FakeElement[] {
    return [];
  }

  focus(): void {}
}

function selectOptions(values: string[]): FakeElement[] {
  return values.map((value) => {
    const option = new FakeElement('option');
    option.value = value;
    return option;
  });
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

function runUi(options: {
  initialTab?: string;
  configSource?: string;
  config?: Record<string, unknown>;
  fetchImpl?: (url: string) => Promise<{ json: () => Promise<unknown> }>;
  setup?: (ensure: (id: string) => FakeElement) => void;
}): {
  elements: Map<string, FakeElement>;
  documentListeners: Record<string, Listener[]>;
  storage: { getItem: () => string | null; setItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };
  ensure: (id: string) => FakeElement;
} {
  const elements = new Map<string, FakeElement>();
  const ensure = (id: string): FakeElement => {
    const existing = elements.get(id);
    if (existing) return existing;
    const element = new FakeElement();
    elements.set(id, element);
    return element;
  };
  options.setup?.(ensure);
  const bootstrap = ensure('us-bootstrap');
  bootstrap.tag = 'script';
  bootstrap.textContent = JSON.stringify({
    baseUrl: 'https://example.test',
    configSource: options.configSource ?? 'default',
    theme: 'dark',
    sidebar: 'expanded',
    initialTab: options.initialTab ?? 'overview',
    config: options.config ?? {},
  });
  const documentListeners: Record<string, Listener[]> = {};
  const documentStub = {
    title: '',
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    getElementById: (id: string) => elements.get(id) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => ({ textContent: text }),
    addEventListener: (type: string, listener: Listener) => {
      (documentListeners[type] ??= []).push(listener);
    },
    cookie: '',
    visibilityState: 'visible',
    execCommand: () => true,
  };
  const storage = {
    getItem: () => null,
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  const windowStub = {
    location: { hash: '', protocol: 'https:' },
    localStorage: storage,
    addEventListener: () => undefined,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    setInterval: () => 1,
    clearInterval: () => undefined,
    isSecureContext: true,
  };
  class AbortControllerStub {
    signal = {};
    abort(): void {}
  }
  const fetchImpl = options.fetchImpl ?? (async () => ({ json: async () => ({}) }));
  const run = new Function(
    'window', 'document', 'history', 'navigator', 'fetch', 'AbortController', 'TextEncoder', 'btoa', UI_JS,
  ) as (...args: unknown[]) => void;
  run(
    windowStub,
    documentStub,
    { replaceState: () => undefined, pushState: () => undefined },
    { clipboard: null },
    fetchImpl,
    AbortControllerStub,
    TextEncoder,
    (value: string) => value,
  );
  return { elements, documentListeners, storage, ensure };
}

describe('dashboard client behavior', () => {
  it('shows a catalog outage instead of an empty provider list', async () => {
    const harness = runUi({
      initialTab: 'sources',
      setup: (ensure) => {
        ensure('catalog-results');
        ensure('catalog-count');
      },
      fetchImpl: async (url: string) => {
        if (url === '/api/providers/catalog') {
          return { json: async () => ({ ok: false, error: 'unavailable', fleets: [] }) };
        }
        return {
          json: async () => ({
            status: 'ok',
            checkedAt: new Date().toISOString(),
            components: [],
            providers: { total: 0, stats: [] },
          }),
        };
      },
    });
    const catalogResults = harness.ensure('catalog-results');
    await flush();

    const alert = catalogResults.children.find((child) => child.getAttribute('role') === 'alert');
    expect(alert?.textContent).toContain('Provider catalog unavailable');
    expect(catalogResults.children.some((child) => child.textContent === 'No providers available')).toBe(false);
  });

  it('keeps an imported non-preset resolution visible and saves later edits', () => {
    const resolutions = ['', '240', '360', '480', '576', '720', '1080', '1440', '2160', '4320'];
    const harness = runUi({
      initialTab: 'filters',
      config: { minRes: 540 },
      setup: (ensure) => {
        ensure('minRes').tag = 'select';
        ensure('minRes').options = selectOptions(resolutions);
        ensure('maxRes').tag = 'select';
        ensure('maxRes').options = selectOptions(resolutions);
        ensure('includeUnknownRes');
        ensure('current-source');
      },
    });
    const minRes = harness.ensure('minRes');
    const maxRes = harness.ensure('maxRes');
    const includeUnknownRes = harness.ensure('includeUnknownRes');
    const currentSource = harness.ensure('current-source');

    expect(minRes.value).toBe('540');
    const custom = minRes.options.find((option) => option.value === '540');
    expect(custom?.textContent).toBe('540p');
    expect(includeUnknownRes.disabled).toBe(false);
    expect(currentSource.textContent).toBe('Defaults');

    const qualityTrigger = new FakeElement('button');
    qualityTrigger.setAttribute('data-action', 'quality-toggle');
    qualityTrigger.setAttribute('data-quality', 'cam');
    harness.documentListeners.click?.[0]?.({ target: qualityTrigger, preventDefault: () => undefined });
    expect(minRes.value).toBe('540');
    expect(minRes.options.some((option) => option.value === '540')).toBe(true);
    expect(currentSource.textContent).toBe('Saved in this browser');

    maxRes.value = '720';
    for (const listener of maxRes.listeners.input ?? []) listener({ target: maxRes });
    expect(minRes.value).toBe('540');
  });

  it('reports reset-all on Overview and clears the source label', async () => {
    const resolutions = ['', '240', '360', '480', '576', '720', '1080', '1440', '2160', '4320'];
    const harness = runUi({
      initialTab: 'overview',
      configSource: 'url',
      config: { minRes: 1080 },
      setup: (ensure) => {
        ensure('current-source');
        ensure('overview-install-status');
        ensure('install-status');
        ensure('minRes').tag = 'select';
        ensure('minRes').options = selectOptions(resolutions);
        ensure('maxRes').tag = 'select';
        ensure('maxRes').options = selectOptions(resolutions);
      },
      fetchImpl: async () => ({
        json: async () => ({
          status: 'ok',
          checkedAt: new Date().toISOString(),
          components: [],
          providers: { total: 0, stats: [] },
        }),
      }),
    });
    const currentSource = harness.ensure('current-source');
    const overviewStatus = harness.ensure('overview-install-status');
    const installStatus = harness.ensure('install-status');
    const minRes = harness.ensure('minRes');
    await flush();
    expect(currentSource.textContent).toBe('From this link');

    const trigger = new FakeElement('button');
    trigger.setAttribute('data-action', 'reset-all');
    const handler = harness.documentListeners.click?.[0];
    expect(handler).toBeDefined();
    handler?.({ target: trigger, preventDefault: () => undefined });

    expect(harness.storage.removeItem).toHaveBeenCalled();
    expect(currentSource.textContent).toBe('Defaults');
    expect(overviewStatus.textContent).toBe('All settings restored to defaults.');
    expect(installStatus.textContent).toBe('All settings restored to defaults.');
    expect(minRes.value).toBe('');
  });

  it('shows an unavailable provider panel when health fails', async () => {
    const harness = runUi({
      initialTab: 'providers',
      setup: (ensure) => {
        ensure('providers-list');
        ensure('providers-count');
        ensure('providers-updated');
      },
      fetchImpl: async () => { throw new Error('offline'); },
    });
    const list = harness.ensure('providers-list');
    const count = harness.ensure('providers-count');
    const updated = harness.ensure('providers-updated');
    await flush();

    expect(count.textContent).toBe('Unavailable');
    expect(updated.textContent).toBe('Live status unavailable');
    expect(list.innerHTML).toContain('Live provider status unavailable');
  });
});
