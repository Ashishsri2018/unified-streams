# Scratchpad — Provider Allocation Mapping (Railway vs Beamup)

> **Stale as of 2026-12-05.** Railway now runs `duplicateMode: "off"` in
> `config/providers.json` with empty deny lists: **every** fleet copy of every
> duplicate group is enabled on Railway, and the Beamup-only single-copy
> providers below are enabled there too. Only the 11 `locked` providers stay
> hard-off everywhere. This table is kept for reference only.

Hard-disabled everywhere: `torrentio`, `internetarchive`, `youtube`, `brellor`,
`durbinlive`, `livetgtv`, `bdix-cf`, `bdix-df`, `bdix-fh`, `jyniq`, `mxplayer`.

Historical allocation (Railway primary kept one copy per group, Beamup ran the
rest) — Railway copy in the middle column, Beamup copies in the last:

## 3-copy groups
| Group | Railway copy | Beamup copies |
|---|---|---|
| `4khdhub` | Nuvio `hexion` | Vega `4khdhub` + SA7 `4khdhub` |
| `anikoto` | SA7 `anizen` | Nuvio `zyrvael` + Vega `anikoto` |
| `castle` | SA7 `castle` | Nuvio `karnis` + Vega `castle` |
| `hdhub4u` | SA7 `hdhub4u` | Nuvio `qyrvaen` + Vega `hdhub4u` |
| `moviesdrive` | Nuvio `vornix` | Vega `drive` + SA7 `moviesdrive` |
| `multimovies` | SA7 `multimovies` | Nuvio `fastrion` + Vega `multi` |
| `netmirror` | SA7 `netmirror` | Vega `netflixMirror` + Nuvio `soryn` |
| `moviebox` | Vega `movieBoxWeb`/`movieBox` | Nuvio `mavonyx` + SA7 `moviebox` |
| `animeworld` | Vega `animeworld` | Nuvio `gravix` + SA7 `animeworld` |

## 2-copy groups
| Group | Railway copy | Beamup copy |
|---|---|---|
| `anikage` | Nuvio `xylos` | SA7 `anikage` |
| `animesalt` | SA7 `animesalt` | Vega `animesalt` |
| `anizone` | Nuvio `lenyr` | SA7 `anizone` |
| `katmovies` | Nuvio `qorva` | Vega `katmovies` |
| `kisskh` | Vega `kissKh` | Nuvio `fyron` |
| `movielinkdb` | Nuvio `jhaeros` | Vega `movielinkdb` |
| `moviesmod` | Vega `mod` | SA7 `moviesmod` |
| `reanime` | Nuvio `praxiel` | SA7 `reanime` |
| `showbox` | Vega `showbox` | Nuvio `pynvix` |
| `playimdb` | SA7 `playimdb` | Nuvio `zevran` |
| `vegamovies` | Vega `vega` | SA7 `vegamovies` |
| `vidrock` | Nuvio `evyrith` | SA7 `vidrock` |

## Formerly Beamup-only (now enabled on Railway too)
`sa7:kurage`, `sa7:puretoons`, `sa7:toonstream`, `nuvio:lyrin` (BanglaPlex),
`nuvio:novus` (Dulo), `nuvio:vyranel` (AnimeCube), `nuvio:kethrax` (vixsrc),
`vega:dramacool`, `vega:eonMovies`, `vega:gokuHD`, `vega:kickAssAnime`,
`vega:rareanimes`.