function getStreams(tmdbId, mediaType, season, episode) {
    var PROVIDER = "SweetFox";
    var VO_API = "https://api.eclipsia-nouveau.workers.dev";
    var PF_API = "https://punkflix.net";
    var VQ_API = "https://q.vidgold.vip";
    var PF_ORIGIN = "https://player.cinezo.live";
    var VQ_ORIGIN = "https://player.vidqueen.st";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var SORT = { "2160p": 4, "1440p": 3, "1080p": 2, "720p": 1 };

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function sortTag(q) {
        var bin = (4 - (SORT[q] || 0)).toString(2);
        while (bin.length < 20) bin = "0" + bin;
        return bin.replace(/./g, function (b) {
            return b === "1" ? "\uFEFF" : "\u200B";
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

    function runChain(list, fn) {
        if (!IS_TV || !list.length) return runAll(list, fn);
        return Promise.resolve().then(function () { return fn(list[0]); }).then(function (first) {
            if (first === null) return [null];
            return runAll(list.slice(1), fn).then(function (rest) { return [first].concat(rest); });
        }, function () { return [null]; });
    }

    function safe(fn) {
        return Promise.resolve().then(fn).then(null, function () {
            return [];
        });
    }

    function fetchJson(url, headers) {
        return fetch(url, { headers: headers })
            .then(function (r) {
                return r.ok ? r.json() : null;
            })
            .then(null, function () {
                return null;
            });
    }

    function qualityOf(res) {
        var m = /^(\d+)x(\d+)$/.exec(res || "");
        if (!m) return "1080p";
        var w = +m[1];
        var h = +m[2];
        if (h >= 2000 || w >= 3600) return "2160p";
        if (h >= 1300 || w >= 2400) return "1440p";
        if (w >= 1800) return "1080p";
        if (w >= 1200) return "720p";
        return w >= 700 ? "480p" : "360p";
    }

    function absUrl(base, rel) {
        if (/^https?:/.test(rel)) return rel;
        if (rel.indexOf("//") === 0) return base.split("//")[0] + rel;
        if (rel.charAt(0) === "/") return /^https?:\/\/[^\/?#]+/.exec(base)[0] + rel;
        return base.replace(/[?#].*$/, "").replace(/[^\/]*$/, "") + rel;
    }

    function withAccept(headers) {
        var out = {};
        for (var k in headers) out[k] = headers[k];
        out.Accept = "*/*";
        return out;
    }

    function createStream(source, url, quality, headers, subtitles) {
        var label = (IS_TV && mediaType === "tv" ? "" : sortTag(quality)) + PROVIDER + " \u2022 " + source;
        var stream = {
            name: label,
            title: label,
            url: url,
            quality: quality,
            headers: headers
        };
        if (subtitles && subtitles.length) stream.subtitles = subtitles;
        return stream;
    }

    function fetchVidout(id, isTv, s, e) {
        return fetchJson(VO_API + "/" + (isTv ? "tv/" + id + "/" + s + "/" + e : "movie/" + id)).then(function (data) {
            if (!data || !data.url) return [];
            var subtitles = (data.subtitles || []).map(function (x) {
                return { url: x.url, language: x.language };
            });
            return [createStream("VidOut", data.url, "1080p", { Referer: VO_API + "/" }, subtitles)];
        });
    }

    function fetchPunkflix(id, isTv, s, e) {
        var source = "Cinezo \u2022 PunkFlix";
        var headers = { "User-Agent": USER_AGENT, Referer: PF_ORIGIN + "/", Origin: PF_ORIGIN };
        return fetchJson(PF_API + "/" + (isTv ? "tv/" + id + "/" + s + "/" + e : "movie/" + id) + ".json", withAccept(headers)).then(function (data) {
            var hls = data && data.stream && (data.stream.hls || data.stream.original);
            if (!hls) return [];
            var fallback = [createStream(source, hls, qualityOf(data.quality && data.quality.resolution), headers)];
            return fetch(hls, { headers: headers })
                .then(null, function () {
                    return null;
                })
                .then(function (res) {
                    var base = (res && res.url) || hls;
                    return (res && res.ok ? res.text() : Promise.resolve("")).then(function (text) {
                        var re = /#EXT-X-STREAM-INF:([^\r\n]*)\r?\n([^\r\n#][^\r\n]*)/g;
                        var best = {};
                        var order = [];
                        var m;
                        while ((m = re.exec(text)) !== null) {
                            var q = qualityOf((/RESOLUTION=(\d+x\d+)/.exec(m[1]) || [])[1]);
                            var bw = +(/BANDWIDTH=(\d+)/.exec(m[1]) || [0, 0])[1];
                            if (best[q] === undefined) {
                                order.push(q);
                                best[q] = { bw: bw, attrs: m[1], url: absUrl(base, m[2].trim()) };
                            } else if (bw > best[q].bw) {
                                best[q] = { bw: bw, attrs: m[1], url: absUrl(base, m[2].trim()) };
                            }
                        }
                        var top = ["2160p", "1440p", "1080p", "720p", "480p", "360p"].filter(function (k) {
                            return best[k] !== undefined;
                        })[0];
                        var separate = order.some(function (k) {
                            return /(AUDIO|SUBTITLES)="/.test(best[k].attrs);
                        });
                        if (order.length && (order.length === 1 || separate)) return [createStream(source, hls, top, headers)];
                        return order.length
                            ? order.map(function (k) {
                                return createStream(source, best[k].url, k, headers);
                            })
                            : fallback;
                    });
                });
        });
    }

    function fetchVidqueen(id, isTv, s, e) {
        var servers = [
            { key: "s1", name: "Bloodstone" },
            { key: "s7", name: "Amethyst" }
        ];
        return runChain(
            servers,
            function (server) {
                return fetchJson(
                    VQ_API + "/" + (isTv ? "tv?id=" + id + "&season=" + s + "&episode=" + e : "movie?id=" + id) + "&mode=json&sources=" + server.key,
                    {
                        "User-Agent": USER_AGENT,
                        Accept: "*/*",
                        "Accept-Language": "en-US,en;q=0.9",
                        "Sec-Fetch-Site": "cross-site",
                        "Sec-Fetch-Mode": "cors",
                        "Sec-Fetch-Dest": "empty",
                        Origin: VQ_ORIGIN,
                        Referer: VQ_ORIGIN + "/"
                    }
                ).then(function (data) {
                    if (!data) return null;
                    var src = data.source;
                    return src && src.url
                        ? [
                            createStream("VidQueen \u2022 " + (src.label || server.name), src.url, "1080p", {
                                "User-Agent": USER_AGENT,
                                Origin: VQ_ORIGIN,
                                Referer: VQ_ORIGIN + "/"
                            })
                        ]
                        : [];
                });
            }
        ).then(function (lists) {
            return lists.reduce(function (a, b) {
                return a.concat(b || []);
            }, []);
        });
    }

    function buildQuery() {
        var id = String(tmdbId);
        if (!/^\d+$/.test(id)) return null;
        if (mediaType !== "movie" && mediaType !== "tv") return null;
        if (mediaType === "movie") return { id: id, isTv: false, s: season, e: episode };
        if (season == null || episode == null) return null;
        if (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode))) return null;
        return { id: id, isTv: true, s: season, e: episode };
    }

    var query = buildQuery();
    if (!query) return Promise.resolve([]);

    return runAll([fetchPunkflix, fetchVidout, fetchVidqueen], function (f) {
        return safe(function () {
            return f(query.id, query.isTv, query.s, query.e);
        });
    })
        .then(function (results) {
            var seen = [];
            var out = [];
            results
                .reduce(function (a, b) {
                    return a.concat(b || []);
                }, [])
                .forEach(function (stream) {
                    if (seen.indexOf(stream.url) < 0) {
                        seen.push(stream.url);
                        out.push(stream);
                    }
                });
            return out
                .map(function (stream, index) { return { stream: stream, index: index }; })
                .sort(function (a, b) { return ((SORT[b.stream.quality] || 0) - (SORT[a.stream.quality] || 0)) || (a.index - b.index); })
                .map(function (entry) { return entry.stream; });
        })
        .then(null, function () {
            return [];
        });
}

module.exports = { getStreams: getStreams };