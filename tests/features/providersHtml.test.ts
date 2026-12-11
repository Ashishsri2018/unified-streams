import { describe, expect, it } from 'vitest';
import { renderConfigurePageHtml, type ConfigurePageOptions } from '../../src/addon/configureHtml.js';
import { DEFAULT_USER_CONFIG } from '../../src/addon/userConfig.js';

function makeOptions(overrides: Partial<ConfigurePageOptions> = {}): ConfigurePageOptions {
  return {
    baseUrl: 'http://127.0.0.1:7000',
    addonName: 'Unified Streams',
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

describe('working providers panel (dashboard tab)', () => {
  it('renders the panel and sidebar tab inside the dashboard shell', () => {
    const html = renderConfigurePageHtml(makeOptions({ initialTab: 'providers' }));

    expect(html).toContain('id="panel-providers"');
    expect(html).toContain('data-panel="providers"');
    expect(html).toContain('id="providers-list"');
    expect(html).toContain('id="providers-count"');
    expect(html).toContain('id="providers-updated"');
    expect(html).toContain('data-action="providers-refresh"');
    expect(html).toContain('data-tab="providers"');
    expect(html).toContain('>Working providers</span>');
    expect(html).toContain('"initialTab":"providers"');
    // Sidebar stays the dashboard sidebar: Working providers is a tab, not a page navigation.
    expect(html).not.toContain('href="/providers"');
    expect(html).toContain('class="sidebar"');
  });

  it('keeps the panel hidden by default on the overview tab', () => {
    const html = renderConfigurePageHtml(makeOptions());
    expect(html).toContain('id="panel-providers"');
    expect(html).toContain('"initialTab":"overview"');
  });

  it('renders without fleet labels in the panel markup', () => {
    const html = renderConfigurePageHtml(makeOptions({ initialTab: 'providers' }));
    const panelStart = html.indexOf('id="panel-providers"');
    const panelEnd = html.indexOf('</section>', panelStart);
    const panel = html.slice(panelStart, panelEnd === -1 ? undefined : panelEnd);
    expect(panel).not.toMatch(/\b(nuvio|vega|sa7)\b/i);
  });
});
