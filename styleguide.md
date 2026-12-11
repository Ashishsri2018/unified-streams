# UI/UX Styleguide — Unified Streams

Design system: `src/addon/ui/` (`tokens.ts`, `layout.ts`, `components.ts`) — tokens are the only source of color/spacing/radius/typography/motion. No framework, external font/icon package, or CDN.

## Principles
- Dark-first + full light theme, no wrong-theme flash (server reads `us_theme`); status never by color alone (badges carry text).
- Dense dashboard: sidebar + sticky topbar + content ≤1100px; functional ≥320px, keyboard-only, reduced-motion respected.
- Shared sidebar on every page; ≤980px it hides behind the same hamburger overlay (see `architecture.md` §3-4).

## Color tokens

| Token | Dark | Light |
|---|---|---|
| `--bg` | `#101114` | `#f4f6fa` |
| `--surface` | `#17191f` | `#ffffff` |
| `--surface-2` | `#20232b` | `#edf1f7` |
| `--surface-3` | `#292d37` | `#e4eaf3` |
| `--text` | `#f4f7fb` | `#151821` |
| `--muted` | `#a7afbd` | `#5d6675` |
| `--subtle` | `#7f8897` | `#7b8493` |
| `--line` | `#343a46` | `#d5dce8` |
| `--line-strong` | `#4e5668` | `#aeb8ca` |
| `--accent` | `#a9c2ff` | `#6f8fd8` |
| `--accent-2` | `#c8d6f5` | `#8da4dc` |
| `--on-accent` | `#111827` | `#ffffff` |
| `--ok` / `--warn` / `--bad` | `#34d399` / `#fbbf24` / `#fb7185` | `#047857` / `#b45309` / `#be123c` |

Tinted `--ok-bg`/`--warn-bg`/`--bad-bg` accompany semantics. Never hardcode `#fff`/`#000` outside `--on-accent`/shadows. Focus ring: `2px solid var(--focus)`, 2px offset.

## Type, spacing, motion
- Sans: `ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`. Mono: `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`.
- Scale 11/12/14/15/17/20/24px (`--text-xs`…`--text-2xl`); weights 400–800 (body → page title).
- Spacing 4, 8, 12, 16, 20, 24, 32, 40px (prefer `gap`); radii 6 chips, 8 controls, 10 cards, 14 dialogs, 999px pills.
- Easing `cubic-bezier(0.2, 0.7, 0.2, 1)`; hover 120ms, panel 160ms, sidebar 280ms; all motion stops under `prefers-reduced-motion`.

## Layout/components/assets
- Topbar 64px; content max 1100px. Cards: `--surface`, 1px `--line`, no heavy shadow; KPI cards link to their section.
- Controls: native radios (subtitle mode), `role="switch"` toggles, native selects/inputs; dialogs via `showModal()` (focus trap/Escape/restore).
- Dynamic strings via `textContent` (never raw provider/error HTML); icons single-defined inline SVG symbols (`#i-*`, 18px nav, `aria-hidden`).
- Critical tokens inline with nonce; full CSS/JS from hashed `/ui/app.css?v=…` + `/ui/app.js?v=…` (immutable, ETag/HEAD/304, no `'unsafe-inline'` in CSP).
- `us_theme`/`us_sidebar` cookies: no-flash rendering only; config lives in `localStorage` + install URL.
