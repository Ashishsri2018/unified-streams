function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://vixsrc.to";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Accept": "*/*",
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


    function buildQuery(id, type, seasonValue, episodeValue) {
        var clean = String(id || "").trim().replace(/^tmdb:/i, "");
        var seasonNumber;
        var episodeNumber;
        if (!/^\d+$/.test(clean)) return null;
        if (type === "movie") return { id: clean, type: "movie" };
        if (type !== "tv" || seasonValue == null || episodeValue == null) return null;
        seasonNumber = parseInt(seasonValue, 10);
        episodeNumber = parseInt(episodeValue, 10);
        if (isNaN(seasonNumber) || isNaN(episodeNumber)) return null;
        return { id: clean, type: "tv", season: seasonNumber, episode: episodeNumber };
    }

    function fetchText(url) {
        return fetch(url, { headers: HEADERS }).then(function (res) {
            return res && res.ok ? res.text() : null;
        }).then(null, function () {
            return null;
        });
    }

    function fetchJson(url) {
        return fetch(url).then(function (res) {
            return res && res.ok ? res.json() : null;
        }).then(null, function () {
            return null;
        });
    }

    function parseJson(text) {
        try {
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    }

    function absUrl(uri, base) {
        if (!uri) return "";
        if (/^https?:\/\//i.test(uri)) return uri;
        var origin = (base.match(/^https?:\/\/[^\/]+/i) || [""])[0];
        if (uri.charAt(0) === "/") return origin + uri;
        return base.split("?")[0].replace(/[^\/]*$/, "") + uri;
    }

    function objectAt(source, start) {
        var depth = 0;
        var quote = "";
        for (var i = start; i < source.length; i++) {
            var ch = source.charAt(i);
            if (quote) {
                if (ch === "\\") i++;
                else if (ch === quote) quote = "";
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === "{") {
                depth++;
            } else if (ch === "}") {
                depth--;
                if (depth === 0) return source.slice(start, i + 1);
            }
        }
        return "";
    }

    function readLiterals(source) {
        var values = {};
        var pattern = /(?:"(\w+)"|'(\w+)'|\b(\w+))\s*:\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\d+)/g;
        var match;
        while ((match = pattern.exec(source)) !== null) {
            var raw = match[4];
            values[match[1] || match[2] || match[3]] = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
        }
        return values;
    }

    function extractMaster(html) {
        var assignment = /\bwindow\.masterPlaylist\s*=\s*\{/.exec(html);
        if (!assignment) return null;
        var master = objectAt(html, assignment.index + assignment[0].length - 1);
        var paramsMatch = /(?:\bparams|"params"|'params')\s*:\s*\{/.exec(master);
        if (!paramsMatch) return null;
        var block = objectAt(master, paramsMatch.index + paramsMatch[0].length - 1);
        var params = readLiterals(block);
        var fields = readLiterals(master.replace(block, "{}"));
        if (!fields.url || !params.token) return null;
        return { params: params, url: absUrl(fields.url, BASE_URL).split("#")[0] };
    }

    function normalizeMasterPath(url) {
        var q = url.indexOf("?");
        var path = q === -1 ? url : url.slice(0, q);
        var query = q === -1 ? "" : url.slice(q);
        if (!/\.m3u8$/i.test(path)) path = path.replace(/\/$/, "") + ".m3u8";
        return path + query;
    }

    function parseAttrs(line) {
        var out = {};
        var regex = /(?:^|,)([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
        var source = line.slice(line.indexOf(":") + 1);
        var match;
        while ((match = regex.exec(source)) !== null) {
            var value = match[2] || "";
            if (value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') value = value.slice(1, -1);
            out[match[1]] = value;
        }
        return out;
    }

    function parseMaster(text, masterUrl) {
        var lines = String(text || "").split(/\r?\n/);
        var variants = [];
        var subtitles = [];
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i].trim();
            if (line.indexOf("#EXT-X-MEDIA:") === 0) {
                var attrs = parseAttrs(line);
                if (attrs.TYPE === "SUBTITLES" && attrs.URI) {
                    subtitles.push({
                        url: absUrl(attrs.URI, masterUrl),
                        language: String(attrs.LANGUAGE || "und").toLowerCase(),
                        name: attrs.NAME || attrs.LANGUAGE || "Subtitle"
                    });
                }
            } else if (line.indexOf("#EXT-X-STREAM-INF:") === 0) {
                var info = parseAttrs(line);
                var resolution = String(info.RESOLUTION || "");
                var height = resolution.indexOf("x") !== -1 ? resolution.split("x")[1] : "0";
                variants.push({ height: parseInt(height, 10) || 0 });
            }
        }
        return { variants: variants, subtitles: subtitles };
    }

    function bestQuality(variants) {
        var height = 0;
        for (var i = 0; i < variants.length; i++) {
            if (variants[i].height > height) height = variants[i].height;
        }
        if (height >= 2160) return "2160p";
        if (height >= 1440) return "1440p";
        if (height >= 1080) return "1080p";
        if (height >= 720) return "720p";
        if (height >= 480) return "480p";
        if (height >= 360) return "360p";
        return "1080p";
    }

    function buildUrl(base, params) {
        var q = base.indexOf("?");
        var path = q === -1 ? base : base.slice(0, q);
        var existing = q === -1 ? [] : base.slice(q + 1).split("&").filter(Boolean);
        var keys = Object.keys(params).filter(function (k) {
            return params[k] !== "" && params[k] != null;
        });
        var retained = existing.filter(function (part) {
            return keys.indexOf(part.split("=")[0]) === -1;
        });
        var signed = keys.map(function (k) {
            return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
        });
        return path + "?" + retained.concat(signed).join("&");
    }

    function subtitleSegment(url) {
        return fetchText(url).then(function (text) {
            var match = text ? text.match(/(https?:\/\/[^\s#]+\.vtt[^\s#]*)/i) : null;
            return match ? match[1] : "";
        });
    }

    function resolveSubtitles(subtitles) {
        var preferred = [];
        for (var i = 0; i < subtitles.length && preferred.length < 12; i++) {
            var s = subtitles[i];
            if (/^(eng|en|spa|es|fre|fra|fr|ger|deu|de|ita|it|por|pt|tur|tr|hin|hi|ara|ar|rus|ru|jpn|ja|kor|ko|chi|zho|zh)/i.test(s.language) ||
                /english|spanish|french|german|italian|portuguese|turkish|hindi|arabic|russian|japanese|korean|chinese/i.test(s.name)) {
                preferred.push(s);
            }
        }
        return runAll(preferred, function (s) {
            return subtitleSegment(s.url).then(function (url) {
                return url ? { url: url, language: s.language, name: s.name, headers: HEADERS } : null;
            });
        }).then(function (rows) {
            return rows.filter(Boolean);
        });
    }

    function fetchDuration(query) {
        var suffix = "?api_key=" + TMDB_KEY + "&language=en-US";
        if (query.type !== "tv") {
            return fetchJson(TMDB_API + "/movie/" + query.id + suffix).then(function (data) {
                return data && data.runtime ? String(data.runtime) : "Variable";
            });
        }
        return fetchJson(TMDB_API + "/tv/" + query.id + "/season/" + query.season + "/episode/" + query.episode + suffix).then(function (ep) {
            if (ep && ep.runtime) return String(ep.runtime);
            return fetchJson(TMDB_API + "/tv/" + query.id + suffix).then(function (show) {
                if (show && show.episode_run_time && show.episode_run_time.length) return String(show.episode_run_time[0]);
                return "Variable";
            });
        });
    }

    function readPlayer(html) {
        var extracted = extractMaster(html);
        if (!extracted) return null;

        var params = extracted.params;
        if (/canPlayFHD\s*=\s*true/.test(html)) params.h = "1";

        var masterBase = normalizeMasterPath(extracted.url);

        var servers = [];
        var streamsMatch = html.match(/window\.streams\s*=\s*(\[[\s\S]*?\]);/);
        if (streamsMatch) servers = parseJson(streamsMatch[1]);
        if (!Array.isArray(servers)) servers = [];
        servers.unshift({ url: masterBase });

        var seen = Object.create(null);
        var unique = [];
        for (var i = 0; i < servers.length; i++) {
            var server = servers[i];
            if (!server || !server.url) continue;
            var url = absUrl(String(server.url), BASE_URL + "/");
            var key = url.split("?")[0];
            if (seen[key]) continue;
            seen[key] = true;
            unique.push({ url: url });
        }
        return { params: params, servers: unique, masterBase: masterBase };
    }

    function probe(server, params) {
        var masterUrl = buildUrl(server.url, params);
        return fetchText(masterUrl).then(function (master) {
            if (master === null || master.trim().indexOf("#EXTM3U") !== 0) return null;
            var parsed = parseMaster(master, masterUrl);
            return { url: masterUrl, quality: bestQuality(parsed.variants), subtitles: parsed.subtitles };
        });
    }

    function toStream(row, duration, subtitles) {
        var isHq = row.quality === "2160p" || row.url.indexOf("hevc") !== -1;
        var codec = isHq ? "HEVC" : "H.264";
        var audio = isHq ? "DD5.1" : "Stereo";
        var stream = {
            name: "VixSrc",
            title: "VixSrc",
            url: row.url,
            quality: row.quality + " \u2022 " + duration + " min\n" + codec + " \u2022 " + audio,
            type: "hls",
            headers: HEADERS
        };
        if (subtitles.length) stream.subtitles = subtitles;
        return stream;
    }

    function gather(html, query) {
        var player = readPlayer(html);
        if (!player) return Promise.resolve([]);
        return runAll(player.servers, function (server) {
            return probe(server, player.params);
        }).then(function (rows) {
            var valid = [];
            var pending = null;
            for (var i = 0; i < rows.length; i++) {
                if (!rows[i]) continue;
                valid.push(rows[i]);
                if (!pending && rows[i].subtitles.length) pending = rows[i].subtitles;
            }
            if (!valid.length) {
                valid.push({ url: buildUrl(player.masterBase, player.params), quality: "1080p" });
            }
            return runAll(["subtitles", "duration"], function (task) {
                if (task === "subtitles") return pending ? resolveSubtitles(pending) : [];
                return fetchDuration(query);
            }).then(function (extra) {
                var subtitles = extra[0] || [];
                var duration = extra[1] || "Variable";
                return valid.map(function (row) {
                    return toStream(row, duration, subtitles);
                });
            });
        });
    }

    try {
        var query = buildQuery(tmdbId, mediaType, season, episode);
        if (!query) return Promise.resolve([]);

        var apiUrl = query.type === "tv"
            ? BASE_URL + "/api/tv/" + encodeURIComponent(query.id) + "/" + query.season + "/" + query.episode + "?lang=it"
            : BASE_URL + "/api/movie/" + encodeURIComponent(query.id) + "?lang=it";

        return fetchText(apiUrl).then(function (text) {
            var data = parseJson(text);
            var src = data && data.src;
            if (!src) return [];
            return fetchText(absUrl(String(src), BASE_URL + "/")).then(function (html) {
                if (!html) return [];
                return gather(html, query);
            });
        }).then(null, function () {
            return [];
        });
    } catch (e) {
        return Promise.resolve([]);
    }
}

module.exports = { getStreams: getStreams };
