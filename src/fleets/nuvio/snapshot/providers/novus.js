function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://fli.cx";
    var TMDB_URL = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Origin": BASE_URL,
        "Referer": BASE_URL + "/"
    };
    var SERVER_LABELS = {
        flicx: "Fli.cx",
        vega: "Vega",
        sirius: "Sirius",
        aldebaran: "Aldebaran",
        rigel: "Rigel",
        altair: "Altair",
        spica: "Spica",
        arcturus: "Arcturus"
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

    function fetchTextOrNull(url, headers) {
        return Promise.resolve()
            .then(function () { return fetch(url, headers ? { headers: headers } : {}); })
            .then(function (response) {
                if (!response.ok) return null;
                return response.text();
            })
            .then(null, function () { return null; });
    }

    function fetchJsonOrNull(url, headers) {
        return fetchTextOrNull(url, headers).then(function (text) {
            if (!text) return null;
            try { return JSON.parse(text); } catch (error) { return null; }
        });
    }

    function normalizeServerId(rawName) {
        var name = String(rawName || "").trim().toLowerCase();
        var serverId = name === "fli.cx" ? "flicx" : name;
        return SERVER_LABELS[serverId] ? serverId : null;
    }

    function toAbsoluteUrl(path) {
        if (!path) return "";
        if (/^https?:\/\//i.test(path)) return path;
        return BASE_URL + (path.charAt(0) === "/" ? "" : "/") + path;
    }

    function resolvePlaylistUrl(baseUrl, reference) {
        if (/^https?:\/\//i.test(reference)) return reference;
        if (reference.charAt(0) === "/") return /^(https?:\/\/[^\/]+)/i.exec(baseUrl)[1] + reference;
        return baseUrl.replace(/[^\/]*(\?.*)?$/, "") + reference;
    }

    function parseDeclaredHeight(text) {
        var value = String(text || "");
        if (/(?:^|[^a-z0-9])(2160[pi]?|4k|uhd)(?:[^a-z0-9]|$)/i.test(value)) return 2160;
        if (/(?:^|[^a-z0-9])(1440[pi]?|2k)(?:[^a-z0-9]|$)/i.test(value)) return 1440;
        if (/(?:^|[^0-9])1080[pi]?(?:[^0-9]|$)|(?:^|[^a-z0-9])fhd(?:[^a-z0-9]|$)/i.test(value)) return 1080;
        if (/(?:^|[^0-9])(720|480|360)[pi]?(?:[^0-9]|$)|(?:^|[^a-z0-9])(sd|dvdrip|cam)(?:[^a-z0-9]|$)/i.test(value)) return 480;
        return 0;
    }

    function toResolutionTier(width, height) {
        if (width >= 3800 || height >= 2000) return 2160;
        if (width >= 2500 || height >= 1400) return 1440;
        if (width >= 1900 || height >= 1000) return 1080;
        if (width >= 1200 || height >= 700) return 720;
        return 480;
    }

    function parsePlaylistVariants(playlistText, playlistUrl) {
        var lines = playlistText.split(/\r?\n/);
        var variants = [];
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i].trim();
            if (line.indexOf("#EXT-X-STREAM-INF") !== 0) continue;
            var resolutionMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
            var bandwidthMatch = /BANDWIDTH=(\d+)/i.exec(line);
            var uriIndex = i + 1;
            while (uriIndex < lines.length && (!lines[uriIndex].trim() || lines[uriIndex].trim().charAt(0) === "#")) uriIndex++;
            if (uriIndex >= lines.length || !resolutionMatch) continue;
            variants.push({
                height: toResolutionTier(parseInt(resolutionMatch[1], 10), parseInt(resolutionMatch[2], 10)),
                bandwidth: bandwidthMatch ? parseInt(bandwidthMatch[1], 10) : 0,
                url: resolvePlaylistUrl(playlistUrl, lines[uriIndex].trim())
            });
        }
        return variants;
    }

    function formatQuality(height) {
        return height + "p";
    }

    function buildBinaryPrefix(rank) {
        var binary = Math.max(0, rank).toString(2);
        while (binary.length < 20) binary = "0" + binary;
        return binary.split("").map(function (bit) { return bit === "1" ? "\uFEFF" : "\u200B"; }).join("");
    }

    function resolveImdbId(id, kind) {
        if (/^tt\d+$/i.test(id)) return Promise.resolve(id);
        return fetchJsonOrNull(TMDB_URL + "/" + kind + "/" + id + "/external_ids?api_key=" + encodeURIComponent(TMDB_KEY)).then(function (data) {
            return String((data && data.imdb_id) || "").trim() || null;
        });
    }

    function fetchSubtitles(imdbId, kind, seasonNumber, episodeNumber) {
        var url = kind === "tv"
            ? BASE_URL + "/api/subtitles/" + encodeURIComponent(imdbId) + "/" + seasonNumber + "/" + episodeNumber
            : BASE_URL + "/api/subtitles/" + encodeURIComponent(imdbId);
        return fetchJsonOrNull(url, HEADERS).then(function (data) {
            if (!data || !Array.isArray(data.tracks)) return [];
            var countsByLanguage = {};
            var subtitles = [];
            data.tracks.forEach(function (track) {
                if (!track || !track.src || !track.language) return;
                var language = String(track.language).trim().toLowerCase();
                countsByLanguage[language] = (countsByLanguage[language] || 0) + 1;
                if (countsByLanguage[language] > 2) return;
                var nameParts = [language.toUpperCase()];
                if (track.sdh) nameParts.push("SDH");
                if (track.label) nameParts.push(String(track.label).trim());
                subtitles.push({ url: toAbsoluteUrl(track.src), language: language, name: nameParts.join(" \u00b7 "), headers: HEADERS });
            });
            return subtitles;
        });
    }

    function collectSourceVariants(source) {
        var serverId = normalizeServerId(source && source.name);
        if (!serverId || source.kind !== "hls" || !source.src || source.has === false) return Promise.resolve([]);
        var declaredHeight = parseDeclaredHeight(source.quality);
        if (declaredHeight > 0 && declaredHeight < 1080) return Promise.resolve([]);
        var playlistUrl = toAbsoluteUrl(source.src);
        return fetchTextOrNull(playlistUrl, HEADERS).then(function (playlistText) {
            if (!playlistText || playlistText.indexOf("#EXTM3U") < 0) return [];
            var variants = parsePlaylistVariants(playlistText, playlistUrl);
            if (!variants.length) {
                return declaredHeight >= 1080 ? [{ serverId: serverId, url: playlistUrl, height: declaredHeight, bandwidth: 0 }] : [];
            }
            var bestByHeight = {};
            variants.forEach(function (variant) {
                if (variant.height < 1080) return;
                if (!bestByHeight[variant.height] || variant.bandwidth > bestByHeight[variant.height].bandwidth) bestByHeight[variant.height] = variant;
            });
            return Object.keys(bestByHeight).map(function (height) {
                return { serverId: serverId, url: bestByHeight[height].url, height: Number(height), bandwidth: bestByHeight[height].bandwidth };
            });
        });
    }

    function buildQuery() {
        if (mediaType !== "tv" && mediaType !== "movie") return null;
        if (tmdbId == null) return null;
        var id = String(tmdbId).trim();
        if (!/^(tt\d+|\d+)$/i.test(id)) return null;
        if (mediaType === "movie") return { id: id, seasonNumber: null, episodeNumber: null };
        if (season == null || episode == null) return null;
        if (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode))) return null;
        return { id: id, seasonNumber: Number(season) || 1, episodeNumber: Number(episode) || 1 };
    }

    return new Promise(function (resolve) {
        var query = buildQuery();
        if (!query) {
            resolve([]);
            return;
        }
        resolve(resolveImdbId(query.id, mediaType).then(function (imdbId) {
            if (!imdbId) return [];
            var sourcesUrl = mediaType === "tv"
                ? BASE_URL + "/api/sources/" + encodeURIComponent(imdbId) + "?s=" + query.seasonNumber + "&e=" + query.episodeNumber
                : BASE_URL + "/api/sources/" + encodeURIComponent(imdbId);
            var subtitles = [];
            var sources = [];
            function loadSubtitles() {
                return fetchSubtitles(imdbId, mediaType, query.seasonNumber, query.episodeNumber).then(function (list) {
                    subtitles = list;
                });
            }
            function loadVariants() {
                return runAll(sources, collectSourceVariants);
            }
            function readSources(payload) {
                sources = payload && Array.isArray(payload.sources)
                    ? payload.sources.filter(function (source) { return normalizeServerId(source && source.name); })
                    : [];
            }
            var work = IS_TV
                ? fetchJsonOrNull(sourcesUrl, HEADERS).then(function (payload) {
                    readSources(payload);
                    return loadVariants().then(function (variantGroups) {
                        var hasVariants = variantGroups.some(function (group) { return group && group.length; });
                        return (hasVariants ? loadSubtitles() : Promise.resolve()).then(function () { return variantGroups; });
                    });
                })
                : runAll([
                    function () {
                        return fetchJsonOrNull(sourcesUrl, HEADERS).then(function (payload) {
                            readSources(payload);
                            return loadVariants();
                        });
                    },
                    loadSubtitles
                ], function (task) { return task(); }).then(function (results) { return results[0] || []; });
            return work.then(function (variantGroups) {
                var allVariants = [].concat.apply([], variantGroups.map(function (group) { return group || []; }));
                var bestByServerAndHeight = {};
                allVariants.forEach(function (variant) {
                    var groupKey = variant.serverId + "|" + variant.height;
                    var current = bestByServerAndHeight[groupKey];
                    if (!current || variant.bandwidth > current.bandwidth) bestByServerAndHeight[groupKey] = variant;
                });
                var serverIds = Object.keys(SERVER_LABELS);
                var seenUrls = {};
                var sortedVariants = Object.keys(bestByServerAndHeight)
                    .map(function (groupKey, index) { return { variant: bestByServerAndHeight[groupKey], index: index }; })
                    .filter(function (entry) { return seenUrls[entry.variant.url] ? false : (seenUrls[entry.variant.url] = true); })
                    .sort(function (a, b) {
                        return b.variant.height - a.variant.height
                            || b.variant.bandwidth - a.variant.bandwidth
                            || serverIds.indexOf(a.variant.serverId) - serverIds.indexOf(b.variant.serverId)
                            || a.index - b.index;
                    })
                    .map(function (entry) { return entry.variant; });
                return sortedVariants.map(function (variant, index) {
                    var quality = formatQuality(variant.height);
                    var labelParts = ["Fli"];
                    if (variant.serverId !== "flicx") labelParts.push(SERVER_LABELS[variant.serverId]);
                    labelParts.push(quality);
                    var label = (IS_TV && mediaType === "tv" ? "" : buildBinaryPrefix(index)) + labelParts.join(" \u2022 ");
                    var stream = {
                        name: label,
                        title: label,
                        url: variant.url,
                        quality: quality,
                        headers: HEADERS
                    };
                    if (subtitles.length) stream.subtitles = subtitles;
                    return stream;
                });
            });
        })).then(null, function () { return []; });
    }).then(null, function () { return []; });
}

module.exports = { getStreams: getStreams };