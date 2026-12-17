/**
 * Shared component styles used by every dashboard page.
 * Also carries the legacy status/admin class names so those pages keep working
 * while moving onto the same token set.
 */

export const UI_COMPONENTS_CSS = `.btn, .button, button {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 40px;
  padding: 8px var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-weight: 600;
  line-height: 1.5;
  text-decoration: none;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.btn:hover, .button:hover, button:hover { border-color: var(--line-strong); background: var(--surface-3); }
.btn:disabled, .button:disabled, button:disabled { opacity: 0.5; cursor: not-allowed; }
.btn[aria-busy="true"], .button[aria-busy="true"], button[aria-busy="true"] { cursor: progress; }
.btn-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.btn-primary:hover { background: var(--accent-2); border-color: var(--accent-2); }
.btn-ghost { background: transparent; border-color: transparent; color: var(--muted); }
.btn-ghost:hover { color: var(--text); }
.btn-danger { color: var(--bad); background: var(--bad-bg); border-color: transparent; }
.btn-icon { width: 40px; min-width: 40px; padding: 0; }
.btn-block { width: 100%; }
.btn-sm { min-height: 32px; padding: 4px var(--space-3); font-size: var(--text-sm); }

.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  padding: var(--space-4);
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-bottom: var(--space-4);
}
.card-title { display: flex; align-items: center; gap: var(--space-2); }
.card-sub { margin-top: var(--space-1); color: var(--muted); font-size: var(--text-sm); }
.card-meta { color: var(--subtle); font-size: var(--text-sm); }
.card-note { margin-top: var(--space-3); color: var(--muted); font-size: var(--text-sm); }
.nested-card { background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-md); padding: var(--space-3); }

.kpi { display: grid; gap: var(--space-1); min-height: 104px; }
.kpi-label { color: var(--muted); font-size: var(--text-xs); font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
.kpi-value { font-size: var(--text-2xl); font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; }
.kpi-hint { color: var(--subtle); font-size: var(--text-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kpi-link { color: inherit; text-decoration: none; }
.kpi-link:hover .kpi-label { color: var(--accent); }
.kpi[aria-busy="true"] .kpi-value { color: var(--subtle); }

.badge, .status-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--muted);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
}
.badge-dot, .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--subtle); flex: none; }
.badge.ok, .status-pill.ok, .ok { color: var(--ok); }
.badge.ok .dot, .badge.ok .badge-dot, .ok .dot { background: var(--ok); }
.badge.warn, .status-pill.warn, .degraded, .badge.degraded { color: var(--warn); }
.badge.warn .dot, .badge.warn .badge-dot, .degraded .dot { background: var(--warn); }
.badge.bad, .status-pill.bad, .badge.error, .error { color: var(--bad); }
.badge.bad .dot, .badge.bad .badge-dot, .badge.error .dot, .error .dot { background: var(--bad); }
.badge.tint-ok { background: var(--ok-bg); border-color: transparent; color: var(--ok); }
.badge.tint-warn { background: var(--warn-bg); border-color: transparent; color: var(--warn); }
.badge.tint-bad { background: var(--bad-bg); border-color: transparent; color: var(--bad); }

.chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 24px;
  padding: 2px var(--space-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  color: var(--muted);
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
}
.chip-lead { background: var(--ok-bg); border-color: transparent; color: var(--ok); }
.chip-accent { background: var(--accent); border-color: transparent; color: var(--on-accent); }
.chip-button { cursor: pointer; min-height: 32px; padding: 4px var(--space-3); }
.chip button { min-height: 0; width: 16px; height: 16px; padding: 0; font-size: var(--text-sm); }
.chip-button:hover { border-color: var(--accent); color: var(--text); }
.chip-button[aria-pressed="true"], .chip-button[aria-pressed="true"]:hover { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.chip-row { display: flex; flex-wrap: wrap; gap: var(--space-2); }

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) 0;
}
.switch-copy { min-width: 0; }
.switch-copy strong { display: block; font-size: var(--text-base); font-weight: 600; }
.switch-copy span { display: block; margin-top: 2px; color: var(--muted); font-size: var(--text-sm); }
.switch {
  position: relative;
  display: block;
  flex: none;
  width: 38px;
  min-width: 38px;
  height: 22px;
  min-height: 0;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}
.switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--muted);
  transition: transform var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.switch[aria-checked="true"] { background: var(--accent); border-color: var(--accent); }
.switch[aria-checked="true"]::after { transform: translateX(16px); background: var(--on-accent); }
.switch:disabled { cursor: not-allowed; opacity: 0.55; }
@media (pointer: coarse) { .switch::before { content: ""; position: absolute; inset: -11px; } }

.segmented {
  display: inline-flex;
  gap: 2px;
  padding: 4px;
  border-radius: var(--radius-md);
  background: var(--surface-3);
  max-width: 100%;
  overflow-x: auto;
}
.segmented label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 4px var(--space-3);
  border-radius: var(--radius-sm);
  color: var(--muted);
  font-size: var(--text-sm);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.segmented input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.segmented input:checked + span { color: var(--on-accent); }
.segmented label:has(input:checked) { background: var(--accent); }
.segmented label:has(input:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }

.icon-sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
.field-grid, .field-grid-spaced { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); }
.field { display: grid; gap: var(--space-2); align-content: start; min-width: 0; }
.field-grid-spaced { margin-top: var(--space-4); }
.field-spaced { margin-top: var(--space-4); }
.field > label, .label { color: var(--text); font-size: var(--text-sm); font-weight: 600; }
.field-help { color: var(--muted); font-size: var(--text-sm); }
.field-error { color: var(--bad); font-size: var(--text-sm); }
input, select, textarea {
  width: 100%;
  min-height: 40px;
  padding: 8px var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
}
input:hover, select:hover { border-color: var(--line-strong); }
input:focus, select:focus { border-color: var(--accent); }
input[aria-invalid="true"], select[aria-invalid="true"] { border-color: var(--bad); }
input[type="number"] { appearance: textfield; -moz-appearance: textfield; }
input[type="number"]::-webkit-outer-spin-button,
input[type="number"]::-webkit-inner-spin-button { appearance: none; margin: 0; }
input::placeholder { color: var(--subtle); }
@media (pointer: coarse) { input, select, textarea { min-height: 44px; font-size: 16px; } }

.group-header {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin: var(--space-5) 0 var(--space-2);
  color: var(--subtle);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.group-header::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.group-count { color: var(--muted); letter-spacing: 0; text-transform: none; }

.provider-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
}
.provider-row + .provider-row { border-top-color: var(--line); border-top-left-radius: 0; border-top-right-radius: 0; }
.provider-row:hover { background: var(--surface-2); }
.check-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--accent); flex: none; }
.check-dot.off { background: var(--subtle); }
.provider-name { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.provider-id { color: var(--subtle); font-size: var(--text-xs); }
.provider-chips { display: flex; flex-wrap: wrap; gap: var(--space-1); margin-left: auto; justify-content: flex-end; }

.filter-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
.filter-list li { display: flex; gap: var(--space-2); color: var(--muted); font-size: var(--text-sm); }
.filter-list li::before { content: ""; flex: none; width: 6px; height: 6px; margin-top: 6px; border-radius: 50%; background: var(--accent); }
.filter-list strong { color: var(--text); font-weight: 600; }

.url-field {
  display: flex;
  align-items: stretch;
  gap: var(--space-2);
  padding: var(--space-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
}
.url-field input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--text-sm);
  word-break: break-all;
}
.url-field input:focus { outline: none; }
@media (pointer: coarse) { .url-field input { font-size: 16px; } }

.inline-status { min-height: 18px; margin-top: var(--space-2); color: var(--ok); font-size: var(--text-sm); }
.inline-status.is-error { color: var(--bad); }
.alert {
  padding: var(--space-3);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--bad-bg);
  color: var(--bad);
  font-size: var(--text-sm);
}
.alert-warn { background: var(--warn-bg); color: var(--warn); }
.alert ul { margin: var(--space-2) 0 0; padding-left: var(--space-5); }

.help-wrap { position: relative; display: inline-flex; align-items: center; }
.help { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 20px; min-width: 20px; height: 20px; min-height: 0; padding: 0; border-radius: 50%; border: 1px solid var(--line-strong); background: transparent; color: var(--muted); font-size: var(--text-xs); cursor: help; }
.help[aria-expanded="true"] { color: var(--accent); border-color: var(--accent); }
.tooltip {
  position: absolute;
  z-index: 30;
  bottom: calc(100% + 8px);
  left: 50%;
  width: max-content;
  max-width: 280px;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-3);
  color: var(--text);
  box-shadow: var(--shadow-md);
  font-size: var(--text-sm);
  font-weight: 400;
  line-height: 1.45;
  transform: translateX(-50%);
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease);
}
.help-wrap:hover .tooltip, .help-wrap:focus-within .tooltip, .help-wrap.is-open .tooltip { visibility: visible; opacity: 1; pointer-events: auto; }

.install-dialog { color: var(--text); }
.install-dialog {
  width: min(480px, calc(100vw - 32px));
  max-width: none;
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-dialog);
}
.install-dialog::backdrop { background: rgba(7, 8, 11, 0.72); backdrop-filter: blur(8px); }
.dialog-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.dialog-body { margin: var(--space-4) 0; display: grid; gap: var(--space-3); }
.dialog-actions, .card-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }

.table-wrap { max-width: 100%; overflow: auto; border: 1px solid var(--line); border-radius: var(--radius-md); }
table { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
caption { text-align: left; }
th, td { padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
th { position: sticky; top: 0; z-index: 1; background: var(--surface-2); color: var(--muted); font-size: var(--text-xs); font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
th[aria-sort] { cursor: pointer; }
.table-wrap th .btn { width: 100%; min-height: 0; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; justify-content: flex-start; }
.table-wrap th.num .btn { justify-content: flex-end; }
.table-wrap th .btn:hover { background: transparent; color: var(--text); }
tr:last-child td { border-bottom: 0; }
tbody tr:hover td { background: var(--surface-2); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
td.error-cell { max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 720px) {
  .table-wrap th:first-child, .table-wrap td:first-child { position: sticky; left: 0; z-index: 2; background: var(--surface); }
  .table-wrap th:first-child { z-index: 3; background: var(--surface-2); }
}

.search-bar { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; margin-bottom: var(--space-3); }
.search-input { max-width: 320px; }

.empty-state { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-8) var(--space-4); text-align: center; color: var(--muted); }
.empty-state strong { color: var(--text); font-size: var(--text-md); }
.empty-state p { max-width: 44ch; font-size: var(--text-sm); }

.skeleton { border-radius: var(--radius-sm); background: var(--surface-3); animation: us-pulse 1.4s ease-in-out infinite; }
.skeleton-row { height: 14px; margin: var(--space-2) 0; }
@keyframes us-pulse { 0%, 100% { opacity: 0.5; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .skeleton { animation: none; opacity: 0.6; } }

/* Legacy standalone pages (/providers, /admin) keep their shell layout. */
body:not(.app) main { max-width: 1180px; margin: 0 auto; padding: 36px var(--space-5) 80px; }
body:not(.app) header { display: flex; gap: var(--space-4); align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: var(--space-6); }
.brand { display: flex; gap: 14px; align-items: center; }
.logo { width: 52px; height: 52px; border-radius: var(--radius-lg); flex: none; }
.subtitle { margin-top: var(--space-1); color: var(--muted); font-size: var(--text-sm); }
.table-wrap { max-height: 560px; }

.section {
  margin-top: var(--space-4);
  padding: var(--space-5);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}
.section h2 { margin-bottom: var(--space-4); }
.components { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: var(--space-3); }
.component { padding: var(--space-3); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface-2); }
.component-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.component-name { font-size: var(--text-base); font-weight: 700; }
.component-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-1) var(--space-3); margin-top: var(--space-3); color: var(--muted); font-size: var(--text-sm); }
.component-meta strong { color: var(--text); font-weight: 600; }
.card .label { color: var(--muted); font-size: var(--text-xs); font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
.card .value { margin-top: var(--space-2); font-size: var(--text-2xl); font-weight: 700; letter-spacing: -0.02em; }
.card .sub { margin-top: var(--space-1); color: var(--muted); font-size: var(--text-sm); }
.error-line { margin-top: var(--space-3); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--bad-bg); color: var(--bad); font-size: var(--text-sm); word-break: break-word; }
.footer { margin-top: var(--space-5); color: var(--muted); font-size: var(--text-sm); }
.actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }

@media (max-width: 560px) {
  .dialog-actions, .card-actions { display: grid; }
  .filter-chips { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; }
  .filter-chips .chip { scroll-snap-align: start; }
}
`;
