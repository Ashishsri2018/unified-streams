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
| `APP_SECRET` | Yes, for runtime tokens | One root secret synced to both deployments; derives the admin, internal-worker, and manifest-signing tokens |
| `CLOUDFLARE_API_TOKEN` | Only for the manual `deploy-cloudflare` workflow | Wrangler API token for both Workers |
| `MANIFEST_PROXY_SECRET` | Only for the manual segment-proxy deploy job | Workflow aborts if empty; must match the gateway's explicit `MANIFEST_PROXY_SECRET` override |

CI syncs only `INSTANCE_PROFILE` and `APP_SECRET` to both deployments — it deliberately does not overwrite per-instance changes. Provider credentials and runtime integrations can be set directly on the platform, or saved from `/admin` into their persistent stores.

### Runtime tokens and secrets (gateway / platform environment)

Nothing here is strictly required for the process to boot, but the first group is needed for normal production use.

| Variable | Need | Purpose and behavior when unset |
|---|---|---|
| `TMDB_API_KEY` | Required for full metadata | TMDB lookups, IMDb→TMDB fallback, TVDB movie resolution and title search; without it these resolutions degrade/fail. Also editable in `/admin` |
| `GITHUB_TOKEN` | Optional | Raises GitHub API rate limits for gateway and Vega updater head checks. Without it both use unauthenticated requests and fail/retry together instead of installing mixed SHA/content snapshots |
| `APP_SECRET` | Recommended | 32+ random characters; enables `/admin` and derives `ADMIN_TOKEN`, `INTERNAL_TOKEN`, and `MANIFEST_PROXY_SECRET` with HKDF. Print the derived admin login token with `APP_SECRET=... npm run secret:derive -- admin`. Rotating it logs out `/admin` and invalidates issued proxy URLs |
| `ADMIN_TOKEN`, `INTERNAL_TOKEN`, `MANIFEST_PROXY_SECRET` | Legacy overrides | Explicit values still win over the derived tokens. Unset stale platform values when adopting `APP_SECRET`; keep an explicit `MANIFEST_PROXY_SECRET` only when enabling the segment proxy, or save it in `/admin` |
| `FEBBOX_UI_COOKIE` | Optional | Vega Showbox tier-2 auth; raw value or `ui=…`, forwarded as `PROVIDER_SETTINGS_JSON.kv.febboxCookie`. Also editable in `/admin` |
| `GRAMCINEMA_TOKEN` | Optional | Nuvio `fjoral` auth **and** `/proxy/gramcinema` link refresh; accepts raw token or `gc_session=`/`Bearer ` prefixes. Legacy `cinemaTvToken` values in settings JSON are migrated once. Also editable in `/admin` |
| `KARTOONS_TOKEN` | Optional | Vega Kartoons auth; `token=`/`Bearer ` prefixes are stripped, forwarded as `kv.kartoons_device_session.token`. Also editable in `/admin` |
| `PROVIDER_SETTINGS_JSON` | Optional | Raw JSON of non-credential fleet settings (`vega.kv`, `sa7`, etc.); credentials found here are migrated to the credential store once and stripped |
| `SCRAPER_SETTINGS_JSON` | Optional | Raw JSON of per-scraper settings for the Nuvio worker, merged with `fjoral` auth from `GRAMCINEMA_TOKEN`; legacy `cinemaTvToken` values are migrated and stripped |
| `CLOUDFLARE_WORKER_URL` | With Cloudflare logging or D1 settings | Ingest Worker **base URL** (no `/v1` path). Derives the log endpoint (`/v1/logs`) and the D1 settings endpoint; also editable in `/admin` |
| `CLOUDFLARE_TOKEN` | With `CLOUDFLARE_WORKER_URL` | Single bearer token for both endpoints; must match the ingest Worker's `AUTH_TOKEN`. Also editable in `/admin` |
| `CLOUDFLARE_LOG_ENDPOINT`, `CLOUDFLARE_LOG_TOKEN`, `CLOUDFLARE_SETTINGS_ENDPOINT`, `CLOUDFLARE_SETTINGS_TOKEN` | Legacy overrides | Explicit per-endpoint values still win unless Cloudflare is managed in `/admin`; the admin store then derives both endpoints from its URL/token |
| `SEGMENT_PROXY_BASE_URL` | Optional | HTTPS origin (no path, query, fragment, credentials or non-standard port) of the deployed segment Worker. Segment rewriting also requires an explicit `MANIFEST_PROXY_SECRET`. Also editable in `/admin` |
| `MANIFEST_PROXY_TOKEN_TTL_MS` | Optional | Manifest token lifetime; default `21600000` (6h), minimum `60000` |
| `SEGMENT_PROXY_TOKEN_TTL_MS` | Optional | Segment token lifetime; default `3600000` (1h), minimum `60000`. Also editable in `/admin` |
| `TMDB_URL` | Optional | TMDB API base URL; default `https://api.themoviedb.org/3` |
| `HTTP_TIMEOUT_MS` | Optional | Nuvio upstream HTTP timeout; default `20000` |

### Provider credential store

`TMDB_API_KEY`, `FEBBOX_UI_COOKIE`, `GRAMCINEMA_TOKEN`, and `KARTOONS_TOKEN` can be seeded from the environment and then edited from `/admin`. Saved values are written atomically to `DATA_DIR/provider-credentials.json` with `0600` permissions. Stored values win over the environment; clearing a field stores an explicit `null` that suppresses the environment fallback. Because seeding happens on first run, later environment changes are ignored while the file exists — rotate credentials through `/admin` or delete the file to re-seed. Workers read credentials at startup, so restart the gateway after saving. Keep `DATA_DIR` on a persistent volume — an ephemeral filesystem loses stored values and re-seeds from the environment on restart. Credentials found in legacy `PROVIDER_SETTINGS_JSON` / `SCRAPER_SETTINGS_JSON` are migrated into the store once at startup and then stripped; those variables are now read as non-credential settings only.

### Admin-managed integrations

`CLOUDFLARE_WORKER_URL`, `CLOUDFLARE_TOKEN`, `SEGMENT_PROXY_BASE_URL`, `SEGMENT_PROXY_TOKEN_TTL_MS`, and the optional `MANIFEST_PROXY_SECRET` override can be saved from `/admin`. Values are written atomically to `DATA_DIR/runtime-config.json` with `0600` permissions; stored values win over environment fallbacks, and clearing a field suppresses the fallback. Changes require a gateway restart because the logger, D1 client, and segment-proxy runtime are built at startup. Keep `DATA_DIR` persistent; once seeded, later environment changes are ignored until the file is deleted or edited in `/admin`. Once Cloudflare is managed here, the legacy per-endpoint environment variables are superseded. Cloudflare logging still requires `LOG_SINK=cloudflare`.

### Cloudflare Worker secrets

| Worker | Secret | Purpose |
|---|---|---|
| `cloudflare/ingest-worker` | `AUTH_TOKEN` | Set with `wrangler secret put AUTH_TOKEN`; required or the Worker returns 503. Must match the gateway's `CLOUDFLARE_TOKEN`. Bindings: D1 `DB` (`unified_streams_logs`) and optional R2 `LOG_BUCKET` |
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
