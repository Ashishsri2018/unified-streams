import { UI_CSS } from './ui/assets.js';
import { renderStandaloneStatusPageHtml } from './ui/pages.js';

export interface StatusPageOptions {
  addonName: string;
  logoUrl: string;
  configureUrl: string;
  scriptNonce: string;
  baseUrl?: string;
  version?: string;
  theme?: 'dark' | 'light';
}

export function getStatusCss(): string {
  return UI_CSS;
}

export function getStatusScripts(): string {
  return `const overall = document.getElementById("overall");
const checked = document.getElementById("checked");
const summary = document.getElementById("summary");
const components = document.getElementById("components");
const providerRows = document.getElementById("provider-rows");
const providerCount = document.getElementById("provider-count");
const providerSearch = document.getElementById("provider-search");

let cachedStats = [];

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[ch]);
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
function card(label, value, sub) {
  return '<div class="card"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) + '</div><div class="sub">' + esc(sub) + '</div></div>';
}
function statusClass(status) {
  return status === "ok" ? "ok" : status === "degraded" ? "degraded" : "error";
}

function renderTableRows() {
  const query = (providerSearch && providerSearch.value ? providerSearch.value.trim().toLowerCase() : "");
  const filtered = query
    ? cachedStats.filter((s) => (s.id && s.id.toLowerCase().includes(query)) || (s.component && s.component.toLowerCase().includes(query)))
    : cachedStats;

  providerCount.textContent = filtered.length + " of " + cachedStats.length + " provider circuits reporting";
  if (filtered.length === 0) {
    providerRows.innerHTML = '<tr><td colspan="12" class="muted">No matching providers found.</td></tr>';
    return;
  }
  providerRows.innerHTML = filtered.map((stat) => {
    const state = stat.state || "closed";
    const stateClass = state === "open" ? "error" : state === "half-open" ? "degraded" : "ok";
    return '<tr>' +
      '<td>' + esc(stat.component) + '</td>' +
      '<td class="mono">' + esc(stat.id) + '</td>' +
      '<td class="' + stateClass + '">' + esc(state) + '</td>' +
      '<td>' + num(stat.calls) + '</td>' +
      '<td>' + num(stat.ok) + '</td>' +
      '<td>' + num(stat.empty) + '</td>' +
      '<td>' + num(stat.errors) + '</td>' +
      '<td>' + num(stat.timeouts) + '</td>' +
      '<td>' + pct(stat.responseRate) + '</td>' +
      '<td>' + pct(stat.yieldRate) + '</td>' +
      '<td>' + ms(stat.avgMs) + '</td>' +
      '<td class="muted">' + esc(stat.lastError || "—") + '</td>' +
    '</tr>';
  }).join("");
}

function render(data) {
  const status = data.status || (data.ok ? "ok" : "error");
  overall.className = "badge " + statusClass(status);
  overall.innerHTML = '<span class="dot"></span><span>' + esc(status) + '</span>';
  checked.textContent = "Checked " + (data.checkedAt ? new Date(data.checkedAt).toLocaleString() : "now") + " · uptime " + num(data.uptimeSec) + "s";

  const streamCache = data.cache && data.cache.stream ? data.cache.stream : {};
  const comps = data.components || (data.fleets ? Object.entries(data.fleets).map(([key, val]) => ({
    name: key,
    displayName: key.toUpperCase(),
    ok: val && val.ok,
    latencyMs: val && val.latencyMs,
    health: val,
    process: { running: val && val.ok, uptimeSec: val && val.uptimeSec },
    error: val && val.error
  })) : []);

  cachedStats = (data.providers && Array.isArray(data.providers.stats)) ? data.providers.stats : [];
  if (cachedStats.length === 0 && data.fleets) {
    for (const [fleetKey, fleetVal] of Object.entries(data.fleets)) {
      if (fleetVal && fleetVal.providers && Array.isArray(fleetVal.providers.stats)) {
        for (const stat of fleetVal.providers.stats) {
          cachedStats.push(Object.assign({}, stat, { component: fleetKey }));
        }
      }
    }
  }

  const workingCount = comps.filter((c) => (c.status || (c.ok ? "ok" : "error")) === "ok").length;
  summary.innerHTML =
    card("Fleets", num(comps.length), workingCount + " of " + comps.length + " working") +
    card("Providers", num(data.providers && data.providers.total ? data.providers.total : cachedStats.length), cachedStats.length + " reporting") +
    card("Cache hits", num(streamCache.hits), num(streamCache.misses) + " misses · size " + num(streamCache.size)) +
    card("Requests", num(data.metrics && data.metrics.requests), num(data.metrics && data.metrics.emptyResults) + " empty results");

  components.innerHTML = comps.length === 0 ? '<p class="muted">No fleets enabled.</p>' : comps.map((component) => {
    const health = component.health || {};
    const process = component.process || {};
    const state = component.status || (component.ok ? (health.status || "ok") : "error");
    const stateLabel = state === "ok" ? "WORKING" : state === "degraded" ? "DEGRADED" : "OFFLINE";
    const updater = component.updater || (data.updater && data.updater[component.name]) || {};
    const updaterText = updater.lastError ? "Failed" : (updater.fetchedAt ? "Active" : "—");
    return '<div class="component ' + statusClass(state) + '">' +
      '<div class="component-head"><span class="component-name">' + esc(component.displayName || component.name) + '</span><span class="badge ' + statusClass(state) + '"><span class="dot"></span><span>' + esc(stateLabel) + '</span></span></div>' +
      '<div class="component-meta">' +
        '<span>Status <strong class="' + statusClass(state) + '">' + esc(stateLabel) + '</strong></span>' +
        '<span>Latency <strong>' + ms(component.latencyMs) + '</strong></span>' +
        '<span>Providers <strong>' + num(health.providers && health.providers.total) + '</strong></span>' +
        '<span>Circuits <strong>' + (health.providers && health.providers.circuits ? health.providers.circuits.open + " open" : "0 open") + '</strong></span>' +
        '<span>Process <strong>' + (process.running ? "running" : "stopped") + '</strong></span>' +
        '<span>Uptime <strong>' + num(process.uptimeSec) + 's</strong></span>' +
        '<span>Snapshot <strong>' + esc(health.snapshot && health.snapshot.sha ? String(health.snapshot.sha).slice(0, 8) : "—") + '</strong></span>' +
        '<span>Updater <strong class="' + (updater.lastError ? "error" : "muted") + '">' + esc(updaterText) + '</strong></span>' +
      '</div>' +
      (component.error ? '<div class="error-line">' + esc(component.error) + '</div>' : "") +
      (health.snapshot && health.snapshot.lastError && component.error !== health.snapshot.lastError ? '<div class="error-line">Snapshot: ' + esc(health.snapshot.lastError) + '</div>' : "") +
      (updater.lastError && component.error !== updater.lastError && (!component.error || !component.error.includes(updater.lastError)) ? '<div class="error-line">Updater: ' + esc(updater.lastError) + '</div>' : "") +
    '</div>';
  }).join("");

  renderTableRows();
}

async function refresh() {
  try {
    const response = await fetch("/health", { cache: "no-store" });
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error("HTTP " + response.status + " (invalid JSON)");
    }
    if (!data || typeof data !== "object") {
      throw new Error("HTTP " + response.status + " (invalid payload)");
    }
    render(data);
  } catch (error) {
    overall.className = "badge error";
    overall.innerHTML = '<span class="dot"></span><span>unreachable</span>';
    checked.textContent = "Health request failed: " + (error && error.message ? error.message : String(error));
  }
}

document.getElementById("refresh").addEventListener("click", refresh);
if (providerSearch) {
  providerSearch.addEventListener("input", renderTableRows);
}
refresh();
setInterval(refresh, 15000);`;
}

export function renderStatusPage(options: StatusPageOptions): string {
  return renderStandaloneStatusPageHtml({
    addonName: options.addonName,
    baseUrl: options.baseUrl ?? options.configureUrl,
    version: options.version ?? '',
    theme: options.theme ?? 'dark',
    scriptNonce: options.scriptNonce,
  });
}
