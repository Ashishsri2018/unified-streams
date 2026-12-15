# AGENTS.md — Unified Streams

- Single npm package, Node 22, ESM/TypeScript `NodeNext`. Run from repo root (paths resolve from `process.cwd()`).
- `src/addon/` = public gateway (7000); `src/core/` = shared runtime; `src/fleets/{sa7,nuvio,vega}` = loopback workers (7001-7003). Detail: `architecture.md` (trust code/CI over it).

## Commands
```bash
npm ci && npm run dev        # tsx watch; spawns all workers from source
npm run test:feature         # or: npx vitest run tests/features/app.test.ts -t "GET and HEAD /"
npm run lint && npm run typecheck
```
- Never run `build`/`verify` locally — CI only (verify = policy→icon→lint→typecheck→tests→build, then Docker smoke). Tests mock workers; no Docker/network needed.
- `npm run dev` runs source workers (SA7 plain JS via `loadSa7Factory` in `src/index.ts`, others TS), so stale `dist/` only affects `npm start`/Docker. ESLint/`tsc` exclude SA7, vendored snapshots, and `tests/`.
- Browser-assisted providers share one lazy Chromium (`openWebView`); locally `npx playwright install chromium`, else they fail open `WAF_REQUIRED`.

## Config and providers
- Env: `config/defaults.env` → `config/instances/$INSTANCE_PROFILE.env` → process env (`generic` locally; `beamup`/`railway` differ in timeouts only — provider policy is identical, everything on except `locked`).
- Providers: deny-only `config/providers.json` (`locked`, `duplicates`, `profiles.<profile>.{duplicateMode,<fleet>.deny}`, `defaultProfile: railway`) is canonical — `*_ENABLED_*`/`*_DISABLED_*` env overrides were removed, don't reintroduce. `src/core/providerPolicy.ts` + `scripts/check-provider-policy.mjs` enforce `locked`; don't duplicate those lists. `config/provider-audit.csv` is local/gitignored — keep aligned (`policy:check` warns on unlisted IDs).
- Admin settings authority: disk-file-existed-at-load > D1 row `provider_overrides:<INSTANCE_PROFILE>` > env/defaults (env-seeded-same-boot file ≠ disk; `architecture.md` §5). `DATA_DIR` defaults `/data`; use `./data` locally if unwritable.

## Invariants
- Workers: loopback only, only `/internal/{health,stream,reload,providers,providers/selection}`, no stream caching, token-gated when `INTERNAL_TOKEN` derived (`createInternalServer` in `src/core/internalServer.ts`).
- Fail open: upstream failures → 200 `{ "streams": [] }`, never 5xx. Public GET/HEAD/OPTIONS; `HEAD /stream` = 200, no fan-out; `/subtitles*` = 404; other methods = 405.
- Cache gateway results only if non-empty (180s complete / 30s partial, coalesced); responses are `no-store`.
- `externalUrl` only for HTML pages and archives (`.zip/.rar/.7z`…, which also get `🔲`/`🖥️` prefixes in `src/addon/merge.ts`); playable/extensionless links stay in `url`.
- Disk split: `DATA_DIR` = small JSON stores only (credentials/overrides/runtime/manifest/updater-state/`stats.json`, Vega kv/cookies). Snapshots + logs never go there: snapshots ephemeral `SNAPSHOT_DIR` (unset = under `DATA_DIR`), logs `stdout|cloudflare` only. SA7 snapshot updates atomically; never update bundled vendor assets at runtime.
- No client/user rate limiting — don't add per-IP/per-user buckets, 429s, or rate-limit env/config (internal throttles/circuit breakers are fine).
- Zod for new HTTP/config/env input; `any` is a lint error; redact secrets/full stream URLs in logs.
- Fleets behave identically unless a constraint is documented; shared logic in `src/core/`, UI reuses shared `ui/` tokens/sidebar (`architecture.md` §3-4).

## Railway CLI (incl. SSH)
- Checkout is linked (`railway status`: project, `production`, `unified-streams` service, `/data` volume). CI pins `@railway/cli@5.79.0`; check `railway --help`, don't hardcode IDs from `status` output.
- Read-only (no ask needed): `railway status`, `railway deployment list`, `railway logs --lines 200 [--json|-b|-d|--http]`.
- SSH: `railway ssh [-s SERVICE] [-e ENVIRONMENT] [-d INSTANCE] [command...]` — interactive by default; agents prefer one-shot non-interactive commands (verified: `railway ssh --service unified-streams --environment production hostname`), avoid `--session`/tmux unless needed. Also `railway ssh config` (`--dry-run` previews without writing `~/.ssh/config`) and `railway ssh keys`. App runs as `node` via `gosu` (`docker-entrypoint.sh`); gateway loopback 7000, workers need `INTERNAL_TOKEN`.
- SSH is diagnosis-only: container is ephemeral except `/data` — edits in `/app`/`SNAPSHOT_DIR` don't survive redeploy. Never paste `railway variable list --json/--kv` (raw secrets) into logs/commits/chat.

## Deploys and docs
- Don't deploy (Beamup/Railway/Cloudflare) or push without an explicit ask — push to `main` triggers production deploys; manual `railway up`/`variable set` (CI `deploy-railway` job: `--skip-deploys` then `up --detach`) bypasses CI verify + Docker smoke. Avoid `railway run`/`shell` (injects live env locally) unless truly needed. `deploy-cloudflare.yml` is manual.
- Keep docs precise: verify every claim against code/config/CI before writing; update `architecture.md`/`README.md` in the same change when behavior, commands, or config change; don't duplicate executable truth (`package.json` scripts, `config/providers.json`); cite symbols/job names over line numbers (they rot); trust code/CI over prose on conflict.
- Caveats → `known-issues.md`; session outcomes → `memory.md`; docs-only commits use `[skip ci]`; comment where necessary.
