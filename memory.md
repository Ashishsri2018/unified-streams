# Unified Streams — Condensed Project History

Chronological session log plus the former changelog, attribution notice, ADRs,
duplication audit, provider-policy design doc, and ops runbook.
Full technical detail lives in the code and `architecture.md`; provider audit notes are
local-only. Live domains, IDs, and secrets are intentionally redacted.

## Contents
- [Build-out and architecture](#build-out-and-architecture)
- [Session log](#session-log)
- [Release history](#release-history)
- [Key decisions and conventions](#key-decisions-and-conventions)
- [Provider policy design](#provider-policy-design)
- [Consolidated subsystems](#consolidated-subsystems)
- [Operations runbook](#operations-runbook)
- [Third-party attribution](#third-party-attribution)

## Build-out and architecture
- Node 22 / ESM / strict TypeScript package with Zod env schema, zero-`any` ESLint, Vitest, Docker, and CI/CD.
- Shared `src/core/`: logger + Cloudflare ingest, telemetry, 180s/30s non-empty-only gateway cache, content-ID/metadata resolution, provider policy, worker contracts, concurrency, URL/stream classification, quality/size/subtitle helpers.
- Three loopback fleets (SA7 CJS, Nuvio/Vega ESM) exposing only `/internal/{health,stream,reload,providers,providers/selection}`, with in-process updaters (GitHub/Codeberg head SHA resolution, atomic swaps, 20–24h jittered schedule, 5-minute failure retry).
- Gateway routes: manifest, stream, configure dashboard, catalog, health, stats, status, providers, protected admin, manifest/segment/GramCinema proxies, logo; explicit GET/HEAD/OPTIONS and fail-open `{ "streams": [] }`.
- Deployed to Beamup (Dokku) and Railway. CI runs policy → icon → lint → typecheck → tests → build → Docker smoke, then deploys both; a one-shot cleanup workflow removes legacy provider env vars.

## Session log

### Observability and provider policy
- Added per-provider health/stats and a dark `/status` dashboard (WORKING/DEGRADED/OFFLINE, latency, updater banners, search, 15s refresh), later reused by `/admin`.
- Migrated SA7 to deny-list; consolidated policy into `config/providers.json` with `instances.<profile>` overrides and per-instance timeout files. CI sets only `INSTANCE_PROFILE` plus credentials.
- Hard-disabled torrentio, Internet Archive, YouTube, live TV, BDIX scrapers, Wikimedia and `mxplayer`; `vixsrc` denied on Railway, active on Beamup.
- Diagnosed 100%-empty health rows: mostly genre/catalog mismatch plus swallowed `catch → []` upstream failures. Added `src/core/networkClassifier.ts` (AsyncLocalStorage request tracking across fleets), real `lastError`, and call counters; SA7 `ok` now counts clean empties.

### Reliability, routing and classification
- Timeouts settled at 13s global / 12s backend / 11s worker for Beamup's ~13–14s proxy cut-off; Railway uses 38s/34s/33s. Workers derive deadlines from `BACKEND_TIMEOUT_MS`, abort on gateway disconnect, return partial results before the deadline. Stream responses are `no-store`.
- Replaced Vega's provider transport shim with native `fetch` for gateway→worker loopback calls; the shim had inherited Vega's 15s timeout and aborted slow fleets long before the configured backend budget.
- Unified URL/stream classification in `src/core/urlClassifier.ts`: extensionless CDN links stay in `url`, HTML/embed pages go to `externalUrl` with 🖥️, archives keep 🔲 + 🖥️, Streamtape `/get_video` is a direct endpoint despite being an embed host.
- Fixed Undici `ByteString` crashes from Unicode en-dash year ranges via `parseCanonicalYear` and hardened metadata header building; fixed Vega `parseRequest` XOR rejection of requests carrying both IMDb and forwarded TMDB IDs.
- Nuvio snapshot manager moved to stale-while-revalidate; Codeberg head resolution switched to `/branches/:branch` (with `/commits?sha=` fallback), ending a 5-minute retry loop. Manifest parser skips duplicate scraper ids.
- `mergeAndFilterStreams` now records a dedupe key only after filtering, so a filtered high-ranked duplicate no longer suppresses a valid lower-ranked copy.
- Added Vega/Nuvio/SA7 episode-matching improvements (season-aware titles, episode lists, four-digit anime episodes, season-label rejection) plus an SA7 post-filter; documented the absolute-numbering caveat.
- Vega records deadline-truncated providers as `skipped`; deadline-arriving responses are partial; cache coalescing preserves the partial flag so partial results use the 30s TTL.

### Memory, security and ops hardening
- VPS: THP `madvise`, fixed systemd `NODE_OPTIONS` quoting, and an `LD_PRELOAD` `malloc_trim` helper that trims only after CPU-idle bursts. Railway lacks the helper; its idle RSS stays high (~270–320 MB) due to retained glibc heap, so the gateway cache cap was reduced from 5000 to 100 and memory telemetry was added to `/health` and `/admin`.
- Redacted live domains, infra IDs and hardcoded keys; rotated the TMDB key; purged Git history. CI ignores `**.md` and doc commits use `[skip ci]`.
- Review fixes: removed the entrypoint `defaults.env` loop, gated Vega's global fetch shim on its AsyncLocalStorage context, validated forwarded base URLs, made `LogQueue.close` await in-flight flushes, wrapped Express async routes, hardened Cloudflare ingest auth/query limits, propagated Vega failures, restricted Cinemeta priming to movies, fixed URL classifier ambiguities, threaded abort signals, enforced SA7 proxy-header sanitization, added Secure/host-only cookie handling and TLS verification in Vega.
- Added response guards: SA7 `tracker.js` and Nuvio `loader.ts` reject binaries/media paths and bodies over 16 MiB before reading, preventing multi-GB HDHub4u/R2 downloads from killing workers. Vega's native fetch path caps at 32 MiB; its dormant cURL path buffers before capping.
- Updater head fetches retry up to 3 times with 250/750 ms backoff on network errors, 429 and 5xx; permanent 4xx is not retried. SA7/Nuvio/Vega now log configured provider IDs that vanish from a new manifest (cold-start limitation only).
- Fixed `apply-env.mjs` Dokku app-name derivation (`<deployment>/<app>` → dash), proxy-safe admin origin checks, and `wrangler-action` secret wiring for the segment Worker.

### Runtime admin and remote settings
- Added `src/core/providerOverrides.ts` (Zod file store, atomic writes) and `/admin`, `/admin/login`, `/admin/logout`, plus catalog/toggle APIs. Toggles persist locally, clear the gateway cache, and apply without restart; `locked` is absolute. The table merges `/health` metrics and shows new/updated/missing/`upstream disabled` badges.
- All three fleets expose `/internal/providers` and `/internal/providers/selection`; they apply full override maps in place. Zero enabled providers no longer blocks snapshot installation.
- Vega telemetry no longer resets on admin toggle (`clearCaches()` clears caches and bumps generation only; telemetry resets in `dispose()`).
- Cloudflare D1 `app_settings` table (`0002_settings.sql`) backs optional remote provider/manifest-proxy settings. Startup prefers the remote snapshot over `DATA_DIR/provider-overrides.json`; `/admin` has an explicit `Save to Cloudflare` button. One global document means the last writer wins; remote load failures only log.

### Content ID work
- `mal:`, `kitsu:` and `tvdb:` IDs resolve end-to-end and are advertised in the manifest. MAL uses AnimeAPI with Jikan/TMDB fallback; Kitsu maps to MAL first; TVDB series use TVMaze and TVDB movies/TVMaze misses use TMDB `external_source=tvdb_id`. IDs are rewritten to `tt…`/`tmdb:…` with season/episode suffixes preserved before fan-out; unresolved IDs return empty without fan-out.
- Bidirectional mapping: `resolveImdb` falls back to TMDB `/find?external_source=imdb_id`, the resolver fills whichever of IMDb/TMDB AnimeAPI omits, and the gateway cache key is the canonical identity so `tt…` and `tmdb:…` requests share an entry.
- Metadata lookups are bounded by `GLOBAL_DEADLINE_MS - BACKEND_TIMEOUT_MS` (anime clamped to 500–2000ms, others 250–5000ms); budget expiries and transient failures are not negatively cached, 404s keep 60s, other failures 5s.
- Provider health renamed `successRate` → `responseRate` and added `yieldRate` (`responded / calls`); a response with no streams no longer looks fully healthy.

### Provider allocation and reachability
- Railway runs one copy per duplicate group (first fleet in `duplicatePriority: nuvio > vega > sa7`); Beamup runs every non-primary copy as backup. Zero-yield providers are denied on Railway and active on Beamup; slower single-copy providers moved the same way.
- Live probes: a Railway reachability script found homepage reachability is a poor proxy for yield; a 5-title stream-link check returned 86% working links (mostly 404/429); a dual-gateway comparison found 872 streams / 829 unique URLs with only 30 overlapping and ~30 URLs containing unencoded spaces.
- Re-vendored the Vega baseline to upstream `a52ea5d` (68 manifest entries, 41 provider dirs); runtime updates only refresh `DATA_DIR`, so the committed baseline is a static seed.
- `canonicalizeStreamKey` drops recognized signing params (CloudFront, AWS SigV4, febbox `sign`/`t`, goldenkite `s`) so re-signed duplicates collapse; generic token params stay to preserve selector semantics.

### Proxies and link refresh
- Rynara/Vidy signed manifests are IP-bound and require `Referer: https://www.vidy.st/`; `/proxy/manifest?t=…` fetches the playlist from the Railway egress with server-side headers and rewrites child playlists only. Tokens are `{u,e}` HMAC with a 6h TTL, re-checked against the live allowlist per request.
- Nuvio does not forward `proxyHeaders` to cross-host segments after rewrite, so the Vidy/Reno links failed with 443/buffering. Implemented split `full` mode: segments, init maps and LL-HLS parts are signed to a stateless Cloudflare Worker (`cloudflare/segment-proxy`) that applies non-secret headers, a validated `Range`, in-prefix redirects, and streams with `no-store` CORS. Rewriting requires an explicit `MANIFEST_PROXY_SECRET` plus `SEGMENT_PROXY_BASE_URL`; not deployed.
- GramCinema/LinkerX `genLink` URLs expire in under an hour and the account allows only 100 calls/day. `/proxy/gramcinema/<id>.<ext>?t=…` re-signs on playback (7-day token, 5-minute URL cache) and the Nuvio loader returns synthetic lazy URLs at list time so `genLink` runs only on playback.

### UI redesign (Nov 29–30 2026)
- Implemented a server-rendered dashboard at `/configure` (Overview/Sources/Filters/Install/Status panels, sidebar + sticky topbar, native install dialog), with shared hashed `/ui/app.css` and `/ui/app.js` assets, nonce-safe bootstrap, and cookie-driven no-flash theming. No framework or new dependency.
- Added read-only `GET/HEAD /api/providers/catalog` (per-fleet 1500ms timeout, locked/provider-error fields stripped, 15s cache, fail-open). `/status` and `/providers` share the token palette; `/status` uses the shared client runtime.
- Fixed verification regressions: standalone-page CSS, filter tooltips, switch heights and disabled state, status tab fallback, rate percentage formatting, config prefill persistence, language chips, mobile font sizing, health/catalog error states, dialog tint, and legacy `.grid` override. Bundles were compacted (CSS ~24KB/5.3KB gzip, JS ~39KB/10.6KB gzip); raw budgets remain unmet.

### Docs consolidation (Nov 30 2026)
- Merged the changelog, notice, ADRs, duplication audit, provider-policy design doc, and ops runbook into this file, deleted those files plus `docs/`, and condensed the remaining docs. `AGENTS.md` is unchanged. No code or deploy changes.

## Release history

### Unreleased
- Added `mal:`, `kitsu:` and `tvdb:` stream ID resolution and manifest prefixes; AIOMetadata catalogs work end-to-end.
- Changed provider health to `responseRate` + `yieldRate`, moved metadata budgets into the deadline headroom, hardened MAL/TMDB resolution, simplified `/configure`, switched policy to deny lists with Railway primary / Beamup backup, hard-disabled BDIX, and stopped filtering inline subtitle tracks.
- Fixed loopback fetch timeouts, MAL movie/TV mapping, 503 status rendering, SA7 `lastError` normalization, automatic SA7 provider updates, archive routing to `externalUrl`, worker deadline margins, timeout defaults, Vega settle timers, timeout starvation accounting, SA7 deadline propagation, disconnect aborts, partial-cache TTLs, and `no-store` stream responses.
- Removed the dead Vega rate limiter and its six config fields; closed remaining `todo.md` items.

### 1.0.0 — 2026-11-12
- Initial clean build: single gateway (manifest, stream, configure, health, stats), three loopback fleets, gateway cache (180s full / 30s partial, non-empty only), config schema v2 with v1 fallback, resolution/size/subtitle filters, and IMDb/TMDB/MAL IDs.

## Key decisions and conventions
- **ADR-001:** one public gateway; fleet workers bind only to `127.0.0.1` and expose `/internal/*` with no public visibility.
- **ADR-002:** no worker stream caching; gateway caches 180s complete / 30s partial, never empty.
- **ADR-003:** config schema v2 with backward-compatible v1 decoding.
- Fail open: provider/upstream failures return HTTP 200 with `{ "streams": [] }`, never 5xx. Explicit GET/HEAD/OPTIONS; HEAD never triggers fan-out; `/subtitles*` is 404.
- Strict TypeScript with zero `any`; functions over 150 lines are split into helpers.
- No client/user rate limiting or per-IP throttles of any kind.
- Do not deploy or push unless explicitly asked; doc-only commits use `[skip ci]`.

## Provider policy design
- One deploy-time deny-only `config/providers.json` plus one runtime admin layer. Precedence (low → high): upstream availability → profile deny → admin override → `locked`.
- Shape: `defaultProfile` (`railway`), `duplicatePriority` (`nuvio`, `vega`, `sa7`), `locked`, `adoptUpstreamDisabled`, `duplicates`, and per-profile fleet deny lists plus `duplicateMode`. Unknown/`generic` profiles fall back to `railway`.
- `locked` is the sole hard-disable list; `*` in a deny list disables a whole fleet. New unique upstream-enabled providers are adopted automatically. Duplicate copies are derived from `duplicates`, never hand-listed.
- Duplicate allocation: Railway (`primary`) keeps the first available copy per group; Beamup (`backup`) keeps every other copy. Both profiles are deny-based so unique additions are never frozen out.
- Upstream-disabled entries stay visible but inactive; list an ID in `adoptUpstreamDisabled` to allow it. Admin toggles cannot force-enable a non-adopted provider. Admin overrides are keyed by ID, so a version bump does not re-enable a disabled provider.
- Catalog entries carry `version`, `isNew`, `updated`, `previousVersion`, `upstreamEnabled`; badges are informational and reset per process. Snapshot activation logs `providers_added` / `providers_removed` / `providers_state_changed`; departed configured IDs produce a warning on all three fleets (warm-process only).
- Workers receive one `PROVIDER_POLICY_JSON` per fleet (`version`, `locked`, `disabled`, `overrides`, `adoptUpstreamDisabled`); the `*_ENABLED_*` / `*_DISABLED_*` env vars and allow mode are gone.
- Remote settings use the existing ingest Worker's D1 database (64 KiB limit, `GET/PUT /v1/settings`, bearer auth). Toggles write locally first; `Save to Cloudflare` uploads explicitly. One global document means two writable instances overwrite each other.

## Consolidated subsystems
Eight duplicated subsystems now live in `src/core/`: content ID parsing (`contentId.ts`), metadata forwarding (`contract.ts`/`metadata.ts`), quality/resolution and container ranking (`streamQuality.ts`), file size parsing (`streamQuality.ts`), subtitle normalization (`subtitles.ts`), hop-by-hop header sanitization (`streamHeaders.ts`), user-config filtering (`src/addon/filters.ts`), and transport-attempt/error classification (`networkClassifier.ts`).

## Operations runbook
- Health: `GET /health`; sliding-window metrics: `GET /stats`; dashboard: `GET /status`.
- Verification runs in GitHub Actions (`npm run verify` + Docker build), deploys to staging, smoke-tests `/health`, `/manifest.json` and stream routes, then requires approval before deploying production from the same commit SHA.
- D1 settings migration: `cd cloudflare/ingest-worker && npx wrangler d1 execute unified_streams_logs --remote --file ../migrations/0002_settings.sql`; apply once per environment. If the save fails, local state remains valid.
- For a chronically failing provider, replace it with a reserve duplicate from the gitignored `config/provider-audit.csv` using the `duplicates` and `*_active` columns. Never re-enable default-disabled scraper classes.

## Third-party attribution
Unified Streams incorporates code and provider definitions from SA7 ANI / cb-providers (GPL-3.0), Nuvio Plugin / eclipsia (MIT), and Vega Providers / Zenda-Cross (MIT). All third-party provider runtimes retain their respective licenses and attribution.
