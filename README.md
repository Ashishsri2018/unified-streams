# Unified Streams

A free Stremio add-on that finds streams for movies and TV shows and shows them
in one simple list. It searches several public sources for you and combines the
results.

Unified Streams does not host or store any videos. It only finds links and
passes them to your player.

## What you get

- One add-on for movies and TV shows.
- Results from several sources combined into one list.
- Optional filters for quality and file size, plus stream sorting by resolution or file size.
- If filters hide every result, the list explains why and links back to the filter settings.
- Subtitles and movie details are kept as they are.
- Sources refresh automatically about once a day.

## What you need

- A computer or server with **Docker** (easiest), or **Node.js 22**.
- About 1 GB of free memory.
- Optional: free logins for some extra sources. See [SECRETS.md](SECRETS.md).

## Run it with Docker (easiest)

```bash
docker build -t unified-streams .
docker run -d --name unified-streams -p 7000:7000 \
  -v unified-streams-data:/data unified-streams
```

That starts the app on port 7000. The `unified-streams-data` volume keeps your
settings and download history safe when the app restarts, so leave it in place.

## Run it from source

```bash
npm install
npm run build
DATA_DIR=./data npm start
```

For development with automatic reloads, use `npm run dev` instead of the build
and start commands.

## Add it to Stremio

1. Open Stremio and go to **Add-ons**.
2. Choose **Install from URL** (or the add-on search box).
3. Enter the address of your app followed by `/manifest.json`, for example:
   - On the same computer: `http://localhost:7000/manifest.json`
   - On another device or server: `http://YOUR-SERVER-ADDRESS:7000/manifest.json`

Open `http://YOUR-SERVER-ADDRESS:7000/` (or `/configure`) in a browser to choose
which sources to use, set your filters and choose the stream sort order. The homepage
opens on the overview.

## Optional: personal accounts and extra features

Some sources work better (or only work) when you connect your own accounts, such
as Febbox, GramCinema, or Kartoons. These are optional.

The simplest way to set everything up is one command:

```bash
npm run setup
```

It installs the GitHub helper, asks for your keys one at a time, saves them for
you, and prints your `/admin` login code. At the end it offers to deploy the
optional Cloudflare pieces and redeploy the app; the Worker addresses are read
back and saved automatically. A full plain-language walkthrough of every key is
in [SECRETS.md](SECRETS.md).

After the app is running, you can also change most settings later from the
`/admin` page in your browser.

## Admin and updates

- Open `/admin` and sign in with the login code printed by `npm run setup` (or
  by `APP_SECRET=... npm run secret:derive -- admin`).
- The `/admin` page lets you add or change provider logins, turn sources on or
  off, and set up optional Cloudflare logging.
- Sources update by themselves every 20–24 hours. You normally do not need to
  restart anything.

## If something looks wrong

- **No streams for a title:** try again later. Sources go up and down; when none
  answer, the add-on returns an empty list instead of an error.
- **Settings disappeared after a restart:** the `/data` folder was not kept.
  Use a permanent volume or folder for `DATA_DIR`.
- **`/admin` says not found:** `APP_SECRET` is not set, or the app has not been
  restarted since you set it.
- **Cloudflare logs are rejected:** the app's `CLOUDFLARE_TOKEN` and the Worker's
  `AUTH_TOKEN` must be exactly the same value.

## For developers

```bash
npm install
npm run dev          # run with automatic reloads
npm run test:feature # run the feature tests
npm run lint
npm run typecheck
```

- Architecture and internals: [architecture.md](architecture.md)
- History, decisions, known issues: [memory.md](memory.md), [known-issues.md](known-issues.md)
- Provider allocation mapping between deployments: [scratchpad.md](scratchpad.md)
- All keys and settings: [SECRETS.md](SECRETS.md)
- Default settings: `config/defaults.env`; per-deployment defaults:
  `config/instances/<profile>.env`
- Which sources are enabled: `config/providers.json` and `/admin`
- Browser-assisted providers share one lazy Chromium instance through
  `openWebView`; Docker installs it. For local runs use
  `npx playwright install chromium`. Without a browser those providers fail open
  with `WAF_REQUIRED`.

### Manual request IDs

The add-on understands these ID styles in `/stream/{movie|series}/{id}.json`:

| ID type | Movie | Series | Example |
|---|---|---|---|
| IMDb | `tt…` | `tt…:S:E` or `tt…:S` | `tt0111161` |
| TMDB | `tmdb:N` | `tmdb:N:S:E` or `tmdb:N:S` | `tmdb:1399:1:1` |
| MyAnimeList | `mal:N` | `mal:N:E` or `mal:N:S:E` | `mal:1535:1:1` |
| Kitsu | `kitsu:N` | `kitsu:N:E` or `kitsu:N:S:E` | `kitsu:1376:1:1` |
| TheTVDB | `tvdb:N` | `tvdb:N:S:E` or `tvdb:N:S` | `tvdb:460458:1:1` |

The app turns every ID into the same internal format before searching, so all
styles return the same results.

## Legal and attribution

Unified Streams is an automated search indexer. It does not host, upload, store,
cache, encode, or re-transmit media. You are responsible for following your local
laws and the terms of any service you use. Included components keep their
original licenses: SA7 ANI / cb-providers (GPL-3.0), Nuvio Plugin / eclipsia
(MIT), and Vega Providers / Zenda-Cross (MIT). More detail is in
[memory.md](memory.md).
