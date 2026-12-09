function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://anikage.cc";
    var API_BASE = "https://anikage.cc/api/media/anime";
    var BKY_BASE = "https://og.bakayaro.live";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var SOURCES = ["koto", "kiwi", "wave"];
    var LANGS = ["sub", "dub"];
    var J_HEADERS = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Referer": BASE_URL + "/",
        "Origin": BASE_URL
    };
    var S_HEADERS = {
        "User-Agent": USER_AGENT,
        "Referer": BASE_URL + "/",
        "Origin": BASE_URL
    };

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function runAll(list, fn) {
        if (!IS_TV) {
            return Promise.all(list.map(function (item) {
                return Promise.resolve().then(function () { return fn(item); }).then(null, function () { return null; });
            }));
        }
        var results = [];
        return list.reduce(function (chain, item) {
            return chain
                .then(function () { return fn(item); })
                .then(function (r) { results.push(r); }, function () { results.push(null); });
        }, Promise.resolve()).then(function () { return results; });
    }

    function firstHit(list, fn) {
        if (!IS_TV) {
            return runAll(list, fn).then(function (results) {
                var i;
                for (i = 0; i < results.length; i++) {
                    if (results[i] && results[i].length) return results[i];
                }
                return null;
            });
        }
        return list.reduce(function (chain, item) {
            return chain.then(function (found) {
                if (found) return found;
                return Promise.resolve().then(function () { return fn(item); }).then(function (r) {
                    return r && r.length ? r : null;
                }, function () { return null; });
            });
        }, Promise.resolve(null));
    }

    function buildQuery(id, type, seasonNumber, episodeNumber) {
        if (!/^\d+$/.test(String(id))) return null;
        if (type !== "movie" && type !== "tv") return null;
        if (type === "tv" && (seasonNumber == null || episodeNumber == null)) return null;
        return {
            id: id,
            mediaType: type,
            season: type === "tv" ? seasonNumber : undefined,
            episode: type === "movie" ? 1 : episodeNumber
        };
    }

    function getJson(url) {
        return Promise.resolve().then(function () {
            return fetch(url, { headers: J_HEADERS });
        }).then(function (res) {
            return res && res.ok ? res.json() : null;
        }).then(null, function () {
            return null;
        });
    }

    function seasonNameOf(name, seasonNumber) {
        return name && name.toLowerCase() !== "season " + seasonNumber ? name.trim() : null;
    }

    function getTmdbDetails(id, type, seasonNumber) {
        var endpoint = type === "tv" ? "tv" : "movie";
        var wantsSeason = type === "tv" && seasonNumber != null;
        var urls = [TMDB_API + "/" + endpoint + "/" + id + "?api_key=" + TMDB_KEY];
        if (wantsSeason && !IS_TV) urls.push(TMDB_API + "/tv/" + id + "/season/" + seasonNumber + "?api_key=" + TMDB_KEY);
        return runAll(urls, getJson).then(function (replies) {
            var showData = replies[0];
            var seasonData = replies[1];
            var name = seasonData ? seasonData.name : null;
            var seasons, i;
            if (!showData) return null;
            if (wantsSeason && IS_TV) {
                seasons = showData.seasons || [];
                for (i = 0; i < seasons.length; i++) {
                    if (seasons[i] && Number(seasons[i].season_number) === Number(seasonNumber)) name = seasons[i].name;
                }
            }
            return {
                title: (type === "tv" ? showData.name : showData.title) || "",
                seasonName: seasonNameOf(name, seasonNumber)
            };
        });
    }

    function pickTitle(t) {
        t = t || {};
        return (t.english || t.romaji || t.native || "").trim();
    }

    function searchSlug(query) {
        return getJson(API_BASE + "/search?q=" + encodeURIComponent(query) + "&limit=5").then(function (data) {
            var results = (data && data.data) || [];
            var q = query.toLowerCase();
            var i;
            if (!results.length) return null;
            for (i = 0; i < results.length; i++) {
                if (pickTitle(results[i].title).toLowerCase() === q) return results[i].slug;
            }
            return results[0].slug || null;
        }).then(null, function () {
            return null;
        });
    }

    function findSlug(title, seasonNumber, seasonName) {
        var queries = [];
        if (seasonName) queries.push(seasonName);
        if (seasonNumber != null && seasonNumber > 1) queries.push(title + " Season " + seasonNumber);
        queries.push(title);
        return firstHit(queries, searchSlug);
    }

    function toSubtitles(list) {
        var out = [];
        var i;
        for (i = 0; i < list.length; i++) {
            if (!list[i] || !list[i].file) continue;
            out.push({
                url: BKY_BASE + "/stream/" + list[i].file,
                language: list[i].label || "Subtitle",
                headers: S_HEADERS
            });
        }
        return out;
    }

    function fetchSources(slug, episodeNumber, provider, lang) {
        var url = API_BASE + "/" + slug + "/episodes/" + episodeNumber + "/sources?lang=" + lang + "&provider=" + provider;
        return getJson(url).then(function (data) {
            var subtitles, langLabel, providerLabel, sources, out, i, s, label, isHls, item;
            if (!data) return [];
            subtitles = toSubtitles(data.subtitles || []);
            langLabel = lang === "dub" ? "English" : "Japanese";
            providerLabel = provider.charAt(0).toUpperCase() + provider.slice(1);
            label = "AniKage • " + providerLabel + " • " + langLabel;
            sources = data.sources || [];
            out = [];
            for (i = 0; i < sources.length; i++) {
                s = sources[i];
                if (!s || !s.url) continue;
                isHls = s.isM3U8 !== false;
                item = {
                    name: label,
                    title: label,
                    url: BKY_BASE + (isHls ? "/m3u8/" : "/stream/") + s.url,
                    quality: "1080p",
                    headers: S_HEADERS
                };
                if (subtitles.length) item.subtitles = subtitles;
                out.push(item);
            }
            return out;
        }).then(null, function () {
            return [];
        });
    }

    function gather(slug, episodeNumber) {
        var jobs = [];
        var i, j;
        for (i = 0; i < SOURCES.length; i++) {
            for (j = 0; j < LANGS.length; j++) jobs.push({ provider: SOURCES[i], lang: LANGS[j] });
        }
        return runAll(jobs, function (job) {
            return fetchSources(slug, episodeNumber, job.provider, job.lang);
        });
    }

    function unique(groups) {
        var seen = Object.create(null);
        var out = [];
        var i, j, s;
        for (i = 0; i < groups.length; i++) {
            for (j = 0; j < (groups[i] || []).length; j++) {
                s = groups[i][j];
                if (!s.url || seen[s.url] === true) continue;
                seen[s.url] = true;
                out.push(s);
            }
        }
        return out;
    }

    var query = buildQuery(tmdbId, mediaType, season, episode);
    if (!query) return Promise.resolve([]);

    return getTmdbDetails(query.id, query.mediaType, query.season).then(function (details) {
        if (!details || !details.title) return null;
        return findSlug(details.title, query.season, details.seasonName);
    }).then(function (slug) {
        if (!slug) return [];
        return gather(slug, query.episode).then(unique);
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };