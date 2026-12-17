import type { AdminRuntimeSettings } from './stream.js';
import type { ProviderCredentialsStatus } from '../core/providerCredentials.js';
import type { RuntimeConfigStatus } from '../core/runtimeConfig.js';
import { UI_CSS } from './ui/assets.js';

export interface AdminPageOptions {
  addonName: string;
  logoUrl: string;
  configureUrl: string;
  scriptNonce: string;
  settings: AdminRuntimeSettings | undefined;
  version: number;
  manifestProxyEnabled?: boolean;
  credentials?: ProviderCredentialsStatus;
  integrations?: RuntimeConfigStatus;
  residential?: RuntimeConfigStatus;
  timeouts?: RuntimeConfigStatus;
}

export interface AdminLoginOptions {
  addonName: string;
  logoUrl: string;
  scriptNonce: string;
  error?: string;
}

interface AdminFieldStatus {
  configured: boolean;
  source: string;
  value?: number | boolean;
}

interface AdminFieldSpec {
  field: string;
  label: string;
  type: 'password' | 'url' | 'number' | 'select';
  clearLabel: string;
  help?: string;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  step?: number;
}

interface AdminGroupSpec {
  id: 'credentials' | 'integrations' | 'residential' | 'timeouts';
  tab: 'proxy' | 'settings';
  title: string;
  description: string;
  prefix: 'credential' | 'integration' | 'residential' | 'runtime';
  endpoint: string;
  versionPrefix: string;
  saveLabel: string;
  emptyMessage: string;
  loadError: string;
  fields: AdminFieldSpec[];
}

const ADMIN_GROUPS: AdminGroupSpec[] = [
  {
    id: 'credentials',
    tab: 'settings',
    title: 'Provider credentials',
    description:
      'Stored in <code>DATA_DIR/provider-credentials.json</code> with 0600 permissions. Stored values override environment values; clearing a field writes an explicit empty value. Restart the gateway to apply changes to workers.',
    prefix: 'credential',
    endpoint: '/admin/api/credentials',
    versionPrefix: 'store',
    saveLabel: 'Save credentials',
    emptyMessage: 'Enter a value or check Clear for at least one field.',
    loadError: 'Credential status failed',
    fields: [
      { field: 'tmdbApiKey', label: 'TMDB API key', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'febboxUiCookie', label: 'Febbox UI cookie', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'gramCinemaToken', label: 'GramCinema token', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'kartoonsToken', label: 'Kartoons token', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
    ],
  },
  {
    id: 'integrations',
    tab: 'proxy',
    title: 'Stream proxy via Cloudflare (segments &amp; manifests)',
    description:
      'Stream playback proxying — NOT addon egress. Playlists/segments are fetched by the player through your Cloudflare Worker using signed, expiring URLs (per-host rules are the Stream manifest proxy section above; full mode also routes segments). This does not change the IP the addon uses to fetch providers — for that use the residential egress proxy below. Stored in <code>DATA_DIR/runtime-config.json</code> with 0600 permissions. Stored values override environment fallbacks. Restart the gateway to apply. The Cloudflare Worker URL/token here also back the D1 settings backup and log sink (<code>LOG_SINK</code>).',
    prefix: 'integration',
    endpoint: '/admin/api/integrations',
    versionPrefix: 'config',
    saveLabel: 'Save integrations',
    emptyMessage: 'Enter a value or check Clear for at least one field.',
    loadError: 'Integration status failed',
    fields: [
      { field: 'cloudflareWorkerUrl', label: 'Cloudflare Worker URL (settings backup, logs, stream proxy)', type: 'url', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'cloudflareToken', label: 'Cloudflare token (backup + logs)', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'segmentProxyBaseUrl', label: 'Segment stream proxy URL (full mode)', type: 'url', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'segmentProxyTokenTtlMs', label: 'Segment stream token TTL (ms)', type: 'number', clearLabel: 'Reset to default' },
      { field: 'manifestProxyTokenTtlMs', label: 'Manifest stream token TTL (ms)', type: 'number', clearLabel: 'Reset to default' },
      { field: 'manifestProxySecret', label: 'Manifest stream proxy secret', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      {
        field: 'manifestProxyKeyAccess',
        label: 'Token key access (unlisted hosts)',
        type: 'select',
        clearLabel: 'Reset to default (enabled)',
        options: [
          { value: 'true', label: 'Enabled' },
          { value: 'false', label: 'Disabled (allowlist only)' },
        ],
      },
      {
        field: 'logSink',
        label: 'Log sink',
        type: 'select',
        clearLabel: 'Reset to default (stdout)',
        options: [
          { value: 'stdout', label: 'stdout' },
          { value: 'cloudflare', label: 'cloudflare' },
        ],
      },
    ],
  },
  {
    id: 'residential',
    tab: 'proxy',
    title: 'Addon egress proxy (residential IP)',
    description:
      'Addon egress proxy — changes the outbound IP the addon and fleets use to fetch provider sites (for WAF/provider blocking). This does NOT proxy the player\'s stream playback; for that use the stream proxy sections above. Stored in <code>DATA_DIR/runtime-config.json</code> and backed up to this instance\'s Cloudflare settings row on every save, so it survives container restarts without a volume. Default disabled. Restart the gateway to apply. Recommended home-side setup: run 3proxy or gost behind Tailscale/WireGuard. Use <code>*</code> in host suffixes to proxy every provider request across all fleets.',
    prefix: 'residential',
    endpoint: '/admin/api/integrations',
    versionPrefix: 'config',
    saveLabel: 'Save egress proxy',
    emptyMessage: 'Enable proxy or enter a URL for at least one field.',
    loadError: 'Residential proxy status failed',
    fields: [
      {
        field: 'residentialProxyEnabled',
        label: 'Enabled',
        type: 'select',
        clearLabel: 'Reset to default (disabled)',
        options: [
          { value: 'true', label: 'Enabled' },
          { value: 'false', label: 'Disabled' },
        ],
      },
      { field: 'residentialProxyUrl', label: 'Proxy URL', type: 'url', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'residentialProxyUsername', label: 'Username', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'residentialProxyPassword', label: 'Password', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'residentialProxyHosts', label: 'Host suffixes (comma-separated, * = all)', type: 'password', clearLabel: 'Clear (uses default WAF hosts)' },
      { field: 'residentialProxyTimeoutMs', label: 'Timeout (ms)', type: 'number', min: 1000, clearLabel: 'Reset to default (10000)' },
    ],
  },
  {
    id: 'timeouts',
    tab: 'settings',
    title: 'Timeouts &amp; concurrency',
    description:
      'Stored in <code>DATA_DIR/runtime-config.json</code> and backed up to this instance\'s Cloudflare settings row on every save. Stored values override env/profile values; clearing a field returns to the env/profile value. Restart the gateway to apply. Search timeout must stay below backend timeout; HTTP request timeout must not exceed backend timeout.',
    prefix: 'runtime',
    endpoint: '/admin/api/integrations',
    versionPrefix: 'config',
    saveLabel: 'Save timeouts',
    emptyMessage: 'Enter a value or check Reset for at least one field.',
    loadError: 'Timeout settings failed',
    fields: [
      { field: 'backendTimeoutMs', label: 'Backend timeout (ms)', type: 'number', min: 500, step: 1000, clearLabel: 'Reset to env/profile value', help: 'How long the gateway waits for a fleet to answer one stream query. Slower fleets are cut off here and their results come back partial.' },
      { field: 'globalDeadlineMs', label: 'Global deadline (ms)', type: 'number', min: 1000, step: 1000, clearLabel: 'Reset to env/profile value', help: 'Overall deadline for one whole stream request across all fleets, including merging and filtering on the gateway.' },
      { field: 'searchTimeoutMs', label: 'Search timeout (ms)', type: 'number', min: 1000, step: 1000, clearLabel: 'Reset to env/profile value', help: 'Time budget for Vega search/metadata lookups inside a query. Must stay below the backend timeout.' },
      { field: 'httpTimeoutMs', label: 'HTTP request timeout (ms)', type: 'number', min: 1000, step: 1000, clearLabel: 'Reset to env/profile value', help: 'Per-request timeout for outbound provider HTTP calls: Nuvio scraper fetch and Vega SDK requests (the Vega stream-call cap follows this too). Must not exceed the backend timeout. SA7 is bounded by the backend timeout instead.' },
      { field: 'scraperConcurrency', label: 'Scraper concurrency', type: 'number', min: 1, step: 1, clearLabel: 'Reset to env/profile value', help: 'How many Nuvio scrapers run at the same time for one query. Higher is faster but puts more load on providers and this machine.' },
      { field: 'sa7Concurrency', label: 'SA7 concurrency', type: 'number', min: 1, step: 1, clearLabel: 'Reset to env/profile value', help: 'How many SA7 providers are queried at the same time for one query.' },
      { field: 'searchConcurrency', label: 'Vega concurrency', type: 'number', min: 1, step: 1, clearLabel: 'Reset to env/profile value', help: 'How many Vega providers are queried at the same time for one query. Higher is faster but puts more load on providers and this machine.' },
      { field: 'circuitFailureThreshold', label: 'Circuit failure threshold', type: 'number', min: 1, step: 1, clearLabel: 'Reset to env/profile value', help: 'Consecutive failures (errors/timeouts) after which a provider circuit breaker opens and the provider is skipped until the cooldown passes.' },
      { field: 'circuitCooldownMs', label: 'Circuit cooldown (ms)', type: 'number', min: 1000, step: 1000, clearLabel: 'Reset to env/profile value', help: 'How long an open circuit breaker waits before the provider is tried again.' },
      { field: 'maxStreamsPerProvider', label: 'Max streams per provider', type: 'number', min: 1, step: 1, clearLabel: 'Reset to env/profile value', help: 'Most streams a single provider can return for one query, applied in each fleet.' },
      { field: 'maxStreams', label: 'Max streams total', type: 'number', min: 1, step: 1, clearLabel: 'Reset to env/profile value', help: 'Most streams one fleet can return in total, and the most in the merged cross-fleet result.' },
    ],
  },
];

function sourceLabel(status: AdminFieldStatus | undefined, spec: AdminFieldSpec): string {
  if (!status?.configured) return status?.source === 'cleared' ? 'cleared' : 'not set';
  const label = status.source === 'file' ? 'stored' : 'from env';
  return spec.type === 'number' && status.value !== undefined
    ? `${label} (${status.value}${spec.field.endsWith('Ms') ? ' ms' : ''})`
    : label;
}

function renderResidentialStatusBlock(): string {
  return `<div class="search-bar residential-live" id="residential-live">
    <span class="pill off" id="res-proxy-state">checking...</span>
    <span class="muted">Egress IP: <strong id="res-proxy-ip">—</strong></span>
    <span class="muted">Latency: <strong id="res-proxy-latency">—</strong></span>
    <span class="muted">Checked: <strong id="res-proxy-checked">never</strong></span>
    <span class="muted" id="res-proxy-hosts"></span>
    <button type="button" id="res-proxy-test">Test connection</button>
    <span class="status" id="res-proxy-status"></span>
  </div>`;
}

function renderAdminGroup(group: AdminGroupSpec, version: number, statuses: Record<string, AdminFieldStatus | undefined>): string {
  const fields = group.fields
    .map((spec) => {
      const status = statuses[spec.field];
      const id = `${group.prefix}-${spec.field}`;
      const label = sourceLabel(status, spec);
      const input =
        spec.type === 'select'
          ? `<select id="${id}"><option value="">Leave unchanged</option>${(spec.options ?? [])
              .map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`)
              .join('')}</select>`
          : `<input id="${id}" type="${spec.type}" autocomplete="${spec.type === 'password' ? 'new-password' : 'off'}" placeholder="${escapeHtml(
              spec.type === 'number' && status?.value !== undefined
                ? `Current: ${status.value}`
                : 'Leave blank to keep current value',
            )}"${spec.type === 'number' ? ` min="${spec.min ?? 60000}" step="${spec.step ?? 1000}"` : ''} />`;
      return `<div class="credential">
      <div class="credential-head"><span>${escapeHtml(spec.label)}</span><span class="pill ${status?.configured ? 'on' : 'off'}" id="${id}-state">${escapeHtml(label)}</span></div>
      ${input}
      ${spec.help ? `<p class="field-help">${escapeHtml(spec.help)}</p>` : ''}
      <label class="clear"><input id="${id}-clear" type="checkbox" /> ${escapeHtml(spec.clearLabel)}</label>
    </div>`;
    })
    .join('');
  const liveBlock = group.id === 'residential' ? renderResidentialStatusBlock() : '';
  return `<section class="section" id="${group.id}-section" data-tab="${group.tab}" hidden>
  <div class="section-head"><h2>${group.title}</h2><span class="muted" id="${group.id}-version">${group.versionPrefix} v${version}</span></div>
  <p class="muted">${group.description}</p>
  ${liveBlock}
  <div class="credentials">
    ${fields}
  </div>
  <div class="search-bar">
    <button type="button" id="${group.id}-save">${group.saveLabel}</button>
    <span class="status" id="${group.id}-status"></span>
  </div>
</section>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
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

function sideIcon(paths: string): string {
  return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const SIDE_ICON_HOME = sideIcon(
  '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
);
const SIDE_ICON_LIST = sideIcon(
  '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
);
const SIDE_ICON_SHIELD = sideIcon('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>');
const SIDE_ICON_ACTIVITY = sideIcon('<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>');
const SIDE_ICON_GLOBE = sideIcon(
  '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
);
const SIDE_ICON_SLIDERS = sideIcon(
  '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
);

function baseCss(): string {
  return `${UI_CSS}
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.section-head h2 { margin: 0; }
body:not(.app) main:has(.app-layout) { max-width: none; margin: 0; padding: 0; }
.app-layout { grid-template-columns: 240px minmax(0, 1fr); }
.side-main { padding: 20px clamp(16px, 3vw, 32px) 40px; min-width: 0; }
button.nav-link { background: none; border: 0; font: inherit; width: 100%; cursor: pointer; text-align: left; }
.nav-link.active { background: var(--surface-2); color: var(--text); }
.providers-table th { cursor: pointer; }
.search-wrap { position: relative; display: inline-flex; align-items: center; width: min(320px, 100%); }
.search-wrap .search-input { width: 100%; min-width: 0; max-width: none; padding-right: 2rem; }
.search-wrap .search-input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.search-clear { position: absolute; right: 0.35rem; top: 50%; transform: translateY(-50%); width: 1.55rem; min-height: 1.55rem; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--muted); font: inherit; font-size: 1.05rem; line-height: 1; cursor: pointer; }
.search-clear:hover, .search-clear:focus-visible { color: var(--text); background: rgba(148, 163, 184, 0.18); }
.search-clear[hidden] { display: none; }
.provider-name { font-weight: 650; }
.provider-name .pill { margin-left: 6px; vertical-align: middle; }
.provider-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; }
.provider-id, .provider-version { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted); }
td.provider-cell { white-space: normal; min-width: 180px; }
.pill { display: inline-flex; padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; border: 1px solid var(--line); white-space: nowrap; }
.on { color: #bbf7d0; border-color: #166534; background: #052e16; }
.off { color: #fecdd3; border-color: #7f1d1d; background: #2a0a10; }
.locked { color: #fde68a; border-color: #78350f; background: #2b1a05; }
.new { color: #bfdbfe; border-color: #1d4ed8; background: #0b1e3a; }
.updated { color: #ddd6fe; border-color: #6d28d9; background: #1e1035; }
.warn { color: #fecdd3; font-size: 12px; word-break: break-word; }
td.row-actions { text-align: right; white-space: nowrap; }
td.row-actions button { min-height: 0; padding: 6px 12px; font-size: 12px; }
td.row-actions button + button { margin-left: 6px; }
td.row-actions button:disabled { opacity: .45; cursor: not-allowed; }
.settings { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.setting { border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; background: #0a121f; }
.setting > span { display: block; color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
.setting strong { font-size: 14px; }
.login { max-width: 420px; margin: 12vh auto 0; }
.login input { width: 100%; margin: 12px 0; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--line); background: #0a121f; color: var(--text); font: inherit; }
.login button { width: 100%; }
.status { min-height: 20px; color: var(--muted); font-size: 12px; }
.residential-live { margin-bottom: 14px; }
.empty { color: var(--muted); }
.credential .clear { display: flex; align-items: center; gap: 8px; width: fit-content; margin-top: 6px; color: var(--muted); font-size: 12px; }
.credential .clear input[type="checkbox"] { width: 16px; height: 16px; min-height: 0; margin: 0; padding: 0; border: 0; border-radius: 4px; background: none; flex: none; accent-color: var(--accent); }`;
}

function pageShell(options: {
  title: string;
  logoUrl: string;
  addonName: string;
  nonce: string;
  body: string;
  scripts?: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${escapeHtml(options.addonName)} - ${escapeHtml(options.title)}</title>
<style nonce="${options.nonce}">${baseCss()}</style>
</head>
<body>
<main>
${options.body}
</main>
${options.scripts ? `<script nonce="${options.nonce}">${options.scripts}</script>` : ''}
</body>
</html>`;
}

export function renderAdminLoginPage(options: AdminLoginOptions): string {
  const error = options.error
    ? `<p class="error-line">${escapeHtml(options.error)}</p>`
    : '';
  return pageShell({
    title: 'Admin login',
    logoUrl: options.logoUrl,
    addonName: options.addonName,
    nonce: options.scriptNonce,
    body: `<header>
  <div class="brand">
    <img class="logo" src="${escapeHtml(options.logoUrl)}" alt="" />
    <div>
      <h1>Provider admin</h1>
      <p class="subtitle">Enter the admin token to manage providers.</p>
    </div>
  </div>
</header>
<section class="section login">
  ${error}
  <form method="post" action="/admin/login">
    <label for="token">Admin token</label>
    <input id="token" name="token" type="password" autocomplete="current-password" required autofocus />
    <button type="submit">Sign in</button>
  </form>
</section>`,
  });
}

export function renderAdminPage(options: AdminPageOptions): string {
  const credentialsHtml = options.credentials
    ? renderAdminGroup(ADMIN_GROUPS[0], options.credentials.version, options.credentials.fields)
    : '';

  const integrationsHtml = options.integrations
    ? renderAdminGroup(ADMIN_GROUPS[1], options.integrations.version, options.integrations.fields)
    : '';

  const residentialHtml = options.residential
    ? renderAdminGroup(ADMIN_GROUPS[2], options.residential.version, options.residential.fields)
    : '';

  const timeoutsHtml = options.timeouts
    ? renderAdminGroup(ADMIN_GROUPS[3], options.timeouts.version, options.timeouts.fields)
    : '';

  const scripts = `const providerRows = document.getElementById("provider-rows");
const statusLine = document.getElementById("status");
const versionLabel = document.getElementById("policy-version");
const searchInput = document.getElementById("search");
const searchClear = document.getElementById("search-clear");
const duplicatesLine = document.getElementById("duplicates");
const countLabel = document.getElementById("provider-count");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[ch]);
}

function pill(kind, text) {
  return '<span class="pill ' + kind + '">' + esc(text) + '</span>';
}

function formatVersion(value) {
  const text = String(value || "");
  return text && !/^v/i.test(text) ? "v" + text : text;
}

function providerBadges(provider) {
  const badges = [];
  if (provider.isNew) badges.push(pill("new", "new"));
  if (provider.updated) {
    const from = formatVersion(provider.previousVersion);
    const to = formatVersion(provider.version);
    const detail = from && to ? " " + from + " \u2192 " + to : to ? " " + to : from ? " from " + from : "";
    badges.push(pill("updated", "updated" + detail));
  }
  if (provider.upstreamEnabled === false) {
    badges.push(pill(provider.adopted ? "updated" : "locked", provider.adopted ? "upstream disabled (adopted)" : "upstream disabled"));
  }
  return badges.join(" ");
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString() : "—";
}

function pct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return (n <= 1 ? n * 100 : n).toFixed(1) + "%";
}

function ms(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n).toLocaleString() + " ms" : "—";
}

function bytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "—";
  const mb = n / (1024 * 1024);
  if (mb < 1) return Math.round(n / 1024) + " KB";
  return mb >= 1024 ? (mb / 1024).toFixed(2) + " GB" : mb.toFixed(1) + " MB";
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function formatDuration(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 60) return Math.floor(n) + "s";
  const days = Math.floor(n / 86400);
  const hours = Math.floor((n % 86400) / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  if (days > 0) return days + "d " + hours + "h";
  return hours + "h " + minutes + "m";
}

function renderMemory(health) {
  const memory = health && health.memory ? health.memory : null;
  setText("mem-rss", memory ? bytes(memory.rssBytes) : "—");
  setText("mem-peak", memory ? bytes(memory.peakRssBytes) : "—");
  setText("mem-heap-used", memory ? bytes(memory.heapUsedBytes) : "—");
  setText("mem-heap-total", memory ? bytes(memory.heapTotalBytes) : "—");
  setText("mem-heap-limit", memory ? bytes(memory.heapLimitBytes) : "—");
  setText("mem-external", memory ? bytes(memory.externalBytes) : "—");
  const system = memory && memory.system ? memory.system : null;
  setText("mem-sys-used", system ? bytes(system.usedBytes) : "—");
  setText("mem-sys-total", system ? bytes(system.totalBytes) : "—");
  setText("mem-sys-available", system ? bytes(system.availableBytes) : "—");
  const disk = health && health.disk ? health.disk : null;
  setText("disk-used", disk && disk.usedBytes !== null && disk.usedBytes !== undefined ? bytes(disk.usedBytes) : "—");
  setText("disk-free", disk ? bytes(disk.availableBytes) : "—");
  setText("disk-total", disk ? bytes(disk.totalBytes) : "—");
  setText("disk-path", disk && disk.path ? disk.path : "—");
}

function renderFleetCards(components) {
  const container = document.getElementById("health-fleet-cards");
  if (!container) return;
  if (!Array.isArray(components) || components.length === 0) {
    container.innerHTML = '<p class="muted">No fleet health available.</p>';
    return;
  }
  const fleetOrder = { nuvio: 0, vega: 1, sa7: 2 };
  const ordered = components.slice().sort((a, b) => {
    const rank = (component) => {
      const key = String(component.name || component.displayName || "").toLowerCase();
      return fleetOrder[key] !== undefined ? fleetOrder[key] : 99;
    };
    return rank(a) - rank(b);
  });
  container.innerHTML = ordered.map((component) => {
    const status = component.status || (component.ok ? "ok" : "error");
    const statusClass = status === "ok" ? "ok" : status === "degraded" ? "degraded" : "error";
    const statusLabel = status === "ok" ? "WORKING" : status === "degraded" ? "DEGRADED" : "OFFLINE";
    const health = component.health || {};
    const processInfo = component.process || {};
    const updater = component.updater || {};
    const snapshotRefreshing = Boolean(health.snapshot && health.snapshot.refreshing);
    const updaterRefreshing = Boolean(updater.refreshing || snapshotRefreshing);
    const updaterText = updaterRefreshing ? "Updating" : (updater.lastError ? "Failed" : (updater.fetchedAt ? "Active" : "—"));
    const snapshot = health.snapshot && health.snapshot.sha ? String(health.snapshot.sha).slice(0, 8) : "—";
    const fetchedAt = updater.fetchedAt || (health.snapshot && health.snapshot.fetchedAt) || null;
    const updatedText = fetchedAt ? new Date(fetchedAt).toLocaleString() : "—";
    const providers = health.providers && typeof health.providers.total === "number" ? health.providers.total : 0;
    const circuits = health.providers && health.providers.circuits ? health.providers.circuits.open : 0;
    return '<div class="component">' +
      '<div class="component-head"><span class="component-name">' + esc(component.displayName || component.name) + '</span><span class="badge ' + statusClass + '"><span class="dot"></span><span>' + statusLabel + '</span></span></div>' +
      '<div class="component-meta">' +
        '<span>Latency <strong>' + ms(component.latencyMs) + '</strong></span>' +
        '<span>Providers <strong>' + num(providers) + '</strong></span>' +
        '<span>Circuits <strong>' + num(circuits) + ' open</strong></span>' +
        '<span>Process <strong>' + (processInfo.running ? "running" : "stopped") + '</strong></span>' +
        '<span>Uptime <strong>' + formatDuration(processInfo.uptimeSec || 0) + '</strong></span>' +
        '<span>Snapshot <strong>' + esc(snapshot) + '</strong></span>' +
        '<span>Upstream <strong' + (component.upstreamUrl ? ' title="' + esc(component.upstreamUrl) + '"' : '') + '>' + esc(component.upstreamUrl ? String(component.upstreamUrl).split("://").slice(1).join("://") : "—") + '</strong></span>' +
        '<span>Last updated <strong' + (fetchedAt ? ' title="' + esc(fetchedAt) + '"' : '') + '>' + esc(updatedText) + '</strong></span>' +
        '<span>Updater <strong class="' + (updater.lastError ? "error" : "muted") + '">' + esc(updaterText) + '</strong></span>' +
      '</div>' +
      (component.error ? '<div class="error-line">' + esc(component.error) + '</div>' : "") +
      (health.snapshot && health.snapshot.lastError && component.error !== health.snapshot.lastError ? '<div class="error-line">Snapshot: ' + esc(health.snapshot.lastError) + '</div>' : "") +
      (updater.lastError && component.error !== updater.lastError && (!component.error || !component.error.includes(updater.lastError)) ? '<div class="error-line">Updater: ' + esc(updater.lastError) + '</div>' : "") +
    '</div>';
  }).join("");
}

function renderHealth(health) {
  const status = health && health.status ? health.status : "error";
  const statusClass = status === "ok" ? "ok" : status === "degraded" ? "degraded" : "error";
  const statusLabel = status === "ok" ? "Working" : status === "degraded" ? "Degraded" : "Offline";
  const overall = document.getElementById("health-overall");
  if (overall) {
    overall.className = "badge " + statusClass;
    overall.innerHTML = '<span class="badge-dot"></span><span>' + statusLabel + '</span>';
  }
  setText("health-checked", health && health.checkedAt ? "Checked " + new Date(health.checkedAt).toLocaleString() : "Health unavailable");
  setText("health-uptime", health ? formatDuration(health.uptimeSec || 0) : "—");
  setText("health-started", health && health.startedAt ? new Date(health.startedAt).toLocaleString() : "—");

  const components = health && Array.isArray(health.components) ? health.components : [];
  const online = components.filter((component) => {
    const status = component.status || (component.ok ? "ok" : "error");
    return status === "ok" || status === "degraded";
  }).length;
  setText("health-fleets", components.length ? online + "/" + components.length : "—");
  setText("health-providers", health && health.providers ? num(health.providers.total) : "—");

  const metrics = health && health.metrics ? health.metrics : {};
  setText("health-requests", num(metrics.requests));
  setText("health-empty", num(metrics.emptyResults));
  const streamCache = health && health.cache && health.cache.stream ? health.cache.stream : {};
  setText("health-cache", num(streamCache.hits) + " hits / " + num(streamCache.misses) + " misses / " + num(streamCache.size) + " cached");
  const openCircuits = health && health.providers && health.providers.circuits ? health.providers.circuits.open : 0;
  setText("health-circuits", num(openCircuits));

  renderFleetCards(components);
}

function statCell(stat, field, formatter) {
  return '<td>' + (stat ? formatter(stat[field]) : "—") + '</td>';
}

function collectStats(health, target) {
  function add(component, stat) {
    if (!stat || !stat.id) return;
    target.set(String(component) + ":" + String(stat.id).toLowerCase(), stat);
  }
  if (health && health.providers && Array.isArray(health.providers.stats)) {
    for (const stat of health.providers.stats) add(stat.component, stat);
  }
  if (health && health.fleets) {
    for (const [fleetKey, fleetVal] of Object.entries(health.fleets)) {
      if (fleetVal && fleetVal.providers && Array.isArray(fleetVal.providers.stats)) {
        for (const stat of fleetVal.providers.stats) add(fleetKey, stat);
      }
    }
  }
}

function setStatus(message, isError) {
  statusLine.textContent = message || "";
  statusLine.style.color = isError ? "var(--bad)" : "var(--muted)";
}

function remoteSavedWarning(data) {
  return data && data.remoteSaved === false ? "Saved locally; Cloudflare backup failed or is not configured." : "";
}

function updateSearchClear() {
  if (searchClear) searchClear.hidden = !(searchInput.value || "").trim();
}

function applySearch() {
  updateSearchClear();
  const query = (searchInput.value || "").trim().toLowerCase();
  for (const row of providerRows.querySelectorAll("tr")) {
    if (!row.dataset.search) continue;
    row.hidden = query.length > 0 && !row.dataset.search.includes(query);
  }
}

function render(fleets, version, stats) {
  versionLabel.textContent = "policy v" + version;
  if (!Array.isArray(fleets) || fleets.length === 0) {
    providerRows.innerHTML = '<tr><td colspan="16" class="muted">No fleets responded.</td></tr>';
    countLabel.textContent = "";
    duplicatesLine.textContent = "";
    return;
  }
  const enabledCopies = new Map();
  for (const fleet of fleets) {
    for (const provider of (Array.isArray(fleet.providers) ? fleet.providers : [])) {
      if (!provider.enabled) continue;
      const key = String(provider.id || "").toLowerCase();
      enabledCopies.set(key, (enabledCopies.get(key) || 0) + 1);
    }
  }
  const duplicates = Array.from(enabledCopies.entries()).filter(([, count]) => count > 1).map(([id]) => id).sort();
  duplicatesLine.textContent = duplicates.length ? "Enabled in multiple fleets: " + duplicates.join(", ") : "";

  let added = 0;
  let removed = 0;
  let stateChanged = 0;
  for (const fleet of fleets) {
    const diff = fleet.reconciliation;
    if (!diff) continue;
    added += Array.isArray(diff.added) ? diff.added.length : 0;
    removed += Array.isArray(diff.removed) ? diff.removed.length : 0;
    stateChanged += Array.isArray(diff.stateChanged) ? diff.stateChanged.length : 0;
  }
  setText("reconcile", "Last upstream sync: +" + added + " added, -" + removed + " removed, " + stateChanged + " state changes");

  const rows = [];
  let total = 0;
  for (const fleet of fleets) {
    if (fleet.error) {
      rows.push('<tr><td colspan="16"><div class="error-line">' + esc(fleet.fleet + ": " + fleet.error) + '</div></td></tr>');
      continue;
    }
    const providers = Array.isArray(fleet.providers) ? fleet.providers : [];
    if (providers.length === 0) {
      rows.push('<tr><td colspan="16" class="muted">' + esc(fleet.fleet) + ' reported no providers.</td></tr>');
      continue;
    }
    for (const provider of providers) {
      total += 1;
      const stat = stats.get(String(fleet.fleet) + ":" + String(provider.id).toLowerCase());
      const loaded = provider.loaded ? pill("on", "loaded") : pill("off", "unloaded");
      const selection = provider.enabled ? pill("on", "on") : pill("off", "off");
      const locked = provider.locked ? ' <span class="pill locked" title="Hard-disabled by policy">&#128274;</span>' : "";
      const missing = provider.missing ? " " + pill("locked", "missing") : "";
      const error = provider.lastError ? '<div class="warn">' + esc(provider.lastError) + '</div>' : '';
      const enableBlocked = provider.upstreamEnabled === false && !provider.adopted;
      const actionDisabled = provider.locked || (!provider.enabled && enableBlocked) ? " disabled" : "";
      const resetDisabled = provider.locked ? " disabled" : "";
      const nameMatchesId = String(provider.name || "").toLowerCase() === String(provider.id || "").toLowerCase();
      const badges = providerBadges(provider);
      const meta = [];
      if (!nameMatchesId) meta.push('<span class="provider-id">' + esc(provider.id) + '</span>');
      if (provider.version) meta.push('<span class="provider-version">' + esc(formatVersion(provider.version)) + '</span>');
      const metaLine = meta.length ? '<div class="provider-meta">' + meta.join(" ") + '</div>' : "";
      const state = stat ? (stat.state || "closed") : "";
      const stateClass = state === "open" ? "error" : state === "half-open" ? "degraded" : "ok";
      const stateCell = stat ? '<td class="' + stateClass + '">' + esc(state) + '</td>' : '<td class="muted">—</td>';
      const action = provider.enabled
        ? '<button type="button" data-fleet="' + esc(fleet.fleet) + '" data-id="' + esc(provider.id) + '" data-enabled="false"' + actionDisabled + '>Disable</button>'
        : '<button type="button" data-fleet="' + esc(fleet.fleet) + '" data-id="' + esc(provider.id) + '" data-enabled="true"' + actionDisabled + '>Enable</button>';
      const reset = '<button type="button" data-fleet="' + esc(fleet.fleet) + '" data-id="' + esc(provider.id) + '" data-enabled="reset"' + resetDisabled + '>Reset</button>';
      rows.push('<tr data-search="' + esc((fleet.fleet + " " + provider.id + " " + provider.name).toLowerCase()) + '">'
        + '<td class="mono">' + esc(fleet.fleet) + '</td>'
        + '<td class="provider-cell"><div class="provider-name">' + esc(provider.name) + (badges ? " " + badges : "") + '</div>' + metaLine + error + '</td>'
        + '<td>' + esc((provider.types || []).join(", ")) + '</td>'
        + '<td>' + selection + locked + missing + '</td>'
        + '<td>' + loaded + '</td>'
        + stateCell
        + statCell(stat, "calls", num)
        + statCell(stat, "ok", num)
        + statCell(stat, "empty", num)
        + statCell(stat, "errors", num)
        + statCell(stat, "timeouts", num)
        + statCell(stat, "responseRate", pct)
        + statCell(stat, "yieldRate", pct)
        + statCell(stat, "avgMs", ms)
        + '<td class="muted">' + esc((stat && stat.lastError) || "—") + '</td>'
        + '<td class="row-actions">' + action + reset + '</td>'
        + '</tr>');
    }
  }
  providerRows.innerHTML = rows.join("");
  applyProviderSort();
  countLabel.textContent = total + (total === 1 ? " provider" : " providers");
  applySearch();
}

let loadSeq = 0;
let healthSeq = 0;

async function load(doneMessage, doneIsError) {
  const seq = ++loadSeq;
  setStatus("Loading catalog...");
  const [catalogResponse, healthResponse] = await Promise.all([
    fetch("/admin/api/catalog", { cache: "no-store" }).catch(() => null),
    fetch("api/healthz", { cache: "no-store" }).catch(() => null)
  ]);
  if (seq !== loadSeq) return;
  let health = null;
  if (healthResponse) {
    try {
      health = await healthResponse.json();
    } catch {}
  }
  renderMemory(health);
  renderHealth(health);
  if (!catalogResponse) {
    setStatus("Catalog request failed: network error");
    return;
  }
  try {
    const data = await catalogResponse.json();
    if (catalogResponse.status === 401) { window.location.href = "/admin"; return; }
    if (!catalogResponse.ok) throw new Error(data && data.error ? data.error : "HTTP " + catalogResponse.status);
    const stats = new Map();
    collectStats(health, stats);
    render(data.fleets, data.version, stats);
    setStatus(doneMessage || "Loaded.", Boolean(doneIsError));
  } catch (error) {
    setStatus("Catalog request failed: " + (error && error.message ? error.message : String(error)));
  }
}

async function loadHealth() {
  const seq = ++healthSeq;
  try {
    const response = await fetch("api/healthz", { cache: "no-store" });
    const health = await response.json();
    if (seq !== healthSeq) return null;
    renderMemory(health);
    renderHealth(health);
    return health;
  } catch {
    renderMemory(null);
    renderHealth(null);
    return null;
  }
}

let fleetUpdatePoll = null;
function stopFleetUpdatePoll() {
  if (fleetUpdatePoll !== null) {
    clearInterval(fleetUpdatePoll);
    fleetUpdatePoll = null;
  }
}
function fleetUpdateActive(health) {
  const updater = health && health.updater && typeof health.updater === "object" ? health.updater : {};
  return ["sa7", "nuvio", "vega"].some((fleet) => Boolean(updater[fleet] && updater[fleet].refreshing));
}
function startFleetUpdatePoll() {
  stopFleetUpdatePoll();
  let idlePolls = 0;
  let polls = 0;
  fleetUpdatePoll = setInterval(async () => {
    polls += 1;
    const health = await loadHealth();
    if (health === null) {
      if (polls < 450) return;
      stopFleetUpdatePoll();
      const statusEl = document.getElementById("fleets-update-status");
      if (statusEl) statusEl.textContent = "Fleet update status unavailable — click Refresh to check progress.";
      return;
    }
    if (fleetUpdateActive(health)) {
      idlePolls = 0;
      if (polls < 450) return;
      stopFleetUpdatePoll();
      const statusEl = document.getElementById("fleets-update-status");
      if (statusEl) statusEl.textContent = "Fleet update is still running — click Refresh to check progress.";
      return;
    }
    idlePolls += 1;
    if (idlePolls < 2 && polls < 450) return;
    stopFleetUpdatePoll();
    const statusEl = document.getElementById("fleets-update-status");
    if (statusEl) statusEl.textContent = "Fleet update finished.";
  }, 2000);
}

async function toggle(fleet, id, enabled) {
  setStatus((enabled === "reset" ? "Resetting " : enabled ? "Enabling " : "Disabling ") + id + "...");
  try {
    const response = await fetch("/admin/api/providers/toggle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fleet, id, enabled: enabled === "reset" ? null : enabled === "true" })
    });
    const data = await response.json();
    if (response.status === 401) { window.location.href = "/admin"; return; }
    if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
    const warning = remoteSavedWarning(data);
    await load("Updated " + id + "." + (warning ? " " + warning : ""), Boolean(warning));
  } catch (error) {
    setStatus("Update failed: " + (error && error.message ? error.message : String(error)));
  }
}

providerRows.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-fleet]");
  if (!button || button.disabled) return;
  void toggle(button.dataset.fleet, button.dataset.id, button.dataset.enabled);
});

const resetAllBtn = document.getElementById("providers-reset-all");
if (resetAllBtn) {
  resetAllBtn.addEventListener("click", async () => {
    if (!window.confirm("Reset ALL provider overrides to policy defaults? Every manual enable/disable and upstream-disabled adoption will be cleared for all fleets.")) return;
    setStatus("Resetting all providers...");
    try {
      const response = await fetch("/admin/api/providers/reset-all", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      const data = await response.json();
      if (response.status === 401) { window.location.href = "/admin"; return; }
      if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
      const warning = remoteSavedWarning(data);
      await load("Reset " + (data.cleared || 0) + " provider override(s)." + (warning ? " " + warning : ""), Boolean(warning));
    } catch (error) {
      setStatus("Reset all failed: " + (error && error.message ? error.message : String(error)));
    }
  });
}

const circuitsResetBtn = document.getElementById("circuits-reset");
if (circuitsResetBtn) {
  circuitsResetBtn.addEventListener("click", async () => {
    if (!window.confirm("Reset all provider circuit breakers? Every open circuit will close immediately and providers become eligible again.")) return;
    setStatus("Resetting circuits...");
    try {
      const response = await fetch("/admin/api/circuits/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      const data = await response.json();
      if (response.status === 401) { window.location.href = "/admin"; return; }
      if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
      setStatus("Circuits reset (" + (data.reset || 0) + " closed).");
      await loadHealth();
    } catch (error) {
      setStatus("Circuit reset failed: " + (error && error.message ? error.message : String(error)));
    }
  });
}

const fleetsUpdateBtn = document.getElementById("fleets-update");
if (fleetsUpdateBtn) {
  fleetsUpdateBtn.addEventListener("click", async () => {
    if (!window.confirm("Force an immediate update check for all fleets (SA7, then Nuvio, then Vega)? Downloads run in the background and can take a few minutes; unchanged fleets finish quickly.")) return;
    const statusEl = document.getElementById("fleets-update-status");
    fleetsUpdateBtn.disabled = true;
    if (statusEl) statusEl.textContent = "Updating fleets sequentially…";
    try {
      const response = await fetch("/admin/api/update-fleets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      const data = await response.json();
      if (response.status === 401) { window.location.href = "/admin"; return; }
      if (response.status === 409) {
        if (statusEl) statusEl.textContent = "Update already running.";
        startFleetUpdatePoll();
        return;
      }
      if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
      if (statusEl) statusEl.textContent = "Updating fleets in the background — fleet cards refresh automatically while it runs.";
      await loadHealth();
      startFleetUpdatePoll();
    } catch (error) {
      if (statusEl) statusEl.textContent = "Force update failed: " + (error && error.message ? error.message : String(error));
    } finally {
      fleetsUpdateBtn.disabled = false;
    }
  });
}

let providerSortCol = -1;
let providerSortDir = 1;
function applyProviderSort() {
  if (providerSortCol < 0) return;
  const col = providerSortCol;
  const numericCols = { 6: true, 7: true, 8: true, 9: true, 10: true, 11: true, 12: true, 13: true };
  const rows = Array.from(providerRows.querySelectorAll("tr[data-search]"));
  const keyOf = (row) => {
    const cell = row.children[col];
    const text = cell ? String(cell.textContent || "").trim() : "";
    if (numericCols[col]) {
      const n = parseFloat(text.replace(/[^0-9.-]/g, ""));
      return Number.isFinite(n) ? n : -Infinity;
    }
    return text.toLowerCase();
  };
  rows.sort((a, b) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    const cmp = typeof ka === "number" ? ka - kb : String(ka).localeCompare(String(kb));
    return cmp * providerSortDir;
  });
  for (const row of rows) providerRows.appendChild(row);
  const table = providerRows.closest ? providerRows.closest("table") : null;
  if (table && table.querySelectorAll) {
    table.querySelectorAll("thead th").forEach((th, index) => {
      const label = th.getAttribute("data-label") || th.textContent.replace(/ [▲▼]$/, "");
      th.setAttribute("data-label", label);
      th.textContent = index === col ? label + (providerSortDir > 0 ? " ▲" : " ▼") : label;
      if (index === col) th.setAttribute("aria-sort", providerSortDir > 0 ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    });
  }
}
function sortProviderRows(col) {
  if (providerSortCol === col) providerSortDir *= -1;
  else { providerSortCol = col; providerSortDir = 1; }
  applyProviderSort();
}
if (document.querySelectorAll) {
  const providersTable = providerRows.closest ? providerRows.closest("table") : null;
  const heads = providersTable && providersTable.querySelectorAll ? providersTable.querySelectorAll("thead th") : [];
  heads.forEach((th, index) => {
    th.addEventListener("click", () => sortProviderRows(index));
  });
}

searchInput.addEventListener("input", applySearch);
if (searchClear) {
  searchClear.addEventListener("click", () => {
    searchInput.value = "";
    applySearch();
    if (searchInput.focus) searchInput.focus();
  });
}
updateSearchClear();
document.getElementById("logout").addEventListener("click", async () => {
  await fetch("/admin/logout", { method: "POST" });
  window.location.href = "/admin";
});

const proxyRows = document.getElementById("proxy-rows");
const proxyMatch = document.getElementById("proxy-match");
const proxyReferer = document.getElementById("proxy-referer");
const proxyOrigin = document.getElementById("proxy-origin");
const proxyUserAgent = document.getElementById("proxy-ua");
const proxyMode = document.getElementById("proxy-mode");
const proxyKind = document.getElementById("proxy-kind");
const proxyStatusLine = document.getElementById("proxy-status");

function syncProxyMode() {
  if (!proxyKind || !proxyMode) return;
  const suffix = proxyKind.value === "suffix";
  proxyMode.disabled = suffix;
  if (suffix) proxyMode.value = "manifest";
}
if (proxyKind && proxyMode) {
  proxyKind.addEventListener("change", syncProxyMode);
  syncProxyMode();
}

function setProxyStatus(message, isError) {
  if (!proxyStatusLine) return;
  proxyStatusLine.textContent = message || "";
  proxyStatusLine.style.color = isError ? "var(--bad)" : "var(--muted)";
}

function renderProxy(data) {
  if (!proxyRows) return;
  const entries = data && Array.isArray(data.entries) ? data.entries : [];
  setText("proxy-version", data && data.version !== undefined ? "config v" + data.version : "");
  if (entries.length === 0) {
    proxyRows.innerHTML = '<tr><td colspan="5" class="muted">No manifest proxy entries.</td></tr>';
    return;
  }
  proxyRows.innerHTML = entries.map((entry) => {
    const headers = Object.entries(entry.headers || {}).map(([key, value]) => key + ": " + value).join(" · ");
    const state = entry.enabled ? pill("on", "on") : pill("off", "off");
    const full = entry.mode === "full";
    const suffix = entry.matchKind === "suffix";
    const displayMatch = suffix
      ? "*." + String(entry.match).replace(/^https:\\/\\//, "").replace(/\\/$/, "")
      : entry.match;
    return '<tr>'
      + '<td class="mono">' + esc(displayMatch) + '</td>'
      + '<td>' + pill(full ? "on" : "off", full ? "full (segments)" : "manifest") + '</td>'
      + '<td class="muted">' + esc(headers || "auto from stream") + '</td>'
      + '<td>' + state + '</td>'
      + '<td class="row-actions">'
      + (suffix ? '' : '<button type="button" data-proxy-mode="' + esc(entry.id) + '" data-mode="' + (full ? "manifest" : "full") + '">' + (full ? "Manifest only" : "Proxy segments") + '</button>')
      + '<button type="button" data-proxy-toggle="' + esc(entry.id) + '" data-enabled="' + (entry.enabled ? "false" : "true") + '">' + (entry.enabled ? "Disable" : "Enable") + '</button>'
      + '<button type="button" data-proxy-remove="' + esc(entry.id) + '">Remove</button>'
      + '</td></tr>';
  }).join("");
}

async function loadProxy() {
  if (!proxyRows) return;
  try {
    const response = await fetch("/admin/api/manifest-proxy", { cache: "no-store" });
    if (response.status === 401) { window.location.href = "/admin"; return; }
    const data = await response.json();
    if (!response.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
    renderProxy(data);
  } catch (error) {
    proxyRows.innerHTML = '<tr><td colspan="5" class="muted">' + esc(error && error.message ? error.message : String(error)) + '</td></tr>';
  }
}

async function proxyAction(path, body) {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    if (response.status === 401) { window.location.href = "/admin"; return false; }
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
    renderProxy(data);
    const backupFailed = data.remoteSaved === false;
    setProxyStatus(backupFailed
      ? "Manifest proxy updated locally; Cloudflare backup is not configured or failed."
      : "Manifest proxy updated and saved to Cloudflare.", backupFailed);
    return true;
  } catch (error) {
    setProxyStatus("Manifest proxy update failed: " + (error && error.message ? error.message : String(error)), true);
    return false;
  }
}

if (proxyRows) {
  proxyRows.addEventListener("click", (event) => {
    const modeButton = event.target.closest("button[data-proxy-mode]");
    if (modeButton) {
      void proxyAction("/admin/api/manifest-proxy/mode", {
        id: modeButton.dataset.proxyMode,
        mode: modeButton.dataset.mode
      });
      return;
    }
    const toggleButton = event.target.closest("button[data-proxy-toggle]");
    if (toggleButton) {
      void proxyAction("/admin/api/manifest-proxy/toggle", {
        id: toggleButton.dataset.proxyToggle,
        enabled: toggleButton.dataset.enabled === "true"
      });
      return;
    }
    const removeButton = event.target.closest("button[data-proxy-remove]");
    if (removeButton) {
      void proxyAction("/admin/api/manifest-proxy/remove", { id: removeButton.dataset.proxyRemove });
    }
  });
}

const proxyAddButton = document.getElementById("proxy-add");
if (proxyAddButton) {
  proxyAddButton.addEventListener("click", async () => {
    const match = (proxyMatch.value || "").trim();
    if (!match) { setProxyStatus("Manifest proxy URL is required.", true); return; }
    const headers = {};
    const referer = (proxyReferer.value || "").trim();
    const origin = (proxyOrigin.value || "").trim();
    const userAgent = (proxyUserAgent.value || "").trim();
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;
    if (userAgent) headers["User-Agent"] = userAgent;
    const kind = proxyKind ? proxyKind.value : "prefix";
    const ok = await proxyAction("/admin/api/manifest-proxy/add", {
      match,
      matchKind: kind,
      mode: kind === "suffix" ? "manifest" : (proxyMode ? proxyMode.value : "manifest"),
      headers
    });
    if (!ok) return;
    proxyMatch.value = "";
    proxyReferer.value = "";
    proxyOrigin.value = "";
    proxyUserAgent.value = "";
  });
}

const adminGroups = ${JSON.stringify(
  ADMIN_GROUPS.map((group) => ({
    id: group.id,
    prefix: group.prefix,
    endpoint: group.endpoint,
    emptyMessage: group.emptyMessage,
    loadError: group.loadError,
    fields: group.fields.map((field) => ({ field: field.field, type: field.type })),
  })),
)};

document.getElementById("refresh").addEventListener("click", () => {
  void load();
  void loadProxy();
  for (const group of adminGroups) void loadAdminGroup(group, false);
});

function renderAdminGroup(group, data) {
  if (!data) return;
  setText(group.id + "-version", data.version !== undefined ? (group.id === "credentials" ? "store" : "config") + " v" + data.version : "");
  const fields = data.fields || {};
  for (const spec of group.fields) {
    const state = fields[spec.field] || { configured: false, source: "unset" };
    const element = document.getElementById(group.prefix + "-" + spec.field + "-state");
    if (!element) continue;
    let label = state.configured
      ? (state.source === "file" ? "stored" : "from env")
      : (state.source === "cleared" ? "cleared" : "not set");
    if (spec.type === "number" && state.value !== undefined) {
      const sourceLabel = state.source === "file" ? "stored" : state.source === "env" ? "from env" : state.source;
      label = sourceLabel + " (" + state.value + (spec.field.endsWith("Ms") ? " ms" : "") + ")";
    }
    element.textContent = label;
    element.className = "pill " + (state.configured ? "on" : "off");
    if (spec.type === "number") {
      const input = document.getElementById(group.prefix + "-" + spec.field);
      if (input) {
        input.placeholder = state.value !== undefined
          ? "Current: " + state.value
          : "Leave blank to keep current value";
      }
    }
  }
}

async function loadAdminGroup(group, testProxy = true) {
  const section = document.getElementById(group.id + "-section");
  if (!section) return;
  try {
    const response = await fetch(group.endpoint, { cache: "no-store" });
    if (response.status === 401) { window.location.href = "/admin"; return; }
    const data = await response.json();
    if (!response.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
    renderAdminGroup(group, data);
    if (group.id === "residential") {
      updateProxyHostsLabel(data);
      if (testProxy) await runProxyTest();
    }
  } catch (error) {
    setText(group.id + "-status", group.loadError + ": " + (error && error.message ? error.message : String(error)));
  }
}

for (const group of adminGroups) {
  const section = document.getElementById(group.id + "-section");
  const save = document.getElementById(group.id + "-save");
  if (!section) continue;
  void loadAdminGroup(group);
  if (!save) continue;
  save.addEventListener("click", async () => {
    const payload = {};
    for (const spec of group.fields) {
      const input = document.getElementById(group.prefix + "-" + spec.field);
      const clear = document.getElementById(group.prefix + "-" + spec.field + "-clear");
      if (clear && clear.checked) { payload[spec.field] = null; continue; }
      const value = input && input.value ? input.value.trim() : "";
      if (value) payload[spec.field] = value;
    }
    if (Object.keys(payload).length === 0) {
      setText(group.id + "-status", group.emptyMessage);
      return;
    }
    save.disabled = true;
    try {
      const response = await fetch(group.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (response.status === 401) { window.location.href = "/admin"; return; }
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
      renderAdminGroup(group, { version: data.version, fields: data.fields });
      if (group.id === "residential") updateProxyHostsLabel({ fields: data.fields });
      for (const spec of group.fields) {
        const input = document.getElementById(group.prefix + "-" + spec.field);
        const clear = document.getElementById(group.prefix + "-" + spec.field + "-clear");
        if (input) input.value = "";
        if (clear) clear.checked = false;
      }
      const warning = remoteSavedWarning(data);
      if (group.id === "residential") {
        setText(group.id + "-status", warning
          ? warning + " Applies after the next restart."
          : "Saved and backed up to Cloudflare. Applies after the next restart.");
        void runProxyTest();
      } else {
        setText(group.id + "-status", warning
          ? warning + " Restart the gateway to apply."
          : "Saved. Restart the gateway to apply.");
      }
    } catch (error) {
      setText(group.id + "-status", "Save failed: " + (error && error.message ? error.message : String(error)));
    } finally {
      save.disabled = false;
    }
  });
}

// Serialized so overlapping checks (page load + group load + manual click)
// cannot interleave and stamp a stale result over a fresh one.
let proxyTestInFlight = null;
let proxyTestQueued = false;

function applyProxyTestResult(data) {
  const stateEl = document.getElementById("res-proxy-state");
  const ipEl = document.getElementById("res-proxy-ip");
  const latencyEl = document.getElementById("res-proxy-latency");
  const checkedEl = document.getElementById("res-proxy-checked");
  const statusEl = document.getElementById("res-proxy-status");
  if (!stateEl) return;
  if (checkedEl) checkedEl.textContent = new Date().toLocaleTimeString();
  if (data.proxyEnabled === false) {
    stateEl.className = "pill off";
    stateEl.textContent = "disabled";
    if (ipEl) ipEl.textContent = "—";
    if (latencyEl) latencyEl.textContent = "—";
    if (statusEl) { statusEl.textContent = "Proxy is disabled or has no URL."; statusEl.style.color = "var(--muted)"; }
    return;
  }
  if (data.ok) {
    stateEl.className = "pill on";
    stateEl.textContent = "connected";
    if (ipEl) ipEl.textContent = data.egressIp || "unknown";
    if (latencyEl) latencyEl.textContent = Math.round(data.latencyMs) + " ms";
    if (statusEl) { statusEl.textContent = "Proxy reachable via " + (data.egressIp || "unknown") + "."; statusEl.style.color = "var(--muted)"; }
  } else {
    stateEl.className = "pill off";
    stateEl.textContent = "failed";
    if (ipEl) ipEl.textContent = "—";
    if (latencyEl) latencyEl.textContent = "—";
    if (statusEl) { statusEl.textContent = "Not reachable: " + (data.error || data.message || "check failed") + "."; statusEl.style.color = "var(--bad)"; }
  }
}

async function runProxyTestOnce() {
  const statusEl = document.getElementById("res-proxy-status");
  if (statusEl) { statusEl.textContent = "Checking..."; statusEl.style.color = "var(--muted)"; }
  try {
    const response = await fetch("/admin/api/outbound-proxy/test", {
      method: "POST",
      cache: "no-store"
    });
    if (response.status === 401) { window.location.href = "/admin"; return; }
    applyProxyTestResult(await response.json());
  } catch (error) {
    const stateEl = document.getElementById("res-proxy-state");
    const ipEl = document.getElementById("res-proxy-ip");
    const latencyEl = document.getElementById("res-proxy-latency");
    const checkedEl = document.getElementById("res-proxy-checked");
    if (checkedEl) checkedEl.textContent = new Date().toLocaleTimeString();
    if (stateEl) { stateEl.className = "pill off"; stateEl.textContent = "failed"; }
    if (ipEl) ipEl.textContent = "—";
    if (latencyEl) latencyEl.textContent = "—";
    if (statusEl) { statusEl.textContent = "Test error: " + (error && error.message ? error.message : String(error)); statusEl.style.color = "var(--bad)"; }
  }
}

function runProxyTest() {
  if (proxyTestInFlight) { proxyTestQueued = true; return proxyTestInFlight; }
  const testBtn = document.getElementById("res-proxy-test");
  if (testBtn) testBtn.disabled = true;
  proxyTestInFlight = runProxyTestOnce().finally(() => {
    proxyTestInFlight = null;
    if (testBtn) testBtn.disabled = false;
    if (proxyTestQueued) { proxyTestQueued = false; void runProxyTest(); }
  });
  return proxyTestInFlight;
}

function updateProxyHostsLabel(data) {
  const hostsEl = document.getElementById("res-proxy-hosts");
  if (!hostsEl || !data || !data.fields) return;
  const hosts = data.fields.residentialProxyHosts;
  hostsEl.textContent = hosts && hosts.configured ? "Hosts: configured" : "Hosts: built-in WAF list";
}

const resProxyTestBtn = document.getElementById("res-proxy-test");
if (resProxyTestBtn) {
  resProxyTestBtn.addEventListener("click", () => void runProxyTest());
}

const adminMenuBtn = document.getElementById("admin-menu-btn");
function closeAdminNav() {
  const layout = document.querySelector(".app-layout");
  if (layout) layout.removeAttribute("data-nav-open");
  if (adminMenuBtn) adminMenuBtn.setAttribute("aria-expanded", "false");
}
if (adminMenuBtn) {
  adminMenuBtn.addEventListener("click", () => {
    const layout = document.querySelector(".app-layout");
    if (!layout) return;
    const open = layout.getAttribute("data-nav-open") === "true";
    if (open) closeAdminNav();
    else {
      layout.setAttribute("data-nav-open", "true");
      adminMenuBtn.setAttribute("aria-expanded", "true");
    }
  });
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeAdminNav();
});
document.addEventListener("click", (event) => {
  const layout = document.querySelector(".app-layout");
  if (!layout || layout.getAttribute("data-nav-open") !== "true") return;
  const target = event.target;
  if (target.closest && (target.closest(".sidebar") || target.closest("#admin-menu-btn"))) return;
  closeAdminNav();
});

function activateTab(name) {
  closeAdminNav();
  document.querySelectorAll("[data-tab]").forEach((panel) => {
    panel.hidden = panel.getAttribute("data-tab") !== name;
  });
  document.querySelectorAll("[data-tab-btn]").forEach((btn) => {
    const isActive = btn.getAttribute("data-tab-btn") === name;
    btn.classList.toggle("active", isActive);
    if (isActive) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
}
if (document.querySelectorAll) {
  document.querySelectorAll("[data-tab-btn]").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.getAttribute("data-tab-btn")));
  });
}

loadProxy();

load();`;

  return pageShell({
    title: 'Provider admin',
    logoUrl: options.logoUrl,
    addonName: options.addonName,
    nonce: options.scriptNonce,
    body: `<div class="app-layout">
  <aside class="sidebar" aria-label="Admin navigation">
    <div class="sidebar-head">
      <img class="brand-logo" src="${escapeHtml(options.logoUrl)}" alt="" />
      <div class="brand-copy"><span class="brand-name">${escapeHtml(options.addonName)}</span><span class="brand-sub">Provider admin</span></div>
    </div>
    <div class="nav-group-label">Pages</div>
    <ul class="nav-list">
      <li><a class="nav-link" href="${escapeHtml(options.configureUrl)}">${SIDE_ICON_HOME}<span class="nav-label">Configure</span></a></li>
      <li><a class="nav-link" href="${escapeHtml(options.configureUrl)}#providers">${SIDE_ICON_LIST}<span class="nav-label">Working providers</span></a></li>
      <li><a class="nav-link" href="/admin" aria-current="page">${SIDE_ICON_SHIELD}<span class="nav-label">Admin</span></a></li>
    </ul>
    <div class="nav-group-label">Admin sections</div>
    <ul class="nav-list">
      <li><button type="button" class="nav-link active" data-tab-btn="overview" aria-current="page">${SIDE_ICON_ACTIVITY}<span class="nav-label">Overview</span></button></li>
      <li><button type="button" class="nav-link" data-tab-btn="providers">${SIDE_ICON_LIST}<span class="nav-label">Providers</span></button></li>
      <li><button type="button" class="nav-link" data-tab-btn="proxy">${SIDE_ICON_GLOBE}<span class="nav-label">Proxy</span></button></li>
      <li><button type="button" class="nav-link" data-tab-btn="settings">${SIDE_ICON_SLIDERS}<span class="nav-label">Settings</span></button></li>
    </ul>
  </aside>
  <div class="side-main">
  <header>
  <button type="button" id="admin-menu-btn" class="button nav-toggle-btn" aria-label="Open navigation" aria-expanded="false">&#9776;</button>
  <div class="brand">
    <div>
      <h1>Provider admin</h1>
      <p class="subtitle">Provider toggles apply immediately; credential, proxy, and timeout changes apply after a restart.</p>
    </div>
  </div>
  <div class="actions">
    <span class="badge"><span class="dot"></span><span id="policy-version">policy v${options.version}</span></span>
    <button type="button" id="refresh">Refresh</button>
    <button type="button" id="logout">Sign out</button>
  </div>
</header>
<section class="section" data-tab="overview">
  <div class="section-head">
    <h2>System status</h2>
    <span class="muted" id="health-checked">Checking health...</span>
    <button type="button" id="fleets-update">Force update fleets</button>
    <span class="status" id="fleets-update-status"></span>
  </div>
  <div class="settings">
    <div class="setting"><span>Overall</span><strong><span class="badge" id="health-overall"><span class="badge-dot"></span><span>Unknown</span></span></strong></div>
    <div class="setting"><span>Gateway uptime</span><strong id="health-uptime">—</strong></div>
    <div class="setting"><span>Started</span><strong id="health-started">—</strong></div>
    <div class="setting"><span>Fleets online</span><strong id="health-fleets">—</strong></div>
    <div class="setting"><span>Providers reporting</span><strong id="health-providers">—</strong></div>
    <div class="setting"><span>Requests</span><strong id="health-requests">—</strong></div>
    <div class="setting"><span>Empty results</span><strong id="health-empty">—</strong></div>
    <div class="setting"><span>Cache</span><strong id="health-cache">—</strong></div>
    <div class="setting"><span>Open circuits</span><strong id="health-circuits">—</strong></div>
  </div>
  <div class="components" id="health-fleet-cards"><p class="muted">Loading fleet health...</p></div>
</section>
<section class="section" data-tab="providers" hidden>
  <div class="section-head">
    <h2>Providers</h2>
    <span class="muted" id="provider-count"></span>
    <button type="button" id="providers-reset-all">Reset all</button>
    <button type="button" id="circuits-reset">Reset circuits</button>
  </div>
  <div class="search-bar">
    <span class="search-wrap">
      <input id="search" class="search-input" type="text" placeholder="Filter providers (e.g. vega, anime, movie)..." aria-label="Filter providers" />
      <button type="button" id="search-clear" class="search-clear" aria-label="Clear provider filter" title="Clear filter" hidden>&times;</button>
    </span>
    <span class="status" id="status"></span>
    <span class="status" id="duplicates"></span>
    <span class="status" id="reconcile"></span>
  </div>
  <div class="table-wrap">
    <table class="providers-table">
      <thead>
        <tr><th>Fleet</th><th>Provider</th><th>Types</th><th>Selection</th><th>Bundle</th><th>State</th><th>Calls</th><th>OK</th><th>Empty</th><th>Errors</th><th>Timeouts</th><th>Response</th><th>Yield</th><th>Avg ms</th><th>Last error</th><th>Actions</th></tr>
      </thead>
      <tbody id="provider-rows"><tr><td colspan="16" class="muted">Loading provider catalog...</td></tr></tbody>
    </table>
  </div>
</section>
${options.manifestProxyEnabled ? `<section class="section" data-tab="proxy" hidden>
  <div class="section-head"><h2>Stream manifest proxy</h2><span class="muted" id="proxy-version"></span><span class="status" id="proxy-status"></span></div>
  <p class="muted">Stream proxy (playback path): the player fetches signed manifest URLs through <code>/proxy/manifest</code>; in full mode segments also route through the Cloudflare segment Worker configured in Stream proxy via Cloudflare below. This does not change the IP the addon uses to fetch providers (that is the addon egress proxy). Changes save to this instance's Cloudflare settings row automatically when backup is configured. Headers are read from each provider stream automatically; add headers here only to override them. Manifest mode proxies only playlists. Full mode also routes media segments through the configured Cloudflare segment Worker (requires SEGMENT_PROXY_BASE_URL). A gateway-signed token is accepted without any entry (playlist fetch only, with the stream's own headers); a matching entry adds header overrides/full mode, and disabling an entry blocks its host. For a Whole domain entry, paste any stream URL: token paths/query are stripped and the registrable domain is registered (subdomains included, manifest mode only).</p>
  <div class="table-wrap">
    <table>
      <thead><tr><th>Match</th><th>Mode</th><th>Headers</th><th>State</th><th>Actions</th></tr></thead>
      <tbody id="proxy-rows"><tr><td colspan="5" class="muted">Loading manifest proxy entries...</td></tr></tbody>
    </table>
  </div>
  <div class="search-bar">
    <input id="proxy-match" class="search-input" type="url" placeholder="URL prefix — or paste any stream URL for a domain entry" aria-label="Manifest proxy URL prefix or stream URL" />
    <select id="proxy-kind" class="search-input" aria-label="Entry type">
      <option value="prefix">URL prefix</option>
      <option value="suffix">Whole domain</option>
    </select>
    <select id="proxy-mode" class="search-input" aria-label="Proxy mode">
      <option value="manifest">Manifest only</option>
      <option value="full">Manifest + segments</option>
    </select>
    <input id="proxy-referer" class="search-input" type="text" placeholder="Referer override (optional)" aria-label="Referer header override" />
    <input id="proxy-origin" class="search-input" type="text" placeholder="Origin override (optional)" aria-label="Origin header override" />
    <input id="proxy-ua" class="search-input" type="text" placeholder="User-Agent override (optional)" aria-label="User-Agent header override" />
    <button type="button" id="proxy-add">Add</button>
  </div>
</section>` : ''}
${credentialsHtml}
${integrationsHtml}
${residentialHtml}
${timeoutsHtml}
<section class="section" data-tab="overview">
  <div class="section-head"><h2>System resources</h2><span class="muted">gateway + fleets</span></div>
  <div class="settings">
    <div class="setting"><span>Disk used (data folder)</span><strong id="disk-used">—</strong></div>
    <div class="setting"><span>Disk free</span><strong id="disk-free">—</strong></div>
    <div class="setting"><span>Disk total</span><strong id="disk-total">—</strong></div>
    <div class="setting"><span>Disk path</span><strong id="disk-path">—</strong></div>
    <div class="setting"><span>RSS now</span><strong id="mem-rss">—</strong></div>
    <div class="setting"><span>Peak RSS</span><strong id="mem-peak">—</strong></div>
    <div class="setting"><span>Heap used</span><strong id="mem-heap-used">—</strong></div>
    <div class="setting"><span>Heap total</span><strong id="mem-heap-total">—</strong></div>
    <div class="setting"><span>Heap limit</span><strong id="mem-heap-limit">—</strong></div>
    <div class="setting"><span>External</span><strong id="mem-external">—</strong></div>
    <div class="setting"><span>System used</span><strong id="mem-sys-used">—</strong></div>
    <div class="setting"><span>System total</span><strong id="mem-sys-total">—</strong></div>
    <div class="setting"><span>System available</span><strong id="mem-sys-available">—</strong></div>
  </div>
</section>
<p class="footer">Locked providers are hard-disabled by policy. Providers disabled upstream stay inactive unless listed in <code>adoptUpstreamDisabled</code>. Overrides are stored in DATA_DIR/provider-overrides.json and backed up to this instance's Cloudflare settings row automatically on every change (toggles, credentials, proxy and manifest-proxy settings alike). On startup, an existing disk file wins; when no file exists yet, the remote backup restores settings (including on hosts without a persistent disk), then environment defaults fill any remaining gaps.</p>
  </div>
</div>`,
    scripts,
  });
}
