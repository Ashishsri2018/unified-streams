# Unified Streams

A free Stremio add-on that finds streams for movies/TV from several public sources and shows them in one list. It hosts/stores no video — only links. Optional quality/size filters + sorting; if filters hide everything, the list says why and links to the filter settings. Sources refresh automatically every 20–24h.

**Needs:** Docker (easiest) or Node.js 22, ~1 GB RAM. Optional provider logins: [SECRETS.md](SECRETS.md).

## Run it

```bash
docker build -t unified-streams .
docker run -d --name unified-streams -p 7000:7000 \
  -v unified-streams-data:/data unified-streams   # volume keeps settings across restarts — keep it
```

From source instead: `npm ci && npm run build && DATA_DIR=./data npm start` (`npm run dev` for auto-reload).

## Add to Stremio

Stremio → Add-ons → Install from URL → enter `<server-address>:7000/manifest.json` (e.g. `http://localhost:7000/manifest.json`). Open `http://<server>/` (or `/configure`) to pick sources, filters, and sort order.

## Optional accounts, admin, updates

```bash
npm run setup   # asks for keys one at a time, saves them, prints your /admin login code
```

It can also deploy the optional Cloudflare pieces and redeploy; see [SECRETS.md](SECRETS.md) for every key. Later changes: `/admin` (login code from setup, or `APP_SECRET=... npm run secret:derive -- admin`). No restart needed for source updates.

## If something looks wrong

- **No streams:** retry later — sources flap, and the add-on returns an empty list rather than an error.
- **Settings lost after restart:** `/data` (`DATA_DIR`) wasn't kept on a permanent volume/folder.
- **`/admin` 404:** `APP_SECRET` unset, or app not restarted since setting it.
- **Cloudflare logs rejected:** app `CLOUDFLARE_TOKEN` must exactly match the Worker's `AUTH_TOKEN`.

## For developers

`npm ci && npm run dev` · tests `npm run test:feature` · coverage `npm run test:coverage` · `npm run lint && npm run typecheck`. Agent instructions: [AGENTS.md](AGENTS.md). Internals: [architecture.md](architecture.md) · issues: [known-issues.md](known-issues.md) · history: [memory.md](memory.md). Defaults: `config/defaults.env`, `config/instances/<profile>.env`; enabled sources: `config/providers.json` + `/admin`. Browser-assisted providers need Chromium: Docker installs it, locally `npx playwright install chromium` (without it they fail open `WAF_REQUIRED`).

### Manual request IDs

`/stream/{movie|series}/{id}.json` accepts IMDb (`tt…`, series `tt…:S:E`), TMDB (`tmdb:N[:S:E]`), MyAnimeList (`mal:N[:S:E]`/`mal:N:E`), Kitsu (`kitsu:N[:S:E]`/`kitsu:N:E`), TheTVDB (`tvdb:N[:S:E]`). All styles canonicalize to the same internal format, e.g. `tt0111161`, `tmdb:1399:1:1`, `mal:1535:1:1`, `kitsu:1376:1:1`, `tvdb:460458:1:1`.

## Legal

Licensed under the GNU General Public License v3.0 — see [LICENSE](LICENSE).

This repository operates like a standard web browser: it retrieves links from publicly accessible third-party websites, search engines, and APIs, and does not host, upload, store, cache, encode, or re-transmit any video files or media content. It does not, by itself, contravene the Digital Millennium Copyright Act (17 U.S.C. §§ 1201–1205, 17 U.S.C. § 512) or other applicable law. Any content accessed through this add-on is provided by third-party websites or file hosts and is not hosted, controlled, or maintained on this repository. Users are solely responsible for ensuring compliance with applicable copyright and local laws.

Pursuant to the DMCA, copyright owners seeking removal of infringing material should follow the notice-and-takedown procedures set forth in 17 U.S.C. §§ 1201–1205, 17 U.S.C. § 512, directing complaints to the hosting websites or file hosts rather than to this repository. Full notice: [DISCLAIMER.md](DISCLAIMER.md).

Components keep their licenses: SA7 ANI / cb-providers (GPL-3.0), Nuvio Plugin / eclipsia (MIT), Vega Providers / Zenda-Cross (MIT).
