function getStreams(tmdbId, mediaType, season, episode) {
    var PROVIDER = "TungTube";
    var BASE_URL = "https://media.tung.download";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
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

    function fetchJson(url, requestOptions) {
        return Promise.resolve()
            .then(function () { return fetch(url, requestOptions || {}); })
            .then(function (response) { return response && response.ok ? response.json() : null; })
            .then(null, function () { return null; });
    }

    function selectCachedTorrents(candidates) {
        var selected = [];
        var patterns = [/\b(?:2160p|4k|uhd)\b/i, /\b1080p\b/i, /\b720p\b/i, /./];
        var i;
        var j;
        var k;
        var candidate;
        var alreadyPicked;
        for (i = 0; i < patterns.length; i++) {
            for (j = 0; j < candidates.length; j++) {
                candidate = candidates[j];
                if (!patterns[i].test(candidate.title || "")) continue;
                alreadyPicked = false;
                for (k = 0; k < selected.length; k++) {
                    if (selected[k].info_hash === candidate.info_hash) {
                        alreadyPicked = true;
                        break;
                    }
                }
                if (alreadyPicked) continue;
                selected.push(candidate);
                break;
            }
        }
        return selected.slice(0, 3);
    }

    function padBinary(index) {
        var bits = index.toString(2);
        while (bits.length < 20) bits = "0" + bits;
        return bits;
    }

    function buildSortTag(index) {
        var bits = padBinary(index);
        var tag = "";
        var i;
        for (i = 0; i < bits.length; i++) {
            tag += bits.charAt(i) === "1" ? "\uFEFF" : "\u200B";
        }
        return tag;
    }

    function enrichMetadata(releaseText, resolution, sizeLabel, sizeBytes, runtimeMinutes) {
        var SEPARATOR = " \u2022 ";

        var languages = [
            ["english|eng", "English"], ["hindi", "Hindi"], ["tamil", "Tamil"], ["telugu", "Telugu"],
            ["malayalam", "Malayalam"], ["kannada", "Kannada"], ["bengali|bangla", "Bengali"],
            ["punjabi", "Punjabi"], ["marathi", "Marathi"]
        ].filter(function (entry) {
            return new RegExp("\\b(?:" + entry[0] + ")\\b").test(releaseText);
        }).map(function (entry) {
            return entry[1];
        });

        var isRemux = /\bremux\b/.test(releaseText);
        var sourceType = isRemux || /\bblu[-\s]?ray\b/.test(releaseText) ? "Blu-ray"
            : /\b(?:webrip|hdrip)\b/.test(releaseText) ? "WEB-Rip"
                : "WEB-DL";

        var hdrTag = /\b(?:hdr10\+|hdr10p)\b/.test(releaseText) ? "HDR10+"
            : /\bhdr10\b/.test(releaseText) ? "HDR10"
                : /\bhdr\b/.test(releaseText) ? "HDR"
                    : /\bsdr\b/.test(releaseText) ? "SDR"
                        : "";

        var audioRules = [
            [/ddp.?5[.\s]?1.*truehd.*7[.\s]?1|truehd.*7[.\s]?1.*ddp.?5[.\s]?1/, "DDP 5.1 + TrueHD 7.1"],
            [/ddp.?5[.\s]?1.*ddp.?7[.\s]?1|ddp.?7[.\s]?1.*ddp.?5[.\s]?1/, "DDP 5.1 + DDP 7.1"],
            [/ddp.?5[.\s]?1.*aac.?7[.\s]?1|aac.?7[.\s]?1.*ddp.?5[.\s]?1/, "DDP 5.1 + AAC 7.1"],
            [/ddp.?5[.\s]?1/, "DDP 5.1"],
            [/truehd/, "TrueHD 7.1"],
            [/aac.*7[.\s]?1|7[.\s]?1.*aac/, "AAC 7.1"],
            [/aac/, "AAC 5.1"]
        ];
        var audioLabel = "";
        var i;
        for (i = 0; i < audioRules.length; i++) {
            if (audioRules[i][0].test(releaseText)) {
                audioLabel = audioRules[i][1];
                break;
            }
        }
        if (/\batmos\b/.test(releaseText)) audioLabel = audioLabel ? audioLabel + " Atmos" : "Atmos";

        var bitrate = sizeBytes && runtimeMinutes
            ? ((sizeBytes * 8) / (runtimeMinutes * 60) / 1000000).toFixed(1) + " Mbps"
            : "";

        return {
            title: [PROVIDER, resolution, sizeLabel].filter(Boolean).join(SEPARATOR),
            quality: [
                languages.length ? [resolution.toUpperCase()].concat(languages).join(SEPARATOR) : "",
                [
                    sourceType,
                    isRemux && "REMUX",
                    /\bimax\b/.test(releaseText) && "IMAX",
                    bitrate
                ].filter(Boolean).join(SEPARATOR),
                [
                    /\b10[\s-]?bit\b/.test(releaseText) && "10Bit",
                    /\b(?:dv|dolby[\s-]?vision)\b/.test(releaseText) && "DV",
                    hdrTag,
                    /\b(?:hevc|x265|h\.?265)\b/.test(releaseText) ? "H.265" : "H.264",
                    audioLabel,
                    languages.length > 2 ? "Multi Audio" : languages.length === 2 ? "Dual Audio" : ""
                ].filter(Boolean).join(SEPARATOR)
            ].filter(Boolean).join("\n")
        };
    }

    function buildQuery() {
        var id = String(tmdbId);
        var isTvShow;
        if (!/^\d+$/.test(id)) return null;
        if (mediaType !== "movie" && mediaType !== "tv") return null;
        isTvShow = mediaType === "tv";
        if (isTvShow) {
            if (season == null || episode == null) return null;
            if (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode))) return null;
        }
        return {
            resolvedTmdbId: id,
            isTvShow: isTvShow,
            seasonNumber: parseInt(season, 10) || 1,
            episodeNumber: parseInt(episode, 10) || 1
        };
    }

    var query = buildQuery();
    if (!query) return Promise.resolve([]);

    var isTvShow = query.isTvShow;
    var seasonNumber = query.seasonNumber;
    var episodeNumber = query.episodeNumber;
    var resolvedTmdbId = query.resolvedTmdbId;
    var apiHeaders = { "User-Agent": USER_AGENT, "Referer": BASE_URL + "/", "Origin": BASE_URL };
    var streamListUrl = isTvShow
        ? BASE_URL + "/api/streams/tv/" + resolvedTmdbId + "?season=" + seasonNumber + "&episode=" + episodeNumber + "&hevc=1"
        : BASE_URL + "/api/streams/movie/" + resolvedTmdbId + "?hevc=1";

    return runAll([
        { url: TMDB_API + "/" + (isTvShow ? "tv" : "movie") + "/" + resolvedTmdbId + "?api_key=" + TMDB_KEY, options: null },
        { url: streamListUrl, options: { headers: apiHeaders } }
    ], function (request) {
        return fetchJson(request.url, request.options);
    }).then(function (replies) {
        var tmdbDetails = replies[0];
        var streamList = replies[1];

        var details = tmdbDetails || {};
        var releaseYear = String(details.release_date || details.first_air_date || "").split("-")[0];
        var runtimeMinutes = isTvShow
            ? (details.episode_run_time && details.episode_run_time[0]) || (details.last_episode_to_air && details.last_episode_to_air.runtime)
            : details.runtime;
        var playbackTitle = details.title || details.name || resolvedTmdbId;
        var playbackLabel = isTvShow
            ? playbackTitle + " S" + seasonNumber + ":E" + episodeNumber
            : releaseYear ? playbackTitle + " " + releaseYear : playbackTitle;

        var cachedTorrents = ((streamList && streamList.items) || []).filter(function (item) {
            return item && item.cached && item.info_hash && item.magnet;
        });

        return runAll(selectCachedTorrents(cachedTorrents), function (torrent) {
            return fetchJson(BASE_URL + "/api/play", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "User-Agent": USER_AGENT,
                    "Referer": BASE_URL + "/",
                    "Origin": BASE_URL
                },
                body: JSON.stringify({
                    info_hash: torrent.info_hash,
                    magnet: torrent.magnet,
                    season: isTvShow ? seasonNumber : undefined,
                    episode: isTvShow ? episodeNumber : undefined,
                    label: playbackLabel
                })
            }).then(function (playResult) {
                return playResult && playResult.state === "ready" && playResult.url
                    ? { torrent: torrent, playResult: playResult }
                    : null;
            });
        }).then(function (playResults) {
            var seenUrls = [];
            var streams = playResults.filter(Boolean).map(function (entry) {
                var sizeBytes = Number(entry.playResult.size || entry.torrent.size) || 0;
                var releaseText = ((entry.playResult.file || "") + " " + (entry.torrent.title || "")).toLowerCase();
                var resolution = /\b(?:2160p|4k|uhd)\b/.test(releaseText) ? "2160p"
                    : /\b(?:1080p|fhd)\b/.test(releaseText) ? "1080p"
                        : /\b(?:720p|hd)\b/.test(releaseText) ? "720p"
                            : /\b(?:480p|sd)\b/.test(releaseText) ? "480p"
                                : "1080p";
                var sizeLabel = sizeBytes >= 1073741824 ? (sizeBytes / 1073741824).toFixed(1) + " GB"
                    : sizeBytes > 0 ? Math.round(sizeBytes / 1048576) + " MB"
                        : "";
                var display = enrichMetadata(releaseText, resolution, sizeLabel, sizeBytes, runtimeMinutes);
                var playUrl = entry.playResult.url;

                return {
                    title: display.title,
                    quality: display.quality,
                    url: playUrl.indexOf("http") === 0 ? playUrl : BASE_URL + playUrl,
                    headers: { "User-Agent": USER_AGENT, "Referer": BASE_URL + "/" },
                    sizeBytes: sizeBytes,
                    resolutionRank: ["480p", "720p", "1080p", "2160p"].indexOf(resolution)
                };
            }).filter(function (stream) {
                if (seenUrls.indexOf(stream.url) !== -1) return false;
                seenUrls.push(stream.url);
                return true;
            }).map(function (stream, position) {
                return { stream: stream, position: position };
            });

            streams.sort(function (a, b) {
                return b.stream.resolutionRank - a.stream.resolutionRank ||
                    b.stream.sizeBytes - a.stream.sizeBytes ||
                    a.position - b.position;
            });

            return streams.map(function (entry, index) {
                var sortTag = IS_TV && mediaType === "tv" ? "" : buildSortTag(index);
                return {
                    name: sortTag + entry.stream.title,
                    title: sortTag + entry.stream.title,
                    url: entry.stream.url,
                    quality: entry.stream.quality,
                    headers: entry.stream.headers
                };
            });
        });
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };