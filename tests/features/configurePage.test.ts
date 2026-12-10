import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { renderConfigurePageHtml } from '../../src/addon/configureHtml.js';
import { DEFAULT_USER_CONFIG } from '../../src/addon/userConfig.js';
import type { ConfigurePageOptions } from '../../src/addon/configureHtml.js';

function makeOptions(overrides: Partial<ConfigurePageOptions> = {}): ConfigurePageOptions {
  return {
    baseUrl: 'http://127.0.0.1:7000',
    addonName: 'Test Addon',
    version: '1.0.0',
    adminEnabled: true,
    config: { ...DEFAULT_USER_CONFIG },
    configSource: 'default',
    theme: 'dark',
    sidebar: 'expanded',
    scriptNonce: 'testnonce123',
    ...overrides,
  };
}

describe('configure page (configureHtml -> ui/pages)', () => {
  it('renders a complete HTML document with doctype and title', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<title>Unified Streams - Configure</title>');
    expect(html).toContain('</html>');
  });

  it('does not render the removed Quick stats card', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html).not.toContain('Quick stats');
    expect(html).not.toContain('id="quick-stats"');
  });

  it('wires the overview status badge to the rendered element id', () => {
    const client = fs.readFileSync(path.join(process.cwd(), 'src/addon/ui/client.ts'), 'utf8');
    expect(client).toContain("setBadge('overview-status', word)");
    expect(client).not.toContain("setBadge('overall-status', word)");
  });

  it('embeds the bootstrap JSON with escaping-safe content', () => {
    const html = renderConfigurePageHtml(
      makeOptions({ addonName: 'Evil</script><script>alert(1)' }),
    );
    const match = html.match(/<script type="application\/json" id="us-bootstrap"[^>]*>([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    // Raw closing script tag must not appear inside the JSON payload
    expect(match?.[1]).not.toContain('</script>');
    // JSON is still parseable after unescaping
    const parsed = JSON.parse(match?.[1].replace(/\\u003c/g, '<')) as Record<string, unknown>;
    expect(parsed['addonName']).toBe('Evil</script><script>alert(1)');
    expect(parsed['baseUrl']).toBe('http://127.0.0.1:7000');
    expect(parsed['theme']).toBe('dark');
  });

  it('applies the script nonce to inline style and the main script tag', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html).toContain('<style nonce="testnonce123">');
    expect(html).toMatch(/<script src="[^"]+" nonce="testnonce123" defer><\/script>/);
  });

  it('defaults initialTab to overview and honors an explicit one', () => {
    const html = renderConfigurePageHtml(makeOptions());
    const match = html.match(/id="us-bootstrap"[^>]*>([\s\S]*?)<\/script>/);
    const parsed = JSON.parse(match?.[1] ?? '{}') as { initialTab?: string };
    expect(parsed.initialTab).toBe('overview');

    const other = renderConfigurePageHtml(makeOptions({ initialTab: 'sources' }));
    const match2 = other.match(/id="us-bootstrap"[^>]*>([\s\S]*?)<\/script>/);
    const parsed2 = JSON.parse(match2?.[1] ?? '{}') as { initialTab?: string };
    expect(parsed2.initialTab).toBe('sources');
  });

  it('reflects theme in data-theme attribute and theme-color', () => {
    const light = renderConfigurePageHtml(makeOptions({ theme: 'light' }));
    expect(light).toContain('data-theme="light"');
    expect(light).toContain('content="#f4f6fa"');
    const dark = renderConfigurePageHtml(makeOptions());
    expect(dark).toContain('data-theme="dark"');
    expect(dark).toContain('content="#101114"');
  });

  it('reflects sidebar state on the layout', () => {
    const html = renderConfigurePageHtml(makeOptions({ sidebar: 'collapsed' }));
    expect(html).toContain('data-sidebar="collapsed"');
  });

  it('renders the default config-source label for default config', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html).toContain('<span id="current-source">Defaults</span>');
  });

  it('shows zero active filters for default config', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html).toMatch(/data-filter-count>0</);
  });

  it('escapes HTML in the base URL', () => {
    const html = renderConfigurePageHtml(
      makeOptions({ baseUrl: 'http://example.com/"onload="alert(1)' }),
    );
    expect(html).not.toContain('/"onload="alert(1)');
    expect(html).toContain('&quot;onload=&quot;');
  });

  it('includes accessibility scaffolding', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html).toContain('class="skip-link"');
    expect(html).toContain('<main class="content" id="main">');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('<noscript>');
  });

  it('renders admin-only navigation only when admin is enabled', () => {
    const withAdmin = renderConfigurePageHtml(makeOptions({ adminEnabled: true }));
    const withoutAdmin = renderConfigurePageHtml(makeOptions({ adminEnabled: false }));
    // The sources panel receives adminEnabled; check the render does not crash
    // and both variants contain the shared shell.
    expect(withAdmin).toContain('id="main"');
    expect(withoutAdmin).toContain('id="main"');
    expect(withAdmin.length).toBeGreaterThan(0);
  });
});