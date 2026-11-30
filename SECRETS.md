# Secrets and Admin-Managed Configuration

## Where settings live

- **GitHub Actions secrets:** repository → Settings → Secrets and variables → Actions → New repository secret. Used by CI for deploys.
- **Runtime environment:** set directly on Beamup/Dokku, Railway Variables, Docker (`-e`), or your shell. There is **no `.env` auto-loading**; `.env.example` is reference only.
- **`/admin`:** open the gateway's `/admin` page and sign in with the admin token. Admin-saved values go to `DATA_DIR/provider-credentials.json` or `DATA_DIR/runtime-config.json` and require a gateway restart.

Generate a root secret with:

```bash
openssl rand -hex 32
```

## Required or strongly recommended

### `APP_SECRET`

- **Get it:** generate 32+ random characters (the command above).
- **Set it:** GitHub Actions secret `APP_SECRET` for CI deploys, or the platform runtime environment directly.
- **Use it:** `/admin` login is the derived token, not `APP_SECRET` itself:

```bash
APP_SECRET=... npm run secret:derive -- admin
```

- **Admin page:** cannot set it.
- CI syncs `APP_SECRET` to Beamup and Railway. It derives the admin and internal-worker tokens and, when no segment proxy is configured, the manifest-signing secret. `ADMIN_TOKEN` and `INTERNAL_TOKEN` environment overrides were removed.

### `TMDB_API_KEY`

- **Get it:** themoviedb.org account → Settings → API → API Key (v3 auth).
- **Set it:** platform env `TMDB_API_KEY`, or `/admin` → Provider credentials.
- Needed for full metadata resolution; without it metadata features degrade.

### Deployment secrets

| Secret | Get it | Set it |
|---|---|---|
| `BEAMUP_SSH_PRIVATE_KEY` | Private key of a keypair authorized for the Beamup/Dokku host. Generate with `ssh-keygen -t ed25519 -f beamup_deploy`, then add `beamup_deploy.pub` to the server's authorized keys. | GitHub Actions secret |
| `BEAMUP_REMOTE` | Beamup/Dokku git remote in `<user>@<host>:<deployment>/<app>` form | GitHub Actions secret |
| `RAILWAY_TOKEN` | Railway dashboard/account settings tokens (or an existing CLI token) | GitHub Actions secret |
| `RAILWAY_SERVICE` | Optional Railway service name; defaults to `unified-streams` | GitHub Actions secret |

## Provider credentials

These can be environment values or saved from `/admin` → Provider credentials. Admin-saved values win and are persisted on `DATA_DIR`.

### `FEBBOX_UI_COOKIE`

- **Get it:** log in at febbox.com, open browser DevTools → Application/Storage → Cookies, copy the `ui` cookie value (or the full cookie string).
- **Set it:** env `FEBBOX_UI_COOKIE`, or `/admin` → Febbox UI cookie.
- Raw `ui=…` and full cookie strings are accepted.

### `GRAMCINEMA_TOKEN`

- **Get it:** log in at bollywood.eu.org (GramCinema) and copy the session cookie/token used by the provider. The retired settings key `cinemaTvToken` is stripped and ignored.
- **Set it:** env `GRAMCINEMA_TOKEN`, or `/admin` → GramCinema token.
- Raw values plus `gc_session=…` and `Bearer …` prefixes are accepted.
- Used by the Nuvio GramCinema provider and `/proxy/gramcinema` link refresh.

### `KARTOONS_TOKEN`

- **Get it:** link your Kartoons account through the provider's device-code flow. The issued token is stored as `kartoons_device_session.token`; if already linked, it is in `DATA_DIR/vega/kv.json` under the `kartoons_device_session` entry.
- **Set it:** env `KARTOONS_TOKEN`, or `/admin` → Kartoons token.
- Raw values plus `token=` and `Bearer ` prefixes are accepted.

### `GITHUB_TOKEN`

- **Get it:** GitHub → Settings → Developer settings → Personal access tokens. A token with public-repository read access is sufficient; no scopes are needed for public GitHub API rate-limit headroom.
- **Set it:** platform runtime environment only; not `/admin`.
- Optional. Without it, both updaters use unauthenticated GitHub API requests.

## Cloudflare logging and D1 backup (optional)

### `CLOUDFLARE_WORKER_URL`

- **Get it:** deploy `cloudflare/ingest-worker`, then copy the Worker URL from Cloudflare dashboard → Workers & Pages → `unified-streams-ingest`.
- **Set it:** env `CLOUDFLARE_WORKER_URL`, or `/admin` → Cloudflare Worker URL.
- Must be an HTTPS origin with no path/query/fragment. Used to derive `/v1/logs` and the D1 settings endpoint.

### `CLOUDFLARE_TOKEN` / ingest Worker `AUTH_TOKEN`

- **Get it:** generate a value with `openssl rand -hex 32`.
- **Set the Worker secret:**

```bash
cd cloudflare/ingest-worker
npx wrangler secret put AUTH_TOKEN
```

- **Set the gateway value:** env `CLOUDFLARE_TOKEN`, or `/admin` → Cloudflare token.
- The two values must match.

### `CLOUDFLARE_API_TOKEN`

- **Get it:** Cloudflare dashboard → My Profile → API Tokens → Create Token. Use the “Edit Cloudflare Workers” template, or grant Workers Scripts:Edit (add D1 Edit if you run D1 migrations with it).
- **Set it:** GitHub Actions secret; used only by the manual `deploy-cloudflare` workflow.

### `LOG_SINK`

- Set `LOG_SINK=cloudflare` in the runtime environment or `/admin` → Log sink to ship logs. Not a secret.

## Segment proxy (optional)

Only needed for `mode: 'full'` segment rewriting.

### `SEGMENT_PROXY_BASE_URL`

- **Get it:** deploy `cloudflare/segment-proxy`, then copy the Worker origin from Cloudflare dashboard → Workers & Pages.
- **Set it:** env `SEGMENT_PROXY_BASE_URL`, or `/admin` → Segment proxy URL.
- Must be an HTTPS origin with no path/query/fragment.

### `MANIFEST_PROXY_SECRET`

- **Get it:** generate with `openssl rand -hex 32`.
- **Set the Worker secret:**

```bash
cd cloudflare/segment-proxy
npx wrangler secret put MANIFEST_PROXY_SECRET
```

- Or set GitHub Actions secret `MANIFEST_PROXY_SECRET` and let the manual `deploy-cloudflare` workflow push it.
- **Set the gateway value:** env `MANIFEST_PROXY_SECRET`, or `/admin` → Manifest proxy secret.
- The Worker and gateway values must match. Segment rewriting stays disabled unless both this and `SEGMENT_PROXY_BASE_URL` are set.
- With `APP_SECRET` and no segment proxy, omit this and let the gateway derive the manifest secret.

### `SEGMENT_PROXY_TOKEN_TTL_MS`

- **Get it:** choose a lifetime; default `3600000` (1h), minimum `60000`. Raise it for VOD longer than 1h if the player does not refresh playlists.
- **Set it:** env `SEGMENT_PROXY_TOKEN_TTL_MS`, or `/admin` → Segment token TTL.
- Not a secret.

## `/admin` fields

Sign in with the output of `APP_SECRET=... npm run secret:derive -- admin`.

| Admin field | Environment fallback | Persists to |
|---|---|---|
| TMDB API key | `TMDB_API_KEY` | `DATA_DIR/provider-credentials.json` |
| Febbox UI cookie | `FEBBOX_UI_COOKIE` | `DATA_DIR/provider-credentials.json` |
| GramCinema token | `GRAMCINEMA_TOKEN` | `DATA_DIR/provider-credentials.json` |
| Kartoons token | `KARTOONS_TOKEN` | `DATA_DIR/provider-credentials.json` |
| Cloudflare Worker URL | `CLOUDFLARE_WORKER_URL` | `DATA_DIR/runtime-config.json` |
| Cloudflare token | `CLOUDFLARE_TOKEN` | `DATA_DIR/runtime-config.json` |
| Segment proxy URL | `SEGMENT_PROXY_BASE_URL` | `DATA_DIR/runtime-config.json` |
| Segment token TTL | `SEGMENT_PROXY_TOKEN_TTL_MS` | `DATA_DIR/runtime-config.json` |
| Manifest token TTL | `MANIFEST_PROXY_TOKEN_TTL_MS` | `DATA_DIR/runtime-config.json` |
| Manifest proxy secret | `MANIFEST_PROXY_SECRET` | `DATA_DIR/runtime-config.json` |
| Log sink | `LOG_SINK` | `DATA_DIR/runtime-config.json` |

The page also manages provider enable/disable overrides and the Cloudflare D1 settings backup.

## Rules and caveats

- `ADMIN_TOKEN` and `INTERNAL_TOKEN` are no longer read; remove stale platform values. The only token overrides are the explicit `MANIFEST_PROXY_SECRET` and Cloudflare Worker token.
- Admin-saved values override environment fallbacks. Clearing a field suppresses the fallback; restart the gateway to apply changes.
- Environment values seed the stores only when the files are absent. After that, change values through `/admin` or delete the store file to re-seed.
- Keep `DATA_DIR` on a persistent volume; otherwise admin-saved values are lost on restart.
- `APP_SECRET`, `GITHUB_TOKEN`, deployment secrets, `CLOUDFLARE_API_TOKEN`, and infra settings cannot be set from `/admin`.
