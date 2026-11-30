# Unified Streams — Condensed Project History

Running log of sessions and outcomes; also holds the former changelog, notice, ADRs,
duplication audit, policy design doc and ops runbook. Detail lives in the code,
`architecture.md` and `known-issues.md`; live domains/IDs/secrets are redacted and
provider audit notes are local-only.

## Build-out
- Node 22 / ESM / strict TypeScript, Zod env schema, zero-`any` ESLint, Vitest, Docker, CI/CD. Shared `src/core/`: logger + Cloudflare ingest, telemetry, 180s/30s non-empty cache, ID/metadata resolution, policy, worker contracts, URL/stream classification, quality/size/subtitles.
- One gateway (manifest, stream, configure, catalog, health, stats, status, providers, admin, proxies; GET/HEAD/OPTIONS; fail-open) plus three loopback fleets (SA7 CJS, Nuvio/Vega ESM) exposing `/internal/{health,stream,reload,providers,providers/selection}`, with atomic snapshot swaps on a 20–24h jittered schedule. Deployed to Beamup (Dokku) and Railway.

## Session log
- **Observability/policy:** per-provider health and `/status` dashboard (reused by `/admin`); deny-list policy in `config/providers.json` with per-profile timeouts; hard-disabled torrent/IA/YouTube/live-TV/BDIX/Wikimedia/mxplayer; `networkClassifier.ts` exposes swallowed upstream failures instead of reporting them as `empty`.
- **Timeouts/routing:** 13s/12s/11s on Beamup, 38s/34s/33s on Railway; workers derive deadlines, abort on disconnect and return partials; streams are `no-store`. Native `fetch` replaced Vega's shim for loopback calls, which had inherited a 15s timeout.
- **Classification/merge:** `urlClassifier.ts` keeps extensionless CDN links and Streamtape `/get_video` direct, sends HTML/embeds to `externalUrl` (🖥️) and archives to `externalUrl` (🔲+🖥️); `parseCanonicalYear` fixed Undici ByteString crashes; Vega's XOR request bug fixed; dedupe keys recorded only after filtering; season-aware episode matching plus SA7 post-filter.
- **Snapshots/updaters:** Nuvio stale-while-revalidate, Codeberg `/branches/:branch` head resolution, duplicate scraper ids skipped, 3-attempt head retries; vanished configured IDs warned on all three fleets (warm-process only).
- **Memory/security:** VPS `malloc_trim` + THP/NODE_OPTIONS fixes; Railway retains glibc heap, so cache cap 5000→100 and memory telemetry added. Domains/keys redacted, TMDB key rotated, history purged. Hardening: fetch-shim gating, URL validation, Express error middleware, ingest auth, abort signals, header sanitization, Vega TLS/cookies. 16 MiB guards on SA7/Nuvio and 32 MiB on native Vega against multi-GB HDHub4u bodies.
- **Admin/settings:** `/admin` with catalog/toggle APIs and atomic override store, lazy apply, absolute `locked`, metrics and new/updated/missing/`upstream disabled` badges; Vega telemetry no longer resets on toggle; D1 `app_settings` backup with explicit Save, remote wins at startup (one global document).
- **IDs:** `mal:`/`kitsu:`/`tvdb:` resolve to canonical `tt…`/`tmdb:N` (AnimeAPI + Jikan/TMDB, Kitsu→MAL, TVMaze + TMDB find); canonical cache key shared across ID families; metadata bounded by deadline headroom, only 404s negatively cached; health renamed to `responseRate` + `yieldRate`.
- **Allocation/probes:** Railway runs one copy per duplicate group (nuvio > vega > sa7), Beamup the rest plus zero-yield/slow copies; reachability ≠ yield; a 5-title probe found 86% links alive; dual-gateway check found 872 streams, 30 overlapping URLs and ~30 unencoded-space URLs; Vega baseline re-vendored to `a52ea5d` (static seed); signing params stripped from dedupe keys.
- **Proxies:** IP-bound Vidy playlists proxied from Railway (6h `{u,e}` tokens, live allowlist); cross-host segments need browser UA + Referer, so split `full` mode signs segments to a Cloudflare Worker (1h tokens) — implemented, not deployed; GramCinema links expire in <1h with a 100/day genLink quota, so `/proxy/gramcinema` re-signs on playback and Nuvio returns lazy placeholders.
- **UI:** server-rendered `/configure` dashboard with five hash panels, shared hashed assets and cookie theming; read-only provider catalog; `/status`/`/providers` share tokens and runtime; verification fixes (CSS, switches, tooltips, prefill, rates, mobile, error states); compacted bundles ~24KB/39KB raw, gzip within ~6% of target.
- **Docs (Nov 30 2026):** merged the changelog, notice, ADRs, duplication audit, policy doc and runbook here, deleted `docs/`, condensed remaining docs; `AGENTS.md` unchanged.
- **Flaky tests (Nov 30 2026):** segment-proxy timeout test now waits for the hanging fetch before advancing fake timers; Vega telemetry deadline test uses fake timers so "skipped" is deterministic under CPU load.

## Release history
- **1.0.0 (2026-11-12):** single gateway + three fleets, 180s/30s cache, config v2 with v1 fallback, filters, IMDb/TMDB/MAL IDs.
- **Unreleased:** `mal:`/`kitsu:`/`tvdb:` support, `responseRate`/`yieldRate`, deny-list policy with Railway primary/Beamup backup, hardened MAL/TMDB resolution, redesigned `/configure`, BDIX hard-disable; fixes for loopback timeouts, mapping, SA7 updater, archive routing, deadlines, partial caching and `no-store`; dead Vega rate limiter removed.

## Decisions and conventions
- ADRs: single gateway with loopback-only workers; gateway-only non-empty cache (180s/30s); config v2 with v1 fallback.
- Fail open with HTTP 200 `{ "streams": [] }`; explicit GET/HEAD/OPTIONS, HEAD never fans out, `/subtitles*` 404; zero `any` and a 150-line function limit; no client/user rate limiting; no deploy/push without explicit ask; `[skip ci]` on docs commits.
- Policy: deny-only `config/providers.json` (precedence upstream → profile deny → admin override → `locked`), Railway primary / Beamup backup derived from duplicate groups, one `PROVIDER_POLICY_JSON` per fleet, D1 remote settings with explicit Save. Detail in `architecture.md`.
- Eight duplicated subsystems consolidated in `src/core/`: contentId, metadata forwarding, streamQuality, subtitles, streamHeaders, filters and networkClassifier.

## Runbook and attribution
- `GET /health`, `GET /stats`, `GET /status`; CI verify + Docker smoke then gated deploys; apply `0002_settings.sql` once via wrangler; replace failing providers from the gitignored `config/provider-audit.csv`; never re-enable default-disabled classes.
- Incorporates SA7 ANI / cb-providers (GPL-3.0), Nuvio Plugin / eclipsia (MIT) and Vega Providers / Zenda-Cross (MIT); all retain their licenses.
