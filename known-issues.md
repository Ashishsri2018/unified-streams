# Unified Streams — Known Issues

Current, unresolved issues and limitations. Dates mark when an issue was recorded;
detail lives in the code, tests, and `memory.md`.

## Playback

### Vidlink (Haylox) MP4s return HTTP 428 in Nuvio (2026-11-19)
- `bcdn.hakunaymatata.com` returns 428 for `Mozilla/5.0…` UAs and 200/206 for non-browser UAs (okhttp, mpv, curl). The signed URL must be passed through unchanged (changing `sign`/`t` gives 403).
- Mitigated in `src/addon/merge.ts`: injects `User-Agent: okhttp/4.12.0` and `notWebReady` for direct streams on that host when no UA is present. Only clients honoring `proxyHeaders.request` benefit (Nuvio does); the durable fix is still provider-side, but the upstream snapshot is replaced every 20–24h.

### VixSrc playlists return HTTP 403 (Cloudflare challenge) (2026-11-19)
- `vixsrc.to/playlist/...` returns `cf-mitigated: challenge` for every client despite a valid token and forwarded browser UA/Referer headers. Needs a WebView solver producing `cf_clearance` cookies, or a different source. Unresolved.

### Rynara/Vidy signed manifests are IP-bound (2026-11-25)
- Playlist URLs require `Referer: https://www.vidy.st/` and a signature bound to the Railway worker's TCP source IP (not `X-Forwarded-For`). Media segments are not IP-bound; moon segments are public, sun2 segments need the Vidy Referer.
- `/proxy/manifest?t=…` fetches the playlist from Railway with server-side headers and rewrites child playlists only; tokens are `{u,e}` HMAC with a 6h TTL, rechecked against the live allowlist per request. Default entries: `moon.goldenkite.top`, `sun2.warmsquare.top`; `/admin` can edit them. Secret precedence: `MANIFEST_PROXY_SECRET` → `INTERNAL_TOKEN` → `ADMIN_TOKEN` → per-process random (old URLs stop working after restart).
- Caveats: an expired upstream signature cannot be refreshed; egress IP rotation can cause intermittent 403s; SSRF bounded by https-only entries, host checks, redirect allowlisting and 2 MB/8 s caps but a DNS TOCTOU window remains; replicas reload proxy config only at startup.

### Vidy/Reno links fail in Nuvio without per-request headers (2026-11-30)
- Every request (master, child, segments) needs a browser UA plus the Vidy Referer. The manifest proxy covers only the IP-bound playlist leg; Nuvio does not forward `behaviorHints.proxyHeaders` to cross-host segments after rewrite, so they arrive bare and 403 (reported as `443: http connection terminated` or endless buffering).
- Split `full` mode is implemented locally but **not deployed**: signed segment URLs go to a stateless Cloudflare Worker that adds the non-secret headers, a validated `Range`, in-prefix redirects, and streams with `no-store` CORS. Activation requires `SEGMENT_PROXY_BASE_URL` and an explicit `MANIFEST_PROXY_SECRET`. Until deployed, disable the sun2/Reno entries (moon still works).
- Caveats: tokens are signed, not encrypted; revocation lag is `SEGMENT_PROXY_TOKEN_TTL_MS` (1h) and VOD longer than that may fail; the Worker shares the gateway secret (a leak can mint manifest tokens); Cloudflare free tier caps at 100k requests/day; only in-prefix redirects are followed and `#EXT-X-KEY` URIs stay direct; Worker egress IP differs from Railway; no per-request DNS/private-IP check.

### GramCinema/LinkerX CDN links expire quickly (2026-11-26)
- `genLink` URLs (`cdn*.apranet.eu.org/dl/...?t=<issue-time>&s=...`) return 410 after a short TTL, so cached client stream lists go dead. `/proxy/gramcinema/<id>.<ext>?t=…` re-signs via server-side `genLink` and 302s to a fresh URL (7-day token, 5-minute per-file cache); Nuvio emits synthetic lazy URLs at list time so `genLink` runs only on playback.
- Caveats: the account allows only **100 `genLink` calls/day** (429/502 after exhaustion); the player must follow the 302 and reach the CDN itself (ISP/region blocks still fail); the route cannot refresh once the GramCinema token expires; replicas need a shared `MANIFEST_PROXY_SECRET`. Status: implemented, live validation pending after quota reset.

## Gateway filtering and deduplication
- **Absolute anime episode numbers (2026-11-22):** four-digit episodes now match, but providers labeling absolute episodes as `S01E1100` are rejected for later-season requests. Seasonless titles (`Episode 1100`) still match.
- **AniChan / `xandril` (2026-11-21):** no anime gating, 60-point substring scoring, and loose season keywords cause wrong-title/arc matches and out-of-bounds absolute-episode fallbacks. Unresolved; provider untouched. Mitigations: deny it in `config/providers.json` or gate it at the fleet/gateway layer.
- **Torrent dedupe (2026-11-20):** a bare `infoHash` stream and a `magnet:` copy of the same torrent get different keys. Latent (current mappers do not emit both forms); fix by keying on `infoHash` + `fileIdx` first.
- **Rotated tokens (2026-11-24):** `canonicalizeStreamKey` strips recognized signatures but preserves generic `token`/`t`/`s`, so JWT-style rotated copies survive. Accepted — selector params must be preserved.
- **Invalid filter field resets config (2026-11-20):** `decodeUserConfig` uses one `safeParse`, so a single bad field discards all valid ones. Unresolved; validate per field.
- **External streams lose quality/size (2026-11-20):** `normalizeStreamItem` drops `quality`/`size`, so filters see external/archive entries as unknown. Unresolved; carry the fields or exempt external streams.

## Observability
- `yieldRate` (`responded / calls`) is query-mix dependent: a low value can simply mean the provider does not carry the requested content, or that an upstream failure was swallowed as `[]`. Use `responseRate` for availability and treat yield as a usefulness signal only.

## Provider patches (context)
- `zevran.js` and `solunix.js` were repaired in commit `4a02aba` (VAplayer payload variants, derived quality/subtitles, Hicine detail normalization). The VPS deployment had not picked up the commit at the time of recording; refresh the snapshot if parsing fails again. The Vidlink 428 issue above is separate and open.

## Isolation and deployment caveats
- **Provider code is in-process:** Nuvio/Vega modules run inside the worker and all fleets share the Node heap. Loopback isolation is a failure-domain boundary, not a security sandbox — treat snapshots as trusted code and review before enabling.
- **Vega cookie jar is shared per worker:** host-only/`Domain`/`Secure` rules are honored, but parent-domain cookies are visible to every provider on the worker. Accepted.
- **Rollback workflow is a stub:** `.github/workflows/rollback.yml` only prints a message; use the deploy workflow or provider CLIs for real rollback.
- **Log sink circuit breaker drops batches:** `CloudflareSink.writeBatch` throws while open; batches are counted as failed and dropped. Request latency is protected; log delivery is lossy.
- **Vega baseline is a static seed:** runtime updates refresh `DATA_DIR`, not `src/fleets/vega/providers-baseline`, so new deployments start from the vendored snapshot until an update succeeds. Re-vendor manually; `disabled: true` entries are intentionally omitted.
- **HDHub4u download redirects (2026-11-23):** hubcloud links can redirect to multi-GB R2 files; SA7 and Nuvio now reject binary/media paths and bodies over 16 MiB before reading. Keep the guards when refreshing the SA7 snapshot; the provider updater does not overwrite these lib files.
- **Vega cURL transport:** `curlRequest` buffers before checking `maxResponseBytes`; cURL support is not installed, so the native 32 MiB streaming path is used. Add a cap before enabling cURL.
- **Missing-provider warnings:** all fleets warn when configured IDs disappear from a new manifest (Nuvio `nuvio_providers_missing`, Vega `provider_missing`, SA7 log line), but cold starts with an already-renamed cached snapshot do not warn.
- **New/updated admin badges** are per-process and informational; they reset on restart and are not stored in D1 or `DATA_DIR`.

## Cloudflare settings backup (2026-11-24)
- `Save to Cloudflare` and startup remote load need `cloudflare/migrations/0002_settings.sql` applied; otherwise `/v1/settings` returns 500 and the gateway falls back to `DATA_DIR/provider-overrides.json`. One global document means multiple writable instances overwrite each other; remote settings win whenever a row exists, including version 0. Apply the migration once and use a single writer.

## Runtime provider admin (2026-11-23)
- Requires `ADMIN_TOKEN` (otherwise `/admin*` is 404); no per-user rate limiting, so use a long random token. Login uses an HMAC-derived `HttpOnly`/`SameSite=Strict` cookie.
- Upstream-disabled providers must be listed in `adoptUpstreamDisabled` and redeployed; `locked`, denies and duplicate allocation still apply. Lazy loading is best effort (failures reported as `lastError`); disabling drops the bundle but the module cache persists until snapshot replacement/restart.
- Gateway stream fan-out still fails open with HTTP 200/empty streams; admin catalog/selection endpoints can return 502/503. Timeouts remain deploy-time and are read-only in the panel.

## UI redesign (Phases 0–2, Nov 29 2026)
- `/api/providers/catalog` is read-only and omits locked entries and error/version fields; per-user selection needs the Phase 3 worker contract and is not implemented. Config lives only in `localStorage` (no account/sync); a config-bearing URL wins.
- Install modal and mobile drawer need native `<dialog>.showModal()`; older browsers keep the inline install actions.
- Bundles after compaction: CSS ~24KB raw / ~5.3KB gzip, JS ~39KB / ~10.6KB gzip — gzip within ~6% of target, raw above target. Assets are hashed/immutable; never edit a served asset in place.
- The compactors do not track quoted CSS strings or regex literals; keep new strings/regexes free of whitespace/comment markers or extend them. `getStatusScripts()` is retained only for unit coverage; `/status` uses the shared runtime.
