# Unified Streams

Stremio stream addon combining SA7, Nuvio, and Vega provider fleets behind one public gateway, one container, one config system, one cache, and unified telemetry. See [architecture.md](architecture.md) for internals and [memory.md](memory.md) for history, decisions, and known issues.

## Features
- One gateway serving manifest, stream, configure, health, stats, status, and admin routes with explicit GET/HEAD/OPTIONS.
- Three loopback fleets on `127.0.0.1` (SA7 7001, Nuvio 7002, Vega 7003).
- Gateway-only cache: 180s full / 30s partial, non-empty results only; stream responses are `no-store`.
- Resolution/size filters; inline subtitle and DRM metadata pass through unchanged.
- In-process updaters refresh provider definitions every 20–24h.

## Content IDs
Manifest prefixes: `tt`, `tmdb:`, `mal:`, `kitsu:`, `tvdb:`. Routes: `/stream/{movie|series}/{id}.json`.

| ID type | Movie | Series | Example |
|---|---|---|---|
| IMDb | `tt…` | `tt…:S:E` or `tt…:S` (season pack) | `tt0111161` |
| TMDB | `tmdb:N` | `tmdb:N:S:E` or `tmdb:N:S` | `tmdb:1399:1:1` |
| MyAnimeList | `mal:N` | `mal:N:E` or `mal:N:S:E` | `mal:1535:1:1` |
| Kitsu | `kitsu:N` | `kitsu:N:E` or `kitsu:N:S:E` | `kitsu:1376:1:1` |
| TheTVDB | `tvdb:N` | `tvdb:N:S:E` or `tvdb:N:S` | `tvdb:460458:1:1` |

MAL/Kitsu need at least one numeric suffix: `N:E` means season 1, episode E (not a season pack). TVDB follows IMDb/TMDB semantics.

Resolution: Kitsu → MAL via the Kitsu mappings API → AnimeAPI, then Jikan + ranked TMDB search fallback; TVDB series via TVMaze, movies/misses via TMDB `external_source=tvdb_id`. Resolved IDs are rewritten to canonical `tt…`/`tmdb:N` before fan-out (suffixes preserved); failures return HTTP 200 with `{ "streams": [] }`. Lookups use a budget derived from `GLOBAL_DEADLINE_MS - BACKEND_TIMEOUT_MS`; `ANIMEAPI_URL`, `KITSU_URL`, and `TVMAZE_URL` are overridable in env files.

## Docker
Single multi-stage Node 22 image running as unprivileged `node` under `dumb-init`.

```bash
docker build -t unified-streams .
docker run -d --name unified-streams -p 7000:7000 \
  -v $(pwd)/data:/data -e INSTANCE_PROFILE=generic \
  -e PORT=7000 -e DATA_DIR=/data unified-streams
```

`docker-compose.yml` is also provided. Only port 7000 is exposed; the workers stay on loopback. Mount `/data` for updater snapshots and runtime state. The image healthchecks `/health`. Pass secrets with `-e`/`--env-file` or Compose `environment` (see below).

## Local development
```bash
npm install
npm run dev
npm run test:feature
npm run verify   # CI suite: policy, icon, lint, typecheck, tests, build
```
`DATA_DIR=./data` if `/data` is not writable. `npm run dev` may use stale `dist/` workers after worker-source edits — rebuild or delete `dist/`.

## Configuration and secrets

Settings resolve in this order: `config/defaults.env` → `config/instances/<INSTANCE_PROFILE>.env` → platform environment (platform values win). Everything is validated by Zod at startup in `src/core/env.ts`, so an invalid value fails startup.

There is **no `.env` auto-loading**: `.env.example` is a reference only. Export variables in your shell, pass them to Docker, or set them on Beamup/Railway. `INSTANCE_PROFILE` selects the non-secret defaults (`generic` locally; `beamup` 12s/13s timeouts, `railway` 34s/38s). Provider enablement is **not** configured here — it lives in `config/providers.json` and `/admin`.

### Required GitHub Actions secrets (deployment)

Set these in the repository's Actions secrets. The CI pipeline verifies, builds, then deploys both instances on a push to `main`.

| Secret | Required | Purpose |
|---|---|---|
| `BEAMUP_SSH_PRIVATE_KEY` | Yes, for Beamup | ed25519 deploy key used for Dokku config and `git push` |
| `BEAMUP_REMOTE` | Yes, for Beamup | Git remote, `<user>@<host>:<deployment>/<app>`; the app name after `:` is converted to the dash-separated Dokku app name |
| `RAILWAY_TOKEN` | Yes, for Railway | CLI token; the pipeline fails explicitly when it is missing |
| `RAILWAY_SERVICE` | Optional | Defaults to `unified-streams` |
| `CLOUDFLARE_API_TOKEN` | Only for the manual `deploy-cloudflare` workflow | Wrangler API token for both Workers |
| `MANIFEST_PROXY_SECRET` | Only for the manual segment-proxy deploy job | Workflow aborts if empty; must match the gateway value |

CI syncs only `INSTANCE_PROFILE`, `TMDB_API_KEY`, `FEBBOX_UI_COOKIE`, `GRAMCINEMA_TOKEN`, `KARTOONS_TOKEN`, `PUBLIC_BASE_URL` and `ADMIN_TOKEN` (Beamup) plus the same set minus `PUBLIC_BASE_URL` (Railway). **All other variables must be set directly on the platform** — CI deliberately does not overwrite per-instance changes.

### Runtime tokens and secrets (gateway / platform environment)

Nothing here is strictly required for the process to boot, but the first group is needed for normal production use.

| Variable | Need | Purpose and behavior when unset |
|---|---|---|
| `TMDB_API_KEY` | Required for full metadata | TMDB lookups, IMDb→TMDB fallback, TVDB movie resolution and title search; without it these resolutions degrade/fail |
| `GITHUB_TOKEN` | Strongly recommended | Authenticated upstream head checks for all three fleets; without it Vega's in-worker updater uses a content hash that never matches the scheduler SHA, causing repeated failed updates |
| `INTERNAL_TOKEN` | Strongly recommended | Authenticates gateway → loopback worker calls (`x-internal-token`) and is the first fallback proxy secret; without it internal calls are unauthenticated |
| `ADMIN_TOKEN` | Required for `/admin` | Long random value enables `/admin`, login and provider toggles; unset/empty keeps `/admin*` at 404 |
| `MANIFEST_PROXY_SECRET` | Required for the manifest/proxy routes | 32+ random characters, **identical on every replica**; HMAC-signs manifest, segment and GramCinema tokens. Falls back to `INTERNAL_TOKEN`, then `ADMIN_TOKEN`, then a per-process random secret (proxy URLs stop working after restart) |
| `PUBLIC_BASE_URL` | Optional (set in production) | Absolute public origin used when generating install/config URLs; read from env by the gateway |
| `FEBBOX_UI_COOKIE` | Optional | Vega Showbox tier-2 auth; raw value or `ui=…`, forwarded as `PROVIDER_SETTINGS_JSON.kv.febboxCookie` |
| `GRAMCINEMA_TOKEN` | Optional | Nuvio `fjoral` auth **and** `/proxy/gramcinema` link refresh; accepts raw token or `gc_session=`/`Bearer ` prefixes; falls back to the same token inside `SCRAPER_SETTINGS_JSON`/`PROVIDER_SETTINGS_JSON` |
| `KARTOONS_TOKEN` | Optional | Vega Kartoons auth; `token=`/`Bearer ` prefixes are stripped, forwarded as `kv.kartoons_device_session.token` |
| `PROVIDER_SETTINGS_JSON` | Optional | Raw JSON of extra fleet settings (`vega.kv`, `sa7`, etc.); legacy escape hatch, prefer the dedicated variables above |
| `SCRAPER_SETTINGS_JSON` | Optional | Raw JSON of per-scraper settings for the Nuvio worker, merged with `fjoral` auth from `GRAMCINEMA_TOKEN` |
| `COOKIES_FILE` | Optional (legacy) | Accepted by the config schema but currently not read by any runtime code; do not rely on it |
| `CLOUDFLARE_LOG_ENDPOINT` | With Cloudflare logging | Full log endpoint (e.g. `https://<worker>/v1/logs`); only used when `LOG_SINK=cloudflare` |
| `CLOUDFLARE_LOG_TOKEN` | With Cloudflare logging | Bearer token matching the ingest Worker's `AUTH_TOKEN` |
| `CLOUDFLARE_SETTINGS_ENDPOINT` | Optional | Ingest Worker **base URL** (no `/v1` path) for D1-backed `/admin` settings; remote settings win at startup, local file is the fallback |
| `CLOUDFLARE_SETTINGS_TOKEN` | With the settings endpoint | Bearer token matching the same ingest Worker `AUTH_TOKEN`; use a long random token distinct from `ADMIN_TOKEN` |
| `SEGMENT_PROXY_BASE_URL` | Optional | HTTPS origin (no path, query, fragment, credentials or non-standard port) of the deployed segment Worker. Segment rewriting also requires an explicit `MANIFEST_PROXY_SECRET` |
| `MANIFEST_PROXY_TOKEN_TTL_MS` | Optional | Manifest token lifetime; default `21600000` (6h), minimum `60000` |
| `SEGMENT_PROXY_TOKEN_TTL_MS` | Optional | Segment token lifetime; default `3600000` (1h), minimum `60000` |
| `TMDB_URL` | Optional | TMDB API base URL; default `https://api.themoviedb.org/3` |
| `HTTP_TIMEOUT_MS` | Optional | Nuvio upstream HTTP timeout; default `20000` |

### Cloudflare Worker secrets

| Worker | Secret | Purpose |
|---|---|---|
| `cloudflare/ingest-worker` | `AUTH_TOKEN` | Set with `wrangler secret put AUTH_TOKEN`; required or the Worker returns 503. Must match the gateway's `CLOUDFLARE_LOG_TOKEN` and/or `CLOUDFLARE_SETTINGS_TOKEN`. Bindings: D1 `DB` (`unified_streams_logs`) and optional R2 `LOG_BUCKET` |
| `cloudflare/segment-proxy` | `MANIFEST_PROXY_SECRET` | Set with `wrangler secret put` or the `deploy-cloudflare` workflow; must match the gateway's explicit `MANIFEST_PROXY_SECRET`; never put it in `vars` |

Apply the D1 migrations once per environment (`0001_init.sql` for logs, `0002_settings.sql` for `/admin` settings); deploying the Worker alone does not create the tables.

### Non-secret settings (defaults)

Defaults come from `config/defaults.env` and the Zod schema in `src/core/env.ts`, then are overridden by `config/instances/<profile>.env` and finally the platform. Rarely need changing.

| Area | Variables (defaults) |
|---|---|
| Server | `INSTANCE_PROFILE=generic`, `PORT=7000`, `DATA_DIR=/data`, `ADDON_VERSION=1.0.0`, `GIT_COMMIT=development` |
| Logging | `LOG_LEVEL=info`, `LOG_FORMAT=json`, `LOG_SINK=stdout`, `LOG_SAMPLE_RATE=0.1`, `LOG_SLOW_MS=2000`, `LOG_BATCH_SIZE=200`, `LOG_FLUSH_MS=5000`, `LOG_QUEUE_MAX=10000` |
| Cache | `CACHE_TTL_MS=180000`, `CACHE_PARTIAL_TTL_MS=30000` |
| Deadlines | `BACKEND_TIMEOUT_MS=12000`, `GLOBAL_DEADLINE_MS=13000`, `HTTP_TIMEOUT_MS=20000`, `SEARCH_TIMEOUT_MS=10000` (Railway profile: 20000) |
| Limits | `MAX_STREAMS_PER_PROVIDER=100`, `MAX_STREAMS=1000`, `SEARCH_CONCURRENCY=30`, `SCRAPER_CONCURRENCY=30`, `SA7_CONCURRENCY=30` (all 40 on Beamup/Railway) |
| Circuits | `CIRCUIT_FAILURE_THRESHOLD=3`, `CIRCUIT_COOLDOWN_MS=300000` |
| Updaters | `UPDATE_ON_START=true`, `UPDATE_INTERVAL_MIN_HOURS=20`, `UPDATE_INTERVAL_MAX_HOURS=24` |
| Metadata URLs | `CINEMETA_URL`, `TMDB_URL`, `ANIMEAPI_URL`, `KITSU_URL`, `TVMAZE_URL`, `JIKAN_URL` (all have public defaults) |
| Jikan limits | `JIKAN_MAX_RPS=3`, `JIKAN_MAX_RPM=60` |
| Loopback | `SA7_INTERNAL_URL`, `NUVIO_INTERNAL_URL`, `VEGA_INTERNAL_URL` (`http://127.0.0.1:700{1,2,3}`) |
| Docker entrypoint | `MALLOC_ARENA_MAX=1`, `HEAP_MAX_MB=700`, `SEMI_SPACE_MB=8`, `NODE_OPTIONS` (set `NODE_OPTIONS` to skip the derived heap flags) |

## Legal and attribution
Unified Streams is an automated search indexer/scraper: it does not host, upload, store, cache, encode, or re-transmit media. Users are responsible for complying with local law and third-party terms. Incorporated runtimes retain their licenses: SA7 ANI / cb-providers (GPL-3.0), Nuvio Plugin / eclipsia (MIT), Vega Providers / Zenda-Cross (MIT). See the attribution section of [memory.md](memory.md).
