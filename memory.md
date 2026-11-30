# Unified Streams — Condensed Project History

Chronological summary of sessions and outcomes. Full technical detail lives in the code, `CHANGELOG.md`, and `architecture.md`; provider audit notes are kept local-only. Live domains, IDs, and secrets are intentionally redacted.

## Build-out (Phases 1–9)
- Scaffolded Node 22 / ESM / strict TypeScript package, Zod env schema, ESLint (zero `any`), Vitest, Docker, and CI/CD.
- Built shared core: logger + Cloudflare ingest, telemetry, 180s/30s non-empty-only gateway cache, content-ID/metadata resolution, policy, worker contracts, concurrency, URL/stream classification, quality/size/subtitle helpers.
- Built three loopback fleets (SA7 CJS, Nuvio/VEGA ESM) with `/internal/{health,stream,reload}` only, plus in-process updaters (GitHub/Codeberg head resolution, atomic swaps, 20–24h jittered schedule).
- Built gateway routes (manifest, stream, configure, health, stats, status dashboard, logo), HEAD/OPTIONS handling, fail-open `{ "streams": [] }`, and a single supervisor.
- Deployed to Beamup (Dokku) and Railway; CI runs policy → icon → lint → typecheck → tests → build → Docker smoke, then deploys both. Later added a one-shot legacy-env cleanup workflow.

## Observability & provider policy
- Added aggregated per-provider health/stats and a dark `/status` dashboard with WORKING/DEGRADED/OFFLINE badges, latency, updater banners, search, and 15s refresh.
- Migrated SA7 from allow-list to deny-list; consolidated provider policy into `config/providers.json` with `instances.<profile>` overrides and `config/instances/{beamup,railway}.env` timeouts; CI sets only `INSTANCE_PROFILE` + credentials. Added allow/wildcard support, hard-disabled classes, and Nuvio > Vega > SA7 duplicate priority in merge.
- Hard-disabled YouTube, torrentio, Internet Archive, live TV (`durbinLive`, `liveTgTv`); `mxplayer` denied on Railway, allowed on Beamup.
- Diagnosed 100%-empty status rows: mostly genre/catalog mismatch and silent `catch → []` on dead upstreams. Fixed observability with `src/core/networkClassifier.ts` (AsyncLocalStorage request tracking across all fleets), real `lastError`, and Vega/Nuvio call counters; SA7 `ok` now counts clean empties.

## Reliability, routing & classification fixes
- Timeouts settled at 13s global / 12s backend / 11s worker budget for Beamup's ~13–14s proxy cut-off; Railway uses 27s/29s. Workers derive deadlines from `BACKEND_TIMEOUT_MS`, abort in-flight work on disconnect, and return partial results before the deadline. Stream responses send `no-store`; caching stays internal to the gateway.
- Unified all URL/stream classification in `src/core/urlClassifier.ts`; extensionless CDN links stay in `url`, HTML/embed pages go to `externalUrl` with 🖥️, archives keep 🔲 + 🖥️.
- Fixed series Undici `ByteString` crash caused by Unicode en-dash year ranges (`"2019–"`) via `parseCanonicalYear` and hardened `WorkerClient.buildHeaders`; wired `x-meta-tmdb-id` to Vega for TMDB episode titles.
- Fixed Vega `parseRequest` XOR bug that rejected requests carrying both IMDb and forwarded TMDB IDs; bounded Nuvio TMDB/snapshot work by the deadline.
- Nuvio snapshot manager switched to stale-while-revalidate and now normalizes full-URL scraper filenames from the remote manifest; Codeberg head resolution fixed to use `/branches/:branch` (with `/commits?sha=` fallback), ending the 5-minute retry loop.
- Consolidated 8 duplicated subsystems into `src/core/` (`contentId`, `streamQuality`, `streamHeaders`, `subtitles`, metadata forwarding, etc.); documented in `docs/gateway-fleet-duplications.md`.
- Subtitle language filtering added to `/configure` and `filterStream` without ever dropping streams; inline subtitle tracks now pass through unchanged.
- Fixed CI lint/typecheck failures (`no-explicit-any` in tests, `updater` fallback typing in `health.ts`).

## Benchmarks, allocation & security
- Benchmarked 6 titles across Railway and Beamup (653 vs 407 streams). Railway wins where clean egress matters; Beamup wins for a few anime scrapers. Full tier tables are kept in local-only audit notes.
- Beamup runs its exclusive/duplicate scrapers; Railway is the primary instance. Configured FebBox cookie, GramCinema, and Kartoons credential pipelines, with CI secret sync.
- Redacted live domains, infra IDs, and hardcoded keys from all tracked files and workflows; rotated the TMDB key; purged Git history and force-pushed a clean repository.
- Added `paths-ignore: ['**.md']` to CI and the `[skip ci]` convention for doc commits.

## Recent sessions (Nov 15 2026)
- **Render deploy:** pushed `e8657fc` (classifier fixes); Render auto-deploy went live and `/`, `/manifest.json`, `/health` were probed successfully (all three fleets active). Local verify/build/lint skipped by request.
- **Provider mapping:** inspected Nuvio, Vega, and SA7 provider sources, deobfuscated their media hosts/APIs, and built a tri-fleet duplicate matrix in local-only audit notes.
- **Railway CLI logs:** `railway status` showed the service online; HTTP and error logs showed healthy Nuvio/Vega extraction. Expected warnings: Turnstile requirement for Vega `everything` (no headless solver) and high log throughput during scraper bursts.
- **Live series checks:** *Breaking Bad* S01E01 returned 234 streams on Railway vs 6 on Beamup; *Stranger Things* S01E01 returned 114 on Railway. Gateway cache hits returned in <7s.

## Recent sessions (Nov 16 2026)
- **Final todo sweep:** removed the three operational entries from `todo.md`; verified configure prefill and SA7 `server.js`/`run.js` removal were already resolved. Switched the Docker healthcheck to a `HEAD /health` liveness probe, made `/status` render 503 health payloads, nonced inline `<style>` and dropped `'unsafe-inline'` from `style-src`, and normalized SA7 object-shaped `lastError` values in gateway health aggregation. Local lint/typecheck/feature tests only; no deploy.
- **Rate-limit cleanup:** removed the dead Vega token-bucket `RateLimiter` (`src/fleets/vega/addon/rateLimit.ts`) and its six unused `STREAM_*`/`PROXY_*` config fields from `src/fleets/vega/config.ts`; closed the matching `todo.md` item. It was never wired into any handler, so no live behavior changed. Local lint/typecheck/feature tests only; build/verify skipped by request.

## Recent sessions (Nov 19 2026)
- **Header/notWebReady parity:** Confirmed Nuvio and Vega were advertising provider `Referer`/`Origin`/`User-Agent`/`Cookie` via `behaviorHints.proxyHeaders.request` but omitted `notWebReady`. Added `behaviorHints.notWebReady: true` wherever headers are emitted, matching SA7's existing rule; verified a header-gated stream returned 403 without advertised headers and 206 with them.
- **Streamtape classification:** A Katmovie `/get_video` link was routed to `externalUrl` because `streamtape.com` is in `KNOWN_EMBED_DOMAINS`. Added a host-scoped direct-endpoint rule for Streamtape `/get_video`, with a regression test. Live check: 302 to `*.tapecontent.net` returning `Content-Type: video/mp4`, `Accept-Ranges: bytes`.

## Recent sessions (Nov 20 2026)
- **Gateway dedupe/filter ordering:** Fixed `mergeAndFilterStreams` adding a stream key to `seenKeys` before `filterStream`, which let a filtered-out higher-ranked duplicate suppress a valid lower-ranked copy of the same URL (e.g. a Nuvio 2160p copy dropped by `maxRes=1080` also hid the Vega 1080p duplicate). The key is now recorded only after the stream survives filtering, with a regression test. Local lint/typecheck/feature tests (204) pass; no deploy.
- **VPS memory (ops):** Set THP to `madvise`, fixed the systemd `NODE_OPTIONS` quoting so `--max-semi-space-size=8` applies, and added an `LD_PRELOAD` `malloc_trim` helper that only trims after a CPU-idle burst (`MALLOC_TRIM_POLL_SEC=60`, 2 idle samples). Idle RSS returns to ~110–125 MB after load.

## Recent sessions (Nov 21 2026)
- **Provider call count analysis (`/health`):** Investigated live `/health` telemetry showing 1 call for `dahmermovies` and `einthusan` (SA7) and `jhaeros` and `kryxalia` (Nuvio) out of 4 total requests. Confirmed this is expected behavior driven by content-type filtering (`supportedTypes` restricted to `movie` only), TMDB ID resolution requirements, and circuit breaker / deadline skips.
- **Live stream request verification:** Dispatched live movie (*Inception*, tt1375666 &rarr; 21 streams) and series (*Breaking Bad* S01E01, tt0903747:1:1 &rarr; 156 streams) requests. Verified that movie-only providers incremented during the movie request (+1) and remained unchanged during the series request (+0), while TV-only providers incremented during the series request (+1) and remained unchanged during the movie request (+0).
- **AniChan (xandril) investigation & documentation:** Analyzed why AniChan returns incorrect streams (no anime-only gating, loose 60-pt substring scoring in `scoreCandidate`, multi-season arc mapping mismatches, and absolute episode fallback bugs). Documented the issue in `known-issues.md` without modifying provider code, and mapped out non-provider mitigations (policy deny, fleet wrapper gating, or gateway merge filtering).
- **Provider policy updates (mxplayer & vixsrc):** Added `mxplayer` to `HARD_DISABLED_PROVIDERS` in `src/core/env.ts` and `scripts/check-provider-policy.mjs`. Disabled `vixsrc` (`kethrax`) in `config/providers.json` across base and Railway instance policies. Updated `config/provider-audit.csv` with `vega:policy_hard_disabled` for `mxplayer.in` and `nuvio:policy_denied` for `vixsrc.to`. Added regression assertions in `tests/features/disabledProviders.test.ts`. All 39 feature test files (224 tests), lint, typecheck, and policy checks pass.
- **Root-cause investigation for 100% 0-result / 0-error providers (`/health`):** Investigated live `/health` on `http://203.188.173.134:7000` where multiple providers show 100% empty results (`calls == empty`, `lastSuccessAt == null`) and 0 errors. Identified the dual causes: (1) Telemetry design: `outcome: 'empty'` increments `ok` and resets `lastError`, calculating 100% success rate while masking failures caught in internal `try/catch -> []`; (2) Upstream root causes: `topcartoons` has an expired TLS cert (`CERT_HAS_EXPIRED`); `kurage` and `lyrin` (BanglaPlex) suffer dead DNS/timeouts; `puretoons` & `toonstream` are cartoons-only and were queried for standard movies; `dahmermovies` & `netmirror` suffer datacenter IP Cloudflare challenges and 12s timeout budget exhaustion.

## Recent sessions (Nov 22 2026)
- **Kitsu + TVDB ID support:** Added `kitsu:` and `tvdb:` parsing and manifest prefixes. Kitsu maps to MAL via Kitsu mappings, then reuses the MAL pipeline; TVDB series resolve via TVMaze to IMDb, and TVDB movies (or TVMaze misses) use TMDB `external_source=tvdb_id` when `TMDB_API_KEY` is set. Both rewrite to `tt...`/`tmdb:...` with suffixes preserved before fleet fan-out, and return empty without fan-out when unresolved. Added `KITSU_URL` and `TVMAZE_URL`, tests, and docs.
- **Bidirectional ID mapping + canonical cache:** `resolveImdb` now falls back to TMDB `/find?external_source=imdb_id` when Cinemeta lacks `moviedb_id` (and fills title/year from the TMDB detail), so `tt…` requests forward both `imdbId` and `tmdbId`. The gateway resolves metadata before the cache lookup and keys the gateway cache on the canonical identity (IMDb first, then TMDB, suffix preserved), so `tt…` and `tmdb:…` requests for the same content share one cache entry. Added regression tests for the TMDB fallback and cross-family cache sharing. Local lint/typecheck/feature tests (232) pass.
- **Anime id completion:** `resolveMal` now fills the missing id when AnimeAPI returns only one: TMDB detail supplies `imdbId` for a TMDB-only mapping, and TMDB `/find?external_source=imdb_id` supplies `tmdbId` for an IMDb-only mapping (Kitsu inherits this through its MAL mapping). Added MAL regression tests. Local lint/typecheck/feature tests (234) pass.
- **Provider health rates:** Renamed provider `successRate` to `responseRate` (availability: `ok / calls`) and added `yieldRate` (`responded / calls`) across SA7, Nuvio, Vega, the gateway aggregate, and `/status`. Providers that respond with zero streams now show a low yield instead of 100% success. Added regression coverage; local lint/typecheck/feature tests (237) pass.

- **Railway provider reachability probe:** Added `scripts/check-provider-reachability.mjs` (CSV-driven HTTP probe, browser headers, concurrency/timeout/fallback flags) and ran it from the live Railway container via `railway ssh` (egress `152.55.181.225`). Homepage results: 61/75 fleet slots reachable, 45/75 yielding per `/health`. The 30 non-yielding slots split into 22 reachable-but-empty and 8 unreachable-and-empty; 6 unreachable homepages still yielded streams, confirming homepage reachability is not a proxy for provider yield. Registered `opencode-probe` SSH key for access.
- **Zero-yield provider policy (Railway/Beamup):** Live `/health` showed 13 providers with `responded=0`, `errors=0`, `timeouts=0`: SA7 `anizone`, `kurage`, `puretoons`, `toonstream`; Nuvio `lyrin`, `novus`, `vyranel`, `zevran`; Vega `gokuHD`, `dramacool`, `eonMovies`, `kickAssAnime`, `rareanimes`. AniZone has a same-site Nuvio duplicate (`lenyr`), so Railway SA7 now denies `anizone` and Railway Nuvio enables `lenyr`. The other 12 are denied on Railway and enabled on Beamup. `castle`, `hdhub4u`, and `netmirror` are denied on Beamup (they work on Railway). Updated `config/providers.json` instance deny lists and `config/provider-audit.csv` flags/reasons. `solunix` and `rynara` were left alone because they had timeouts. Simplified `disabledProviders.test.ts` to table-driven `expectFleetPolicy` assertions. Lint, typecheck, policy check, and 237 feature tests pass.

## Episode matching fixes (Nov 22 2026)
- **Vega matcher:** `parseEpisodeRanges` now keeps the season in `Season N • EP N` titles, accepts `S01 EP05`, and parses episode lists (`Episode 5 & 6`, `Episodes 1, 2 and 3`). `extractSeasons` expands `Season 1-3`/`S01-S02`. Episode regexes now accept four-digit numbers so long-running anime (One Piece 1100+) match. `resolveSeriesLinks` rejects a post whose search title names a different season, and only falls back to verified season packs for episode requests (untitled entries are no longer treated as packs).
- **SA7 post-filter:** Added `src/fleets/sa7/lib/episode-match.js` and wired it into `streams.js`; it drops provider streams whose filename/URL/title explicitly names a different season or episode, while keeping packs and unlabelled links. Provider code is untouched.
- **Caveat:** absolute-numbered providers that use a fixed `Season 1` label are filtered for later-season requests (documented in `known-issues.md`).
- **Verification:** `npm run lint`, `npm run typecheck`, and `npm run test:feature` (42 files / 252 tests) pass. No deploy or push.

## Recent sessions (Nov 24 2026)
- **Railway memory investigation:** Used `railway ssh` + the V8 inspector against production. Idle RSS was ~270–320 MB while the live JS heap was only ~52 MB; `smaps` attributed ~152 MB to retained glibc `[heap]`. Railway lacks the VPS `LD_PRELOAD` `malloc_trim` helper, so native high-water memory is never returned. Peak RSS reached ~596 MB with 5 concurrent requests (38 s global deadline, 40-way fan-out, 60 active providers).
- **Gateway cache cap:** Reduced `GatewayStreamCache` `maxEntries` from 5000 to 100 in `src/index.ts` to bound retained merged-stream arrays.
- **Admin memory panel:** Added cheap memory telemetry to `/health` (process RSS/heap/external/peak plus container system used/total/available via cached cgroup v2/v1 reads) and rendered it on `/admin`.
- **Nuvio manifest dedupe:** `parseNuvioManifest` now skips repeated scraper ids (keeping the first entry) instead of throwing, so the upstream duplicate `svartok` no longer fails every snapshot reload. Added a regression test.
- Updater retry policy left unchanged: at most 3 retries then stop, already covered by the existing scheduler test.
- Local lint, typecheck, and 46 feature files / 284 tests pass; no deploy or push.

## Key Decisions & Conventions
- TypeScript strict mode, zero `any`; all stream failures return `{ "streams": [] }` with HTTP 200.
- Explicit `GET`/`HEAD`/`OPTIONS`; `HEAD` never triggers provider fan-out; `/subtitles*` is always 404.
- Cache only non-empty gateway results; workers never cache streams.
- Documentation commits must include `[skip ci]`.
- Do not deploy or push unless explicitly asked (see `AGENTS.md`).

## Review fixes (Nov 22 2026)
- **Code-review hardening:** Verified the findings in the external review and fixed the real ones: removed the entrypoint `defaults.env` export loop, gated Vega's global fetch shim on its AsyncLocalStorage context (non-Vega calls delegate to the prior fetch), validated/escaped forwarded base URLs, made `LogQueue.close` await in-flight flushes and drop post-close events, wrapped Express async routes with an error middleware, hardened Cloudflare ingest auth/query limits, propagated Vega meta/link/stream failures and deadline classification, restricted Cinemeta priming to movies, removed double decompression on native Vega responses, verified snapshot SHA/lastError after every fleet reload, made Jikan slot waits abortable, cached ID-less metadata with the transient TTL, fixed URL classifier extension/segment ambiguity and embed-domain boundary matching, threaded abort signals through Nuvio/SA7 provider execution, enforced SA7 proxy-header sanitization, and added Secure/host-only cookie handling plus TLS verification in Vega.
- **Partial-result plumbing:** SA7, Nuvio, and Vega workers now return `{ streams, partial }`; gateway cache TTLs use the flag. Vega/Nuvio `handleResult` preserves the flag through in-flight coalescing and stream caches. SA7 stream-cache coalescing now refcounts waiters so aborting one caller does not cancel shared work for others.
- **Ops/CI:** `apply-env.mjs` no longer imports TypeScript, deploy workflows rely on `ssh-keyscan` without disabling host-key checks and shell-escape Dokku config values, removed the committed `providers.backup.json`, and documented the provider sandbox/cookie/rollback/log-drop caveats in `known-issues.md`.
- **Verification:** `npm run lint`, `npm run typecheck`, and `npm run test:feature` (40 files / 237 tests) pass. Build/verify left to GitHub Actions per `AGENTS.md`; no deploy or push.

## Duplicate-copy instance split (Nov 22 2026)
- **Railway one copy, Beamup backup:** Rebalanced `config/providers.json` `instances.beamup` so Railway runs at most one fleet copy of each duplicated provider and Beamup runs a different copy as backup. For three-copy providers the Beamup backup is chosen by priority `nuvio > vega > sa7`.
- **Beamup backups enabled:** `sa7` `anikage`, `anizone`, `moviesmod`, `reanime`, `vegamovies`, `vidrock`; `nuvio` `zyrvael`, `karnis`, `qyrvaen`, `fyron`, `fastrion`, `soryn`, `mavonyx`, `pynvix`, `gravix`; `vega` `4khdhub`, `animesalt`, `drive`, `katmovies`, `movielinkdb`. The matching Railway-active copies remain denied on Beamup.
- **Docs/tests:** Updated the Railway/Beamup routing sections in `architecture.md` and the Beamup expectations in `tests/features/disabledProviders.test.ts`. `npm run policy:check` and the targeted feature test pass; no deploy or push.
- **PlayIMDb on Railway (Nov 22 2026):** Re-enabled the SA7 `playimdb` copy on Railway (its vendored manifest entry is `enabled: true`), leaving Nuvio `zevran` denied there and active on Beamup as the backup copy. Updated `config/provider-audit.csv` (`sa7_active=1`, dropped the stale `sa7:upstream_disabled` reason) and the Railway SA7 test expectations.

## Vega snapshot refresh (Nov 22 2026)
- **Stale vendored baseline:** Diagnosed why new upstream providers were missing from the committed snapshot. Runtime updates only write `DATA_DIR/vega/providers/Zenda-Cross`; the committed `src/fleets/vega/providers-baseline` is a static seed and had not been re-vendored since `fc747cd`.
- **Re-vendored to upstream `a52ea5d`:** 68 manifest entries, 41 enabled provider dirs, 53 URL entries. Adds `extraflix`, `aniDream`, `durbinLive`, `liveTgTv`; drops now-disabled `kmMovies`, `movielinkdb`, `world4u` (still listed as `disabled: true` in the manifest). Updated `state.json` to the new `activeSha` and provider versions.
- **Worker updater auth:** `deriveFleetEnv` now forwards `GITHUB_TOKEN` to fleet workers. Without it Vega's in-worker updater falls back to a content-hash SHA that never matches the scheduler's git SHA, causing repeated failed-update accounting. Added a regression test.
- **Docs:** Documented the static-seed caveat in `known-issues.md`.

## Beamup Backup Instance Activation & 3-Copy Allocation (Nov 22 2026)
- **3-copy provider allocation (1 on Railway, 2 on Beamup):** Updated `config/providers.json` `instances.beamup` so that for all 9 providers with 3 copies, Railway runs 1 active copy and Beamup runs the remaining 2 copies as backup.
  - `4khdhub`: Railway active `nuvio:hexion`; Beamup active `vega:4khdhub` + `sa7:4khdhub` (removed `4khdhub` from Beamup SA7 deny list).
  - `hdhub4u`: Railway active `sa7:hdhub4u`; Beamup active `nuvio:qyrvaen` + `vega:hdhub4u` (removed `hdhub4u` from Beamup Vega deny list).
  - `netmirror`: Railway active `sa7:netmirror`; Beamup active `vega:netflixMirror` + `nuvio:soryn` (removed `soryn` from Beamup Nuvio deny list).
  - The other 6 three-copy providers (`anikoto`, `castle`, `moviesdrive`, `multimovies`, `moviebox`, `animeworld`) were already running both remaining copies on Beamup.
- **Railway deactivated providers activated on Beamup:** All deactivated providers on Railway (dual-fleet backup copies and zero-yield providers `kurage`, `puretoons`, `toonstream`, `lyrin`, `novus`, `vyranel`, `kethrax`, `dramacool`, `eonMovies`, `gokuHD`, `kickAssAnime`, `rareanimes`) are active on Beamup as backup.
- **Docs & audit:** Updated `architecture.md`, `config/provider-audit.csv` notes for 4KHDHub, HDHub4u, and NetMirror, and created `scratchpad.md` tracking the full allocation matrix.
- **Verification:** Updated `tests/features/disabledProviders.test.ts` to assert `4khdhub` on SA7, `soryn` on Nuvio, and `hdhub4u` on Vega are enabled on Beamup.

## SA7 HDHub4u memory guard (Nov 23 2026)
- **Railway crash:** `GET /stream/movie/tt14413964.json` ("Steps", 2026) returned 502 after ~15s and restarted the container. Fleet isolation put the fault in SA7; provider sweep isolated `hdhub4u`.
- **Root cause:** The HDHub4u extractor follows hubcloud `/drive/t3dl.php?id=...` redirects to signed R2 `.mkv` files and calls `fetch(...).text()`. Observed bodies of 2,427,569,820 bytes (plus ~847 MB and ~1.08 GB variants); buffering killed the worker. Railway runs `sa7:hdhub4u`, while Beamup does not, explaining the instance difference.
- **Fix:** Added a response guard to `src/fleets/sa7/lib/tracker.js` that rejects binary/archive content types, media/archive redirect paths, and payloads over 16 MiB before the body is read; axios requests get a matching `maxContentLength`. Blocked links are recorded as failed attempts.
- **Verification:** Reproduced the 2.4 GB response inside the Railway container. Running the patched tracker against the live `hdhub4u` path returned 14 streams in 6.5s with no restart (main `startedAt` unchanged). Added `tests/features/sa7NetworkGuard.test.ts` (6 tests); full feature suite 259 tests pass. No deploy or push.

## Updater head retry and status logging (Nov 23 2026)
- **Transient SA7 alert:** The initial SA7 updater head check after the `4bcb165` deploy returned null and surfaced `Remote head fetch failed`; the 5-minute retry recovered with upstream SHA `5c001511...`. GitHub was reachable and unauthenticated rate limit was healthy, so the failure was a transient fetch/response error rather than a code regression.
- **Fetcher hardening:** `src/core/updater/fetchers.ts` now retries head requests up to 3 attempts with 250/750 ms backoff for network errors, 429, and 5xx. Permanent 4xx responses are not retried. Each failed/retried attempt logs `repo`, `endpoint`, HTTP `status`, `attempt`, and GitHub `rateLimitRemaining` via new `updater.head.retry` / `updater.head.failed` events. Codeberg's expected branch fallback stays at debug level.
- **Tests:** Added GitHub retry, retry-exhaustion, and non-retryable-404 coverage in `tests/features/fetchers.test.ts`; full suite 261 tests pass, plus lint/typecheck. Not committed or deployed.

## Nuvio provider response guard (Nov 23 2026)
- **Risk:** Nuvio's provider `fetch` wrapper (`src/fleets/nuvio/nuvio/loader.ts`) had no response-size or content-type limit, so a provider following a hubcloud/R2 download redirect could buffer multi-GB media with `.text()` and kill the worker. The Beamup `nuvio:qyrvaen` HDHub4u copy was the most exposed path; its `skipSizeCheck: true` option is not implemented by this loader.
- **Fix:** Exported `guardProviderResponse` and `createProviderFetch` from the Nuvio loader with the same 16 MiB / binary / media-path rules as SA7. Known oversized/binary responses are rejected before reading; chunked bodies are capped with a wrapping `TransformStream` and overflow is recorded as a failed network attempt. Normal HTML/JSON responses and response URL metadata are preserved.
- **Tests:** Added `tests/features/nuvioResponseGuard.test.ts` (9 tests) covering oversized headers, binary types, media redirects, chunked/under-reported bodies, pass-through, and tracker integration. Recorded the latent Vega cURL buffering caveat in `known-issues.md`. Not committed or deployed.

## Nuvio missing-provider warning (Nov 23 2026)
- **Problem:** A configured provider ID that upstream renames (e.g. `sylphera`) silently stops matching, so the renamed provider becomes enabled while the stale deny entry in `config/providers.json` is treated as inert.
- **Fix:** Added `findDepartedProviderIds` to `src/core/policy.ts`, comparing the previous manifest's IDs with the new manifest and returning configured IDs that vanished. `NuvioSnapshot` now carries `providerIds` (all manifest IDs, including policy-filtered ones), and `SnapshotManager.activate` logs `nuvio_providers_missing` with the departed IDs, previous/new SHA, and snapshot source.
- **Behavior:** Only configured IDs that actually existed in the previous manifest warn, so cross-fleet hard-disabled IDs absent from Nuvio (torrentio, youtube, mxplayer, etc.) do not produce persistent noise.
- **Tests:** Added policy-helper cases in `tests/features/core.test.ts` and a `SnapshotManager.activate` warn regression in `tests/features/fleetHealthAndStatus.test.ts`. Lint, typecheck, and the three touched test files pass.
- **Docs:** Recorded the cold-start/scope caveat in `known-issues.md`. SA7/Vega not covered yet.

## Missing-provider warnings for SA7 and Vega (Nov 23 2026)
- **SA7:** `src/fleets/sa7/providers.js` now tracks the previous manifest's provider IDs across `buildRegistry`/`reloadProviders` and logs `[providers] configured provider(s) missing from manifest: ...` for configured IDs that vanished. Uses `corePolicy.findDepartedProviderIds` when available, with a plain-JS fallback.
- **Vega:** `src/fleets/vega/providers/updater.ts` reads the previous active snapshot's `manifest.json` IDs (falling back to `state.providers` keys) and logs `provider_missing` with the departed configured IDs, previous/new SHA during `handleFullUpdate`.
- **Tests:** Added `tests/features/sa7MissingProviders.test.ts`; full suite 274 tests pass, lint/typecheck clean.
- **Docs:** Updated the missing-provider caveat in `known-issues.md` to cover all three fleets and their cold-start limitations.

## Admin deployment fix (Nov 23 2026)
- **Beamup APP name:** `BEAMUP_REMOTE` uses `<deployment>/<app>` for git pushes, but Dokku `config:set` needs the deployed app name with a dash. Derive `APP` by replacing `/` with `-` in `ci.yml` and `cleanup-env.yml`; otherwise env sync reports success but does not affect the running app, leaving `/admin` at 404.
- **Proxy-safe admin origin check:** Accept `Sec-Fetch-Site: same-origin/none` and compare against `x-forwarded-host` as well as `Host`; log rejected origins. Verified Railway and Beamup admin login end-to-end.

## Runtime provider admin (Nov 23 2026)
- **Core:** Added `src/core/providerOverrides.ts` (Zod file schema, atomic store, versioning) and extended `src/core/policy.ts` with hard-disable/override precedence. `src/core/env.ts` exports `HARD_DISABLED_PROVIDERS`, accepts `ADMIN_TOKEN`, and derives `RUNTIME_OVERRIDES_JSON`, `HARD_DISABLED_PROVIDERS`, and `SELECTION_VERSION` per worker. Gateway cache key now uses the live policy version.
- **Internal contract:** Added `GET /internal/providers` and `POST /internal/providers/selection` to `internalServer`, `WorkerClient`, and each fleet. SA7 retains its direct-worker route table too.
- **Fleets:** SA7/Nuvio/Vega expose provider catalogs and apply full override maps in place. SA7 reloads its registry; Nuvio loads/unloads scrapers; Vega retains all manifest entries and lazily loads/unloads bundles. Snapshot updates now carry manifest entries so later toggles do not need a re-download.
- **Admin:** Added `/admin`, `/admin/login`, `/admin/logout`, `/admin/api/catalog`, and `/admin/api/providers/toggle` in `src/addon/admin*.ts`, gated by `ADMIN_TOKEN`; successful toggles persist, clear the gateway cache, and apply without a restart.
- **Docs/config:** Added `ADMIN_TOKEN` to `config/defaults.env` and `.env.example`; updated `architecture.md` and `known-issues.md`.
- **Verification:** `npm run lint`, `npm run typecheck`, and `npm run test:feature` pass (281 tests). Added provider policy/persistence and admin gateway coverage. Not committed or deployed.

## All-fleets-disabled updates (Nov 23 2026)
- **Problem:** Nuvio and Vega aborted snapshot installation when runtime selection disabled every provider (`no scrapers/bundles could be loaded`), so disabled-provider updates paused until one was re-enabled.
- **Fix:** Nuvio now distinguishes an empty manifest from zero enabled scrapers in download, refresh, and disk-load paths; it installs a snapshot with zero loaded scrapers when the selection is empty. Vega's full update does the same instead of treating zero loaded bundles as an install failure. SA7 already updated independently of selection.
- **Verification:** `npm run lint`, `npm run typecheck`, and `npm run test:feature` pass (281 tests). Disabled providers remain downloaded/updated so re-enabling never needs a re-download.

## Admin table UI refresh (Nov 23 2026)
- **Admin UI:** Reworked `/admin` to reuse the status page CSS and render a single unified providers table (Fleet/Provider/Types/Selection/Bundle/Actions) with the status page's search bar, sticky header, and table wrapper instead of one table per fleet.
- **Row actions:** Each row now shows a single Enable or Disable button matching the provider's current state (Disable when enabled, Enable when disabled) plus Reset; locked providers keep all actions disabled.
- **Verification:** `npm run lint`, `npm run typecheck`, and admin/status Vitest suites pass.
- **Admin table columns:** Added the full `/status` provider metrics (state, calls, ok, empty, errors, timeouts, response, yield, avg ms, last error) to the `/admin` table by merging `/health` stats; dropped the per-row policy version, suppressed the redundant id line when it matches the name, and replaced the `locked` text with a lock symbol.

## Vega telemetry no longer resets on admin toggle (Nov 23 2026)
- **Symptom:** After disabling providers in `/admin`, Vega's per-provider `calls` dropped to 0 while SA7/Nuvio kept incrementing, making Vega look dead. `metrics.requests` and `providerFailures` kept their values, so the table was also internally inconsistent.
- **Root cause:** Vega's `StreamPipeline.clearCaches()` called `telemetry.reset()` and is wired to `registry.onActivate`. Every admin selection apply re-activates a snapshot, wiping all cumulative provider counters and breaker state. SA7 and Nuvio never reset telemetry on selection, so only Vega went to zero.
- **Fix:** `clearCaches()` now clears search/mapping/stream caches and bumps the generation only; provider telemetry is reset only in `dispose()`. Toggling providers preserves call/ok/empty/error counters, matching SA7/Nuvio.
- **Tests:** Added a regression in `tests/features/vegaTelemetry.test.ts` that executes one request, triggers a registry activation, and asserts `calls`/`ok` are still 1. `npm run lint`, `npm run typecheck`, and the telemetry suite pass.


## Cloudflare D1 provider settings backup (Nov 24 2026)
- **Storage decision:** use the existing Cloudflare ingest Worker and D1 database, not R2, for admin provider overrides. R2 remains log-archive-only. Added `app_settings` via `cloudflare/migrations/0002_settings.sql` and authenticated `GET/PUT /v1/settings` with a 64 KiB limit.
- **Gateway:** added `src/core/remoteSettings.ts`, `CLOUDFLARE_SETTINGS_ENDPOINT` / `CLOUDFLARE_SETTINGS_TOKEN`, and startup precedence `remote -> DATA_DIR/provider-overrides.json -> empty defaults`. Remote load failures log and fall back instead of failing startup.
- **Admin:** added `POST /admin/api/providers/save` and a `Save to Cloudflare` button. Toggles still write locally first; the button uploads the current snapshot explicitly. Remote saves are serialized with toggles.
- **Docs:** added `docs/provider-policy-simplification.md` covering the planned 3-tier policy, duplicate map, Railway/Beamup allocation, and remote persistence. The policy schema migration itself is not applied yet.
- **Verification:** `npm run lint`, `npm run typecheck`, and `npm run test:feature` (293 tests) pass. Not committed or deployed.

## Admin new/updated provider badges (Nov 24 2026)
- **Behavior:** `/admin` now shows a `new` badge for provider IDs first seen after startup and an `updated vX -> vY` badge when an existing ID changes version. Badges are informational and do not auto-enable providers, so admin-disabled overrides persist across version bumps.
- **Tracking:** Added `src/core/providerChanges.ts` for baseline/current version diffing. SA7, Nuvio, and Vega capture a per-process baseline and attach `version`, `isNew`, `updated`, and `previousVersion` to catalog entries. SA7 prewarms its registry so the bundled snapshot is the baseline before the updater runs.
- **Admin UI:** Added badge CSS and version metadata rendering in `src/addon/adminHtml.ts`; missing providers still use the existing warning-only path with no rename matching.
- **Tests:** Added `tests/features/providerChanges.test.ts`, `adminBadges.test.ts`, `sa7ProviderChanges.test.ts`, and `vegaProviderChanges.test.ts`. `npm run lint`, `npm run typecheck`, and `npm run test:feature` (300 tests) pass. Not committed or deployed.

## Signed-URL duplicate dedupe (Nov 24 2026)
- **Symptom:** same provider returned two links to the same file (e.g. VidRock `VisionQuest` S1E1, Castle `tt0816692`), and cross-provider copies on `hscow`/`goldenkite`/`warmsquare` survived because the dedupe key kept the full query string.
- **Cause:** `canonicalizeStreamKey` (alias of `normalizeStreamKey`) preserved `parsed.search`, so rotated `Expires`/`Signature`/`sign`/`s` tokens produced distinct keys. Provider fan-out (Castle per-language, VidRock per-track) emits the duplicates.
- **Fix:** `canonicalizeStreamKey` in `src/core/urlClassifier.ts` now drops recognized signing params (CloudFront, AWS SigV4, febbox `sign`/`t`, goldenkite `s`) from the key only and sorts the rest. Selector params (`quality`, `q`, `url`, `token`) are preserved; `normalizeStreamKey` and the returned URL are unchanged.
- **Verification:** live VisionQuest payload 207 -> 196 unique (11 collapsed) while ShowBox 4K/1080p/720p/360p stay distinct. `npm run lint`, `npm run typecheck`, `npm run test:feature` (302 tests) pass. Not deployed.

## Gateway UA injection for Vidlink (Nov 24 2026)
- **Symptom:** Vidlink/Haylox MP4s on `bcdn.hakunaymatata.com` return HTTP 428 for browser-style UAs; the provider emits no headers, so Nuvio fell back to its default Mozilla UA.
- **Fix:** `src/addon/merge.ts` injects `behaviorHints.proxyHeaders.request['User-Agent'] = 'okhttp/4.12.0'` (and `notWebReady`) for direct streams on `bcdn.hakunaymatata.com` when no UA is present. Scoped by host; the URL is unchanged.
- **Limits:** only clients honoring `proxyHeaders` benefit (Nuvio does); VixSrc 403 is a Cloudflare challenge and is unaffected.
- **Verification:** `npm run lint`, `npm run typecheck`, `npm run test:feature` (304 tests) pass. Not deployed.

## Provider policy migration and manifest proxy (Nov 25 2026)
- **Policy schema:** `config/providers.json` is now deny-only with `defaultProfile`, `duplicatePriority`, `locked`, `duplicates`, `adoptUpstreamDisabled`, and per-profile fleet deny lists plus `duplicateMode`. `generic`/unknown profiles fall back to `railway`; duplicate copies are derived instead of hand-listed. Added `src/core/providerPolicy.ts` with Zod parsing, payload building, duplicate allocation, lock/adoption helpers, and `scripts/check-provider-policy.mjs` validation for the new shape.
- **Worker contract:** `src/core/env.ts` emits one `PROVIDER_POLICY_JSON` (`version`, `locked`, `disabled`, `overrides`, `adoptUpstreamDisabled`) per fleet and no longer exports `HARD_DISABLED_PROVIDERS`, allow mode, or `*_ENABLED_*` / `*_DISABLED_*` provider vars. SA7, Nuvio, and Vega parse the payload, apply `locked` -> override -> deny precedence, catalog upstream-disabled entries, and support `adoptUpstreamDisabled`.
- **Reconciliation:** all three fleets log `added`/`removed`/`state_changed` counts on snapshot activation and expose them through the catalog; `/admin` shows `upstream disabled`, `adopted`, and last-sync counts. Admin toggles cannot force-enable a non-adopted upstream-disabled provider, and `locked` rejects every toggle.
- **Manifest proxy:** added `src/core/manifestProxyConfig.ts` (Zod store, defaults for moon/sun2, longest-prefix matching, SSRF checks) and `src/addon/manifestProxy.ts` (HMAC token, allowlisted upstream fetch, HLS-only URI rewrite, `/proxy/manifest` handler). `merge.ts` rewrites matching stream URLs after dedupe and preserves `behaviorHints`; `stream.ts` adds the proxy config version to the cache key; `/admin` has add/toggle/remove endpoints and the combined `Save to Cloudflare` payload now includes `manifestProxy`.
- **Env/docs:** added `MANIFEST_PROXY_SECRET` / `MANIFEST_PROXY_TOKEN_TTL_MS` (6h default) to `.env.example`, `config/defaults.env`, and `scripts/apply-env.mjs`. Updated `architecture.md`, `docs/provider-policy-simplification.md`, `manifest-proxy-plan.md`, and `known-issues.md` (sun2 cross-host Referer remains unverified).
- **Hardening:** IPv6 SSRF checks cover IPv4-mapped/compatible hex forms and multicast; the manifest proxy rejects disabled entries immediately and re-validates redirects. Vega health state ignores upstream-disabled/policy-denied providers so they do not show as pending.
- **Verification:** `npm run policy:check`, `npm run lint`, `npm run typecheck`, and `npm run test:feature` (333 tests) pass. No build, deploy, commit, or push.

## Production stream-link availability check (Nov 26 2026)
- Queried the Railway gateway (`/stream/movie|series/…`) for 5 titles (Shawshank, Dark Knight, Inception, Oppenheimer, Breaking Bad S1E1): 361 streams returned, 355 unique URLs.
- Probed each link with HEAD, falling back to `GET Range: bytes=0-0` with the body cancelled immediately (no full downloads), sending provider `proxyHeaders`; retried all 50 failures sequentially to rule out parallel-probe rate-limit artifacts. Result unchanged.
- Outcome: 305/355 working (86%). 50 dead: 22x 404, 19x 429, 5x 500, 3x 403, 1 network error. Worst providers: Dahmermovies 0/12, Dahmermovies-TV 0/3, Quinox 6/19, MoviesMod 17/22, Rynara 31/37.
- Saved `stream-link-check.json` (full per-link data) and `stream-link-check.md` (readable report) in the repo root. Scripts live in `/tmp/opencode/`; not committed or deployed.

## GramCinema link refresh (Nov 26 2026)
- **Symptom:** Fjoral/GramCinema direct links (`cdn*.apranet.eu.org/dl/...?t=...&s=...`) stop working with HTTP 410 "Link Expired - LinkerX CDN"; a user-provided VisionQuest S1E3 link (`t=1795663210`) returned 410 at the origin while Cloudflare's cached copy still returned 206.
- **Cause:** `t` is the link issue time and LinkerX enforces a short TTL. Fresh production links worked, but stream lists cached by clients can outlive the signature.
- **Fix:** added `src/addon/gramCinemaRefresh.ts` and `GET/HEAD /proxy/gramcinema/<file-id>.<ext>?t=<HMAC token>`. The gateway rewrites matching `cdn*.apranet.eu.org/dl/<id>/...` URLs after merge, calls `genLink` with the server-side `GRAMCINEMA_TOKEN`, and 302s to a fresh URL. Refresh tokens use the manifest-proxy secret with domain separation and a 7-day TTL; fresh URLs are cached per file for 5 minutes.
- **Env:** extracted `normalizeGramCinemaToken` / `resolveGramCinemaToken` in `src/core/env.ts`; the gateway and Nuvio worker now share the same `GRAMCINEMA_TOKEN` / settings precedence.
- **Docs:** updated `architecture.md` and `known-issues.md`.
- **Verification:** `npm run lint`, `npm run typecheck`, `tests/features/gramCinemaRefresh.test.ts` (9 tests), and `npm run test:feature` (342/342; an earlier full-suite run had the pre-existing `vegaTelemetry` deadline test flake under load, and it passed alone). A background HEAD monitor is still measuring the exact LinkerX TTL (`/tmp/opencode/linkerx-ttl.log`); the link was still 200 at 30 minutes, and a 47-minute-old link returned 410. No build, deploy, commit, or push.

## GramCinema daily genLink quota (Nov 26 2026)
- **Symptom:** Nuvio showed the GramCinema stream but playback timed out. Retesting the deployed `/proxy/gramcinema/...` links returned `502 {"error":"upstream failed"}` in ~0.4s; a fresh stream query returned 0 GramCinema links. `/health` showed the Nuvio `fjoral` provider at `lastError: HTTP 429`.
- **Cause:** direct call to `https://tga-hd.api.hashhackers.com/genLink?type=mix_media&id=...` with the account token returned HTTP 429 `Daily link limit reached (100/day). Try again tomorrow.` The provider spends up to 6 `genLink` calls per stream query, so repeated queries exhausted the 100/day account quota; the refresh route then had no quota left for playback.
- **Fix:** added `src/fleets/nuvio/nuvio/gramCinemaLazy.ts` and wired it into `loadScraper` for the `fjoral` provider. List-time `genLink` calls now return a synthetic `https://cdn1.apranet.eu.org/dl/<file-id>/lazy.mkv` URL without network access; the gateway's existing GramCinema rewrite turns that into `/proxy/gramcinema/<file-id>.<ext>?t=...`, so `genLink` runs only on playback.
- **Testability:** `LoadScraperOptions.fetchImpl` and `createProviderFetch` now accept an optional fetch implementation/interceptor; added loader, interceptor, and lazy-placeholder rewrite tests.
- **Docs:** updated `known-issues.md` with the 100/day quota and the remaining 302/ISP caveat.
- **Verification:** `npm run lint`, `npm run typecheck`, and `npm run test:feature` (346/346) pass. Not built, deployed, committed, or pushed.

## Dual-gateway comparison: Railway vs Beamup (Nov 26 2026)
- Queried both public gateways (Railway production, Beamup Docker) for the same 6 titles: 872 streams / 829 unique URLs total. Manifests are identical apart from the logo; provider sets differ by profile as configured.
- Railway: 65/64/83/88/85/146 streams, 21-34s per query, 513 unique URLs. Beamup: 52/53/84/71/63/18 streams, 8-12s per query, 336 unique URLs. Only 30 URLs overlap.
- Beamup `/health`: 46 providers, 11 half-open circuits (HTTP 401/429/403), `deadlineHits: 14/14` because `BACKEND_TIMEOUT_MS=12000` / `GLOBAL_DEADLINE_MS=13000`; many providers respond 200 with zero streams. Railway health showed 64 providers and 0 open circuits.
- Ranged-GET link probe with provider `proxyHeaders`: Railway 438/531 (82.5%), Beamup 259/341 (76.0%). HEAD alone misses 45-49 working links (403/405 on HEAD but 206 on ranged GET), so any future health check must use GET with `Range: bytes=0-0`.
- Definite defect: 30 URLs contain unencoded spaces (22x Beamup 4khdHub, 6x Railway MoviezWap, 2x Beamup Movies4U) and strict clients reject them. Percent-encoding them recovers 15 links (10 Beamup, 5 Railway).
- Persistent failures (retry unchanged): 429 x26 and 500 x6 on Railway; 403 x12 NetMirror on Beamup ignore Referer/UA changes; 404 clusters are `asrmo/wetki` (Railway 25) and `gpdl.rohitkiskk.workers.dev` (Beamup 31). Worst Railway providers: Dahmermovies 0/15, CNCVerse Bridge 0/6, MoviezWap 0/6, Quinox 12/29.
- Findings only; no code, config, or deployment changes were made. Raw data in `/tmp/opencode/our_{addons,probe}.json`.

## PenguPlay-inspired UI redesign plan (Nov 29 2026)
- Created `ui-redesign-plan.md`: a detailed, phased plan for a server-rendered dashboard UI modeled on https://pengu.uk/ for `/configure`, `/status`, and `/providers`, with visual alignment for `/admin`.
- Plan covers: reference analysis and exact design tokens, current UI audit, target IA (Overview/Sources/Filters/Install/Status), component and layout specs, accessibility/performance budgets, state and persistence model, asset/API architecture, provider-catalog contract, testing strategy, file-by-file changes, risks, and acceptance criteria.
- Key decisions: no React or new dependencies; keep `UserConfig` v2 and the existing manifest URL format; expose fleet selection via `backends`; make the public provider catalog read-only (per-user provider selection deferred to Phase 3 with worker contract changes); keep `/status` and `/providers` routes; use native `<dialog>` for the install modal and mobile drawer; no accounts, server config, Jellyfin, donation, ranking, or formatter features.
- No code, build, deploy, commit, or push performed.

## UI redesign implementation: Phases 0-2 (Nov 29 2026)
- Implemented `ui-redesign-plan.md` Phases 0-2 (Phase 3 per-user selection and config compression deferred as planned). No new runtime dependencies, no build/deploy/commit/push.
- Phase 0: added `src/addon/ui/` with tokens/layout/components CSS, hashed `/ui/app.css` and `/ui/app.js` asset routes (ETag/304/HEAD/immutable cache), nonce-safe bootstrap serializer with Zod cookie validation, and pure config/catalog helpers. Critical tokens stay inline; full CSS moved to the asset route because the inline payload exceeded 18KB.
- Phase 1: `/configure` now renders a dashboard shell (sidebar, drawer, sticky topbar, five hash-routed panels). Fleet switches read/write `UserConfig.backends`; filters map to `StreamFilterConfig`; install/copy/open/reset and a native install dialog are wired. Config URL encoding retains v2 key order and byte parity with `encodeUserConfig`. Last config persists in `localStorage`; URL prefill wins. Theme/sidebar cookies drive no-flash rendering.
- Phase 2: added `GET/HEAD /api/providers/catalog` with 1500ms per-fleet timeout, locked-provider filtering, field sanitization, 15s cache, and HTTP 200 fail-open. Sources renders a searchable grouped catalog; the native Status panel fetches `/health`, polls every 15s only while visible, and aborts in-flight requests. `/status`, `/providers`, and `/admin` now share the token palette; `/providers` gained a Sources CTA.
- Tests: updated `tests/features/app.test.ts` for the bootstrap/asset contract; added `tests/features/uiAssets.test.ts`, `tests/features/providerCatalog.test.ts`, and `tests/unit/uiConfig.test.ts` (config parity, validation, catalog sanitization, bootstrap escaping). `npm run lint`, `npm run typecheck`, `npx vitest run tests/unit`, and `npm run test:feature` (355/355) pass.
- Docs: rewrote `styleguide.md`, added a public dashboard UI section to `architecture.md`, appended caveats to `known-issues.md`. Manual browser checks (keyboard, 320/1440px, reduced motion, both themes) still needed before deploy.

## Local UI smoke test and standalone-page CSS fix (Nov 29 2026)
- Started `DATA_DIR=./data npm run dev` locally and verified `/configure`, `/status`, `/providers`, `/health`, `/ui/app.css`, `/ui/app.js`, and `/api/providers/catalog` all return 200; catalog reported 27/45/64 providers per fleet; HEAD and CSP headers checked.
- Found that moving `/status`, `/providers`, and `/admin` onto the shared CSS dropped legacy `main` width/padding, `header` flex layout, `.brand`, `.logo`, `.subtitle`, `.button`, and table max-height rules. Added those to `src/addon/ui/components.ts` (standalone-only rules scoped with `body:not(.app)`); rechecked every page for classes without CSS rules (none remain).
- Re-ran `npm run typecheck`, `npm run lint`, 12 unit tests, and 355 feature tests: all pass. Dev server stopped after verification (`port7000=000`). No build, deploy, commit, or push.

## Remaining UI gap fixes (Nov 29 2026)
- Added keyboard/touch tooltips to the Filters cards (`:focus-within`/`:hover` plus tap-to-pin with Escape/outside-click close) and wired `data-action="tip"` in the client.
- Migrated `/status` off the legacy inline script: it now renders `renderStatusPanel()` in a simplified shell with the bootstrap payload and hashed `/ui/app.js`. Kept `getStatusScripts()` only for legacy unit coverage; updated app/statusHtml test assertions to the shared markup.
- Sources now shows per-fleet catalog errors and updater state; Overview quick stats show cache hit rate and memory.
- Added comment/whitespace compactors for the shared CSS and JS bundles (CSS 27KB→24KB, JS 48KB→39KB raw; gzip 5.3KB / 10.6KB) with runtime syntax and DOM smoke tests. Raw budgets remain unmet; documented in `known-issues.md`.
- Updated tests and docs. Verified `npm run typecheck`, `npm run lint`, 12 unit tests, 355 feature tests, and a live smoke test (`/status` uses the shared runtime; three tooltip triggers on `/configure`); dev server stopped afterwards. No build, deploy, commit, or push.

## Switch button CSS fix (Nov 29 2026)
- Symptom: filter/fleet toggles looked like circles and appeared unresponsive. Cause: shared `button` base rule forces `min-height:40px`, overriding the 22px `.switch` height. Fixed with `min-height:0`/`min-width:0` overrides on `.switch`, `.help`, `.chip button`, and admin `td.row-actions button`; added regression assertions in `uiAssets.test.ts`.
- Note: "Include unknown …" switches stay disabled until their bound filter is set; the hint text next to them explains why. All lint/typecheck/unit/feature checks pass (355 tests). Server stopped as requested.

## Filter unknown-value switches fix (Nov 30 2026)
- Symptom: "Include unknown resolution/size" switches stayed disabled after choosing a resolution or size. Cause: `readForm()` called `renderDerived()` directly, which never refreshed switch disabled state. Changed it to call `updateDerivedOnly()` (which updates disabled state and then renders).
- Added a DOM-stub regression test that toggles minRes/maxSizeGB and asserts the unknown switches become enabled. `npm run typecheck`, `npm run lint`, and `npm run test:feature` (356/356) pass. Not committed or pushed.

## UI verification fixes (Nov 30 2026)
- **Status tab:** `/status` bootstraps `initialTab: "status"`, but `tabFromLocation()` only read the hash and fell back to Overview, hiding the status panel on the standalone page. It now falls back to `boot.initialTab`; added a DOM regression test.
- **Provider rates:** the shared client formatted `responseRate`/`yieldRate` ratios (0.95) as `0.9%` instead of `95.0%`. `pct()` now mirrors the legacy status page (`<=1` means ratio, null -> `-`), and the status cache-hit card passes a ratio.
- **Config prefill persistence:** initial render called `saveConfig()`, so opening a config-bearing URL overwrote the previous localStorage config while the banner claimed it was still saved. Persistence now happens only after a user edit; the banner is dismissed on edit. Added a regression test.
- **Language chips:** typing in the language input replaced previously selected languages on every keystroke and allowed >20-character codes. Removed the input-to-config parse, added Enter-to-add, and kept the explicit Add button/suggestions; added languages still cap at 20 chars.
- **Mobile CSS:** coarse-pointer `font-size:16px` was overridden by later `input { font:inherit }` and `.url-field input { font-size:var(--text-sm) }`, risking iOS zoom. Added the coarse-pointer overrides; also hid the drawer hamburger on desktop.
- **Health error states:** status summary/quick stats no longer stay `aria-busy` forever; a failed initial health fetch shows an inline retry message instead of a permanent skeleton.
- **Catalog errors:** per-fleet public catalog failures now always report `unavailable` instead of echoing arbitrary worker rejection messages.
- Documented the compactors' string/regex limitations in `known-issues.md`.
- Verified `npm run typecheck`, `npm run lint`, 12 unit tests, 357 feature tests (7 in `uiAssets.test.ts`). No build, deploy, commit, or push.

## UI verification follow-up (Nov 30 2026)
- Removed the legacy `.grid` rule that loaded after `.grid-2/3/4` and silently overrode the new responsive grids used by Overview and Status.
- `dialog-readiness` now switches between `tint-ok` and `tint-bad` when validation problems appear, instead of staying green.
- Selecting the "All tracks" subtitle mode now clears the stored language list, so the manifest actually stops language filtering (the backend derives language mode from a non-empty list).
- Health refresh failures with stale data now show "Live status unavailable" instead of "Checked ..."; catalog counts clear while loading or failed.
- Status sort-header buttons are compact so sticky table headers keep their dense height.
- Verified `npm run typecheck`, `npm run lint`, 12 unit tests, and 358 feature tests. No build, deploy, commit, or push.
- Confirmed the deferred per-user provider-selection filter remains out of scope; the catalog stays read-only.

## Vidy/Reno Nuvio playback diagnosis (Nov 30 2026)
- User played The 100 S4E5 (`tt2661044:4:5`) in Nuvio with three Rynara/Vidy links: the Reno `white-tooth-8z23.wellsrobertsonkmlt.workers.dev/video.m3u8?…&type=hls` URL and two Railway `/proxy/manifest?t=…` URLs for sun2 `/r6/` and `/res/` playlists. Nuvio showed `443: http connection terminated` for the first two and endless Buffering for the third.
- Verified from a normal IP at 03:26 UTC: both proxy tokens were still valid (`e` = 09:17 UTC) and both proxy URLs returned 200 with HLS, `no-store`, and CORS headers. Reno master/child/segments and sun2 segments all require a browser `User-Agent` plus `Referer: https://www.vidy.st/`; bare requests return Cloudflare 1010/404 or openresty 403, hydrated requests return 200.
- Conclusion: the header binding applies to every request; the manifest-only proxy covers just the IP-bound playlist leg, and Nuvio does not forward `proxyHeaders` to cross-host segments after the stream URL is rewritten to the gateway. The direct Reno link fails identically when the client omits headers.
- No code changes per user request. Documented the finding in `known-issues.md` (including the confirmed sun2 caveat). No build, deploy, commit, or push.

## Split proxy plan (Nov 30 2026)
- Created `split-proxy-plan.md`: manifest leg stays on Railway (IP-bound), media segments go to a new dedicated Cloudflare Worker (`cloudflare/segment-proxy`) that adds signed server-side headers. Covers token format (`k:'s'` domain separation, `u/e/m/h` payload, 1h TTL), `mode: 'full'` config changes (including the `findManifestProxyEntry` mode filter that must be relaxed), gateway file-by-file wiring, Worker logic (Range passthrough, streaming body, redirect allowlisting), tests, rollout, and rollback.
- Key decisions: new Worker instead of extending the token-gated ingest worker; stateless tokens carry entry headers/match so the Worker needs no D1/KV; Cloudflare free tier has no egress charge but 100k requests/day account-wide. No code was implemented; no deploy, commit, or push.

## Split proxy implementation (Nov 30 2026)
- Implemented `split-proxy-plan.md` locally: `mode: 'full'` entries keep manifests on Railway but rewrite media segments (including extensionless, init maps, and LL-HLS parts) to a new stateless Cloudflare Worker at `GET/HEAD /proxy/segment?t=…`. The Worker verifies the `k:'s'` HMAC token (Web Crypto), applies the signed headers plus a validated `Range`, follows <=2 in-prefix redirects, and streams the body with `no-store` CORS; no config store or caching.
- Config/store: `MANIFEST_PROXY_MODES` now includes `full`; `findManifestProxyEntry` accepts both modes and supports a segment-aware 4096-char URL cap; `ManifestProxyStore.add` accepts `mode` and gains `setMode`; sun2 default is now `full` and a disabled Reno `full` entry was added; `range`/`accept-encoding`/`content-encoding` are blocked header names.
- Wiring: `SEGMENT_PROXY_BASE_URL` (https origin only, trailing slash stripped) and `SEGMENT_PROXY_TOKEN_TTL_MS` (1h default, 60s min) added via Zod; segment rewriting activates only with an explicit `MANIFEST_PROXY_SECRET` so the internal/admin fallback secret never reaches Cloudflare. `/admin` can add full entries and switch modes.
- Deploy: added a second manual `deploy-segment-proxy` job to `deploy-cloudflare.yml` that fails when `MANIFEST_PROXY_SECRET` is unset; Worker directory is `cloudflare/segment-proxy` (plain JS, no bindings) with `wrangler.toml` naming `unified-streams-segments`.
- Tests: new `tests/features/segmentProxyWorker.test.ts` (9 cases: Range/206 streaming, header leakage, tamper/expiry/kind/prefix/header caps, redirects, 502/504, HEAD/OPTIONS), extended manifest proxy/config/core tests. `npm run lint`, `npm run typecheck`, and `npm run test:feature` (60 files / 377 tests) pass.
- Docs updated: `architecture.md`, `known-issues.md`, `manifest-proxy-plan.md`, `split-proxy-plan.md`, env examples/defaults. No build, deploy, commit, or push.

## Split proxy verification (Nov 30 2026)
- Re-ran `npm run lint`, `npm run typecheck`, and `npm run test:feature`: 60 files / 377 tests pass.
- Fixed `deploy-cloudflare.yml`: `cloudflare/wrangler-action`'s `secrets` input expects environment variable names, not `KEY=VALUE`; the segment Worker secret now comes from step-level `env: MANIFEST_PROXY_SECRET`.
- Normalized absolute segment URLs inside `rewriteSegmentUri` so uppercase hostnames and dot segments can still match the entry prefix; added a regression test.
- Manifest redirects now rewrite relative URIs against the final URL and sign segments with the final entry, instead of the original token URL; extended the redirect test.
- Corrected `split-proxy-plan.md` caveats: cross-host segments are not proxied via a separate `full` entry, and an off-prefix redirect cannot be fixed by adding an entry (the token carries the initial prefix).
- No build, deploy, commit, or push.
