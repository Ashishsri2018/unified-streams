import { UI_CSS } from './ui/assets.js';

export interface ProvidersPageOptions {
  addonName: string;
  logoUrl: string;
  configureUrl: string;
  scriptNonce: string;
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

export function getProvidersCss(): string {
  return `${UI_CSS}
.brand { display: flex; gap: 14px; align-items: center; }
.providers-nav { display: flex; gap: var(--space-2); flex-wrap: wrap; margin-bottom: var(--space-4); }
.providers-nav[hidden] { display: none; }
.logo { width: 52px; height: 52px; border-radius: var(--radius-lg); }
.subtitle { margin-top: 4px; font-size: var(--text-sm); }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; margin-bottom: var(--space-4); }
.chips { display: flex; flex-wrap: wrap; gap: var(--space-3); }
.provider {
  display: inline-flex;
  align-items: center;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--text-sm);
  font-weight: 600;
}
.empty { color: var(--muted); }`;
}

export function getProvidersScripts(): string {
  return `const list = document.getElementById("providers-list");
const count = document.getElementById("providers-count");
const updated = document.getElementById("providers-updated");
const refreshButton = document.getElementById("providers-refresh");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[ch]);
}

function isWorking(stat) {
  if (!stat) return false;
  if (String(stat.state || "closed") === "open") return false;
  const ok = Number(stat.ok) || 0;
  const empty = Number(stat.empty) || 0;
  const responded = Number.isFinite(Number(stat.responded))
    ? Number(stat.responded)
    : ok - empty;
  return responded > 0;
}

function render(data) {
  const stats = data && data.providers && Array.isArray(data.providers.stats) ? data.providers.stats : [];
  const seen = new Map();
  for (const stat of stats) {
    if (!isWorking(stat)) continue;
    const id = String(stat.id || "").trim();
    if (!id) continue;
    const key = id.toLowerCase();
    if (!seen.has(key)) seen.set(key, id);
  }
  const names = Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  count.textContent = names.length + (names.length === 1 ? " provider" : " providers");
  if (names.length === 0) {
    list.innerHTML = '<p class="empty">No working providers observed yet. Play something in Stremio to populate this list.</p>';
  } else {
    list.innerHTML = names.map((name) => '<span class="provider">' + esc(name) + '</span>').join("");
  }
  const checkedAt = data && data.checkedAt ? new Date(data.checkedAt) : new Date();
  updated.textContent = "Checked " + checkedAt.toLocaleTimeString() + " · refreshes every 15 seconds";
}

let refreshSeq = 0;

async function refresh() {
  const seq = ++refreshSeq;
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
    if (seq !== refreshSeq) return;
    render(data);
  } catch (error) {
    count.textContent = "—";
    updated.textContent = "Health request failed: " + (error && error.message ? error.message : String(error));
    list.innerHTML = '<p class="error-line">Could not load providers.</p>';
  }
}

refreshButton.addEventListener("click", refresh);

const menuButton = document.getElementById("providers-menu-btn");
const nav = document.getElementById("providers-nav");
if (menuButton && nav) {
  menuButton.addEventListener("click", () => {
    nav.hidden = !nav.hidden;
    menuButton.setAttribute("aria-expanded", String(!nav.hidden));
  });
}

refresh();
setInterval(refresh, 15000);`;
}

export function renderProvidersPage(options: ProvidersPageOptions): string {
  const css = getProvidersCss();
  const scripts = getProvidersScripts();

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#101114" />
<title>${escapeHtml(options.addonName)} - Working providers</title>
<style nonce="${escapeHtml(options.scriptNonce)}">${css}</style>
</head>
<body>
<main>
  <header>
    <button type="button" id="providers-menu-btn" class="button" aria-label="Open navigation" aria-expanded="false" aria-controls="providers-nav">&#9776;</button>
    <div class="brand">
      <img class="logo" src="${escapeHtml(options.logoUrl)}" alt="${escapeHtml(options.addonName)} Logo" />
      <div>
        <h1>Working providers</h1>
        <p class="subtitle">Providers that returned at least one stream since the addon started.</p>
      </div>
    </div>
    <div class="actions">
      <a class="button" href="${escapeHtml(options.configureUrl)}">Configure</a>
      <button type="button" id="providers-refresh">Refresh</button>
    </div>
  </header>
  <nav id="providers-nav" class="providers-nav" aria-label="Site navigation" hidden>
    <a class="button" href="${escapeHtml(options.configureUrl)}">Configure</a>
    <a class="button" href="/admin">Admin</a>
  </nav>

  <section class="section">
    <div class="section-head">
      <h2 id="providers-count">Loading...</h2>
      <span class="badge"><span class="dot"></span><span id="providers-updated">Loading health...</span></span>
    </div>
    <div class="chips" id="providers-list"></div>
  </section>

  <p class="footer">JSON: <a href="/health">/health</a> · This page refreshes every 15 seconds.</p>
</main>
<script nonce="${escapeHtml(options.scriptNonce)}">${scripts}</script>
</body>
</html>`;
}
