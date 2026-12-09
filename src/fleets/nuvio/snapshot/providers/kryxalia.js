function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://vidly.pro";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Referer": BASE_URL + "/"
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

    function fetchText(url) {
        return Promise.resolve().then(function () {
            return fetch(url, { method: "GET", headers: HEADERS });
        }).then(function (response) {
            return response && response.ok ? response.text() : null;
        }).then(null, function () {
            return null;
        });
    }

    function buildPageUrl() {
        var id = String(tmdbId);
        if (!/^\d+$/.test(id)) return null;
        if (mediaType !== "movie" && mediaType !== "tv") return null;
        if (mediaType === "tv") {
            if (!(season > 0 && episode > 0)) return null;
            return BASE_URL + "/embed/tv/" + id + "/" + season + "/" + episode;
        }
        return BASE_URL + "/embed/movie/" + id;
    }

    function vidlyStreams(html) {
        if (!html || !html.trim()) return [];
        var text = html.replace(/\\\//g, "/")
            .replace(/\\u0026/g, "&")
            .replace(/\\u003d/g, "=")
            .replace(/\\u003f/g, "?");
        var matches = text.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/gi) || [];
        var seen = {};
        var out = [];
        matches.forEach(function (value) {
            var url = value.trim();
            if (url.indexOf("http") === 0 && !seen["$" + url]) {
                seen["$" + url] = true;
                out.push(url);
            }
        });
        return out;
    }

    function resolveUrl(base, ref) {
        if (/^https?:\/\//i.test(ref)) return ref;
        var originMatch = base.match(/^(https?:\/\/[^\/]+)/i);
        var origin = originMatch ? originMatch[1] : "";
        if (ref.charAt(0) === "/") return origin + ref;
        var clean = base.split("?")[0].split("#")[0];
        return clean.substring(0, clean.lastIndexOf("/") + 1) + ref;
    }

    function attr(line, name) {
        var match = line.match(new RegExp("(?:^|[,:])" + name + "=(\"[^\"]*\"|[^,]*)", "i"));
        return match ? match[1].replace(/^"|"$/g, "") : "";
    }

    function parseMaster(text, baseUrl) {
        if (!text || text.indexOf("#EXTM3U") === -1) return null;
        var lines = text.split(/\r?\n/);
        var height = 0;
        var subtitles = [];
        lines.forEach(function (line) {
            if (line.indexOf("#EXT-X-STREAM-INF") === 0) {
                var res = attr(line, "RESOLUTION").match(/^\d+x(\d+)$/i);
                if (res && Number(res[1]) > height) height = Number(res[1]);
            } else if (line.indexOf("#EXT-X-MEDIA") === 0) {
                var type = attr(line, "TYPE").toUpperCase();
                var name = attr(line, "NAME");
                var language = attr(line, "LANGUAGE");
                var uri = attr(line, "URI");
                var label = (name || language).replace(/^\s*\[\d+\]\s*/, "");
                if (type === "SUBTITLES" && uri) {
                    subtitles.push({
                        url: resolveUrl(baseUrl, uri),
                        language: label || "Unknown",
                        name: label || "Unknown"
                    });
                }
            }
        });
        return { height: height, subtitles: subtitles };
    }

    function returnStream(url, master) {
        var height = master ? master.height : 0;
        var result = {
            name: "Vidly \u2022 Multi-Dub",
            title: "Vidly \u2022 Multi-Dub",
            url: url,
            quality: height ? height + "p" : "1080p",
            type: "hls",
            headers: { "User-Agent": USER_AGENT, "Referer": BASE_URL + "/" },
            height: height
        };
        if (master && master.subtitles.length) result.subtitles = master.subtitles;
        return result;
    }

    var page = buildPageUrl();
    if (!page) return Promise.resolve([]);

    return fetchText(page).then(function (html) {
        return runAll(vidlyStreams(html).slice(0, 4), function (url) {
            return fetchText(url).then(function (text) {
                var master = parseMaster(text, url);
                var height = master ? master.height : 0;
                return height >= 1 && height <= 719 ? null : returnStream(url, master);
            });
        });
    }).then(function (streams) {
        return streams.map(function (stream, index) {
            return { stream: stream, index: index };
        }).filter(function (entry) {
            return entry.stream;
        }).sort(function (left, right) {
            return (right.stream.height - left.stream.height) || (left.index - right.index);
        }).map(function (entry) {
            delete entry.stream.height;
            return entry.stream;
        });
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };
