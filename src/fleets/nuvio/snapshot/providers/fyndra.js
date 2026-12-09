function getStreams(tmdbId, mediaType) {
    var BASE_URL = "https://fsharetv.co";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function returnNull() {
        return null;
    }

    function flattenArrays(arrays) {
        var flattened = [];
        var index;
        for (index = 0; index < arrays.length; index++) {
            if (arrays[index]) flattened = flattened.concat(arrays[index]);
        }
        return flattened;
    }

    function removeDuplicates(values) {
        return values.filter(function (value, index) {
            return values.indexOf(value) === index;
        });
    }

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

    function stableSort(items, compareFn) {
        return items.map(function (item, originalIndex) {
            return { item: item, originalIndex: originalIndex };
        }).sort(function (a, b) {
            return compareFn(a.item, b.item) || (a.originalIndex - b.originalIndex);
        }).map(function (wrapper) {
            return wrapper.item;
        });
    }

    function fetchText(url, headers) {
        return Promise.resolve().then(function () {
            return fetch(url, { method: "GET", headers: headers });
        }).then(function (response) {
            return response && response.ok ? response.text() : null;
        }).then(null, returnNull);
    }

    function fetchJson(url, headers) {
        return fetchText(url, headers).then(function (responseText) {
            return JSON.parse(responseText);
        }).then(null, returnNull);
    }

    function buildPageHeaders(referer) {
        return { "Referer": referer, "User-Agent": USER_AGENT };
    }

    function buildApiHeaders(referer) {
        return {
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Referer": referer,
            "User-Agent": USER_AGENT
        };
    }

    function parseMovieRequest(id, type) {
        if (!/^\d+$/.test(String(id))) return null;
        if (type !== "movie") return null;
        return { tmdbId: String(id) };
    }

    function toAbsoluteUrl(path) {
        if (!path) return "";
        if (/^https?:\/\//i.test(path)) return path;
        return BASE_URL + (path.charAt(0) === "/" ? "" : "/") + path;
    }

    function normalizeTitle(title) {
        return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }

    function fetchMovieMetadata(movieRequest) {
        var apiKey = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || ((typeof SCRAPER_SETTINGS !== "undefined" && SCRAPER_SETTINGS) || {}).tmdbKey || TMDB_KEY;
        var detailsUrl = TMDB_API + "/movie/" + movieRequest.tmdbId + "?api_key=" + apiKey;

        return fetchJson(detailsUrl).then(function (tmdbDetails) {
            var titles;
            var releaseYear;
            if (!tmdbDetails) return null;
            titles = removeDuplicates([tmdbDetails.title, tmdbDetails.original_title].map(function (title) {
                return title ? String(title).trim() : "";
            }).filter(Boolean));
            if (!titles.length) return null;
            releaseYear = parseInt(String(tmdbDetails.release_date || "").slice(0, 4), 10);
            return {
                titles: titles,
                releaseYear: isNaN(releaseYear) ? null : releaseYear,
                imdbId: tmdbDetails.imdb_id ? String(tmdbDetails.imdb_id) : ""
            };
        });
    }

    function searchMoviesByTitle(title) {
        var searchUrl = BASE_URL + "/api/movie/autocomplete-search?query=" + encodeURIComponent(title);
        return fetchJson(searchUrl, buildApiHeaders(BASE_URL + "/")).then(function (response) {
            var movies = response && response.data && Array.isArray(response.data.movies) ? response.data.movies : [];
            return movies.filter(function (movie) {
                return movie && movie.uri && movie.title;
            });
        });
    }

    function scoreMovieMatch(candidate, metadata) {
        var normalizedTitles = metadata.titles.map(normalizeTitle);
        var candidateYear = parseInt(candidate.year, 10);
        var yearDifference;
        if (metadata.imdbId && candidate.imdb_id === metadata.imdbId) return 100;
        if (normalizedTitles.indexOf(normalizeTitle(candidate.title)) < 0) return 0;
        if (metadata.releaseYear == null || isNaN(candidateYear)) return 1;
        yearDifference = Math.abs(candidateYear - metadata.releaseYear);
        if (yearDifference === 0) return 3;
        return yearDifference === 1 ? 2 : 0;
    }

    function findMoviePageUrl(metadata) {
        return runAll(metadata.titles, searchMoviesByTitle).then(function (searchResults) {
            var bestMatch = null;
            var bestScore = 0;
            flattenArrays(searchResults).forEach(function (candidate) {
                var score = scoreMovieMatch(candidate, metadata);
                if (score > bestScore) {
                    bestScore = score;
                    bestMatch = candidate;
                }
            });
            return bestMatch ? toAbsoluteUrl(bestMatch.uri) : null;
        });
    }

    function extractFileIds(pageHtml) {
        var setSourcePattern = /Movie\.setSource\(\s*'([^']+)'/g;
        var fileIds = [];
        var match;
        while ((match = setSourcePattern.exec(pageHtml)) !== null) {
            if (fileIds.indexOf(match[1]) < 0) fileIds.push(match[1]);
        }
        return fileIds.slice(0, 2);
    }

    function collectFileSources(file) {
        var sources = [].concat(file.sources || []);
        (file.alternatives || []).filter(Array.isArray).forEach(function (alternativeSources) {
            sources = sources.concat(alternativeSources);
        });
        return sources;
    }

    function resolveQualityLabel(source) {
        var label = String(source.label || "").trim();
        if (label && !/^unknown$/i.test(label)) return label;
        return source.quality ? source.quality + "p" : "Auto";
    }

    function parseResolution(text) {
        if (/4k|uhd/i.test(String(text))) return 2160;
        return parseInt(text, 10) || 0;
    }

    function toQualityRank(resolution) {
        if (resolution >= 2160) return 5;
        if (resolution >= 1080) return 4;
        if (resolution >= 720) return 3;
        if (resolution >= 480) return 2;
        if (resolution >= 360) return 1;
        return 0;
    }

    function buildSortTag(rank) {
        var binary = Math.max(0, 5 - rank).toString(2);
        while (binary.length < 20) binary = "0" + binary;
        return binary.split("").map(function (bit) {
            return bit === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function toStreamEntry(source) {
        var qualityLabel = resolveQualityLabel(source);
        var resolution = parseResolution(source.quality || qualityLabel);
        return {
            title: "FshareTV • " + qualityLabel,
            url: toAbsoluteUrl(source.src),
            quality: resolution >= 2160 ? "2160p" : resolution ? resolution + "p" : qualityLabel,
            resolution: resolution,
            rank: toQualityRank(resolution),
            isBackup: source.storage === "__backup"
        };
    }

    function fetchStreamEntries(fileId, pageUrl) {
        var sourceUrl = BASE_URL + "/api/file/" + fileId + "/source";
        return fetchJson(sourceUrl, buildApiHeaders(pageUrl)).then(function (response) {
            var file = response && response.data && response.data.file ? response.data.file : null;
            if (!file) return [];
            return collectFileSources(file).filter(function (source) {
                return source
                    && typeof source.src === "string"
                    && source.src
                    && !/youtube/i.test(source.type || "")
                    && !/youtube\.com/.test(source.src);
            }).map(toStreamEntry);
        });
    }

    function selectBestEntries(entries) {
        var seenUrls = {};
        var uniqueEntries = entries.filter(function (entry) {
            if (seenUrls["$" + entry.url]) return false;
            seenUrls["$" + entry.url] = true;
            return true;
        });
        var byQualityDescending = function (a, b) {
            return (b.rank - a.rank) || (b.resolution - a.resolution);
        };
        var primaryEntries = stableSort(uniqueEntries.filter(function (entry) {
            return !entry.isBackup;
        }), byQualityDescending);
        var backupEntries = stableSort(uniqueEntries.filter(function (entry) {
            return entry.isBackup;
        }), byQualityDescending);
        return primaryEntries.length ? primaryEntries : backupEntries;
    }

    function toStream(entry) {
        var sortTag = buildSortTag(entry.rank);
        return {
            name: sortTag + entry.title,
            title: sortTag + entry.title,
            url: entry.url,
            quality: entry.quality,
            headers: buildPageHeaders(BASE_URL + "/")
        };
    }

    function collectStreams(pageUrl) {
        return fetchText(pageUrl, buildPageHeaders(BASE_URL + "/")).then(function (pageHtml) {
            if (pageHtml === null) return [];
            return runAll(extractFileIds(pageHtml), function (fileId) {
                return fetchStreamEntries(fileId, pageUrl);
            }).then(function (entryGroups) {
                return selectBestEntries(flattenArrays(entryGroups)).map(toStream);
            });
        });
    }

    var movieRequest = parseMovieRequest(tmdbId, mediaType);
    if (!movieRequest) return Promise.resolve([]);

    return fetchMovieMetadata(movieRequest).then(function (metadata) {
        return metadata ? findMoviePageUrl(metadata) : null;
    }).then(function (pageUrl) {
        return pageUrl ? collectStreams(pageUrl) : [];
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };