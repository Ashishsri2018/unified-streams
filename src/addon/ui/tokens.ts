/**
 * Design tokens, reset, and typography for the public dashboard UI.
 * Kept as plain strings so every server-rendered page shares one stylesheet.
 */

export const UI_TOKENS_CSS = `:root {
  color-scheme: dark;

  --bg: #101114;
  --surface: #17191f;
  --surface-2: #20232b;
  --surface-3: #292d37;

  --text: #f4f7fb;
  --muted: #a7afbd;
  --subtle: #7f8897;

  --line: #343a46;
  --line-strong: #4e5668;

  --accent: #a9c2ff;
  --accent-2: #c8d6f5;
  --on-accent: #111827;

  --ok: #34d399;
  --warn: #fbbf24;
  --bad: #fb7185;
  --ok-bg: rgba(52, 211, 153, 0.12);
  --warn-bg: rgba(251, 191, 36, 0.12);
  --bad-bg: rgba(251, 113, 133, 0.12);

  --focus: #a9c2ff;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.24);
  --shadow-md: 0 18px 50px rgba(0, 0, 0, 0.34);
  --shadow-dialog: 0 24px 80px rgba(0, 0, 0, 0.42);

  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --radius-xl: 14px;
  --radius-pill: 999px;

  --text-xs: 11px;
  --text-sm: 12px;
  --text-base: 14px;
  --text-md: 15px;
  --text-lg: 17px;
  --text-xl: 20px;
  --text-2xl: 24px;

  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;

  --ease: cubic-bezier(0.2, 0.7, 0.2, 1);
  --dur-fast: 120ms;
  --dur-base: 160ms;
  --dur-slow: 280ms;
}

:root[data-theme="light"] {
  color-scheme: light;

  --bg: #f4f6fa;
  --surface: #ffffff;
  --surface-2: #edf1f7;
  --surface-3: #e4eaf3;

  --text: #151821;
  --muted: #5d6675;
  --subtle: #7b8493;

  --line: #d5dce8;
  --line-strong: #aeb8ca;

  --accent: #6f8fd8;
  --accent-2: #8da4dc;
  --on-accent: #ffffff;

  --ok: #047857;
  --warn: #b45309;
  --bad: #be123c;
  --ok-bg: rgba(4, 120, 87, 0.1);
  --warn-bg: rgba(180, 83, 9, 0.1);
  --bad-bg: rgba(190, 18, 60, 0.1);

  --focus: #6f8fd8;
  --shadow-sm: 0 1px 2px rgba(38, 50, 76, 0.08);
  --shadow-md: 0 18px 44px rgba(38, 50, 76, 0.12);
  --shadow-dialog: 0 24px 64px rgba(38, 50, 76, 0.18);
}

*, *::before, *::after { box-sizing: border-box; }

html {
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: var(--text-base);
  line-height: 1.5;
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  min-height: 100dvh;
  color: var(--text);
  background: var(--bg);
}

h1, h2, h3, h4 { margin: 0; font-weight: 700; line-height: 1.2; letter-spacing: -0.02em; }
h1 { font-size: var(--text-xl); font-weight: 800; }
h2 { font-size: var(--text-lg); }
h3 { font-size: var(--text-md); }
p { margin: 0; }
a { color: var(--accent); }
a:hover { color: var(--accent-2); }
code, .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; }
code { font-size: 0.95em; }

:where(button, a, input, select, textarea, [tabindex]):focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

[hidden] { display: none !important; }

.muted { color: var(--muted); }
.subtle { color: var(--subtle); }
.nowrap { white-space: nowrap; }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

@media (pointer: coarse) {
  input, select, textarea { font-size: 16px; }
}

@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto !important; }
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}

@media (forced-colors: active) {
  .card, .kpi, .btn, .chip, .switch, input, select { border: 1px solid CanvasText; }
  .badge, .status-pill { border: 1px solid CanvasText; }
}

@media print {
  .sidebar, .sidebar-drawer, .topbar, .mobile-install-bar, .install-dialog { display: none !important; }
  .app-layout { display: block !important; }
  .content { max-width: none; padding: 0; }
  .panel[hidden] { display: block !important; }
}
`;
