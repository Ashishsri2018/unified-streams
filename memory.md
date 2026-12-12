# Unified Streams — Condensed Project History

Session outcomes only. Current behavior: code + `architecture.md`; caveats: `known-issues.md`; vendored bugs: `provider-bugs.md`. Live domains/IDs/secrets redacted.

## Release history (pre-Dec 5)
- **Build-out:** Node 22/ESM strict TS, Zod env, zero-`any` ESLint, Vitest, Docker, CI/CD; one gateway + three loopback fleets (SA7 CJS, Nuvio/Vega ESM) with atomic 20–24h snapshot swaps; shared `src/core/` (logger/Cloudflare ingest, telemetry, 180s/30s non-empty cache, ID/metadata resolution, policy, classification, quality/subtitles). Deployed to Beamup (Dokku) and Railway.
- **Hardening:** deny-list policy + hard-disabled classes; per-profile timeouts with derived worker deadlines/partials; `urlClassifier` (extensionless direct, HTML 🖥️, archives 🔲+🖥️); `mal:`/`kitsu:`/`tvdb:` canonicalization; heap caps, redaction, body guards. 1.0.0 (2026-11-12): config v2+v1 fallback, filters, IMDb/TMDB/MAL.
- **Dec 1–3:** VixSrc `h=1` fix + lazy Playwright/WAF coordination; tarball-first snapshots; `/status` merged into `/admin`; manifest-proxy auto headers; sortBy + filtered-out notices; residential proxy (default-off → all fleets, host-suffix matching, stats/egress server, D1 persistence). Unreleased since: MAL/Kitsu/TVDB, deny-list Railway-primary/Beamup-backup, hardened resolution, redesigned `/configure`.

## Session log

### Dec 5 — Railway everything-on, leak fix, D1 persistence
- `duplicateMode: "off"`: Railway denies nothing (25 providers re-enabled, 11 `locked` still hard-off), Beamup keeps backup copies.
- Vega abort-listener leak (`4khdhub` per-call listeners vs Node's 1500 cap) contained by `signalGuard` per-call child signals in the loader.
- Runtime config rides the per-instance D1 blob (`runtimeConfig` section, auto-saved on `/admin` saves); proxy status block + Test connection; proxy script gained `/stats` + `/egress` loopback servers.

### Dec 6 batch
- **Manifest-proxy key access + domain suffix entries (Dec 11):** live audit of `tt15239678` (150 streams, 82 HTTP-playable) found 27 forced-proxy HLS streams guaranteed-403 (`host is not allowed`: rewrite keyed on Origin/worker headers, endpoint required an allowlist entry). Endpoint now accepts any valid signed token (key access, playlist-only; entry still supplies header overrides/full mode, explicitly disabled entries still block as kill switch, pinned-DNS fetch guards unchanged). Entries gained `matchKind: suffix` (whole registrable domain incl. subdomains, manifest-only; `/admin` paste-any-stream-URL strips token path/query via `normalizeManifestProxySuffixMatch`, shared-platform hosts keep full host). Local only — not deployed.

- **Admin-editable HTTP timeout, fleet parity (Dec 11):** `HTTP_TIMEOUT_MS` was env-only and SA7 never received it. Added `httpTimeoutMs` runtime field (same stored-wins/clear-restores-env semantics, validated `http <= backend` in `/admin/api/integrations`, Timeouts group field), forwarded by `deriveFleetEnv` to all fleets, and Vega `STREAM_TIMEOUT_MS` cap changed from hardcoded `min(20000, deadline)` to `min(httpTimeoutMs, deadline)`. SA7 enforcement remains whole-call `PROVIDER_TIMEOUT_MS` (backend) — env forwarded for parity only. Defaults unchanged (Railway env 25s; schema default 20s elsewhere).
- **Fleet alignment fixes (Dec 11):** audit found caps/timeouts/reload divergences; fixed: `MAX_STREAMS*` env now honoured by Nuvio+Vega (was hardcoded 100/1000, SA7 already wired); Vega global-fetch shim records tracker attempts (fetch providers no longer misclassify as empty); Vega meta/episodes receive the invoke signal (loader wraps all four entry points with per-call signals); Vega retry-pending applies fork patches; `/internal/reload` unified (200 = active snapshot with `sha`/`stale`, Vega lock-skip with active snapshot now 200, Nuvio stale fallback flagged, SA7 returns `sha`). Sweep: `UPDATE_CONCURRENCY` forwarded to Nuvio (load concurrency uses it instead of hardcoded 8), SA7 updater receives archive/timeout/concurrency options from gateway env via scheduler. Left documented: SA7 whole-call timeout bound, Vega meta budget = global deadline for empty classification, settings-load timeouts (3s/5s), health-shape cosmetics.
- **Stream caps admin-editable (Dec 11):** `maxStreamsPerProvider` + `maxStreams` added as runtime fields (Timeouts group, same stored-wins/clear-restores-env semantics, defaults 100/1000) now that all fleets honour the env wiring; `applyRuntimeConfigToEnv` maps them before fleet spawn, restart applies.
- Proxy diagnosis: `ssh -R` loopback-only (socat bridge workaround); packet capture (~150 SYNs/query at `hosts: *`) drove forwarding `HTTP_TIMEOUT_MS` to Vega too + Railway timeout profile in `railway.env`. Restored D1 runtime config now re-applied to env before fleets start (volumeless first boot).
- Torrent dedupe (`infohash:<hash>:<fileIdx>`), external-stream metadata spread, per-field `UserConfigSchema` `.catch()` fallbacks — all fixed with regression tests.
- Cinemeta 307 churn verified live (unknown ids → `cinemeta-live`; Vega-only `cinemeta.fetch_failed` warning is expected). Test passes added: titleMatch, adminAuth, jsonConfigStore, fleetBootstrap, configurePage, streamInputSanitisation, redact.

### Dec 7
- Reliability/security hardening sweep (HEAD `/health` liveness, bounded shutdown, fsynced atomic writes, DNS-pinned proxy fetch, constant-time ingest compare, escaped providers HTML, etc.); CI parallel jobs behind `verify`, Docker readiness polling, stub rollback workflow removed.
- `pynvix` FebBox routing (cookie → `uiToken`, legacy settings-JSON creds stripped); real loopback gateway↔workers integration test added; cache coalescing abort refcounting, parallel Cinemeta/TMDB-find, manifest-proxy HEAD/agent reuse + tests.
- Triage: `4khdhub` parse noise = accepted upstream noise (no code change); `nyxora` HTTP 400 traced to dead VidFast route (no code change); snapshot "not updating" = branch pinned to `main` — default-branch resolution (1h cache / 5m `main` fallback, `*_BRANCH`/`*_SOURCE` overrides) added for scheduler + all fleets.

### Dec 9
- Vega credential clearing (`deleteKeys`) + tri-state `skipTimings` schema-default repair; SA7 HubCloud interstitial guard fix; Vega WAF shared-solve decoupled from leader signal (30s failure cache per origin).
- Improvements triage: many gateway fixes (scheduler health polling, Retry-After, env forwarding, atomic writes, cookie expiry 12h, csv guards, D1 migration 0003, …) + tests; deferred items recorded in `known-issues.md`.
- Nuvio CDN-hosted providers fixed (absolute manifest URLs fetched SSRF-guarded; permanent-404 files excluded with warning; live-verified 51/52).
- Provider bugs without editing vendored code: `maelith` locked (later unlocked Dec 10), Nuvio global `cheerio`, gateway `episodeMatch` guard, fail-soft overlay patches (`forkPatches.ts`) + `forkPatchEpoch` force-reinstall gate; seeds refreshed (SA7 `0082e97`, Vega `b186be4`, Nuvio `5b01d1b`), overlay round 2 (in-memory Nuvio rules, kv seeds, `hasSettings` derivation, epoch 3). Reaudit: `anikoto` AES-256 zero-pad is correct (not a bug); `soryn`/`svartok`/`novus` patterns gone in CDN rewrites.
- Live silent-zero audit: `katmovies` fixed via overlay (`?s=`→`?q=`, absolute post links); `dramacool`/`rareanimes`/`vyranel` left open (need new extractors/reimplementation). Serverless sleep confirmed (cold-wake ~4.4s).

### Dec 10–11
- Disk minimisation: `DATA_DIR` = small JSON stores only; snapshots → ephemeral `SNAPSHOT_DIR=/tmp/unified-streams` (volume attached on Railway; volumeless operation verified identical). Entrypoint starts root → chown → `gosu node` (Railway mounts volumes root-owned).
- `stats.json` persistence: deployment-scoped per-provider counters (survive sleep/wake, clear on redeploy), merged into `/health`+`/stats`.
- Forever settings: every `/admin` mutation auto-saves disk→D1 instance row (overrides, credentials incl. `providerCredentials` section, manifest-proxy, runtime/proxy); restore disk-at-load > D1 > env via `shouldRestoreFromRemote`; manual "Save to Cloudflare" + `/api/providers/save` removed.
- Admin controls: Reset all (one version bump), Reset circuits (counters preserved), Disk used, editable timeout/concurrency/circuit fields (stored wins, clearing restores env/profile, no restart buttons), tabbed admin UI, `maelith` unlocked; per-field config salvage + various fixes. `movieBoxWeb` NuxtError overlay.
- UI sidebar saga (final state only): every page shares one left sidebar (`/`/`/configure` dashboard, `/admin` variant), hidden ≤980px behind a hamburger overlay; Working providers is the `#providers` dashboard panel (`/providers` serves that shell); `/admin` manual Refresh only.
- Docs: AGENTS.md reconciled with code/CI (dev source workers, deny-only `profiles`, removed env overrides, internal providers routes, Railway CLI/SSH section), then **all tracked `.md` condensed** with a single home per topic (behavior → `architecture.md`, caveats → `known-issues.md`, bugs → `provider-bugs.md`, keys → `SECRETS.md`, history → here).
- VidRock/Evyrith Origin-gated streams force-rewritten via manifest proxy in merge (`rewriteForcedProxyStreamUrl`): clients strip Origin and the CDN 403s without exact `Origin: https://vidrock.net`; header-keyed rule covers rotating CDN domains. Same forced rewrite covers Quinox `*.workers.dev/hls/*` (403 for non-browser UAs; earn-5 form also quota-dead, CF error 1027). NetMirror proxy trial reverted (net89 soft-blocks Railway egress with header-only playlists). MoviesMod/driveseed diagnosed dead upstream (shared Google Drive quota → driveseed 404 / worker 403-500).

## Attribution
SA7 ANI / cb-providers (GPL-3.0), Nuvio Plugin / eclipsia (MIT), Vega Providers / Zenda-Cross (MIT) — licenses retained.
