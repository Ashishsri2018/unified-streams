/**
 * App shell layout: always-visible sidebar on wide screens (hamburger
 * overlay at <=980px), sticky topbar, content and responsive rules.
 */

export const UI_LAYOUT_CSS = `.skip-link {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 1000;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  background: var(--surface-3);
  color: var(--text);
  font-weight: 600;
  transform: translateY(-160%);
  transition: transform var(--dur-fast) var(--ease);
}
.skip-link:focus { transform: translateY(0); }

.app-layout {
  display: grid;
  grid-template-columns: 272px minmax(0, 1fr);
  min-height: 100dvh;
}
.app-layout[data-sidebar="collapsed"] { grid-template-columns: 72px minmax(0, 1fr); }

.sidebar {
  position: sticky;
  top: 0;
  align-self: start;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 0 var(--space-3) var(--space-4);
  border-right: 1px solid var(--line);
  background: var(--surface);
  overflow-y: auto;
}
.sidebar-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 64px;
  padding: var(--space-3) 0;
  background: var(--surface);
}
.brand-logo { width: 36px; height: 36px; border-radius: var(--radius-md); flex: none; }
.brand-copy { min-width: 0; flex: 1; }
.brand-name { display: block; font-size: var(--text-base); font-weight: 700; letter-spacing: -0.02em; }
.brand-sub { display: block; color: var(--subtle); font-size: var(--text-xs); }

.nav-group-label {
  padding: 0 var(--space-3);
  margin-top: var(--space-4);
  color: var(--subtle);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.nav-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.nav-link {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 42px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-md);
  color: var(--muted);
  font-weight: 600;
  text-decoration: none;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.nav-link:hover { background: var(--surface-2); color: var(--text); }
.nav-link[aria-current="page"] { background: var(--surface-2); color: var(--text); }
.nav-link[aria-current="page"]::before {
  content: "";
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}
.nav-icon { width: 18px; height: 18px; flex: none; }
.nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-badge {
  flex: none;
  min-width: 22px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--muted);
  font-size: var(--text-xs);
  font-weight: 700;
  text-align: center;
}
.sidebar-footer { margin-top: auto; padding-top: var(--space-4); border-top: 1px solid var(--line); }
.sidebar-version { padding: var(--space-2) var(--space-3) 0; color: var(--subtle); font-size: var(--text-xs); }

.app-layout[data-sidebar="collapsed"] .brand-copy,
.app-layout[data-sidebar="collapsed"] .nav-label,
.app-layout[data-sidebar="collapsed"] .nav-badge,
.app-layout[data-sidebar="collapsed"] .nav-group-label,
.app-layout[data-sidebar="collapsed"] .sidebar-version { display: none; }
.app-layout[data-sidebar="collapsed"] .nav-link { justify-content: center; padding: 0; }
.app-layout[data-sidebar="collapsed"] .collapse-icon { transform: rotate(180deg); }

.main-col { display: flex; flex-direction: column; min-width: 0; }
.topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  backdrop-filter: blur(16px) saturate(1.2);
  border-bottom: 1px solid var(--line);
  transition: border-color var(--dur-base) var(--ease);
}
.topbar.is-scrolled { border-color: var(--line-strong); box-shadow: var(--shadow-sm); }
.topbar-inner {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  max-width: 1100px;
  min-height: 64px;
  margin: 0 auto;
  padding: var(--space-3) var(--space-6);
}
.topbar-copy { flex: 1; min-width: 0; }
.topbar-sub { margin-top: 2px; color: var(--muted); font-size: var(--text-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.topbar-actions { display: flex; align-items: center; gap: var(--space-2); flex: none; }
.topbar [data-action="open-drawer"] { display: none; }
.nav-toggle-btn { display: none; }

.content {
  width: 100%;
  max-width: 1100px;
  margin: 0 auto;
  padding: var(--space-6) var(--space-6) 96px;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
  margin-bottom: var(--space-5);
}
.panel-sub { margin-top: var(--space-1); color: var(--muted); font-size: var(--text-sm); }
.panel-meta { color: var(--subtle); font-size: var(--text-sm); }
.panel-stack { display: grid; gap: var(--space-4); }
.grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); }
.grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-4); }
.grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-3); }

@media (max-width: 980px) {
  body .app-layout, body .app-layout[data-sidebar="collapsed"] { grid-template-columns: minmax(0, 1fr); }
  .sidebar { display: none; }
  .app-layout[data-nav-open] .sidebar {
    display: flex;
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 60;
    width: min(84vw, 300px);
    height: 100dvh;
    border-right: 1px solid var(--line);
    box-shadow: var(--shadow-dialog);
  }
  .app-layout[data-nav-open] .sidebar .brand-copy { display: block; }
  .app-layout[data-nav-open] .sidebar .nav-label { display: block; }
  .app-layout[data-nav-open] .sidebar .nav-badge { display: inline-block; }
  .app-layout[data-nav-open] .sidebar .nav-group-label { display: block; }
  .app-layout[data-nav-open] .sidebar .sidebar-version { display: block; }
  .app-layout[data-nav-open] .sidebar .nav-link { justify-content: flex-start; padding: 0 var(--space-3); }
  .sidebar-head .btn { display: none; }
  .topbar [data-action="open-drawer"] { display: inline-flex; }
  .nav-toggle-btn { display: inline-flex; }
  .topbar-inner { min-height: 56px; padding: var(--space-3) var(--space-4); }
  .content { padding: var(--space-4) var(--space-4) 112px; }
  .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 720px) {
  .topbar-sub { display: none; }
  .topbar-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .grid-2, .grid-3 { grid-template-columns: minmax(0, 1fr); }
  .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hide-compact { display: none !important; }
}

@media (max-width: 560px) {
  .content { padding: var(--space-3) var(--space-3) 112px; }
  .grid-4 { grid-template-columns: minmax(0, 1fr); }
  .kpi-value { font-size: var(--text-xl); }
  .topbar-actions .btn-label { display: none; }
  .topbar-actions .btn { min-width: 40px; padding: 0 var(--space-3); }
}
`;
