import { UI_CRITICAL_CSS, UI_CSS_URL, UI_JS_URL } from './assets.js';
import { serializeBootstrap, type UiBootstrap, type UiTab } from './bootstrap.js';
import { DEFAULT_USER_CONFIG, type UserConfig } from '../userConfig.js';
import { SOURCE_QUALITY_LABELS, SOURCE_QUALITY_OPTIONS, STREAM_SORT_LABELS, STREAM_SORT_OPTIONS } from '../filters.js';
import { activeFilterCount, configSummary } from './shared.js';

export interface ConfigurePageOptions {
  baseUrl: string;
  addonName: string;
  version: string;
  adminEnabled: boolean;
  config: UserConfig;
  configSource: 'default' | 'url';
  theme: 'dark' | 'light';
  sidebar: 'expanded' | 'collapsed';
  scriptNonce: string;
  initialTab?: UiTab;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function helpTip(id: string, label: string, text: string): string {
  return `<span class="help-wrap"><button type="button" class="help" data-action="tip" aria-describedby="tip-${id}" aria-expanded="false" aria-label="${escapeHtml(label)}">?</button><span role="tooltip" class="tooltip" id="tip-${id}">${escapeHtml(text)}</span></span>`;
}

const ICONS = `<svg class="icon-sprite" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <symbol id="i-overview" viewBox="0 0 24 24"><path d="M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm10 0h6v-9h-6v9Zm0-16v5h6V4h-6Z" fill="currentColor"/></symbol>
  <symbol id="i-sources" viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 2c1.5 0 2.8.6 3.8 1.5L14 9.4a5 5 0 0 0-4 0l-1.8-2.9A9 9 0 0 1 12 5Zm-7 7c0-1 .2-2 .6-2.9l2.6 1.6a5 5 0 0 0 0 2.6l-2.6 1.6A7 7 0 0 1 5 12Zm7 7c-1.5 0-2.9-.6-3.9-1.6l2.6-1.6a5 5 0 0 0 2.6 0l2.6 1.6A7 7 0 0 1 12 19Zm5.4-3.7 2.6-1.6c-.4.9-.6 1.9-.6 2.9 0 1 .2 2 .6 2.9l-2.6-1.6a5 5 0 0 0 0-2.6Z" fill="currentColor"/></symbol>
  <symbol id="i-filters" viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></symbol>
  <symbol id="i-install" viewBox="0 0 24 24"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 18h14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></symbol>
  <symbol id="i-providers" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none"/></symbol>
  <symbol id="i-status" viewBox="0 0 24 24"><path d="M3 12h4l3-7 4 14 3-7h4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></symbol>
  <symbol id="i-theme" viewBox="0 0 24 24"><path d="M12 4a8 8 0 1 0 8 8 6 6 0 0 1-8-8Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" fill="none"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></symbol>
  <symbol id="i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></symbol>
  <symbol id="i-collapse" viewBox="0 0 24 24"><path d="m14 6-6 6 6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></symbol>
</svg>`;

function icon(name: string, className = 'nav-icon'): string {
  return `<svg class="${className}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function navItems(adminEnabled: boolean, version: string): string {
  const items: Array<{ tab: UiTab; label: string; icon: string; badge: string }> = [
    { tab: 'overview', label: 'Overview', icon: 'overview', badge: '' },
    { tab: 'sources', label: 'Sources', icon: 'sources', badge: '<span class="nav-badge" data-source-count>3/3</span>' },
    { tab: 'filters', label: 'Filters', icon: 'filters', badge: '<span class="nav-badge" data-filter-count>0</span>' },
    { tab: 'install', label: 'Install', icon: 'install', badge: '' },
    { tab: 'providers', label: 'Working providers', icon: 'providers', badge: '' },
  ];
  const links = items
    .map(
      (item) => `<li><a class="nav-link" href="#${item.tab}" data-action="nav" data-tab="${item.tab}"${
        item.tab === 'overview' ? ' aria-current="page"' : ''
      }>${icon(item.icon)}<span class="nav-label">${item.label}</span>${item.badge}</a></li>`,
    )
    .join('');
  const pageLinks = `${
    adminEnabled ? `<li><a class="nav-link" href="/admin">${icon('status')}<span class="nav-label">Admin</span></a></li>` : ''
  }`;
  return `<div class="nav-group-label">Configure</div>
  <ul class="nav-list">${links}${pageLinks}</ul>
  <div class="sidebar-footer">
    <div class="sidebar-version">v${escapeHtml(version)}</div>
  </div>`;
}

function sidebar(options: ConfigurePageOptions): string {
  return `<aside class="sidebar" id="sidebar" aria-label="Dashboard navigation">
    <div class="sidebar-head">
      <img class="brand-logo" src="${escapeHtml(options.baseUrl)}/logo.png" alt="">
      <div class="brand-copy">
        <span class="brand-name">${escapeHtml(options.addonName)}</span>
        <span class="brand-sub">Addon dashboard</span>
      </div>
      <button type="button" class="btn btn-icon btn-ghost" data-action="collapse" aria-expanded="${
        options.sidebar === 'expanded' ? 'true' : 'false'
      }" aria-controls="sidebar" aria-label="Collapse sidebar" title="Collapse sidebar">
        <span class="collapse-icon">${icon('collapse', 'nav-icon')}</span>
      </button>
    </div>
    ${navItems(options.adminEnabled, options.version)}
  </aside>`;
}

function topbar(): string {
  return `<header class="topbar">
    <div class="topbar-inner">
      <button type="button" class="btn btn-icon btn-ghost" data-action="open-drawer" aria-label="Open navigation" aria-expanded="false">${icon('menu', 'nav-icon')}</button>
      <div class="topbar-copy">
        <h1 id="page-title">Overview</h1>
        <p class="topbar-sub" id="page-subtitle">Three fleets, one stream gateway.</p>
      </div>
      <div class="topbar-actions">
        <span class="status-pill" id="health-pill"><span class="badge-dot" aria-hidden="true"></span><span>Unknown</span></span>
        <button type="button" class="btn btn-icon" data-action="theme" aria-label="Switch to light theme" aria-pressed="false" title="Switch to light theme">${icon('theme', 'nav-icon')}</button>
        <button type="button" class="btn btn-primary" data-action="install-dialog"><span class="btn-label">Install</span></button>
      </div>
    </div>
  </header>`;
}

function panelHead(id: string, title: string, subtitle: string, meta = '', actions = ''): string {
  return `<div class="panel-head">
    <div><h2 id="${id}">${title}</h2><p class="panel-sub">${subtitle}</p></div>
    ${meta ? `<span class="panel-meta">${meta}</span>` : ''}
    ${actions}
  </div>`;
}

function overviewPanel(): string {
  return `<section class="panel" id="panel-overview" data-panel="overview" aria-labelledby="overview-heading">
    ${panelHead('overview-heading', 'Overview', 'Is the addon healthy, what is configured, and how do I install it?')}
    <div class="panel-stack">
      <div class="card">
        <div class="card-head">
          <div class="card-title"><span class="badge" id="overview-status"><span class="badge-dot" aria-hidden="true"></span><span>Unknown</span></span><span class="card-meta" id="overview-checked">Checking health...</span></div>
          <span class="card-meta" id="overview-version"></span>
        </div>
      </div>
      <div class="grid-4">
        <a class="card kpi kpi-link" href="#sources" data-action="nav" data-tab="sources"><span class="kpi-label">Fleets online</span><strong class="kpi-value" id="kpi-fleets" aria-label="Fleets selected">3/3</strong><span class="kpi-hint" id="kpi-fleets-hint">SA7, Nuvio, Vega</span></a>
        <a class="card kpi kpi-link" href="#sources" data-action="nav" data-tab="sources"><span class="kpi-label">Providers reporting</span><strong class="kpi-value" id="kpi-providers">Unavailable</strong><span class="kpi-hint" id="kpi-providers-hint">Loading health data</span></a>
        <a class="card kpi kpi-link" href="#filters" data-action="nav" data-tab="filters"><span class="kpi-label">Active filters</span><strong class="kpi-value" id="kpi-filters">0 active</strong><span class="kpi-hint">Resolution, size, subtitles</span></a>
        <a class="card kpi kpi-link" href="#install" data-action="nav" data-tab="install"><span class="kpi-label">Install readiness</span><strong class="kpi-value" id="kpi-ready">Ready for Stremio</strong><span class="kpi-hint">At least one fleet required</span></a>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Install in Stremio</h3><p class="card-sub">Your choices are encoded in the link below.</p></div></div>
        <ul class="filter-list" id="config-summary" aria-live="polite"></ul>
        <div class="url-field"><label class="sr-only" for="overview-manifest">Manifest URL</label><input type="text" id="overview-manifest" data-manifest-field readonly></div>
        <div class="card-actions">
          <button type="button" class="btn btn-primary" data-action="install-dialog">Install in Stremio</button>
          <button type="button" class="btn" data-action="copy">Copy link</button>
          <a class="btn" id="open-manifest" data-manifest-link target="_blank" rel="noopener noreferrer">Open manifest</a>
          <button type="button" class="btn btn-ghost" data-action="reset-all">Reset defaults</button>
        </div>
        <p class="inline-status" id="overview-install-status" role="status"></p>
      </div>
    </div>
  </section>`;
}

function fleetCard(fleet: string, description: string): string {
  return `<div class="card" data-fleet="${fleet}">
    <div class="card-head">
      <div><h3>${fleet.toUpperCase()}</h3><p class="card-sub">${description}</p></div>
      <button type="button" class="switch" id="fleet-switch-${fleet}" role="switch" aria-checked="true" aria-label="Enable ${fleet.toUpperCase()}" data-action="switch" data-config="fleet:${fleet}"></button>
    </div>
    <div class="card-meta"><span class="badge" data-fleet-status="${fleet}">Unknown</span> <span data-fleet-latency="${fleet}">-</span></div>
    <p class="card-meta">Snapshot <span class="mono" data-fleet-snapshot="${fleet}">-</span> · <span data-fleet-updater="${fleet}">Updater: -</span></p>
    <p class="inline-status is-error" id="fleet-note-${fleet}" role="status"></p>
  </div>`;
}

function sourcesPanel(adminEnabled: boolean): string {
  return `<section class="panel" id="panel-sources" data-panel="sources" aria-labelledby="sources-heading" hidden>
    ${panelHead('sources-heading', 'Sources', 'Choose which provider fleets answer stream requests.', '<span class="panel-meta" data-source-count>3/3</span>')}
    <div class="panel-stack">
      <div class="grid-3">
        ${fleetCard('sa7', 'Native scraper fleet with fast catalog refreshes.')}
        ${fleetCard('nuvio', 'Community provider fleet with broad coverage.')}
        ${fleetCard('vega', 'Secondary fleet for additional sources.')}
      </div>
      <div class="card">
        <div class="card-head">
          <div><h3>Providers</h3><p class="card-sub">Read-only catalog from the configured fleets.</p></div>
          <span class="card-meta" id="catalog-count"></span>
        </div>
        <div class="search-bar">
          <label class="sr-only" for="catalog-search">Search providers</label>
          <input type="search" class="search-input" id="catalog-search" placeholder="Search name, ID, or type...">
          <button type="button" class="btn btn-sm" data-action="catalog-retry">Retry</button>
        </div>
        <div id="catalog-results" aria-live="polite" aria-busy="false">
          <div class="skeleton skeleton-row" aria-hidden="true"></div>
          <div class="skeleton skeleton-row" aria-hidden="true"></div>
          <div class="skeleton skeleton-row" aria-hidden="true"></div>
        </div>
      </div>
      <p class="card-note">Provider availability is managed by the server. Fleet selection is included in your install link.${
        adminEnabled ? ' <a href="/admin">Manage providers in Admin</a>.' : ''
      }</p>
    </div>
  </section>`;
}

function resolutionOptions(values: number[], labels: string[]): string {
  return `<option value="">Any</option>${values
    .map((value, index) => `<option value="${value}">${labels[index]}</option>`)
    .join('')}`;
}

function filtersPanel(): string {
  return `<section class="panel" id="panel-filters" data-panel="filters" aria-labelledby="filters-heading" hidden>
    ${panelHead(
      'filters-heading',
      'Stream filters',
      'Filters remove streams. Defaults keep everything.',
      '',
      '<button type="button" class="btn btn-ghost" data-action="reset-filters">Reset filters</button>',
    )}
    <div class="panel-stack">
      <div class="card">
        <div class="card-head"><div class="card-title"><h3>Resolution</h3>${helpTip('res', 'How resolution filters work', 'A 720p maximum keeps 720p and lower. Unknown resolution is kept only when the matching toggle is on.')}</div></div>
        <div class="chip-row filter-chips" role="group" aria-label="Resolution presets">
          <button type="button" class="chip chip-button" data-action="preset" data-preset="any" aria-pressed="true">Any</button>
          <button type="button" class="chip chip-button" data-action="preset" data-preset="720" aria-pressed="false">720p+</button>
          <button type="button" class="chip chip-button" data-action="preset" data-preset="1080" aria-pressed="false">1080p+</button>
          <button type="button" class="chip chip-button" data-action="preset" data-preset="2160" aria-pressed="false">4K only</button>
          <button type="button" class="chip chip-button" data-action="preset" data-preset="custom" aria-pressed="false">Custom</button>
        </div>
        <div class="field-grid field-grid-spaced">
          <div class="field"><label for="minRes">Minimum resolution</label><select id="minRes">${resolutionOptions(
            [240, 360, 480, 576, 720, 1080, 1440, 2160, 4320],
            ['240p', '360p', '480p', '576p', '720p', '1080p', '1440p (2K)', '2160p (4K)', '4320p (8K)'],
          )}</select></div>
          <div class="field"><label for="maxRes">Maximum resolution</label><select id="maxRes">${resolutionOptions(
            [240, 360, 480, 576, 720, 1080, 1440, 2160, 4320],
            ['240p', '360p', '480p', '576p', '720p', '1080p', '1440p (2K)', '2160p (4K)', '4320p (8K)'],
          )}</select></div>
        </div>
        <p class="field-help">A 720p maximum keeps 720p and lower. Set both fields to the same value for one resolution only.</p>
        <div class="switch-row">
          <div class="switch-copy"><strong>Include unknown resolution</strong><span>Available when a resolution limit is set.</span></div>
          <button type="button" class="switch" id="includeUnknownRes" role="switch" aria-checked="true" aria-label="Include unknown resolution" data-action="switch" data-config="includeUnknownRes"></button>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title"><h3>File size</h3>${helpTip('size', 'How the size limit works', 'Limits apply to the reported file size. Streams without a known size are kept only when the matching toggle is on.')}</div></div>
        <div class="field"><label for="maxSizeGB">Maximum size (GB)</label><input type="number" id="maxSizeGB" min="0.1" max="1024" step="0.1" inputmode="decimal" placeholder="No limit" aria-describedby="size-help"></div>
        <p class="field-help" id="size-help">Maximum 1024 GB. Invalid values block the install link.</p>
        <div class="switch-row">
          <div class="switch-copy"><strong>Include unknown size</strong><span>Available when a size limit is set.</span></div>
          <button type="button" class="switch" id="includeUnknownSize" role="switch" aria-checked="true" aria-label="Include unknown file size" data-action="switch" data-config="includeUnknownSize"></button>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title"><h3>Source quality</h3>${helpTip('quality', 'How source quality filtering works', 'Hides streams whose name or title carries a recording-source tag (CAM, HDTC, TS, ...). Streams without any tag are always kept.')}</div></div>
        <div class="chip-row filter-chips" role="group" aria-label="Excluded source qualities">
          ${SOURCE_QUALITY_OPTIONS.map(
            (tag) => `<button type="button" class="chip chip-button" data-action="quality-toggle" data-quality="${tag}" aria-pressed="false">${SOURCE_QUALITY_LABELS[tag]}</button>`,
          ).join('')}
        </div>
        <p class="field-help">Selected tags are hidden from your results. With nothing selected every source is kept (CAM/TS streams still sort last). Tags are matched in each stream&apos;s quality, name, title and description text.</p>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title"><h3>Sorting</h3>${helpTip('sort', 'How stream sorting works', 'Chooses the order of the streams that survived filtering. Streams with an unknown resolution or size stay at the end.')}</div></div>
        <div class="field"><label for="sortBy">Stream order</label><select id="sortBy">${STREAM_SORT_OPTIONS.map(
          (value) => `<option value="${value}">${STREAM_SORT_LABELS[value]}</option>`,
        ).join('')}</select></div>
        <p class="field-help">Sorting changes playback order only; it does not remove streams.</p>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title"><h3>Subtitles</h3>${helpTip('subs', 'How subtitle filtering works', 'Only attached subtitle tracks are filtered. Streams are never removed because of subtitles.')}</div></div>
        <div class="segmented" role="radiogroup" aria-label="Subtitle mode">
          <label><input type="radio" name="subtitle-mode" value="all" checked><span>All tracks</span></label>
          <label><input type="radio" name="subtitle-mode" value="languages"><span>Languages</span></label>
          <label><input type="radio" name="subtitle-mode" value="none"><span>None</span></label>
        </div>
        <div class="field field-spaced" id="language-editor" hidden>
          <label for="subtitleLangs">Preferred languages</label>
          <div class="url-field"><input type="text" id="subtitleLangs" placeholder="e.g. en, es, hi"><button type="button" class="btn btn-sm" data-action="add-lang">Add</button></div>
          <div class="chip-row" id="language-chips" aria-label="Selected languages"></div>
          <div class="chip-row filter-chips" aria-label="Language suggestions">
            ${['en', 'es', 'fr', 'de', 'hi', 'ja', 'ko', 'pt', 'ru', 'ar', 'zh', 'it']
              .map((lang) => `<button type="button" class="chip chip-button" data-action="add-lang" data-lang="${lang}">+ ${lang}</button>`)
              .join('')}
          </div>
          <p class="field-help">Matching accepts codes (<code>en</code>, <code>eng</code>, <code>en-us</code>) and names (<code>English</code>). Max 20 languages.</p>
        </div>
        <p class="field-help">Attached subtitle tracks are filtered to your selected languages. Streams are never removed because of subtitles, and embedded audio/subtitles within video containers are passed through unchanged. This addon does not provide a separate subtitles resource.</p>
        <div class="switch-row">
          <div class="switch-copy"><strong>Include tracks with unknown language</strong><span>Available when languages are selected.</span></div>
          <button type="button" class="switch" id="includeUnknownSubtitleLang" role="switch" aria-checked="true" aria-label="Include unknown subtitle language" data-action="switch" data-config="includeUnknownSubtitleLang"></button>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Active filters</h3><p class="card-sub">A summary of the current configuration.</p></div><span class="card-meta"><span data-filter-count>0</span> active</span></div>
        <ul class="filter-list" id="active-filters"></ul>
      </div>
    </div>
  </section>`;
}

function installPanel(): string {
  return `<section class="panel" id="panel-install" data-panel="install" aria-labelledby="install-heading" hidden>
    ${panelHead('install-heading', 'Install', 'Your choices are encoded in this link.')}
    <div class="panel-stack">
      <div class="card">
        <div class="card-head"><div><h3 id="install-readiness">Ready for Stremio</h3><p class="card-sub">Review the summary before installing.</p></div></div>
        <div class="alert" id="install-alert" role="alert" hidden></div>
        <ul class="filter-list" id="install-summary"></ul>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Manifest URL</h3><p class="card-sub">Select the field to view the full link.</p></div></div>
        <div class="url-field"><label class="sr-only" for="install-manifest">Manifest URL</label><input type="text" id="install-manifest" data-manifest-field readonly></div>
        <p class="field-help" id="url-note"></p>
        <div class="card-actions">
          <button type="button" class="btn btn-primary" data-action="install">Install in Stremio</button>
          <button type="button" class="btn" data-action="copy">Copy link</button>
          <a class="btn" data-manifest-link target="_blank" rel="noopener noreferrer">Open manifest</a>
        </div>
        <p class="inline-status" id="install-status" role="status"></p>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>Privacy</h3></div></div>
        <p class="card-note">Settings are encoded in the link. Nothing is saved on the server. Your most recent choices are kept in this browser only.</p>
        <button type="button" class="btn btn-danger" data-action="reset-all">Reset all settings</button>
      </div>
      <p class="card-note"><a href="#filters" data-action="nav" data-tab="filters">Edit filters</a> · <a href="#sources" data-action="nav" data-tab="sources">Edit sources</a></p>
    </div>
  </section>`;
}

function providersPanel(): string {
  return `<section class="panel" id="panel-providers" data-panel="providers" aria-labelledby="providers-heading" hidden>
    ${panelHead('providers-heading', 'Working providers', 'Providers that returned at least one stream in the recorded provider stats.')}
    <div class="panel-stack">
      <div class="card">
        <div class="card-head">
          <div><h3 id="providers-count">Loading...</h3><p class="card-sub">Deduplicated across fleets; open-circuit providers excluded.</p></div>
          <span class="badge"><span class="badge-dot" aria-hidden="true"></span><span id="providers-updated">Loading health...</span></span>
          <button type="button" class="btn btn-sm" data-action="providers-refresh">Refresh</button>
        </div>
        <div class="chip-row" id="providers-list"></div>
      </div>
      <p class="card-note">JSON: <a href="api/healthz">/health</a> · This panel refreshes every 15 seconds while open.</p>
    </div>
  </section>`;
}

function installDialog(): string {
  return `<dialog class="install-dialog" id="install-dialog" aria-labelledby="install-dialog-title">
    <div class="dialog-head"><h2 id="install-dialog-title">Install in Stremio</h2>
      <button type="button" class="btn btn-icon btn-ghost" data-action="close-dialog" aria-label="Close install dialog">${icon('close', 'nav-icon')}</button>
    </div>
    <div class="dialog-body">
      <span class="badge tint-ok" id="dialog-readiness">Ready for Stremio</span>
      <label class="field"><span>Manifest URL</span><input type="text" id="dialog-url" data-manifest-field readonly></label>
      <p class="inline-status" id="dialog-status" role="status"></p>
    </div>
    <div class="dialog-actions">
      <button type="button" class="btn btn-primary" data-action="dialog-install">Install in Stremio</button>
      <button type="button" class="btn" data-action="dialog-copy">Copy link</button>
      <button type="button" class="btn btn-ghost" data-action="close-dialog">Cancel</button>
    </div>
  </dialog>`;
}

export function renderConfigurePageHtml(options: ConfigurePageOptions): string {
  const bootstrap: UiBootstrap = {
    baseUrl: options.baseUrl,
    addonName: options.addonName,
    version: options.version,
    adminEnabled: options.adminEnabled,
    initialTab: options.initialTab ?? 'overview',
    configSource: options.configSource,
    config: options.config as unknown as Record<string, unknown>,
    defaults: DEFAULT_USER_CONFIG as unknown as Record<string, unknown>,
    theme: options.theme,
    sidebar: options.sidebar,
  };
  const nonce = escapeHtml(options.scriptNonce);
  const summary = configSummary(options.config);
  const initialSummary = summary.map((item) => `<li><strong>${escapeHtml(item.label)}: </strong>${escapeHtml(item.value)}</li>`).join('');
  const filterCount = activeFilterCount(options.config);

  return `<!DOCTYPE html>
<html lang="en" data-theme="${options.theme}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="${options.theme === 'light' ? '#f4f6fa' : '#101114'}">
  <title>Unified Streams - Configure</title>
  <link rel="icon" type="image/x-icon" href="${escapeHtml(options.baseUrl)}/favicon.ico">
  <style nonce="${nonce}">${UI_CRITICAL_CSS}</style>
  <link rel="stylesheet" href="${UI_CSS_URL}" nonce="${nonce}">
  <script type="application/json" id="us-bootstrap" nonce="${nonce}">${serializeBootstrap(bootstrap)}</script>
</head>
<body class="app">
  <a class="skip-link" href="#main">Skip to content</a>
  ${ICONS}
  <noscript><div class="content"><div class="alert" role="alert">JavaScript is required to build and copy the install link.</div></div></noscript>
  <div class="app-layout" data-sidebar="${options.sidebar}">
    ${sidebar(options)}
    <div class="main-col">
      ${topbar()}
      <main class="content" id="main">
        <div class="alert alert-warn" id="config-source-banner" role="status" hidden>
          Using the configuration from this link. Your previous settings are still saved in this browser.
          <button type="button" class="btn btn-sm btn-ghost" data-action="dismiss-banner">Dismiss</button>
        </div>
        <p class="card-meta">Configuration: <span id="current-source">Defaults</span> · <span data-filter-count>${filterCount}</span> active filters</p>
        ${overviewPanel()}
        ${sourcesPanel(options.adminEnabled)}
        ${filtersPanel()}
        ${installPanel()}
        ${providersPanel()}
      </main>
    </div>
  </div>
  ${installDialog()}
  <div id="live-region" class="sr-only" role="status" aria-live="polite"></div>
  <ul class="sr-only" id="initial-summary">${initialSummary}</ul>
  <script src="${UI_JS_URL}" nonce="${nonce}" defer></script>
</body>
</html>`;
}

