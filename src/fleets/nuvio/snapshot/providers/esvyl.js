function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://vidbolt.xyz";
    var API_BASE = BASE_URL + "/api/resolve";
    var REFERER = BASE_URL + "/";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var SERVERS = ["callisto", "dracula", "luna", "orion", "quantum", "stray", "vega"];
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

    function runChain(list, fn) {
        if (!IS_TV || !list.length) return runAll(list, fn);
        return Promise.resolve().then(function () { return fn(list[0]); }).then(function (first) {
            if (first === null) return [null];
            return runAll(list.slice(1), fn).then(function (rest) { return [first].concat(rest); });
        }, function () { return [null]; });
    }

    function isValidRequest() {
        if (!/^\d+$/.test(String(tmdbId))) return false;
        if (mediaType !== "movie" && mediaType !== "tv") return false;
        if (mediaType === "tv" && (season == null || episode == null)) return false;
        return true;
    }

    function buildEmbedUrl() {
        return mediaType === "tv"
            ? BASE_URL + "/embed/tv/" + tmdbId + "/" + season + "/" + episode
            : BASE_URL + "/embed/movie/" + tmdbId;
    }

    function buildQuery() {
        var query = "type=" + mediaType + "&id=" + tmdbId;
        if (mediaType === "tv") query += "&season=" + season + "&episode=" + episode;
        return query + "&hevc=0";
    }

    function fetchToken(embedUrl) {
        return Promise.resolve()
            .then(function () {
                return fetch(embedUrl, {
                    headers: { "User-Agent": USER_AGENT, Referer: REFERER, Accept: "text/html,*/*" }
                });
            })
            .then(function (response) { return response && response.ok ? response.text() : ""; })
            .then(function (html) {
                var m = /window\.__vbTok\s*=\s*["']([^"']+)["']/.exec(html || "");
                return m ? m[1] : null;
            })
            .then(null, function () { return null; });
    }

    function normalizeQuality(rawQuality) {
        var value = String(rawQuality || "").trim().toLowerCase();
        if (/2160|4k|uhd/.test(value)) return "2160p";
        if (/1080|fhd/.test(value)) return "1080p";
        return null;
    }

    function getQualityRank(quality) {
        return quality === "2160p" ? 5 : 3;
    }

    function formatLanguageLabel(language) {
        var trimmed = String(language || "").trim();
        switch (trimmed.toLowerCase()) {
            case "arabic sub":
                return "Arabic [Sub]";
            case "latin american spanish":
                return "Espa\u00f1ol [Latino]";
            case "brazilian portuguese":
                return "Portugu\u00eas [Brasil]";
            default:
                return trimmed;
        }
    }

    function isEnglishLabel(label) {
        return /english|original/i.test(String(label || ""));
    }

    function hasEnglishAudio(candidate) {
        if (isEnglishLabel(candidate.language)) return true;
        if (candidate.language !== "Multi") return false;
        var i;
        for (i = 0; i < candidate.audioNames.length; i++) {
            if (isEnglishLabel(candidate.audioNames[i])) return true;
        }
        return false;
    }

    function buildSortTag(rank) {
        var bits = Math.max(0, 11099 - rank).toString(2);
        while (bits.length < 20) bits = "0" + bits;
        return bits.split("").map(function (bit) {
            return bit === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function capitalize(text) {
        return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
    }

    function parseMasterAudioNames(masterPlaylist) {
        var names = [];
        if (!masterPlaylist || typeof masterPlaylist !== "string") return names;
        var mediaTagPattern = /#EXT-X-MEDIA:TYPE=AUDIO([^\n]*)/g;
        var match;
        while ((match = mediaTagPattern.exec(masterPlaylist)) !== null) {
            var nameMatch = match[1].match(/NAME="([^"]+)"/);
            if (nameMatch && names.indexOf(nameMatch[1]) === -1) names.push(nameMatch[1]);
        }
        return names;
    }

    function extractSources(payload) {
        var sources = payload && payload.stream && payload.stream.sources;
        if (!Array.isArray(sources)) return [];
        return sources.filter(function (source) {
            return source && typeof source.url === "string" && source.url;
        });
    }

    function fetchResolve(query, token, embedUrl) {
        return Promise.resolve()
            .then(function () {
                return fetch(API_BASE + "?" + query, {
                    headers: {
                        "User-Agent": USER_AGENT,
                        "Accept": "*/*",
                        "Referer": embedUrl,
                        "x-vb-token": token,
                        "sec-fetch-site": "same-origin",
                        "sec-fetch-mode": "cors",
                        "sec-fetch-dest": "empty"
                    }
                });
            })
            .then(function (response) { return response && response.ok ? response.json() : null; })
            .then(null, function () { return null; });
    }

    function collectCandidates(responses) {
        var seenUrls = Object.create(null);
        var candidates = [];
        var i;
        var j;

        for (i = 0; i < responses.length; i++) {
            var payload = responses[i];
            if (!payload) continue;
            var server = payload.stream && payload.stream.server
                ? String(payload.stream.server).trim()
                : "";
            var sources = extractSources(payload);

            for (j = 0; j < sources.length; j++) {
                var source = sources[j];
                if (seenUrls[source.url]) continue;
                var quality = normalizeQuality(source.quality || source.name);
                if (!quality) continue;
                seenUrls[source.url] = true;

                var audioNames = parseMasterAudioNames(source.master);
                var language = String(source.language || "").trim();
                if (!language && audioNames.length === 1) language = audioNames[0];
                if (!language && audioNames.length > 1) language = "Multi";

                candidates.push({
                    url: source.url,
                    quality: quality,
                    language: formatLanguageLabel(language),
                    audioNames: audioNames,
                    server: server,
                    isMp4: String(source.kind || "hls").toLowerCase() === "mp4",
                    order: candidates.length
                });
            }
        }

        return candidates;
    }

    function rankCandidates(candidates) {
        candidates.forEach(function (candidate) {
            var score = (hasEnglishAudio(candidate) ? 100 : 0) + Math.round(getQualityRank(candidate.quality) * 2);
            candidate.rank = score * 100 + (99 - Math.min(candidate.order, 99));
        });
        return candidates.sort(function (a, b) { return b.rank - a.rank; });
    }

    function limitPerLanguage(candidates) {
        var countByLanguage = Object.create(null);
        return candidates.filter(function (candidate) {
            countByLanguage[candidate.language] = (countByLanguage[candidate.language] || 0) + 1;
            return countByLanguage[candidate.language] <= 2;
        });
    }

    function toStream(candidate) {
        var labelParts = ["VidBolt"];
        if (candidate.server) labelParts.push(capitalize(candidate.server));
        if (candidate.language) labelParts.push(candidate.language);
        var label = (IS_TV && mediaType === "tv" ? "" : buildSortTag(candidate.rank)) + labelParts.join(" \u2022 ");

        var stream = {
            name: label,
            title: label,
            url: candidate.url,
            quality: candidate.quality,
            headers: { Referer: REFERER, "User-Agent": USER_AGENT }
        };
        if (!candidate.isMp4) stream.type = "hls";
        return stream;
    }

    if (!isValidRequest()) return Promise.resolve([]);

    var embedUrl = buildEmbedUrl();
    var query = buildQuery();
    var serverOptions = [""].concat(SERVERS);

    return fetchToken(embedUrl)
        .then(function (token) {
            if (!token) return [];
            return runChain(serverOptions, function (server) {
                return fetchResolve(server ? query + "&prefer=" + server : query, token, embedUrl);
            });
        })
        .then(function (responses) {
            var candidates = collectCandidates(responses);
            if (!candidates.length) return [];
            return limitPerLanguage(rankCandidates(candidates)).slice(0, 10).map(toStream);
        })
        .then(null, function () { return []; });
}

module.exports = { getStreams: getStreams };