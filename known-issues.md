# Unified Streams — Known Issues

Current issues; dates mark when recorded. Status: open / mitigated / accepted.
Detail lives in the code, tests and `memory.md`.

## Playback
- **Vidlink 428 (11-19, mitigated):** `bcdn.hakunaymatata.com` rejects browser UAs; the gateway injects `okhttp/4.12.0` + `notWebReady` when no UA is set. Only clients honoring `proxyHeaders.request` benefit.
- **VixSrc 403 (11-19, fixed 12-01):** not a Cloudflare `cf_clearance` challenge — headless Chromium and a 14-case UA/Referer/header matrix showed a static 403 only when `h=1` is present; `kethrax.js:153` always added it, while the real player's signed playlist without `h` returns 200. `src/fleets/nuvio/nuvio/kethraxFetch.ts` now strips `h` from vixsrc playlist fetches and emitted stream URLs via the loader rewrite, so snapshot refreshes cannot undo it; a live run returns one 720p stream. No solver or proxy needed.
- **Rynara/Vidy IP-bound playlists (11-25, mitigated):** require the Vidy Referer and the Railway egress IP; `/proxy/manifest` covers playlists only (6h tokens, live allowlist). Caveats: expired signatures cannot be refreshed, egress rotation causes intermittent 403s, DNS TOCTOU window, config reloads only at startup; moon segments are public, sun2 need headers.
- **Vidy/Reno cross-host headers (11-30, open):** Nuvio drops `proxyHeaders` for cross-host segments → 403/443/buffering. Split `full` mode signs segments to a Cloudflare Worker but is not deployed (needs `SEGMENT_PROXY_BASE_URL` + explicit `MANIFEST_PROXY_SECRET`). Caveats: tokens signed, not encrypted; 1h revocation lag; shared-secret blast radius; 100k/day CF free-tier cap; in-prefix redirects only; `#EXT-X-KEY` direct; CF egress differs from Railway; no per-request IP checks.
- **GramCinema expiry (11-26, implemented, live check pending):** links return 410 quickly; `/proxy/gramcinema` re-signs on playback (7-day token, 5-minute cache) and Nuvio emits lazy placeholders. Caveats: 100 `genLink` calls/day, player must follow the 302 and reach the CDN, cannot refresh after token expiry, replicas need a shared secret.

## Filtering and deduplication
- **Absolute anime numbering (11-22, accepted):** four-digit episodes match, but `S01E1100` labels are rejected for later seasons; seasonless titles still match.
- **AniChan `xandril` (11-21, open):** no anime gating, 60-point substring scoring and loose season regex cause wrong-title/arc matches; deny it or gate by metadata.
- **Torrent dedupe (11-20, latent):** `infoHash` and `magnet:` forms get different keys; key on `infoHash` + `fileIdx` first.
- **Rotated tokens (11-24, accepted):** generic `token`/`t`/`s` params are kept for selector semantics, so JWT-style duplicates survive.
- **Invalid filter field (11-20, open):** one bad field in `decodeUserConfig` resets all valid fields.
- **External quality/size (11-20, open):** `normalizeStreamItem` drops metadata, so filters treat archives as unknown.
- **`yieldRate` (11-22, accepted):** query-mix dependent; use `responseRate` for availability.

## Provider patches
- `zevran.js` and `solunix.js` were repaired in `4a02aba` (VAplayer variants, derived quality/subtitles, Hicine normalization); refresh the snapshot if parsing recurs. The Vidlink 428 issue is separate and open.

## Isolation and deployment caveats
- **In-process providers (accepted):** modules run inside workers and share the heap — a failure boundary, not a sandbox. **Vega cookies (accepted):** shared per worker by parent domain. **Bundled browser (12-01, accepted):** the Docker runtime installs Playwright Chromium (~385MB disk, ~400-500MB RSS per active browser) for providers calling `openWebView`; Vega's context and Nuvio modules share one lazy instance. Outside Docker (or if launch/navigation fails) the helper still throws `WAF_REQUIRED`; Vega logs the underlying redacted reason as `webview_launch_failed` or `webview_navigation_failed`. It only accepts public https URLs, strips credential headers, and never logs cookies or full URLs. A `WAF_REQUIRED` from `1cinevood` therefore means either the pre-fix stub (timestamps before the 12-01 deploy) or a browser launch/navigation failure — the warning line distinguishes them.
- **Rollback workflow (stub):** only prints a message; use deploy workflows or CLIs. **Log sink breaker (accepted):** drops batches during outages.
- **Vega baseline (accepted):** the committed snapshot is a static seed; re-vendor manually.
- **Multi-GB redirects (11-23, mitigated):** SA7/Nuvio reject binary/media bodies over 16 MiB; Vega native caps at 32 MiB, dormant cURL path buffers before capping.
- **Missing-provider warnings (accepted):** only on manifest transitions, not cold starts. **Admin badges (accepted):** per-process and informational.
- **D1 settings (11-30, accepted):** needs `0002_settings.sql` or `/v1/settings` returns 500 and the gateway falls back to the local file; rows are keyed `provider_overrides:<INSTANCE_PROFILE>` (legacy shared row is migrated once), so Beamup and Railway do not overwrite each other. Manifest-proxy entries live in the same per-instance row; changes on one instance do not propagate to the other.
- **R2 log archive (11-30, accepted):** the ingest Worker ships without an R2 binding because the bucket is not provisioned; logs go to D1 only. Create `unified-streams-logs` and re-enable the binding to archive batches.
- **`/admin` (11-23, accepted):** needs the `APP_SECRET`-derived admin token; without `APP_SECRET`, `/admin*` is 404. Upstream-disabled providers require `adoptUpstreamDisabled`; lazy load is best effort and the module cache persists until restart; timeouts are read-only.
- **`APP_SECRET` rotation (11-30, accepted):** changing it logs out `/admin`, invalidates issued manifest/proxy URLs, and changes the internal worker token until restart; derive login tokens with `npm run secret:derive -- admin`.
- **Provider credential store (11-30, accepted):** stored in `DATA_DIR/provider-credentials.json` with 0600 and applied only at gateway start, so saving from `/admin` requires a restart; an ephemeral `DATA_DIR` loses edits and re-seeds from env; once seeded, later env changes are ignored until the file is deleted or edited via `/admin`. Credentials in `PROVIDER_SETTINGS_JSON`/`SCRAPER_SETTINGS_JSON` are stripped and ignored; use dedicated env values or `/admin`.
- **Runtime config store (11-30, accepted):** Cloudflare, segment, manifest TTL, and log-sink settings live in `DATA_DIR/runtime-config.json` with 0600 and are applied at startup, so `/admin` edits need a restart; seeding from env makes later env changes ineffective until the file is deleted/edited. Legacy per-endpoint Cloudflare variables and `ADMIN_TOKEN`/`INTERNAL_TOKEN` overrides were removed; use `APP_SECRET`, `CLOUDFLARE_WORKER_URL`/`CLOUDFLARE_TOKEN`, and `/admin`.
- **Optional GitHub token (11-30, accepted):** without `GITHUB_TOKEN`, both updaters use unauthenticated GitHub API calls and share rate-limit failures; Vega no longer falls back to content-hash snapshots, so it cannot diverge from the scheduler SHA.
- **UI (11-29, accepted):** catalog read-only, no account/sync, `<dialog>` fallback, hashed immutable assets, compactors ignore CSS strings/regex literals, raw bundle budgets unmet.
