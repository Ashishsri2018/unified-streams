# Unified Streams Known Issues

Current, unresolved issues and limitations. Dates mark when an issue was recorded.

## Playback

### Vidlink (Haylox) MP4s return HTTP 428 in Nuvio ExoPlayer (2026-11-19)

Rick and Morty S2E8 (`tt1312171:2:8`) exposes direct links such as:

```
https://bcdn.hakunaymatata.com/resource/h265/1ca2c95ac4ba6d30a5a084eb606a6eae.mp4?sign=...&t=...
```

Nuvio (ExoPlayer) reports `HTTP 428`; Nuvio with libmpv was also reported as failing.

Root cause is the `User-Agent`, not the signed URL. `bcdn.hakunaymatata.com`
returns **428 Forbidden** (nginx) for any UA beginning with `Mozilla/5.0`, and
**200/206** (Tengine) for non-browser UAs:

```
Mozilla/5.0 (Linux; Android 13; Pixel 7) ... Chrome/120 ...  -> 428
libmpv / mpv / ExoPlayerLib / okhttp / curl                 -> 206
```

The file itself is valid: MP4, H.265 Main 720p, AAC, ~22:32, `moov` at the
front, full range support, decodes cleanly. Changing `sign`/`t` or dropping
`t` returns 403, so the URL must be passed through unchanged.

The Nuvio Haylox provider (`haylox.js` -> `buildStream`) emits only
`{name,title,url,quality,type}` and no `headers`, so the addon response has no
`behaviorHints.proxyHeaders` for these links. Nuvio then uses its built-in
`DEFAULT_USER_AGENT` (`Mozilla/5.0 ... Chrome/120 ...`) for ExoPlayer, which
triggers the 428. libmpv receives no UA override and should send a non-Mozilla
UA, so this specific MP4 should play there; the libmpv failure seen in the same
session was the `vixsrc.to` 403 below.

Status: mitigated at the gateway (2026-11-24). `src/addon/merge.ts` now injects
`behaviorHints.proxyHeaders.request['User-Agent'] = 'okhttp/4.12.0'` (and sets
`notWebReady`) for direct streams on `bcdn.hakunaymatata.com` when no UA is
already present. The stream URL is left unchanged.

Limitations:

- Only clients that honor `proxyHeaders.request` benefit. Nuvio does; Stremio
  web/desktop may ignore it.
- Scoped to `bcdn.hakunaymatata.com`; other hosts keep their own headers so
  browser-UA CDNs are not broken.
- A provider-level fix in `haylox.js` is still preferable, but the Nuvio snapshot
  updater replaces provider files every 20-24h, so the gateway injection is the
  durable path.

### VixSrc playlists return HTTP 403 (Cloudflare challenge) (2026-11-19)

The Kethrax/VixSrc stream for the same episode is a `vixsrc.to/playlist/...`
HLS URL. It returns `403` with `cf-mitigated: challenge` ("Just a moment...")
for every client, including ExoPlayer and libmpv. The token is not expired
(`expires=1800277130` -> 2027-01-18).

The addon already forwards the provider headers:

```json
"proxyHeaders": {
  "request": {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36",
    "Accept": "*/*",
    "Referer": "https://vixsrc.to/"
  }
}
```

Those headers are not enough: Cloudflare requires a `cf_clearance` cookie from a
solved challenge. Playback needs a WebView/resolver that produces and reuses
those cookies, or a different source. Status: unresolved.

### Rynara/Vidy signed manifests are IP-bound; playlist-only proxy (2026-11-25)

Rynara (`rynara`, Vidy, e.g. `moon.goldenkite.top` / `sun2.warmsquare.top`)
emits HLS URLs with a signed `?s=s1.<epoch>.4.<hash>` token. Fetching such a URL
from a normal client returns `403 Forbidden` from the origin (openresty via
Cloudflare, not a Cloudflare challenge).

Verified over `railway ssh` from the deployment's egress (`152.55.181.249`) and
from a different local IP, same URL and headers:

| Source | Headers | Result |
| --- | --- | --- |
| Railway egress | `Referer: https://www.vidy.st/` | 200 (`#EXTM3U`) |
| Railway egress | `Referer` + `Origin` + browser UA | 200 |
| Railway egress | `Origin` only / none | 403 |
| Local IP | `Referer` + `Origin` + browser UA | 403 |
| Local IP | `Referer` + `X-Forwarded-For: 152.55.181.249` | 403 |

The origin requires `Referer: https://www.vidy.st/`, and the `?s=` token is bound
to the source IP that requested the sources (the Railway worker). It checks the
TCP source IP, not `X-Forwarded-For`, so spoofing does not help. Media segments
are not IP-bound: moon segments are public CDN URLs, and sun2 segments work only
with the Vidy Referer.

The gateway now rewrites matching stream URLs to `GET/HEAD /proxy/manifest?t=...`
**after** dedupe/filter/sort. The token is `base64url(JSON({u,e}))` plus an
HMAC-SHA256 signature over the body, with a 6h TTL. Every request re-checks the
decoded URL against the current enabled allowlist, so removing or disabling an
entry rejects old tokens immediately. The route fetches the playlist from the
Railway egress with the entry's server-side Referer/Origin/UA, rewrites only
`.m3u8`/`.m3u` child URIs to fresh proxy tokens, and leaves media segments,
`#EXT-X-MAP` init maps, keys, and parts as absolute upstream URLs. Manifest
responses are `Cache-Control: no-store` with permissive CORS.

Defaults are `moon.goldenkite.top` and `sun2.warmsquare.top` with the Vidy
headers. `/admin` can add, toggle, and remove entries; changes persist to
`DATA_DIR/manifest-proxy.json` and the existing Cloudflare D1 settings blob
(`manifestProxy` section). Set a shared `MANIFEST_PROXY_SECRET` on every replica;
if unset the gateway falls back to `INTERNAL_TOKEN`, then `ADMIN_TOKEN`, then a
per-process random secret (old proxy URLs stop working after a restart).

Caveats:

- **Sun2 cross-host Referer fails in Nuvio (validated 2026-11-30).** Nuvio
  honors `behaviorHints.proxyHeaders` for same-host requests, but after the
  stream URL is rewritten to the gateway the segment host is still
  `sun2.warmsquare.top`, so segment requests arrive without the Vidy headers
  and 403. The split-proxy `full` mode now implemented locally addresses this
  by routing segments through the Cloudflare Worker; it is inactive until the
  Worker is deployed and `SEGMENT_PROXY_BASE_URL` + an explicit
  `MANIFEST_PROXY_SECRET` are set on every gateway replica. Until then, disabling
  the sun2 entry (moon still works) remains the only mitigation; see the
  dedicated entry below.
- The proxy cannot refresh an expired upstream signature; the player must request
  streams again.
- Railway egress IP rotation could still cause intermittent manifest 403s.
- SSRF is bounded by https-only entries, public-host checks, redirect
  allowlisting, 2 MB/8 s caps, and server-side headers only. A DNS TOCTOU window
  remains between the lookup check and fetch.
- Multiple replicas reload remote proxy config only at startup, same as provider
  overrides.

Status: manifest proxy implemented; live sun2 validation failed in Nuvio on
2026-11-30 (see below). Moon remains unaffected because its segments are public.
The split `full` mode (signed segment URLs on a Cloudflare Worker) is implemented
locally but not deployed; see the Vidy/Reno entry below.

### Vidy/Reno links fail in Nuvio without per-request headers (2026-11-30)

User report: The 100 S4E5 (`tt2661044:4:5`) in Nuvio. Three Rynara/Vidy links
failed:

1. `https://white-tooth-8z23.wellsrobertsonkmlt.workers.dev/video.m3u8?q=…&type=hls`
   (Reno) — Nuvio showed `443: http connection terminated`.
2. `https://unified-streams-production.up.railway.app/proxy/manifest?t=…` for
   `https://sun2.warmsquare.top/r6/…m3u8` — same message.
3. `https://unified-streams-production.up.railway.app/proxy/manifest?t=…` for
   `https://sun2.warmsquare.top/res/…m3u8` — shows Buffering indefinitely.

Reproduced from a normal IP at 2026-11-30 03:26 UTC. Both proxy tokens were
valid (`e` = 09:17 UTC) and both proxy URLs returned `200` with correct HLS,
`Cache-Control: no-store`, and CORS headers. Origin behavior for the same URLs
and headers:

| Request | Bare | Browser UA only | Browser UA + `Referer: https://www.vidy.st/` |
| --- | --- | --- | --- |
| Reno master/child/segments | `403 error code: 1010` | `404 未找到` | `200` |
| sun2 segments | `403 error code: 1010` | `403` (openresty) | `200` |

Root cause: every request — not just the signed playlist — is gated on a
browser-style `User-Agent` plus the Vidy `Referer`. The manifest proxy fixes
only the IP-bound playlist leg (fetched from the Railway egress with
server-side headers) and deliberately leaves media segments as absolute
upstream URLs. Nuvio applies `behaviorHints.proxyHeaders` to same-host
requests, but after the URL is rewritten to the gateway the segments are
cross-host, so they arrive without headers and are rejected. The player then
reports a terminated connection on the first two links (master/child fetch)
and stalls while buffering on the third (segment fetch); the `443` text is
Nuvio's transport-level summary, not the origin status. The direct Reno link
fails the same way whenever the client omits the full header set.

Status: split segment proxy implemented locally (2026-11-30), not deployed. A
new stateless Cloudflare Worker (`cloudflare/segment-proxy`) verifies an HMAC
token carrying the entry prefix and non-secret headers, forwards a validated
client `Range`, follows in-prefix redirects, and streams media bytes back with
`no-store` CORS headers. `mode: 'full'` entries (the `vidy-sun2` default and a
disabled Reno default) rewrite segments, init maps, and LL-HLS parts to that
Worker; the IP-bound manifest leg stays on Railway. Segment rewriting activates
only when `SEGMENT_PROXY_BASE_URL` and an explicit `MANIFEST_PROXY_SECRET` are
set; otherwise behavior is unchanged. Live Nuvio playback remains unverified
until a manual Worker deploy and rollout (see `split-proxy-plan.md`). Until then,
disabling the sun2/Reno entries leaves only sources that work without client
headers.

Caveats:

- Segment tokens are signed, not encrypted; any holder of the URL can read the
  upstream URL and headers until expiry. Only put non-secret headers in a `full`
  entry.
- Revocation lag is bounded by `SEGMENT_PROXY_TOKEN_TTL_MS` (1h default): already
  issued segment URLs keep working after an entry is disabled. A media playlist
  is signed when fetched, so VOD longer than the TTL can fail unless the player
  refreshes the playlist.
- The Worker shares `MANIFEST_PROXY_SECRET` with the gateway, so a leaked Worker
  secret can also mint no-`k` manifest tokens for allowlisted entries. Use a
  separate secret/HKDF key if that blast radius matters.
- Cloudflare's free tier has no published egress charge or body-size limit, but
  a 100,000 requests/day account-wide cap (Error 1027) stops segment serving for
  the rest of the day; the $5/mo Paid plan removes the cap.
- Only in-prefix redirects are followed; a segment redirected to a CDN outside
  the entry prefix returns 502. `#EXT-X-KEY`/`#EXT-X-SESSION-KEY` URIs stay
  direct, so encrypted HLS whose key needs the entry headers is not covered.
- Segment hosts must be reachable from Cloudflare: CF egress is not Railway's
  IP, so future IP-bound segment providers must stay on Railway. Worker-to-
  `*.workers.dev` fetches fail with error 1042 if Reno moves into the same CF
  account; a custom domain or service binding would then be required.
- The Worker trusts the signed `m` prefix and does no DNS/private-IP check per
  request. Keep entries admin-only and reviewed; Cloudflare's private-IP fetch
  blocking is defense in depth, not a guarantee.

### GramCinema/LinkerX CDN links expire quickly (2026-11-26)

`genLink` returns `https://cdn*.apranet.eu.org/dl/<file-id>/...?t=<issue-time>&s=<signature>` URLs. The `t` value is the issue time, not a long-lived expiry; uncached requests return **HTTP 410 Gone** ("Link Expired - LinkerX CDN") after a short TTL (observed under one hour; Cloudflare-cached copies can still answer 200 after that). Clients that cache stream lists can therefore hold dead links even though the addon fetched them successfully.

Mitigation: when `GRAMCINEMA_TOKEN` is configured, the gateway rewrites matching `cdn*.apranet.eu.org/dl/...` stream URLs to `GET/HEAD /proxy/gramcinema/<file-id>.<ext>?t=<HMAC token>`. The route calls `genLink` again with the server-side token and returns a 302 to a fresh CDN URL. Tokens live for 7 days and are domain-separated from manifest proxy tokens; fresh URLs are cached in-process for 5 minutes per file id. Without `GRAMCINEMA_TOKEN` the direct links are left unchanged.

The Nuvio loader also intercepts GramCinema's list-time `genLink` calls and returns a synthetic `cdn1.apranet.eu.org/dl/<file-id>/lazy.mkv` URL. The gateway rewrites that placeholder to the proxy route, so `genLink` runs only when the user plays a link instead of once per file per stream query.

Caveats:

- `genLink` is limited to **100 calls/day per GramCinema account**. The provider used to spend up to 6 calls per stream query; the lazy-link interceptor removes that cost, but each playback still spends one call (reused for 5 minutes per file id). Once the limit is hit, `genLink` returns HTTP 429 `Daily link limit reached (100/day)` and the proxy route returns 502 until the daily reset.
- The 302 depends on the player following redirects and preserving Range headers. The gateway does not proxy media bytes, so the player must be able to reach `cdn*.apranet.eu.org`; an ISP/region block on that host will still fail even when the gateway can refresh the link.
- The proxy cannot refresh after the GramCinema token itself expires; streams must be queried again.
- Multiple replicas need a shared `MANIFEST_PROXY_SECRET` (same as the manifest proxy), otherwise refresh tokens only verify on the instance that issued them.

Status: implemented; live validation pending. The 100/day quota was exhausted during 2026-11-26 testing, so fresh playback validation must wait for the daily reset or use another GramCinema account.

## Gateway filtering and deduplication

### Absolute episode numbering for long-running anime (2026-11-22)

Episode matching now accepts four-digit episode numbers (e.g. One Piece 1100+),
but providers that publish absolute episodes under a fixed `Season 1` label are
not treated as matching a later requested season. `matchesEpisode` rejects a
title whose explicit season differs, and the SA7 post-filter drops streams whose
filename/URL names another season. This prevents wrong-season streams, at the
cost of providers that label an absolute episode as `S01E1100` for a request
like `S21E1100`. Providers that omit the season (`Episode 1100`, `E1100`) still
match, and Vega uses the computed absolute episode for seasonless ranges.

### AniChan (Xandril) returns incorrect streams and false-matches non-anime (2026-11-21)

AniChan (`xandril` in Nuvio, scraping `https://anichan.to`) frequently returns streams for the wrong title, season, or episode.

Specific symptoms:
1. **False-positive matches on non-anime**: Live-action movies and Western TV series return anime streams. For example, *Moonlight* (TMDB 376867) returns *Sumikkogurashi: The Little Wizard in the Blue Moonlight*; *Invincible* (TMDB 95557) returns *I'm invincible* (Chinese donghua). Any title containing common words (*Monster*, *Drive*, *Alone*, *Hero*, *Kingdom*, *Solo*) risks falsely locking onto an anime title.
2. **Season and arc mismatches**: Western databases (TMDB / IMDb) number seasons sequentially (Season 1, Season 2, Season 3), whereas AniList / AniChan indexes each story arc as an independent anime entry. For multi-season anime like *Demon Slayer*, requesting Season 3 (*Swordsmith Village Arc*) matches Season 2 (*Entertainment District Arc*) because both share identical episode counts (11 episodes) and generic season keywords.
3. **Out-of-bounds episode fallbacks**: When specific season matching fails, the provider falls back to Season 1 and computes an absolute episode number (`abs = sum(prev_seasons) + ep`). If the Season 1 entry on AniChan only has 24 episodes, requesting episode 26+ produces out-of-bounds errors or plays unrelated specials/OVAs.

Root causes in `src/fleets/nuvio/snapshot/providers/xandril.js` & manifest:
- **No anime gating**: Registered with `supportedTypes: ["movie", "tv"]` in `src/fleets/nuvio/snapshot/manifest.json`. Without anime genre/origin detection, Nuvio fans out every single movie and series request to AniChan.
- **Overly permissive scoring**: `scoreCandidate` awards 60 points for any substring match (`a.includes(b) || b.includes(a)`). Added to same-year (+30) or movie format (+20) against a low 70-point threshold, common words match easily.
- **Loose season regex**: `SEASON_MARK` awards +10 to any candidate containing keywords (`season`, `2nd`, `3rd`, `part`, `final`) regardless of whether the season number matches.

Status: Unresolved; provider code unedited. Recommended non-provider mitigations include disabling `xandril` in `config/providers.json` (relying on other dedicated anime providers like `anizen`, `anizone`, `animesalt`, `kurage`, `animeworld`, `kickAssAnime`) or gating `xandril` at the fleet/gateway layer so it only runs when metadata confirms anime content.

### Torrent dedupe does not unify infoHash and magnet forms (2026-11-20)

`getStreamDedupeKey` in `src/addon/merge.ts` prefers the stream URL when one is
present and only falls back to `infoHash` + `fileIdx` when no URL exists. As a
result, the same torrent returned by one fleet as a bare `infoHash` stream and
by another as a `magnet:` URL produces different keys and is not deduplicated.

Current fleet mappers do not appear to emit both forms for the same stream, so
this is a latent issue. Status: unresolved.

Possible fix: when `infoHash` is present, use it as the primary key (including
`fileIdx`) and only use the URL key for non-torrent streams.

### Non-signature rotated tokens still bypass dedupe (2026-11-24)

Re-signed copies of the same file are now deduplicated: `canonicalizeStreamKey`
strips recognized signing params from the key (CloudFront, AWS SigV4, febbox
`sign`/`t`, goldenkite `s`) while leaving the returned URL intact. Generic
`token`/`t`/`s` values that do not match those schemes are preserved, so some
rotated-token duplicates (e.g. JWT `?token=`) still survive. Provider fan-out
(Castle per-language, VidRock per-track) still emits duplicates, but the gateway
collapses identical-path copies. Status: accepted; selection params must be
preserved.

### One invalid filter field resets the entire user config (2026-11-20)

`decodeUserConfig` in `src/addon/userConfig.ts` parses the whole config with
`UserConfigSchema.safeParse`; if any field is invalid the function returns
`DEFAULT_USER_CONFIG`, discarding valid fields from the same config payload.
This can silently re-enable streams or resolution/size limits the user set.

Status: unresolved. Possible fix: validate fields individually and fall back per
field, or return a partially-applied config with warnings.

### External streams lose quality and size metadata (2026-11-20)

`normalizeStreamItem` in `src/addon/merge.ts` rebuilds external streams as
`{name, title, description, externalUrl, behaviorHints}`, dropping `quality`,
`size`, and other fields. Because filtering runs after normalization, size and
resolution filters see external/archive entries as having unknown metadata,
which can change which entries pass (especially when `includeUnknownSize` or
`includeUnknownRes` is disabled).

Status: unresolved. Possible fix: carry `quality` and `size` onto external
streams so filters can evaluate them consistently, or explicitly exempt
external streams from size/resolution filtering.

## Observability

### `yieldRate` is query-mix dependent (2026-11-22)

Provider `yieldRate` is `responded / calls` and only measures whether a provider
returned at least one stream for the requests it received. A low yield is not
the same as an unhealthy provider: providers are often queried for content they
do not carry (for example cartoons-only providers queried for standard movies),
and some empty results come from silent upstream failures caught as `[]`.
`responseRate` measures availability; use `yieldRate` as a usefulness signal,
not a health verdict.

## Provider patches (context)

### Zevran and Solunix parsing repaired (2026-11-19)

Earlier today, `src/fleets/nuvio/snapshot/providers/zevran.js` and
`src/fleets/nuvio/snapshot/providers/solunix.js` were patched in commit
`4a02aba` (`fix(nuvio): repair zevran and solunix provider parsing`).

- `zevran.js`: accepts the VAplayer payload variants `stream_urls`,
  `stream_url`, `cast_urls`, `urls`, and `sources` (array, string, or object),
  derives quality from `file_name`/`title` instead of hardcoding `1080p`, and
  reads subtitles from the payload.
- `solunix.js`: normalizes the Hicine detail response when it is an array or
  wrapped in `{ data: ... }` before reading `.links`.

Recorded for context; the parsing failures themselves are fixed. The fix is
committed locally, but the VPS deployment's git log does not include `4a02aba`
as of this note, so its runtime snapshot may still contain the old parsing
until the next deploy or snapshot refresh.

The Vidlink (Haylox) HTTP 428 issue above is separate and remains open; no
Vidlink patch has been applied.

## Isolation and deployment caveats (2026-11-22)

### Provider code runs in-process with worker privileges

Nuvio and Vega scraper/provider modules are evaluated inside the fleet worker
process, and all three fleets run in the gateway process tree. The loopback
worker split (`127.0.0.1:7001-7003`) isolates HTTP failure domains and stream
caches, but it is not a security sandbox: provider code can read `process.env`,
open files, or mutate globals. Treat provider snapshots as trusted code and
review them before enabling a new source.

Status: accepted architecture. A real sandbox would require a separate runtime
or VM boundary; it is out of scope for the current deployment.

### Cookie jar is shared per Vega worker

`CookieJar` now stores cookies by host (host-only cookies) or by the explicit
`Domain` attribute, and only sends `Secure` cookies over HTTPS. Cookies with a
shared parent domain are still visible to every provider served by the same
Vega worker, matching browser behavior for `Domain` cookies. There is no
per-provider partition.

Status: accepted. Provider modules are not mutually untrusted.

### Rollback workflow is a stub

`.github/workflows/rollback.yml` checks out the requested commit and only prints
a message; it does not redeploy Beamup, Railway, or Cloudflare. Use the normal
deploy workflow or the provider-specific CLIs for an actual rollback.

Status: unresolved by design; documented to avoid treating the workflow as a
real rollback mechanism.

### Log sink circuit breaker drops queued batches

When the Cloudflare log sink circuit is open, `CloudflareSink.writeBatch` throws
and `LogQueue` records `batchesFailed` and drops that batch. Gateway behavior is
unaffected, but log delivery is lossy during a sink outage.

Status: accepted; the circuit breaker protects request latency.

### Vega vendored baseline is a static seed

`src/fleets/vega/providers-baseline/Zenda-Cross/` is copied into `dist/` and
seeded into `DATA_DIR/vega/providers/Zenda-Cross` only when that directory is
absent. Runtime updates refresh `DATA_DIR`, not the committed baseline, so a
fresh deployment without a successful update starts from the vendored snapshot.
Re-vendor the baseline manually (manifest, urls, enabled provider dirs, and
`state.json`) when upstream adds providers or bumps versions. The baseline
intentionally omits providers whose manifest entry has `disabled: true`, matching
the updater's `raw.disabled !== false` filter.

Status: accepted; the runtime updater is the source of truth once it succeeds.

### HDHub4u download redirects can exceed SA7 worker memory

The SA7 `hdhub4u` provider follows hubcloud `/drive/t3dl.php?id=...` links that
redirect to direct R2 `.mkv` downloads (observed 2.4 GB for `Steps` 2026,
`tt14413964`). The upstream extractor calls `fetch(...).text()` on those
responses, so the entire file is buffered in memory and the worker is killed.
This crashed the Railway deployment because `sa7:hdhub4u` is active there; the
Beamup instance does not run the SA7 copy.

`src/fleets/sa7/lib/tracker.js` now rejects binary/archive content types,
media/archive redirect paths, and responses over 16 MiB before a provider can
read the body, and caps axios response bodies at the same limit. Guard errors
are recorded as failed network attempts so the provider skips the link instead
of aborting the request.

`src/fleets/nuvio/nuvio/loader.ts` applies the same 16 MiB / binary / media-path
guard to Nuvio provider fetches, including a streaming abort for chunked bodies
with no usable `content-length`. This covers the Beamup `nuvio:qyrvaen`
(HDHub4u) copy, whose provider passes `skipSizeCheck: true`; that option is a
different runtime's convention and was previously ignored here.

Status: mitigated. Keep the guard when refreshing the SA7 vendored snapshot;
the provider updater will overwrite `hdhub4u.js` but not this lib file.

### Vega cURL transport buffers before enforcing the response cap

`HttpTransport.curlRequest` calls `response.buffer()`
(`src/fleets/vega/providers/sdk/http.ts:486`) and only checks
`maxResponseBytes` after the whole body is already in memory. `curl-cffi-node`
is not a dependency, so `getCurlApi()` fails and the transport falls back to the
native fetch path, which streams and aborts at 32 MiB (`http.ts:573`). If cURL
support is enabled later, add a byte/size limit to the cURL helper options (or
stream and cancel the body) before buffering.

Status: latent; the native path is guarded.

### Missing-provider warnings only fire on manifest transitions

All fleets compare the outgoing manifest's provider IDs with the new manifest
and warn for configured IDs (enabled or disabled) that disappeared. This
catches upstream renames, e.g. `sylphera` being renamed, so
`config/providers.json` can be reconciled:

- Nuvio: `nuvio_providers_missing` from `SnapshotManager.activate`.
- Vega: `provider_missing` from `Updater.handleFullUpdate`, using the previous
  active snapshot's `manifest.json` (falling back to `state.providers` keys).
- SA7: `[providers] configured provider(s) missing from manifest: ...` from
  `buildRegistry`/`reloadProviders`.

Limitations: the warning needs a previous manifest in the same process. A cold
start where the cached/bundled snapshot already reflects the rename (and no
older manifest is loaded first) will not warn. SA7 and Nuvio compare in-memory
manifests, so a rename that happened before the process started is invisible to
them; Vega can use the previously installed manifest directory.

Status: accepted; covers the live refresh/update path used by deploys with a
warm disk or bundled snapshot.

### Provider new/updated badges are per-process (2026-11-24)

The `new` and `updated vX -> vY` badges in `/admin` compare provider versions
against the first snapshot activated in the current worker process. They reset on
restart and are not stored in D1 or `DATA_DIR`. If the first snapshot has no
entries, the next usable snapshot becomes the baseline and is not marked `new`.
A rename that happened before the process started remains visible only through
the missing-provider warning above.

Status: accepted; badges are informational and do not affect enablement.

## Cloudflare settings backup requires a D1 migration (Nov 24 2026)

The `/admin` `Save to Cloudflare` action and startup remote load use the
`app_settings` table added by
`cloudflare/migrations/0002_settings.sql`. Deploying the Worker alone does not
create the table. Until the migration is applied with `wrangler d1 execute`, the
Worker returns HTTP 500 for `/v1/settings`; the gateway logs a warning and falls
back to `DATA_DIR/provider-overrides.json`.

The remote snapshot is one global document. Multiple writable instances sharing
one D1 database will overwrite each other on Save (last write wins). Remote
settings take precedence over the local file at startup whenever a row exists,
including version 0.

Status: accepted; apply the migration and use one writer.

## Runtime provider admin limitations (Nov 23 2026)

- **Enablement requires `ADMIN_TOKEN`.** An empty or unset token keeps `/admin*` at 404. The panel is not rate limited per `AGENTS.md`; the token must still be long and random, and the login cookie is an HMAC-derived session (`HttpOnly`, `SameSite=Strict`) rather than the raw token.
- **Upstream-disabled providers require adoption.** SA7/Nuvio/Vega keep upstream `enabled: false` entries in the catalog but do not load them. Add the ID to `adoptUpstreamDisabled` in `config/providers.json` and redeploy; an ordinary admin toggle cannot force-enable a non-adopted provider. `locked`, profile denies, and duplicate allocation still apply after adoption.
- **Lazy load is best effort.** Enabling a provider loads its bundle from the active snapshot; a load failure is reported in the catalog (`lastError`) and does not fail the toggle. Disabling drops the bundle from the active snapshot but the underlying module cache for that snapshot is only fully released when the snapshot is replaced or the worker restarts.
- **Gateway fan-out failures still return HTTP 200 with empty streams.** Admin catalog/selection endpoints can return 502/503 when a worker or its catalog is unavailable.
- **Timeouts remain deploy-time.** The panel shows the effective values but does not change them. Runtime timeout edits would need the same versioned push/persist flow plus bounded Zod validation.

## UI redesign (Phases 0-2, Nov 29 2026)

- **No per-user provider selection.** `/api/providers/catalog` is read-only and
  deliberately omits locked providers, `lastError`, `version`, and
  `previousVersion`. Selecting individual providers needs the Phase 3 worker
  request-filtering contract and cache-key changes; it is not implemented.
- **Local persistence only.** Config is saved in `localStorage`; there is no
  server-side account or sync. A config-bearing URL always wins over saved
  settings, with a dismissible banner explaining the difference.
- **Dialog support.** Install modal and mobile drawer rely on native
  `<dialog>.showModal()`. Older browsers that lack it keep the inline install
  actions on the page; the dialog simply does not open.
- **Bundle sizes.** After whitespace/comment compaction the shared stylesheet is
  ~24KB raw / ~5.3KB gzip and the client runtime is ~39KB raw / ~10.6KB gzip.
  The gzip sizes are within ~6% of the plan's targets (5KB / 10KB); raw sizes
  remain above the 18KB / 30KB targets because the feature set is broader than
  those budgets assumed. Both are same-origin, hashed, immutable, and contain no
  framework or third-party code. Meeting the raw targets would require removing
  dashboard features or adding a minification build step (currently out of scope).
- **Legacy status script.** `getStatusScripts()` in `statusHtml.ts` is retained
  only for the existing `statusHtml.test.ts` unit coverage; the `/status` page
  itself now uses the shared client runtime and no longer emits that inline script.
- **Assets are immutable.** After changing `src/addon/ui/*`, the content hash in
  `/ui/app.css?v=...` and `/ui/app.js?v=...` changes; browsers with a cached old
  asset keep it until the new HTML is loaded. Never edit a served asset in place.
- **Asset minifiers are intentionally small.** `compactCss` strips comments and
  collapses whitespace without tracking quoted strings; `compactJs` preserves
  quoted strings but not regex literals. Current bundles contain no
  whitespace/comment-sensitive CSS strings or client regexes, so keep new
  content strings, data URIs, and regexes free of internal whitespace/comment
  markers or extend the compactors.
