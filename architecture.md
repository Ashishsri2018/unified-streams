# Unified Streams Architecture

## 1. Overview
A Stremio stream addon combining three provider engines (SA7, Nuvio, Vega) behind one gateway, one container, one config system, one cache, and one telemetry schema.

```
Stremio client --GET/HEAD/OPTIONS--> gateway (src/addon/app.ts, port 7000)
                                      | cache, metadata, merge/filter, updater
                                      v
                     loopback workers 127.0.0.1:7001/7002/7003
                     SA7 (CJS) / Nuvio (ESM) / Vega (ESM), /internal/* only
```
All runtimes share one Node heap; the loopback contract keeps `WorkerClient` unaware of the in-process consolidation. Heap caps are applied at process start via `NODE_OPTIONS` in `docker-entrypoint.sh`.

## 2. Directory layout
- `config/`: `defaults.env`, `instances/{beamup,railway}.env`, canonical `providers.json`. Load order: defaults → profile → platform env.
- `assets/`: logo (512×512 PNG + SVG), favicon.
- `src/core/`: shared runtime.
  - `env.ts`, `fleetSettings.ts`, `jsonConfigStore.ts`, `providerCredentials.ts`, `runtimeConfig.ts`, `policy.ts`, `providerPolicy.ts`, `providerOverrides.ts`: env schema, Zod-validated fleet settings, shared atomic JSON store, credential/runtime stores, worker-scoped derivation, policy payloads, admin overrides.
  - `logger.ts` + `logging/`, `telemetry.ts`: structured/redacted logs and aggregated health/stats.
  - `cache.ts`: gateway response cache with coalescing (180s full / 30s partial, never empty).
  - `contentId.ts`, `metadata.ts`, `jikan.ts`, `animeapi.ts`, `kitsu.ts`, `tvmaze.ts`: ID parsing and upstream resolution. `mal:` → AnimeAPI (Jikan/TMDB fallback); `kitsu:` → MAL mapping first; `tvdb:` → TVMaze for series, TMDB `external_source=tvdb_id` for movies/misses. Each resolver fills whichever of IMDb/TMDB the other source omits; `tt…` and `tmdb:…` requests share one canonical cache key. `parseCanonicalYear` sanitizes Unicode year ranges for RFC ByteString headers.
  - `urlClassifier.ts`: direct media (incl. extensionless CDN/proxy links and Streamtape `/get_video`) vs. `externalUrl` for HTML/embed pages (🖥️) and archives (🔲 + 🖥️); blocks anti-bot URLs; canonicalizes dedupe keys.
  - `streamQuality.ts`, `streamHeaders.ts`, `subtitles.ts`, `drm.ts`: resolution/size/rank, proxy-header sanitization + placeholder-host checks + `notWebReady`, subtitle aliases, DRM passthrough.
  - `networkClassifier.ts`: AsyncLocalStorage transport-attempt tracking to distinguish genuine `empty` from swallowed `error`/`timeout` across fleets.
  - `contract.ts`, `workerClient.ts`: loopback contract and `x-meta-title`/`x-meta-year`/`x-meta-tmdb-id` forwarding with strict ByteString sanitization; Vega uses the TMDB id for episode titles.
  - `updater/`: GitHub/Codeberg head resolution (`/branches/:branch` + `/commits?sha=` fallback; GitHub token optional), repo default-branch resolution (`GET /repos/:repo`, cached briefly: 1h success / 5m `main` fallback, `SA7_/NUVIO_/VEGA_BRANCH` overrides), single-request tarball snapshots with per-file fallback (`tarball.ts`), atomic swaps, 20–24h jitter, 5-minute retry.
- `src/addon/`: gateway.
  - `app.ts`, `manifest.ts`, `stream.ts`, `filters.ts`, `merge.ts` (classification, dedupe, sort; DRM-bearing copies win), `filterNotice.ts` (per-fleet filtered-out summary rows), `health.ts`, `stats.ts`.
  - `configure.ts` + `ui/` (`tokens.ts`, `layout.ts`, `components.ts`, `pages.ts`, `bootstrap.ts`, `shared.ts`, `client.ts`, `assets.ts`): server-rendered dashboard and hashed immutable assets.
  - `catalog.ts`: read-only public provider catalog (15s cache, fail-open).
  - `providers.ts`/`providersHtml.ts`, `admin.ts`/`adminHtml.ts`: public provider list and token-gated admin/status dashboard.
  - `manifestProxy.ts`, `gramCinemaRefresh.ts`: link-refresh proxies.
- `src/fleets/`: SA7 (isolated CJS), Nuvio (ESM, stale-while-revalidate snapshots, manifest parser accepts relative paths and full remote URLs), Vega (ESM, baseline preloaded, updates via `/internal/reload`).
- `cloudflare/`: log-ingest Worker, D1 settings schema, and stateless `segment-proxy` Worker.
- `scripts/`: dev, policy/icon checks, deployment helpers.

## 3. Public dashboard UI
`/` and `/configure` serve the same server-rendered dashboard shell with four hash-routed panels (`#overview`, `#sources`, `#filters`, `#install`) driven by `src/addon/ui/client.ts`; `/` opens on the overview. Config URL format is unchanged: `base64url(JSON.stringify(UserConfig v2))`.
- Theme/sidebar from validated `us_theme`/`us_sidebar` cookies; last config in `localStorage` (URL prefill wins). Fleet switches write `UserConfig.backends`; filters map to `StreamFilterConfig`. When filters reject every normalized stream, the response contains one `Streams Filtered Out` row per fleet with the count, active reasons, and a link to `/#filters`; genuinely empty upstream results stay `{ "streams": [] }`. The Filters panel also sets `UserConfig.sortBy` (`default`, resolution high/low, size large/small); sorting is applied after filtering and dedupe, with unknown values last.
- `/ui/app.css` and `/ui/app.js` are hashed, immutable, ETag/HEAD-capable; only critical tokens are inline.
- `GET/HEAD /api/providers/catalog` fans out with a 1500ms per-fleet timeout, strips locked/error/version fields, caches 15s by policy version, always returns 200; HEAD performs no fan-out. No per-user selection.
- `/admin` fetches `/health` for the merged status view, polling health every 15s and the provider catalog every 30s. `/providers` and `/admin` share the token palette; `/status` is removed.

## 4. Strict rules
- Gateway is the only public interface; workers bind exclusively to `127.0.0.1` and expose only `/internal/health`, `/internal/stream`, `/internal/reload`, `/internal/providers`, `/internal/providers/selection`.
- No worker stream caching; gateway cache alone (180s full, 30s partial, never empty).
- HEAD on every public route returns the same status/headers without fan-out or full bodies, except `/health`: HEAD is a 200 liveness probe with no fleet probing while GET reports real fleet status (503 when a fleet is down); `/subtitles*` is 404.
- All upstream failures return HTTP 200 with `{ "streams": [] }`, never 5xx. No `any` type; split functions over 150 lines. No client/user rate limiting.

## 5. Deployment and profiles
- Repo: `https://github.com/Ashishsri2018/unified-streams`. Beamup via Dokku SSH (`BEAMUP_REMOTE`); Railway via CLI (`RAILWAY_SERVICE`). CI seeds `INSTANCE_PROFILE`, `APP_SECRET`, provider credentials, and the Cloudflare/segment settings from GitHub secrets; values only seed stores when `DATA_DIR` has no file, so runtime `/admin` overrides persist. Beamup's SSH wrapper accepts one `KEY=VALUE` per `config:set` call and rejects `--no-restart`, so the workflow syncs variables one at a time; a SHA-256 `ENV_SYNC_HASH` sentinel makes unchanged runs skip that sync.
- Timeouts: Beamup `BACKEND_TIMEOUT_MS=12000` / `GLOBAL_DEADLINE_MS=13000` / worker 11000 to fit its ~14s proxy cut-off; Railway `BACKEND_TIMEOUT_MS=45000` / `GLOBAL_DEADLINE_MS=50000` / worker 44000 with `SEARCH_TIMEOUT_MS=30000` and `HTTP_TIMEOUT_MS=25000` for slower scrapers. Both use 40-way concurrency; `SEARCH_TIMEOUT_MS` is 10s by default.
- Metadata budget is `GLOBAL_DEADLINE_MS - BACKEND_TIMEOUT_MS` (anime 500–2000ms, others 250–5000ms); Kitsu mapping takes 35%, AnimeAPI 40% of the remainder, TVDB uses the general budget. Transient failures/budget expiry are not negatively cached.
- CI (`.github/workflows/ci.yml`) runs verify (policy, icon, lint, typecheck, tests, build) → Docker smoke → parallel Beamup/Railway deploys. A manual cleanup workflow removes legacy provider env vars once.
- Provider policy: deny-only `config/providers.json` (`defaultProfile`, `duplicatePriority`, `locked`, `duplicates`, `adoptUpstreamDisabled`, per-profile denies/`duplicateMode`). Railway (`primary`) runs every copy (`duplicateMode: "off"` in `config/providers.json`), Beamup (`backup`) keeps the rest. `locked` holds the hard-disabled classes (torrentio, Internet Archive, YouTube, brellor, live TV, BDIX, Wikimedia, mxplayer). `*_ENABLED_*` / `*_DISABLED_*` env overrides are removed.
- `/admin` (requires the `APP_SECRET`-derived admin token) reads `/internal/providers` and pushes overrides to `/internal/providers/selection`; overrides persist to `DATA_DIR/provider-overrides.json` or the optional D1 row `provider_overrides:<INSTANCE_PROFILE>`, and bump the policy version used by the cache key. Beamup and Railway keep separate rows; startup reads the profile row, then migrates the legacy shared `provider_overrides` row once when the profile row is absent. Manifest-proxy changes auto-save the same snapshot. The same page edits the provider credential store and the Cloudflare/segment-proxy runtime config without echoing secrets. Without `APP_SECRET` (or with an explicit manifest-only setup), `/admin*` is 404.
- Each worker gets one `PROVIDER_POLICY_JSON` (`version`, `locked`, `disabled`, `overrides`, `adoptUpstreamDisabled`); policy structure changes require redeploy, overrides do not.
- Split HLS proxy: `/proxy/manifest?t=…` fetches allowlisted playlists from Railway with server-side headers; `mode: full` rewrites segments/init maps/LL-HLS parts to `https://<cf-worker>/proxy/segment?t=…` when `SEGMENT_PROXY_BASE_URL` is set. Admin headers are optional: matching stream `behaviorHints.proxyHeaders.request` values are sanitized and carried as `h` in the signed token, while configured entry headers override the same names and fill the rest. Tokens are HMAC-SHA256 (`{u,e,h?}` 6h for manifests, `{u,e,m,h,k:'s'}` 1h for segments), rechecked against the live allowlist; segment rewriting needs an explicit `MANIFEST_PROXY_SECRET`. Defaults: moon (manifest), sun2 (full), disabled Reno (full). See `memory.md` for caveats.
- GramCinema refresh: `/proxy/gramcinema/<id>.<ext>?t=…` re-signs expiring LinkerX URLs via server-side `genLink` and 302s to a fresh URL (`{k,i,e}` token, 7-day TTL, 5-minute cache); requires `GRAMCINEMA_TOKEN`.
- Credentials: `TMDB_API_KEY`; `FEBBOX_UI_COOKIE` → Vega Showbox kv and Nuvio `pynvix` settings; `GRAMCINEMA_TOKEN` → Nuvio `fjoral` settings + proxy refresh; `KARTOONS_TOKEN` → Vega Kartoons session. Environment values seed `DATA_DIR/provider-credentials.json` on first run; `/admin` edits stored values (0600, file wins, explicit `null` suppresses env fallback). Workers snapshot credentials at startup, so restarts apply changes. Credential keys inside `PROVIDER_SETTINGS_JSON` / `SCRAPER_SETTINGS_JSON` are stripped and ignored; those variables carry only non-credential settings.
- Integrations: Cloudflare worker URL/token, segment-proxy URL/TTL, and an optional manifest-secret override are managed in `DATA_DIR/runtime-config.json` (0600, file wins, env fallback, explicit `null` clears). They are applied before logger/D1/segment runtime construction, so changes need a restart; Cloudflare logging still requires `LOG_SINK=cloudflare`. Legacy per-endpoint Cloudflare env vars are superseded once the store manages Cloudflare.
- Vega/Nuvio populate real `lastError` for `/admin`; Showbox needs Tier-1 `showbox.media` metadata discovery before the FebBox cookie works from datacenter IPs.
