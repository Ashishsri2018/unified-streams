# Keys, Passwords, and Settings — A Plain-Language Guide

This guide is for anyone setting the project up for the first time. You do not
need to be a programmer. Read the next section first; most people only need
that. Everything else explains what each value is, where to get it, and where
to put it.

## The easiest way: one command

1. Install Node.js version 22 from <https://nodejs.org> (needed to run the
   command).
2. Open a terminal in the project folder.
3. Run:

   ```bash
   npm run setup
   ```

4. Answer the questions. Your typing is hidden, and you can press Enter to skip
   anything marked optional.
5. When it asks **"Deploy Cloudflare Workers and redeploy the app now?"**, answer
   `y` if you want the optional Cloudflare pieces set up too. Otherwise press
   Enter.

The command does the hard parts for you:

- installs the GitHub helper program (`gh`) if it is missing;
- asks you to sign in to GitHub (a browser window opens);
- asks only for values it cannot create (accounts, keys, deployment details);
- generates `APP_SECRET`, `CLOUDFLARE_TOKEN`, and `MANIFEST_PROXY_SECRET` for
  you without asking;
- saves each value in GitHub for you;
- prints your `/admin` login code at the end;
- if you agree, deploys the Cloudflare pieces, reads their addresses back from
  the deploy log, saves those addresses, and redeploys the app.

Tips:

- If a value is already saved, the command skips it. Add `--force` to change it.
- Nothing you type is written to a file on your computer.
- To skip deploying: `npm run setup -- --secrets-only`. The two Cloudflare
  addresses are then left unset until you deploy (or add them yourself).
- To deploy without being asked: `npm run setup -- --deploy-cloudflare`.
- You can safely stop and run it again later.

If you ever want to save just one value yourself, use this and paste the value
when asked:

```bash
gh secret set NAME --repo OWNER/REPO
```

## What you will need

| Name | In plain words | Needed? | Where to get it |
|---|---|---|---|
| `APP_SECRET` | The master password. Login codes are made from it. | Automatic | Generated for you |
| `TMDB_API_KEY` | Key for movie and TV information | Recommended | themoviedb.org |
| `BEAMUP_SSH_PRIVATE_KEY` | A key that lets GitHub put the app on Beamup | For Beamup | You create it (see below) |
| `BEAMUP_REMOTE` | The Beamup address of your app | For Beamup | Your Beamup app settings |
| `RAILWAY_TOKEN` | A key that lets GitHub put the app on Railway | For Railway | Railway account settings |
| `RAILWAY_SERVICE` | The name of your Railway app | Optional | Defaults to `unified-streams` |
| `FEBBOX_UI_COOKIE` | Your Febbox login | Optional | febbox.com |
| `GRAMCINEMA_TOKEN` | Your GramCinema login | Optional | bollywood.eu.org |
| `KARTOONS_TOKEN` | Your Kartoons login | Optional | Kartoons app |
| `GITHUB_TOKEN` | Lets the app ask GitHub for updates more often | Optional | Set on the server directly (not a GitHub Actions secret) |
| Cloudflare values | Extra logging and video helpers | Optional | Cloudflare (see below) |
| Residential proxy | Makes blocked providers see your home internet address | Optional | Run a small proxy on your home machine (see below) |

## The master password: `APP_SECRET`

- **What it is:** one long random password. The app uses it to create your
  `/admin` login code and other internal codes. You never type it into the
  website directly.
- **How to get it:** let the setup command generate it, or make your own by
  running:

  ```bash
  openssl rand -hex 32
  ```

- **Where to put it:** the GitHub secret `APP_SECRET` (the setup command does
  this), or the server's own settings.
- **Your `/admin` login code:** after `APP_SECRET` is saved, print the login
  code with:

  ```bash
  APP_SECRET=your-value npm run secret:derive -- admin
  ```

  Use that code to sign in at `/admin`. Do not type `APP_SECRET` itself.
- You cannot set `APP_SECRET` from the `/admin` page.

## Movie and TV information: `TMDB_API_KEY`

- **What it is:** a key from The Movie Database so the app can show titles,
  posters, and details.
- **How to get it:** create a free account at <https://www.themoviedb.org>,
  then open Settings → API and copy the "API Key (v3 auth)".
- **Where to put it:** the GitHub secret `TMDB_API_KEY` (setup command), or the
  `/admin` page → Provider credentials.
- Without it, some movie details are missing.

## Putting the app online: deployment keys

These are only needed if you want GitHub to publish the app automatically.

### `BEAMUP_SSH_PRIVATE_KEY` and `BEAMUP_REMOTE`
- **`BEAMUP_REMOTE`** is your Beamup app's address, written like
  `user@host:deployment/app`. Copy it from your Beamup app.
- **`BEAMUP_SSH_PRIVATE_KEY`** is a key file that proves GitHub is allowed to
  update that app. Create a pair with:

  ```bash
  ssh-keygen -t ed25519 -f beamup_deploy
  ```

  Add the public file (`beamup_deploy.pub`) to your Beamup server's allowed
  keys, and paste the private file (`beamup_deploy`) when the setup command asks
  for the "path to file".
- Put both values in GitHub secrets.

### `RAILWAY_TOKEN` and `RAILWAY_SERVICE`
- **`RAILWAY_TOKEN`** is a key from your Railway account settings (or an
  existing Railway command-line login).
- **`RAILWAY_SERVICE`** is your Railway app name. If you leave it out,
  `unified-streams` is used.
- Put both values in GitHub secrets.

## Provider logins (optional)

These let the app use your accounts for extra sources. They can be saved in
GitHub secrets (setup command) or later on the `/admin` page.

### `FEBBOX_UI_COOKIE`
- **What it is:** proof that you are logged in to Febbox.
- **How to get it:** sign in at <https://febbox.com>, open your browser's
  developer tools → Application/Storage → Cookies, and copy the `ui` cookie.
  A plain value or the full cookie text both work.
- **Where to put it:** GitHub secret `FEBBOX_UI_COOKIE`, or `/admin` → Febbox UI
  cookie.

### `GRAMCINEMA_TOKEN`
- **What it is:** proof that you are logged in to GramCinema.
- **How to get it:** sign in at <https://bollywood.eu.org> and copy the session
  cookie or token the site uses.
- **Where to put it:** GitHub secret `GRAMCINEMA_TOKEN`, or `/admin` →
  GramCinema token.

### `KARTOONS_TOKEN`
- **What it is:** proof that your Kartoons account is linked.
- **How to get it:** link your account through the Kartoons app; the token is
  stored for you. If you already linked it, find it on the server in
  `DATA_DIR/vega/kv.json` under `kartoons_device_session`.
- **Where to put it:** GitHub secret `KARTOONS_TOKEN`, or `/admin` → Kartoons
  token.

## Optional: update checks with `GITHUB_TOKEN`

- **What it is:** a GitHub personal access token. It only raises the limit on
  how often the app can check GitHub for updates. No special permissions are
  needed for public projects.
- **How to get it:** GitHub → Settings → Developer settings → Personal access
  tokens.
- **Where to put it:** the server's own settings only (not `/admin`, not the
  setup command, and not a GitHub Actions secret; the deploy workflows do not
  copy it). If you skip it, update checks still work, just less often.

## Optional: Cloudflare extras

Cloudflare is only needed for extra features: saving logs, backing up settings,
and helping some video players load. If you do not use it, leave these blank.

The normal `npm run setup` offers to deploy the two Cloudflare pieces at the
end, and fills in their addresses for you. You can also deploy separately with
`npm run setup -- --deploy-cloudflare` or GitHub → Actions → **Deploy Cloudflare
Workers**, then set the addresses yourself.

### `CLOUDFLARE_API_TOKEN`
- **What it is:** a key that lets GitHub publish the Cloudflare pieces for you.
- **How to get it:** Cloudflare dashboard → My Profile → API Tokens → Create
  Token. Use the "Edit Cloudflare Workers" template, and add D1 Edit if you want
  the setup to create database tables.
- **Where to put it:** GitHub secret only. It is used only when deploying
  Cloudflare.

### `CLOUDFLARE_WORKER_URL`
- **What it is:** the web address of the logging piece.
- **How to get it:** after deploying, open Cloudflare dashboard → Workers &
  Pages → `unified-streams-ingest` and copy its address, for example
  `https://unified-streams-ingest.your-name.workers.dev`.
- **Where to put it:** nothing to do if you let `npm run setup` deploy the
  Workers; the address is saved automatically. To set it yourself, use the
  GitHub secret `CLOUDFLARE_WORKER_URL`, the server's own settings, or `/admin`
  → Cloudflare Worker URL.
- **Format:** an `https://` address only, with nothing after it. Leave blank to
  turn logging and settings backup off.

### `CLOUDFLARE_TOKEN`
- **What it is:** a shared password between the app and the logging piece. It is
  not a Cloudflare account key.
- **How to get it:** let the setup command generate one, or make your own with
  `openssl rand -hex 32`.
- **Where to put it:** GitHub secret `CLOUDFLARE_TOKEN` (setup command). The
  deploy step copies it to the logging piece as `AUTH_TOKEN`. You can also set
  the server's own `CLOUDFLARE_TOKEN`, or use `/admin` → Cloudflare token.
- **Important:** the app's token and the logging piece's `AUTH_TOKEN` must be
  exactly the same. If they are not, logs are rejected.

### Logging Worker `AUTH_TOKEN`

- **What it is:** the same shared password as `CLOUDFLARE_TOKEN`, stored on the
  logging Worker itself. The Worker refuses requests without it, so this must be
  set or the Worker answers "Ingest token not configured".
- **Automatic (recommended):** the `deploy-cloudflare` workflow copies the GitHub
  secret `CLOUDFLARE_TOKEN` into the Worker as `AUTH_TOKEN`. If you use
  `npm run setup -- --deploy-cloudflare`, there is nothing else to do.
- **Manual:** if you publish the logging Worker yourself, set the secret and
  paste the exact same value you used for `CLOUDFLARE_TOKEN`:

  ```bash
  cd cloudflare/ingest-worker
  npx wrangler secret put AUTH_TOKEN
  ```

- **Where it lives:** inside Cloudflare as a Worker secret. It is not a GitHub
  secret and there is no `/admin` field for it; `CLOUDFLARE_TOKEN` on the app is
  the value you keep and copy here.

### `SEGMENT_PROXY_BASE_URL`
- **What it is:** the web address of the video-segment helper.
- **How to get it:** after deploying, open Cloudflare dashboard → Workers &
  Pages → `unified-streams-segments` and copy its address.
- **Where to put it:** nothing to do if you let `npm run setup` deploy the
  Workers; the address is saved automatically. To set it yourself, use the
  GitHub secret `SEGMENT_PROXY_BASE_URL`, the server's own settings, or `/admin`
  → Segment proxy URL.
- **Format:** an `https://` address only. Leave blank to keep this feature off
  (it also needs the secret below).

### `MANIFEST_PROXY_SECRET`
- **What it is:** a shared password between the app and the segment helper.
- **How to get it:** let the setup command generate one, or make your own with
  `openssl rand -hex 32`.
- **Where to put it:** GitHub secret `MANIFEST_PROXY_SECRET` (setup command),
  the server's own settings, or `/admin` → Manifest proxy secret.
- **Important:** both sides must match. This feature stays off unless both this
  and `SEGMENT_PROXY_BASE_URL` are set.
- If you do not use the segment helper, you can leave this blank; the app makes
  its own internal value from `APP_SECRET`.

### `SEGMENT_PROXY_TOKEN_TTL_MS`
- **What it is:** how long a segment link stays valid, in milliseconds. Default
  is `3600000` (one hour). The shortest allowed is `60000` (one minute).
- **Where to put it:** the server's own settings, or `/admin` → Segment token
  TTL. Not a secret.

### `LOG_SINK`
- **What it is:** where logs go. Set it to `cloudflare` to send logs to
  Cloudflare; otherwise they stay on the server.
- **Where to put it:** the server's own settings, or `/admin` → Log sink. Not a
  secret. The setup command turns it on automatically when both the Cloudflare
  Worker address and token are set.

## Optional: residential proxy (home internet address)

**No Docker?** `scripts/residential-proxy/proxy.mjs` is a zero-dependency Node
proxy (HTTP forwarding + CONNECT tunneling, credentials via `PROXY_USER` /
`PROXY_PASS` env vars). It runs anywhere Node runs, including Android Termux:

```bash
node proxy.mjs   # with PROXY_USER, PROXY_PASS, optional PORT / ALLOW_HOSTS
```

It also serves live stats on a loopback-only HTTP server (default port `PORT+1`,
disable with `STATS_PORT=0`): `GET /stats` returns active connections, tunnel
and request counts, auth failures, byte totals, and top hosts; `GET /egress`
resolves the public egress IP through the proxy itself.

The gateway's `/admin` page shows residential proxy state (enabled, connected
or failed, egress IP, latency, host suffixes) with a **Test connection** button,
and every save is backed up to this instance's Cloudflare settings row, so the
config survives container restarts on hosts without a persistent disk.

Everything below (admin config, verification, limits) applies the same way.

Some providers block or challenge datacenter IPs. A residential proxy lets the
SA7, Nuvio, and Vega provider workers make their requests from your home
internet connection instead, so those sites see a normal home address. It is off
by default and is only needed if providers are blocking the server.

**What it affects:** provider requests from all three fleets whose host matches
the configured list, including the normal HTTP clients and the browser used to
solve WAF challenges. It does not proxy metadata lookups, provider snapshot
updates, or the final video playback in your Stremio client.

**Run the proxy on your home machine** (an always-on computer, NAS, or
Raspberry Pi), not on the cloud server:

1. Open `scripts/residential-proxy/docker-compose.yml` and replace
   `proxyuser:CHANGEME` with your own username and a long random password.
2. Start it:

   ```bash
   cd scripts/residential-proxy
   docker compose up -d
   ```

3. Check that it works from the same machine:

   ```bash
   curl -x http://proxyuser:CHANGEME@127.0.0.1:3128 https://api.ipify.org?format=json
   ```

   It should print your home internet address.

**Connect the app from `/admin`:**

- **Enabled:** choose `Enabled`.
- **Proxy URL:** `http://<your-private-address>:3128`. Use the home machine's
  Tailscale/WireGuard address, or its LAN address if the app runs on the same
  network. The URL is only the address and port; put the username and password
  in their own fields.
- **Username / Password:** the same credentials you used in the compose file.
- **Host suffixes:** leave blank to use the built-in WAF list (HubCloud, GDFlix,
  DriveSeed, Dotflix, and similar). Enter comma-separated domains to override it,
  or enter `*` to proxy every provider request in all fleets regardless of host.
- **Timeout:** health-check timeout in milliseconds. The default is `10000`.
- Save. To check it before restarting, call the authenticated admin test
  endpoint `POST /admin/api/outbound-proxy/test`; it returns the observed
  `egressIp`. Then restart the app so the worker picks it up.

The same values can be supplied with the server environment variables
`RESIDENTIAL_PROXY_ENABLED`, `RESIDENTIAL_PROXY_URL`,
`RESIDENTIAL_PROXY_USERNAME`, `RESIDENTIAL_PROXY_PASSWORD`,
`RESIDENTIAL_PROXY_HOSTS`, and `RESIDENTIAL_PROXY_TIMEOUT_MS`. Saved `/admin`
values win over environment values.

**Important limits:**

- Do **not** expose port 3128 to the public internet. Use Tailscale or
  WireGuard, or a firewall that only allows the app server, and use a strong
  password. The cloud server must be able to reach the proxy address.
- Only hosts matching the suffix list are proxied. Set the list to `*` to route
  every provider request in all fleets through the proxy, including IP addresses
  and unlisted domains. Full mode uses much more home bandwidth and slows every
  provider request, so prefer the default WAF list unless it is not enough.
- SA7/Nuvio providers use the proxy through their normal fetch and axios
  clients. A provider that falls back to Node's raw `http`/`https` client, or a
  request made outside the provider workers, still uses the server address.
  SOCKS5 proxying is supported by fetch; the axios path used by some SA7
  providers needs an HTTP/HTTPS proxy.
- The built-in gost compose file is a plain HTTP proxy for evaluation. If your
  password contains URL characters such as `@`, `:` or `/`, URL-encode it in the
  compose command (or use gost's `secrets` file) and enter the original value in
  the admin password field.
- Home upload bandwidth limits speed, Cloudflare may still challenge your home
  IP, and only one home address is used at a time. The admin test endpoint
  returns the observed `egressIp` so you can confirm traffic is going through it.

## Changing values later

- The easiest place is the `/admin` page. Sign in with the login code from the
  `APP_SECRET` step.
- After saving a change, restart the app so it takes effect.
- **Important:** once the app has saved a value on the server, that saved value
  wins over the one in GitHub on later deploys. To change it after that, use
  `/admin` (or clear the saved copy).

Things you can change from `/admin`:
TMDB API key, Febbox UI cookie, GramCinema token, Kartoons token, Cloudflare
Worker URL, Cloudflare token, segment proxy URL, segment token lifetime,
manifest token lifetime, manifest proxy secret, log sink, and residential proxy
settings (enable switch, URL, username, password, host list, and timeout).

You cannot set `APP_SECRET`, `GITHUB_TOKEN`, the deployment keys, or
`CLOUDFLARE_API_TOKEN` from `/admin`.

## Good to know

- Keep the server's data folder (`DATA_DIR`, usually `/data`) permanent.
  Otherwise values saved from `/admin` are lost when the app restarts.
- Optional values can be left blank; the related feature simply stays off.
- Never share these keys or paste them publicly.
- `ADMIN_TOKEN` and `INTERNAL_TOKEN` are old names. They are ignored now; you can
  delete them from your server settings.
- When the app starts for the first time, it copies values from GitHub/server
  settings into its own saved copies. After that, it uses its own copies.
