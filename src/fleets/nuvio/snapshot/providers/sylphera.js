function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://cno.to";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Referer": BASE_URL + "/",
        "Accept": "*/*",
        "Sec-Fetch-Site": "same-origin"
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

    function fetchText(url, headers) {
        return Promise.resolve().then(function () {
            return fetch(url, { headers: headers });
        }).then(function (response) {
            if (!response || !response.ok) return null;
            return response.text().then(function (body) {
                return { body: body, finalUrl: response.url || url };
            });
        }).then(null, function () {
            return null;
        });
    }

    function fetchJson(url, headers) {
        return fetchText(url, headers).then(function (result) {
            return result ? JSON.parse(result.body) : null;
        }).then(null, function () {
            return null;
        });
    }

    function fetchTmdbMetadata(id, type) {
        var url = TMDB_API + "/" + type + "/" + id + "?api_key=" + TMDB_KEY;
        return fetchJson(url, { "User-Agent": USER_AGENT }).then(function (payload) {
            if (!payload || !payload.id) return null;
            return {
                title: payload.title || payload.name || "",
                year: parseInt((payload.release_date || payload.first_air_date || "").slice(0, 4), 10) || 0
            };
        });
    }

    function normalizeTitle(title) {
        return String(title || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/^\s+|\s+$/g, "");
    }

    function matchesExpectedMedia(siteEntry, tmdbMetadata, id) {
        if (!siteEntry || String(siteEntry.id) !== String(id)) return false;
        if (tmdbMetadata && tmdbMetadata.title) {
            if (normalizeTitle(siteEntry.title) !== normalizeTitle(tmdbMetadata.title)) return false;
            var siteYear = parseInt(siteEntry.year, 10) || 0;
            if (tmdbMetadata.year && siteYear && Math.abs(siteYear - tmdbMetadata.year) > 1) return false;
        }
        return true;
    }

    function resolveUrl(baseUrl, reference) {
        if (/^https?:\/\//i.test(reference)) return reference;
        var baseMatch = baseUrl.match(/^(https?:\/\/[^\/?#]+)([^?#]*)/i);
        if (!baseMatch) return reference;
        if (reference.indexOf("//") === 0) return baseUrl.split(":")[0] + ":" + reference;
        if (reference.charAt(0) === "/") return baseMatch[1] + reference;
        return baseMatch[1] + baseMatch[2].replace(/[^\/]*$/, "") + reference;
    }

    function findVariantUri(lines, index) {
        var i;
        var candidate;
        for (i = index + 1; i < lines.length; i++) {
            candidate = lines[i].replace(/^\s+|\s+$/g, "");
            if (candidate && candidate.charAt(0) !== "#") return candidate;
        }
        return null;
    }

    function selectVariant(variants, quality, predicate) {
        var i;
        for (i = 0; i < variants.length; i++) {
            if (predicate(variants[i])) return [{ url: variants[i].url, quality: quality }];
        }
        return [];
    }

    function parseHlsVariants(playlistText, playlistUrl) {
        if (!playlistText || playlistText.indexOf("#EXT-X-STREAM-INF") === -1) return [];

        var lines = playlistText.split(/\r?\n/);
        var variants = [];
        lines.forEach(function (line, index) {
            var resolutionMatch = /RESOLUTION=\d+x(\d+)/i.exec(line);
            var variantUri = resolutionMatch && findVariantUri(lines, index);
            if (variantUri) {
                variants.push({
                    url: resolveUrl(playlistUrl, variantUri),
                    height: parseInt(resolutionMatch[1], 10) || 0
                });
            }
        });

        if (variants.length === 1) {
            var pathMatch = /^(.*\/)(\d{3,4})x(\d{3,4})\/([^\/?#]+)(\?.*)?$/.exec(variants[0].url);
            if (pathMatch) {
                var query = pathMatch[5] || "";
                return [["3840x2160", "2160p"], ["1920x1080", "1080p"]].map(function (pair) {
                    return {
                        url: pathMatch[1] + pair[0] + "/" + pathMatch[4] + query,
                        quality: pair[1]
                    };
                });
            }
        }

        return selectVariant(variants, "2160p", function (variant) {
            return variant.height >= 2100;
        }).concat(selectVariant(variants, "1080p", function (variant) {
            return variant.height >= 1000 && variant.height < 1400;
        }));
    }

    function fetchMasterStreams(masterUrl) {
        return fetchText(masterUrl, HEADERS).then(function (playlist) {
            if (!playlist) return [];
            return parseHlsVariants(playlist.body, playlist.finalUrl).map(function (variant) {
                var label = (IS_TV && mediaType === "tv" ? "" : variant.quality === "2160p" ? "\u200B" : "\uFEFF") + "Cno \u2022 " + variant.quality;
                return {
                    name: label,
                    title: label,
                    url: variant.url,
                    quality: variant.quality,
                    type: "hls",
                    headers: {
                        "User-Agent": USER_AGENT,
                        "Referer": BASE_URL + "/"
                    }
                };
            });
        });
    }

    function fetchAllMasterStreams(masterUrls) {
        return runAll(masterUrls, fetchMasterStreams).then(function (streamGroups) {
            var merged = [];
            streamGroups.forEach(function (group) {
                merged = merged.concat(group || []);
            });
            return merged;
        });
    }

    function buildQuery() {
        var isTvShow = mediaType === "tv";
        if (!/^\d+$/.test(String(tmdbId)) || (!isTvShow && mediaType !== "movie")) return null;
        if (isTvShow) {
            if (season == null || episode == null) return null;
            if (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode))) return null;
        }
        return {
            isTvShow: isTvShow,
            mediaPath: (isTvShow ? "tv/" : "movie/") + tmdbId,
            episodeSuffix: isTvShow ? "/" + season + "/" + episode : ""
        };
    }

    function dedupeAndSort(streams) {
        var seenUrls = Object.create(null);
        var unique = [];
        streams.forEach(function (stream) {
            if (seenUrls[stream.url]) return;
            seenUrls[stream.url] = true;
            unique.push({ stream: stream, index: unique.length, rank: stream.quality === "2160p" ? 1 : 0 });
        });
        unique.sort(function (a, b) {
            return (b.rank - a.rank) || (a.index - b.index);
        });
        return unique.map(function (entry) {
            return entry.stream;
        });
    }

    var query = buildQuery();
    if (!query) return Promise.resolve([]);

    return runAll(query.isTvShow ? [1, 0, 2] : [1, 0], function (step) {
        if (step === 0) return fetchTmdbMetadata(tmdbId, mediaType);
        if (step === 1) return fetchJson(BASE_URL + "/api/" + query.mediaPath + (query.isTvShow ? "/episode" + query.episodeSuffix : ""), HEADERS);
        return fetchJson(BASE_URL + "/api/" + query.mediaPath, HEADERS);
    }).then(function (results) {
        var mediaDetail = results[0];
        var tmdbMetadata = results[1];
        var showDetail = results[2] || null;
        var showUnverified = IS_TV && query.isTvShow && !showDetail && !!mediaDetail;
        if (!showUnverified && !matchesExpectedMedia(query.isTvShow ? showDetail : mediaDetail, tmdbMetadata, tmdbId)) return [];

        var sources = mediaDetail && Array.isArray(mediaDetail.sources) ? mediaDetail.sources : [];
        var masterUrls = sources.filter(function (source) {
            return source && source.kind === "hls" && source.url;
        }).map(function (source) {
            return resolveUrl(BASE_URL + "/", source.url);
        });

        return fetchAllMasterStreams(masterUrls).then(function (streams) {
            if (streams.length) return streams;
            return fetchAllMasterStreams([18, 19, 20, 21, 22, 23].map(function (serverId) {
                return BASE_URL + "/api/s/" + serverId + "/" + query.mediaPath + query.episodeSuffix + "?v=3";
            }));
        }).then(dedupeAndSort);
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };