function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://animecube.live";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";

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

    function buildQuery(tmdbId, mediaType, season, episode) {
        if (mediaType !== "movie" && mediaType !== "tv") return null;
        if (!/^\d+$/.test(String(tmdbId))) return null;
        var query = { tmdbUrl: TMDB_API + "/" + mediaType + "/" + tmdbId + "?api_key=" + TMDB_KEY, season: 1, episode: 1 };
        if (mediaType === "movie") return query;
        if (season == null || episode == null) return null;
        if (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode))) return null;
        query.season = parseInt(season, 10);
        query.episode = parseInt(episode, 10);
        return query;
    }

    function fetchText(url, referer) {
        return Promise.resolve().then(function () {
            return fetch(url, {
                headers: { "User-Agent": USER_AGENT, "Referer": referer || BASE_URL + "/" }
            });
        }).then(function (res) {
            return res && res.ok ? res.text() : null;
        }).then(null, function () {
            return null;
        });
    }

    function fetchJson(url, referer) {
        return fetchText(url, referer).then(function (text) {
            if (text === null) return null;
            try {
                return JSON.parse(text);
            } catch (e) {
                return null;
            }
        });
    }

    function titleOf(data) {
        if (!data) return null;
        return (mediaType === "tv" ? data.name : data.title) || null;
    }

    function extractRscPayload(html) {
        var chunks = [];
        var chunkRe = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
        var m = chunkRe.exec(html);
        while (m !== null) {
            chunks.push(m[1]);
            m = chunkRe.exec(html);
        }
        return chunks.join("")
            .replace(/\\u([0-9a-fA-F]{4})/g, function () { return String.fromCharCode(parseInt(arguments[1], 16)); })
            .replace(/\\\//g, "/")
            .replace(/\\n/g, "\n")
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, "\\");
    }

    function selectAnimeSlug(xml, title) {
        var seen = Object.create(null);
        var slugs = [];
        var slugRe = /\/anime\/([a-z0-9\-]+)/g;
        var m = slugRe.exec(xml);
        while (m !== null) {
            if (seen[m[1]] !== true) {
                seen[m[1]] = true;
                slugs.push(m[1]);
            }
            m = slugRe.exec(xml);
        }
        var tokens = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ");
        for (var i = 0; i < slugs.length; i += 1) {
            var spaced = slugs[i].replace(/-/g, " ");
            var matched = true;
            for (var j = 0; j < tokens.length; j += 1) {
                if (spaced.indexOf(tokens[j]) === -1) {
                    matched = false;
                    break;
                }
            }
            if (matched) return slugs[i];
        }
        return null;
    }

    function selectEpisodeSlug(html, animeSlug, season, episode) {
        var rsc = extractRscPayload(html);
        var seen = Object.create(null);
        var eps = [];
        var epRe = new RegExp(
            '"(' + animeSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '-tab-(\\d+)-ep-(\\d+))"', "g"
        );
        var m = epRe.exec(rsc);
        while (m !== null) {
            if (seen[m[1]] !== true) {
                seen[m[1]] = true;
                eps.push({ epSlug: m[1], tab: parseInt(m[2], 10), ep: parseInt(m[3], 10), index: eps.length });
            }
            m = epRe.exec(rsc);
        }
        eps.sort(function (a, b) {
            return (a.tab - b.tab) || (a.ep - b.ep) || (a.index - b.index);
        });
        for (var i = 0; i < eps.length; i += 1) {
            if (eps[i].tab === season && eps[i].ep === episode) return eps[i].epSlug;
        }
        if (episode <= eps.length && eps[episode - 1]) return eps[episode - 1].epSlug;
        return null;
    }

    function selectSourceVersion(registry, animeSlug, epSlug) {
        var tabMatch = /-tab-(\d+)-ep-(\d+)/.exec(epSlug);
        if (!tabMatch) return null;
        var seasonId = "tab-" + tabMatch[1];
        var bySeason = (registry && registry.bySeason && registry.bySeason[animeSlug]) || {};
        for (var primaryId in bySeason) {
            if (bySeason[primaryId] && bySeason[primaryId][seasonId]) {
                return { primaryId: primaryId, token: bySeason[primaryId][seasonId], seasonId: seasonId };
            }
        }
        return null;
    }

    function resolveDailymotionStreams(videoId, animeSlug) {
        var referer = "https://geo.dailymotion.com/";
        return fetchJson(
            "https://geo.dailymotion.com/video/" + encodeURIComponent(videoId) + ".json?legacy=true&embedder=" + encodeURIComponent(BASE_URL + "/anime/" + animeSlug),
            referer
        ).then(function (data) {
            var masterUrl = data && !data.error
                && data.qualities && data.qualities.auto
                && data.qualities.auto[0] && data.qualities.auto[0].url;
            if (!masterUrl) return [];
            return [{
                name: "AnimeCube \u2022 Dailymotion",
                title: "AnimeCube \u2022 Dailymotion",
                url: masterUrl,
                quality: "Auto",
                headers: { "User-Agent": USER_AGENT, "Referer": referer }
            }];
        });
    }

    function resolveRumbleStreams(videoId) {
        var referer = "https://rumble.com/";
        return fetchJson(
            "https://rumble.com/embedJS/u3/?request=video&ver=2&v=" + encodeURIComponent(videoId),
            BASE_URL + "/"
        ).then(function (data) {
            if (!data) return [];
            var streams = [];
            var headers = { "User-Agent": USER_AGENT, "Referer": referer };
            var ua = data.ua || {};
            var hlsUrl = ua.hls && ua.hls.auto && ua.hls.auto.url;
            if (hlsUrl) {
                streams.push({
                    name: "AnimeCube \u2022 Rumble",
                    title: "AnimeCube \u2022 Rumble",
                    url: hlsUrl,
                    quality: "Auto",
                    headers: headers
                });
            }
            var mp4 = ua.mp4 || {};
            for (var q in mp4) {
                var src = mp4[q] && mp4[q].url;
                if (!src) continue;
                streams.push({
                    name: "AnimeCube \u2022 Rumble",
                    title: "AnimeCube \u2022 Rumble",
                    url: src,
                    quality: /^\d+$/.test(q) ? q + "p" : "Auto",
                    headers: headers
                });
            }
            return streams;
        });
    }

    function resolveSource(source, animeSlug) {
        var task = Promise.resolve([]);
        if (!source || !source.platform) return task;
        if (source.platform === "dailymotion" && (source.privateId || source.videoId)) {
            task = resolveDailymotionStreams(source.privateId || source.videoId, animeSlug);
        } else if (source.platform === "rumble" && source.videoId) {
            task = resolveRumbleStreams(source.videoId);
        }
        return task.then(null, function () {
            return [];
        });
    }

    function collect(lists) {
        var seen = Object.create(null);
        var streams = [];
        for (var i = 0; i < lists.length; i += 1) {
            var list = lists[i] || [];
            for (var j = 0; j < list.length; j += 1) {
                var s = list[j];
                if (!s || typeof s.url !== "string" || !/^https?:/i.test(s.url) || seen[s.url] === true) continue;
                seen[s.url] = true;
                streams.push(s);
            }
        }
        return streams;
    }

    function resolveSources(query, animeSlug, html, registry) {
        var epSlug = selectEpisodeSlug(html, animeSlug, query.season, query.episode);
        if (!epSlug) return Promise.resolve([]);
        var version = selectSourceVersion(registry, animeSlug, epSlug);
        if (!version) return Promise.resolve([]);
        var sourcesUrl = BASE_URL + "/api/anime/" + animeSlug + "/episode/" + epSlug + "/sources"
            + "?v=" + encodeURIComponent(version.token)
            + "&primaryTabId=" + encodeURIComponent(version.primaryId)
            + "&seasonId=" + encodeURIComponent(version.seasonId);
        return fetchJson(sourcesUrl, BASE_URL + "/anime/" + animeSlug).then(function (payload) {
            var sources = (payload && payload.sources) || [];
            return runAll(sources, function (source) {
                return resolveSource(source, animeSlug);
            });
        }).then(collect);
    }

    function fetchSitemapSlug(title) {
        return fetchText(BASE_URL + "/sitemap.xml").then(function (xml) {
            var slug = selectAnimeSlug(xml || "", title);
            return slug ? { animeSlug: slug, html: null } : null;
        });
    }

    function locateAnime(title, sitemap, query) {
        if (!IS_TV) {
            var slug = selectAnimeSlug(sitemap || "", title);
            return Promise.resolve(slug ? { animeSlug: slug, html: null } : null);
        }
        var guess = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        if (!guess) return fetchSitemapSlug(title);
        return fetchText(BASE_URL + "/anime/" + encodeURIComponent(guess)).then(function (html) {
            if (html && selectEpisodeSlug(html, guess, query.season, query.episode)) {
                return { animeSlug: guess, html: html };
            }
            return fetchSitemapSlug(title);
        });
    }

    var query = buildQuery(tmdbId, mediaType, season, episode);
    if (query === null) return Promise.resolve([]);

    return runAll([
        function () { return fetchJson(query.tmdbUrl, TMDB_API); },
        function () { return IS_TV ? null : fetchText(BASE_URL + "/sitemap.xml"); }
    ], function (task) {
        return task();
    }).then(function (first) {
        var title = titleOf(first[0]);
        if (!title) return [];
        return locateAnime(title, first[1], query).then(function (found) {
            if (!found) return [];
            return runAll([
                function () { return found.html || fetchText(BASE_URL + "/anime/" + encodeURIComponent(found.animeSlug)); },
                function () { return fetchJson(BASE_URL + "/api/anime-sources-versions", BASE_URL + "/anime/" + found.animeSlug); }
            ], function (task) {
                return task();
            }).then(function (second) {
                return resolveSources(query, found.animeSlug, second[0] || "", second[1]);
            });
        });
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };