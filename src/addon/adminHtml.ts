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
  remoteBackupEnabled: boolean;
  manifestProxyEnabled?: boolean;
  credentials?: ProviderCredentialsStatus;
  integrations?: RuntimeConfigStatus;
  residential?: RuntimeConfigStatus;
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
  options?: Array<{ value: string; label: string }>;
}

interface AdminGroupSpec {
  id: 'credentials' | 'integrations' | 'residential';
  title: string;
  description: string;
  prefix: 'credential' | 'integration' | 'residential';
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
    title: 'Cloudflare &amp; segment proxy',
    description:
      'Stored in <code>DATA_DIR/runtime-config.json</code> with 0600 permissions. Stored values override environment fallbacks. Restart the gateway to apply. Choose the Cloudflare log sink here or with <code>LOG_SINK</code>.',
    prefix: 'integration',
    endpoint: '/admin/api/integrations',
    versionPrefix: 'config',
    saveLabel: 'Save integrations',
    emptyMessage: 'Enter a value or check Clear for at least one field.',
    loadError: 'Integration status failed',
    fields: [
      { field: 'cloudflareWorkerUrl', label: 'Cloudflare Worker URL', type: 'url', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'cloudflareToken', label: 'Cloudflare token', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'segmentProxyBaseUrl', label: 'Segment proxy URL', type: 'url', clearLabel: 'Clear (suppresses env fallback)' },
      { field: 'segmentProxyTokenTtlMs', label: 'Segment token TTL (ms)', type: 'number', clearLabel: 'Reset to default' },
      { field: 'manifestProxyTokenTtlMs', label: 'Manifest token TTL (ms)', type: 'number', clearLabel: 'Reset to default' },
      { field: 'manifestProxySecret', label: 'Manifest proxy secret', type: 'password', clearLabel: 'Clear (suppresses env fallback)' },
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
    title: 'Residential proxy',
    description:
      'Stored in <code>DATA_DIR/runtime-config.json</code> and backed up to this instance\'s Cloudflare settings row on every save, so it survives container restarts without a volume. Default disabled. Restart the gateway to apply. Recommended home-side setup: run 3proxy or gost behind Tailscale/WireGuard. Use <code>*</code> in host suffixes to proxy every provider request across all fleets.',
    prefix: 'residential',
    endpoint: '/admin/api/integrations',
    versionPrefix: 'config',
    saveLabel: 'Save residential proxy',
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
      { field: 'residentialProxyTimeoutMs', label: 'Timeout (ms)', type: 'number', clearLabel: 'Reset to default (10000)' },
    ],
  },
];

function sourceLabel(status: AdminFieldStatus | undefined, type: AdminFieldSpec['type']): string {
  if (!status?.configured) return status?.source === 'cleared' ? 'cleared' : 'not set';
  const label = status.source === 'file' ? 'stored' : 'from env';
  return type === 'number' && status.value !== undefined ? `${label} (${status.value} ms)` : label;
}

function renderResidentialStatusBlock(): string {
  return `<div class="search-bar" id="residential-live" style="margin-bottom:14px">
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
      const label = sourceLabel(status, spec.type);
      const input =
        spec.type === 'select'
          ? `<select id="${id}"><option value="">Leave unchanged</option>${(spec.options ?? [])
              .map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`)
              .join('')}</select>`
          : `<input id="${id}" type="${spec.type}" autocomplete="${spec.type === 'password' ? 'new-password' : 'off'}" placeholder="${escapeHtml(
              spec.type === 'number' && status?.value !== undefined
                ? `Current: ${status.value}`
                : 'Leave blank to keep current value',
            )}"${spec.type === 'number' ? ' min="60000" step="1000"' : ''} />`;
      return `<div class="credential">
      <div class="credential-head"><span>${escapeHtml(spec.label)}</span><span class="pill ${status?.configured ? 'on' : 'off'}" id="${id}-state">${escapeHtml(label)}</span></div>
      ${input}
      <label class="clear"><input id="${id}-clear" type="checkbox" /> ${escapeHtml(spec.clearLabel)}</label>
    </div>`;
    })
    .join('');
  const liveBlock = group.id === 'residential' ? renderResidentialStatusBlock() : '';
  return `<section class="section" id="${group.id}-section">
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

function baseCss(): string {
  return `${UI_CSS}
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.section-head h2 { margin: 0; }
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
  const settings = options.settings;
  const settingsHtml = settings
    ? `<div class="settings">
  <div class="setting"><span>Instance profile</span><strong>${escapeHtml(settings.instanceProfile)}</strong></div>
  <div class="setting"><span>Backend timeout</span><strong>${settings.backendTimeoutMs} ms</strong></div>
  <div class="setting"><span>Global deadline</span><strong>${settings.globalDeadlineMs} ms</strong></div>
  <div class="setting"><span>Search timeout</span><strong>${settings.searchTimeoutMs} ms</strong></div>
  <div class="setting"><span>Scraper concurrency</span><strong>${settings.scraperConcurrency}</strong></div>
  <div class="setting"><span>SA7 concurrency</span><strong>${settings.sa7Concurrency}</strong></div>
  <div class="setting"><span>Circuit threshold</span><strong>${settings.circuitFailureThreshold}</strong></div>
  <div class="setting"><span>Circuit cooldown</span><strong>${settings.circuitCooldownMs} ms</strong></div>
</div>
<p class="footer">Timeouts are deploy-time settings. Change and restart to apply.</p>`
    : '<p class="empty">Runtime settings unavailable.</p>';

  const credentialsHtml = options.credentials
    ? renderAdminGroup(ADMIN_GROUPS[0], options.credentials.version, options.credentials.fields)
    : '';

  const integrationsHtml = options.integrations
    ? renderAdminGroup(ADMIN_GROUPS[1], options.integrations.version, options.integrations.fields)
    : '';

  const residentialHtml = options.residential
    ? renderAdminGroup(ADMIN_GROUPS[2], options.residential.version, options.residential.fields)
    : '';

  const scripts = `const providerRows = document.getElementById("provider-rows");
const statusLine = document.getElementById("status");
const versionLabel = document.getElementById("policy-version");
const searchInput = document.getElementById("search");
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
  container.innerHTML = components.map((component) => {
    const status = component.status || (component.ok ? "ok" : "error");
    const statusClass = status === "ok" ? "ok" : status === "degraded" ? "degraded" : "error";
    const statusLabel = status === "ok" ? "WORKING" : status === "degraded" ? "DEGRADED" : "OFFLINE";
    const health = component.health || {};
    const processInfo = component.process || {};
    const updater = component.updater || {};
    const updaterText = updater.lastError ? "Failed" : (updater.fetchedAt ? "Active" : "—");
    const snapshot = health.snapshot && health.snapshot.sha ? String(health.snapshot.sha).slice(0, 8) : "—";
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

function applySearch() {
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
  countLabel.textContent = total + (total === 1 ? " provider" : " providers");
  applySearch();
}

let loadSeq = 0;
let healthSeq = 0;

async function load() {
  const seq = ++loadSeq;
  setStatus("Loading catalog...");
  const [catalogResponse, healthResponse] = await Promise.all([
    fetch("/admin/api/catalog", { cache: "no-store" }).catch(() => null),
    fetch("/health", { cache: "no-store" }).catch(() => null)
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
    setStatus("Loaded.");
  } catch (error) {
    setStatus("Catalog request failed: " + (error && error.message ? error.message : String(error)));
  }
}

async function loadHealth() {
  const seq = ++healthSeq;
  try {
    const response = await fetch("/health", { cache: "no-store" });
    const health = await response.json();
    if (seq !== healthSeq) return;
    renderMemory(health);
    renderHealth(health);
  } catch {
    renderMemory(null);
    renderHealth(null);
  }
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
    setStatus("Updated " + id + ".");
    await load();
  } catch (error) {
    setStatus("Update failed: " + (error && error.message ? error.message : String(error)));
  }
}

providerRows.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-fleet]");
  if (!button || button.disabled) return;
  void toggle(button.dataset.fleet, button.dataset.id, button.dataset.enabled);
});

searchInput.addEventListener("input", applySearch);
async function saveToCloudflare() {
  const button = document.getElementById("save-remote");
  setStatus("Saving overrides to Cloudflare...");
  if (button) button.disabled = true;
  try {
    const response = await fetch("/admin/api/providers/save", { method: "POST" });
    const data = await response.json();
    if (response.status === 401) { window.location.href = "/admin"; return; }
    if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
    setStatus("Saved to Cloudflare (remote v" + data.remoteVersion + ").");
  } catch (error) {
    setStatus("Cloudflare save failed: " + (error && error.message ? error.message : String(error)));
  } finally {
    if (button) button.disabled = false;
  }
}

document.getElementById("refresh").addEventListener("click", () => void load());
document.getElementById("save-remote").addEventListener("click", () => void saveToCloudflare());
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
    return '<tr>'
      + '<td class="mono">' + esc(entry.match) + '</td>'
      + '<td>' + pill(full ? "on" : "off", full ? "full (segments)" : "manifest") + '</td>'
      + '<td class="muted">' + esc(headers || "auto from stream") + '</td>'
      + '<td>' + state + '</td>'
      + '<td class="row-actions">'
      + '<button type="button" data-proxy-mode="' + esc(entry.id) + '" data-mode="' + (full ? "manifest" : "full") + '">' + (full ? "Manifest only" : "Proxy segments") + '</button>'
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
    if (response.status === 401) { window.location.href = "/admin"; return; }
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data && data.error ? data.error : "HTTP " + response.status);
    renderProxy(data);
    setStatus(data.remoteSaved === false
      ? "Manifest proxy updated locally; Cloudflare backup is not configured or failed."
      : "Manifest proxy updated and saved to Cloudflare.");
  } catch (error) {
    setStatus("Manifest proxy update failed: " + (error && error.message ? error.message : String(error)));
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
  proxyAddButton.addEventListener("click", () => {
    const match = (proxyMatch.value || "").trim();
    if (!match) { setStatus("Manifest proxy URL is required.", true); return; }
    const headers = {};
    const referer = (proxyReferer.value || "").trim();
    const origin = (proxyOrigin.value || "").trim();
    const userAgent = (proxyUserAgent.value || "").trim();
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;
    if (userAgent) headers["User-Agent"] = userAgent;
    void proxyAction("/admin/api/manifest-proxy/add", {
      match,
      mode: proxyMode ? proxyMode.value : "manifest",
      headers
    });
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
      label = sourceLabel + " (" + state.value + " ms)";
    }
    element.textContent = label;
    element.className = "pill " + (state.configured ? "on" : "off");
  }
}

async function loadAdminGroup(group) {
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
      await runProxyTest();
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
      if (group.id === "residential") {
        updateProxyHostsLabel({ fields: data.fields });
        await runProxyTest();
      }
      for (const spec of group.fields) {
        const input = document.getElementById(group.prefix + "-" + spec.field);
        const clear = document.getElementById(group.prefix + "-" + spec.field + "-clear");
        if (input) input.value = "";
        if (clear) clear.checked = false;
      }
      setText(group.id + "-status", group.id === "residential"
        ? (data.remoteSaved === false
            ? "Saved locally; Cloudflare backup failed or is not configured."
            : "Saved and backed up to Cloudflare. Applies after the next restart.")
        : "Saved. Restart the gateway to apply.");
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
    const checkedEl = document.getElementById("res-proxy-checked");
    if (checkedEl) checkedEl.textContent = new Date().toLocaleTimeString();
    if (stateEl) { stateEl.className = "pill off"; stateEl.textContent = "failed"; }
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

loadProxy();

load();
setInterval(load, 30000);
setInterval(loadHealth, 15000);`;

  return pageShell({
    title: 'Provider admin',
    logoUrl: options.logoUrl,
    addonName: options.addonName,
    nonce: options.scriptNonce,
    body: `<header>
  <div class="brand">
    <img class="logo" src="${escapeHtml(options.logoUrl)}" alt="" />
    <div>
      <h1>Provider admin</h1>
      <p class="subtitle">Runtime enable/disable across fleets. Changes persist and apply without a restart.</p>
    </div>
  </div>
  <div class="actions">
    <span class="badge"><span class="dot"></span><span id="policy-version">policy v${options.version}</span></span>
    <a class="button" href="${escapeHtml(options.configureUrl)}">Configure</a>
    <button type="button" id="refresh">Refresh</button>
    <button type="button" id="save-remote"${options.remoteBackupEnabled ? '' : ' disabled title="Set the Cloudflare Worker URL to enable remote backup"'}>Save to Cloudflare</button>
    <button type="button" id="logout">Sign out</button>
  </div>
</header>
<section class="section">
  <div class="section-head">
    <h2>System status</h2>
    <span class="muted" id="health-checked">Checking health...</span>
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
<section class="section">
  <div class="section-head">
    <h2>Providers</h2>
    <span class="muted" id="provider-count"></span>
  </div>
  <div class="search-bar">
    <input id="search" class="search-input" type="search" placeholder="Filter providers (e.g. vega, anime, movie)..." aria-label="Filter providers" />
    <span class="status" id="status"></span>
    <span class="status" id="duplicates"></span>
    <span class="status" id="reconcile"></span>
  </div>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>Fleet</th><th>Provider</th><th>Types</th><th>Selection</th><th>Bundle</th><th>State</th><th>Calls</th><th>OK</th><th>Empty</th><th>Errors</th><th>Timeouts</th><th>Response</th><th>Yield</th><th>Avg ms</th><th>Last error</th><th>Actions</th></tr>
      </thead>
      <tbody id="provider-rows"><tr><td colspan="16" class="muted">Loading provider catalog...</td></tr></tbody>
    </table>
  </div>
</section>
${options.manifestProxyEnabled ? `<section class="section">
  <div class="section-head"><h2>Manifest proxy</h2><span class="muted" id="proxy-version"></span></div>
  <p class="muted">Changes save to this instance's Cloudflare settings row automatically when backup is configured. Headers are read from each provider stream automatically; add headers here only to override them. Manifest mode proxies only playlists. Full mode also routes media segments through the configured Cloudflare segment Worker (requires SEGMENT_PROXY_BASE_URL).</p>
  <div class="table-wrap">
    <table>
      <thead><tr><th>URL prefix</th><th>Mode</th><th>Headers</th><th>State</th><th>Actions</th></tr></thead>
      <tbody id="proxy-rows"><tr><td colspan="5" class="muted">Loading manifest proxy entries...</td></tr></tbody>
    </table>
  </div>
  <div class="search-bar">
    <input id="proxy-match" class="search-input" type="url" placeholder="https://moon.goldenkite.top/" aria-label="Manifest proxy URL prefix" />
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
<section class="section">
  <div class="section-head"><h2>Runtime settings</h2><span class="muted">read-only</span></div>
  ${settingsHtml}
</section>
<section class="section">
  <div class="section-head"><h2>System resources</h2><span class="muted">gateway + fleets</span></div>
  <div class="settings">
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
<p class="footer">Locked providers are hard-disabled by policy. Providers disabled upstream stay inactive unless listed in <code>adoptUpstreamDisabled</code>. Overrides are stored in DATA_DIR/provider-overrides.json. Use Save to Cloudflare to restore them after a deploy on hosts without a persistent disk; remote settings take precedence when present at startup.</p>`,
    scripts,
  });
}
