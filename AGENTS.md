# AGENTS.md — Unified Streams

## Start here
- Single root npm package; Node 22 (`.nvmrc`), ESM, TypeScript `NodeNext`. Run commands from the repo root: config, policy, and asset paths resolve from `process.cwd()`.
- Current architecture: `src/addon/` is the only public gateway, `src/core/` is shared runtime, and `src/fleets/{sa7,nuvio,vega}` are loopback workers on ports 7001-7003.
- Read root `architecture.md` for current deployment/provider policy. It is the only architecture doc; trust code and CI when they disagree.

## Commands
```bash
npm ci
npm run dev          # tsx watch gateway; supervisor spawns all three workers
npm run test:feature
npx vitest run tests/features/app.test.ts -t "GET and HEAD /"   # single test
npm run lint
npm run typecheck
npm run build        # CI only: tsc + copy vendored fleet assets into dist
npm run verify       # CI only: policy -> icon -> lint -> typecheck -> all tests -> build
```
- ESLint ignores `src/fleets/sa7/**` and vendored fleet snapshots/baselines; `tsc` also excludes SA7 and `tests/`. SA7 edits must be plain JS.
- `npm run dev` prefers `dist/fleets/*/worker.js` when present, so it can run stale compiled workers. Rebuild or delete `dist/` after changing worker source.

## Configuration and provider policy
- Env load order: `config/defaults.env` -> `config/instances/$INSTANCE_PROFILE.env` -> process env. `INSTANCE_PROFILE=generic` locally; `beamup` and `railway` intentionally use different provider sets and timeout budgets.
- Provider availability is canonical in `config/providers.json` (fleet allow/deny plus `instances.<profile>`). `src/core/env.ts` derives worker-scoped env from it. Runtime `*_ENABLED_*` / `*_DISABLED_*` env vars are per-run overrides, not the source of truth. Admin overrides persist in `DATA_DIR/provider-overrides.json`; with `CLOUDFLARE_WORKER_URL` + `CLOUDFLARE_TOKEN` configured, startup prefers the instance's D1 row `provider_overrides:<INSTANCE_PROFILE>` saved from `/admin` (with a one-time fallback to the legacy shared row) and falls back to the local file. Manifest-proxy edits auto-save to the instance row.
- Hard-disabled providers are locked in `config/providers.json` and enforced by `src/core/providerPolicy.ts` plus `scripts/check-provider-policy.mjs`; do not duplicate or drift these lists.
- `config/provider-audit.csv` is local-only and gitignored. Keep it aligned when replacing providers; `npm run policy:check` warns about IDs absent from the audit when the file is present.
- The audit is one row per website: fleet columns hold `|`-separated provider IDs, `*_active` flags reflect default policy, and `disable_reason` uses fleet-prefixed tokens.
- Local `DATA_DIR` defaults to `/data`; use `DATA_DIR=./data` if it is not writable. Startup creates the per-fleet subdirectories.

## Non-obvious invariants
- Workers bind only to `127.0.0.1`, expose only `/internal/{health,stream,reload}`, and must not cache stream responses.
- Public routes support GET/HEAD/OPTIONS. `HEAD /stream/...` returns 200 without worker fan-out; `/subtitles*` is always 404; unsupported methods return 405.
- Upstream/provider failures must return HTTP 200 with `{ "streams": [] }`, never 5xx.
- Cache only non-empty gateway results: 180s complete, 30s partial, coalesced. Stream responses themselves are `no-store`.
- Only HTML pages and archives (`.zip`, `.rar`, `.7z`, etc.) go in `externalUrl`; direct playable media and extensionless links stay in `url`. Archives carry both the `🔲` name prefix and the `🖥️` title prefix applied in `src/addon/merge.ts`.
- SA7 reads providers from the snapshot dir (`SNAPSHOT_DIR/sa7/cb-providers`, seeded from the bundled vendor snapshot; `SNAPSHOT_DIR` unset = under `DATA_DIR`); the updater replaces that copy atomically and then reloads the worker. Do not update bundled assets at runtime.
- Disk: the persistent volume (`DATA_DIR`) holds only small JSON stores (credentials/overrides/runtime/manifest/updater-state/`stats.json` cumulative provider counters + Vega kv/cookies). Provider snapshots live on ephemeral disk (`SNAPSHOT_DIR=/tmp/unified-streams` in both instance profiles + Dockerfile); logs never touch disk (`stdout|cloudflare` only). Do not add snapshot/log/stat-event files to `DATA_DIR`.
- Client/user rate limiting is not required and must not be added. Do not introduce per-IP/per-user token buckets, 429 throttles, or rate-limit config/env fields; unrelated internal throttles (provider concurrency, Jikan/console rate limits, circuit breakers) are fine.
- New HTTP/config/env input should pass Zod; `any` is a lint error. Redact secrets and full stream URLs in logs.

## Tests, CI, and deploys
- Tests are feature/unit tests under `tests/features/`; they mock workers and do not require Docker or upstream network. Live stream behavior needs real credentials/network.
- The GitHub Actions workflow is the source of truth for `verify` (policy, icon, lint, typecheck, all Vitest tests, build) and the Docker build/smoke test run there. Local Vitest runs are allowed for iteration, but do not treat other local-only checks as sufficient evidence.
- Never run `npm run build` or `npm run verify` locally; leave them to GitHub Actions. For local checks use `npm run lint`, `npm run typecheck`, and `npm run test:feature`.
- Do not deploy to Beamup, Railway, or Cloudflare unless explicitly asked. A push to `main` triggers the production deploy workflow, so do not push unless explicitly allowed.
- `deploy-cloudflare.yml` is manual and only deploys the optional log ingest Worker.
- Docker runtime needs `config/`, `assets/`, `scripts/`, plus vendored `sa7`, `nuvio/snapshot`, and `vega/providers-baseline` copied into `dist` by `scripts/copy-fleet-assets.mjs`.

## Documentation and guidelines
- All caveats should be stored in `known-issues.md`.
- Add comments where necessary.
- Docs-only changes should be committed with `[skip ci]`.
- `memory.md` acts as a running log. Update it to note what was changed/achieved in the session.
