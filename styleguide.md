# UI/UX Styleguide — Unified Streams

The public dashboard uses one server-rendered design system defined in
`src/addon/ui/` (`tokens.ts`, `layout.ts`, `components.ts`). Tokens are the only
source of color, spacing, radius, typography, and motion. No framework, external
font, icon package, or CDN is used.

## 1. Principles
- Dark-first with a full light theme; no flash of the wrong theme (server reads `us_theme`).
- Dense but readable dashboard: sidebar + sticky topbar + content capped at 1100px.
- Status is never communicated by color alone; every badge has text.
- Functional from 320px upward, keyboard-only, and respectful of reduced motion.

## 2. Color tokens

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

Tinted backgrounds (`--ok-bg`, `--warn-bg`, `--bad-bg`) accompany semantic
colors. Never hardcode `#fff` or `#000` outside `--on-accent` and shadows.
Focus ring: `2px solid var(--focus)` with `2px` offset.

## 3. Typography
- Sans: `ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`.
- Mono: `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`.
- Scale: 11 / 12 / 14 / 15 / 17 / 20 / 24px (`--text-xs` … `--text-2xl`).
- Weights: 400 body, 500 secondary, 600 labels, 700 headings, 800 page title.

## 4. Spacing, radii, motion
- Spacing tokens: 4, 8, 12, 16, 20, 24, 32, 40px; prefer `gap` over margins.
- Radii: 6 (chips), 8 (controls), 10 (cards), 14 (dialogs), 999px (pills).
- Easing `cubic-bezier(0.2, 0.7, 0.2, 1)`; hover 120ms, panel 160ms, sidebar 280ms.
- All animation and smooth scrolling stop under `prefers-reduced-motion`.

## 5. Layout and components
- Sidebar 272px expanded / 72px collapsed; topbar 64px; content max 1100px.
- Below 980px the sidebar becomes a native `<dialog>` drawer with a mobile install bar.
- Cards use `--surface`, a 1px `--line` border, and no heavy shadow. KPI cards link to their section.
- Controls: native radios for subtitle mode, `role="switch"` buttons for toggles, native selects/inputs.
- Dialogs use `showModal()` for focus trapping, Escape, and focus restore.
- Dynamic strings are written with `textContent`; never inject raw provider/error HTML.
- Icons are inline SVG symbols (`#i-*`) defined once, 18px in navigation, `aria-hidden`.

## 6. Assets and CSP
- Critical tokens inline with nonce; full CSS from `/ui/app.css?v=<hash>` and JS from `/ui/app.js?v=<hash>`.
- Assets are immutable with ETags and HEAD/304 support. No `'unsafe-inline'` in CSP.
- Theme (`us_theme`) and sidebar (`us_sidebar`) cookies are for no-flash rendering only; core config lives in `localStorage` and the install URL.
