function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://mapple.fun";
    var DSKTP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var MBILE_UA = "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var SERVERS = [
        { name: "Zeus", source: "mapple" },
        { name: "Aphrodite", key: "s6" },
        { name: "Hephaestus", key: "s15" },
        { name: "Prometheus", source: "s10" },
        { name: "Poseidon", source: "s25" },
        { name: "Atlas", key: "s1" },
    ];
    var SHA256_K = new Int32Array([
        1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748, 2870763221,
        3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206, 2614888103, 3248222580,
        3835390401, 4022224774, 264347078, 604807628, 770255983, 1249150122, 1555081692, 1996064986,
        2554220882, 2821834349, 2952996808, 3210313671, 3336571891, 3584528711, 113926993, 338241895,
        666307205, 773529912, 1294757372, 1396182291, 1695183700, 1986661051, 2177026350, 2456956037,
        2730485921, 2820302411, 3259730800, 3345764771, 3516065817, 3600352804, 4094571909, 275423344,
        430227734, 506948616, 659060556, 883997877, 958139571, 1322822218, 1537002063, 1747873779,
        1955562222, 2024104815, 2227730452, 2361852424, 2428436474, 2756734187, 3204031479, 3329325298
    ]);
    var SHA256_IS = new Int32Array([
        1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225
    ]);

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

    function sha256Compress(state, schedule, data, offset) {
        var i, pos, a, b, c, d, e, f, g, h, temp1, sum0, sum1, choice, majority, w15, w2;
        for (i = 0; i < 16; i++) {
            pos = offset + i * 4;
            schedule[i] = (data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3];
        }
        for (i = 16; i < 64; i++) {
            w15 = schedule[i - 15];
            w2 = schedule[i - 2];
            schedule[i] = (schedule[i - 16] + (((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)) +
                schedule[i - 7] + (((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10))) | 0;
        }
        a = state[0]; b = state[1]; c = state[2]; d = state[3];
        e = state[4]; f = state[5]; g = state[6]; h = state[7];
        for (i = 0; i < 64; i += 8) {
            sum1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)));
            choice = (e & f) ^ (~e & g);
            temp1 = (h + sum1 + choice + SHA256_K[i + 0] + schedule[i + 0]) | 0;
            sum0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)));
            majority = (a & b) ^ (a & c) ^ (b & c);
            d = (d + temp1) | 0;
            h = (temp1 + sum0 + majority) | 0;

            sum1 = (((d >>> 6) | (d << 26)) ^ ((d >>> 11) | (d << 21)) ^ ((d >>> 25) | (d << 7)));
            choice = (d & e) ^ (~d & f);
            temp1 = (g + sum1 + choice + SHA256_K[i + 1] + schedule[i + 1]) | 0;
            sum0 = (((h >>> 2) | (h << 30)) ^ ((h >>> 13) | (h << 19)) ^ ((h >>> 22) | (h << 10)));
            majority = (h & a) ^ (h & b) ^ (a & b);
            c = (c + temp1) | 0;
            g = (temp1 + sum0 + majority) | 0;

            sum1 = (((c >>> 6) | (c << 26)) ^ ((c >>> 11) | (c << 21)) ^ ((c >>> 25) | (c << 7)));
            choice = (c & d) ^ (~c & e);
            temp1 = (f + sum1 + choice + SHA256_K[i + 2] + schedule[i + 2]) | 0;
            sum0 = (((g >>> 2) | (g << 30)) ^ ((g >>> 13) | (g << 19)) ^ ((g >>> 22) | (g << 10)));
            majority = (g & h) ^ (g & a) ^ (h & a);
            b = (b + temp1) | 0;
            f = (temp1 + sum0 + majority) | 0;

            sum1 = (((b >>> 6) | (b << 26)) ^ ((b >>> 11) | (b << 21)) ^ ((b >>> 25) | (b << 7)));
            choice = (b & c) ^ (~b & d);
            temp1 = (e + sum1 + choice + SHA256_K[i + 3] + schedule[i + 3]) | 0;
            sum0 = (((f >>> 2) | (f << 30)) ^ ((f >>> 13) | (f << 19)) ^ ((f >>> 22) | (f << 10)));
            majority = (f & g) ^ (f & h) ^ (g & h);
            a = (a + temp1) | 0;
            e = (temp1 + sum0 + majority) | 0;

            sum1 = (((a >>> 6) | (a << 26)) ^ ((a >>> 11) | (a << 21)) ^ ((a >>> 25) | (a << 7)));
            choice = (a & b) ^ (~a & c);
            temp1 = (d + sum1 + choice + SHA256_K[i + 4] + schedule[i + 4]) | 0;
            sum0 = (((e >>> 2) | (e << 30)) ^ ((e >>> 13) | (e << 19)) ^ ((e >>> 22) | (e << 10)));
            majority = (e & f) ^ (e & g) ^ (f & g);
            h = (h + temp1) | 0;
            d = (temp1 + sum0 + majority) | 0;

            sum1 = (((h >>> 6) | (h << 26)) ^ ((h >>> 11) | (h << 21)) ^ ((h >>> 25) | (h << 7)));
            choice = (h & a) ^ (~h & b);
            temp1 = (c + sum1 + choice + SHA256_K[i + 5] + schedule[i + 5]) | 0;
            sum0 = (((d >>> 2) | (d << 30)) ^ ((d >>> 13) | (d << 19)) ^ ((d >>> 22) | (d << 10)));
            majority = (d & e) ^ (d & f) ^ (e & f);
            g = (g + temp1) | 0;
            c = (temp1 + sum0 + majority) | 0;

            sum1 = (((g >>> 6) | (g << 26)) ^ ((g >>> 11) | (g << 21)) ^ ((g >>> 25) | (g << 7)));
            choice = (g & h) ^ (~g & a);
            temp1 = (b + sum1 + choice + SHA256_K[i + 6] + schedule[i + 6]) | 0;
            sum0 = (((c >>> 2) | (c << 30)) ^ ((c >>> 13) | (c << 19)) ^ ((c >>> 22) | (c << 10)));
            majority = (c & d) ^ (c & e) ^ (d & e);
            f = (f + temp1) | 0;
            b = (temp1 + sum0 + majority) | 0;

            sum1 = (((f >>> 6) | (f << 26)) ^ ((f >>> 11) | (f << 21)) ^ ((f >>> 25) | (f << 7)));
            choice = (f & g) ^ (~f & h);
            temp1 = (a + sum1 + choice + SHA256_K[i + 7] + schedule[i + 7]) | 0;
            sum0 = (((b >>> 2) | (b << 30)) ^ ((b >>> 13) | (b << 19)) ^ ((b >>> 22) | (b << 10)));
            majority = (b & c) ^ (b & d) ^ (c & d);
            e = (e + temp1) | 0;
            a = (temp1 + sum0 + majority) | 0;
        }
        state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0;
        state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
        state[4] = (state[4] + e) | 0; state[5] = (state[5] + f) | 0;
        state[6] = (state[6] + g) | 0; state[7] = (state[7] + h) | 0;
    }

    function nothing() {
        return null;
    }

    function buildQuery() {
        if (!/^\d+$/.test(String(tmdbId))) return null;
        if (mediaType !== "movie" && mediaType !== "tv") return null;
        var type = mediaType;
        if (type === "tv" && (season == null || episode == null)) return null;
        return {
            type: type,
            tvSlug: type === "tv" ? Number(season) + "-" + Number(episode) : "",
            referer: type === "tv"
                ? BASE_URL + "/tv/" + tmdbId + "/" + Number(season) + "/" + Number(episode)
                : BASE_URL + "/movie/" + tmdbId
        };
    }

    function request(url, options) {
        return Promise.resolve().then(function () {
            return fetch(url, options);
        }).then(null, nothing);
    }

    function fetchJson(url, options) {
        return request(url, options).then(function (response) {
            if (!response || !response.ok) return null;
            return response.json().then(null, nothing);
        });
    }

    function encodeUtf8(text) {
        var encoded = encodeURIComponent(text);
        var bytes = [];
        for (var i = 0; i < encoded.length; i++) {
            if (encoded.charAt(i) === "%") {
                bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
                i += 2;
            } else {
                bytes.push(encoded.charCodeAt(i));
            }
        }
        return bytes;
    }

    function countLeadingZeros(value) {
        if (value === 0) return 32;
        var count = 0;
        while (value > 0) {
            value <<= 1;
            count++;
        }
        return count;
    }

    function hasLeadingZeroBits(state, requiredBits) {
        var remaining = requiredBits;
        for (var i = 0; i < 8; i++) {
            if (remaining <= 0) return true;
            if (state[i] === 0) {
                remaining -= 32;
                continue;
            }
            return countLeadingZeros(state[i]) >= remaining;
        }
        return true;
    }

    function solveProofOfWork(challenge, difficulty) {
        var prefix = encodeUtf8(String(challenge));
        var prefixLength = prefix.length;
        var state = new Int32Array(8);
        var midState = new Int32Array(8);
        var schedule = new Int32Array(64);
        var firstDynamicBlock = Math.floor(prefixLength / 64);

        for (var digits = 1; digits <= 8; digits++) {
            var rangeStart = digits === 1 ? 0 : Math.pow(10, digits - 1);
            var rangeEnd = Math.min(Math.pow(10, digits), 20000000);
            var messageLength = prefixLength + digits;
            var paddedLength = Math.ceil((messageLength + 9) / 64) * 64;
            var buffer = new Uint8Array(paddedLength);
            var index;
            for (index = 0; index < prefixLength; index++) buffer[index] = prefix[index];
            buffer[messageLength] = 128;
            var bitLength = messageLength * 8;
            buffer[paddedLength - 4] = (bitLength >>> 24) & 255;
            buffer[paddedLength - 3] = (bitLength >>> 16) & 255;
            buffer[paddedLength - 2] = (bitLength >>> 8) & 255;
            buffer[paddedLength - 1] = bitLength & 255;

            midState.set(SHA256_IS);
            for (var block = 0; block < firstDynamicBlock; block++) {
                sha256Compress(midState, schedule, buffer, block * 64);
            }

            for (var nonce = rangeStart; nonce < rangeEnd; nonce++) {
                var remainder = nonce;
                for (var pos = messageLength - 1; pos >= prefixLength; pos--) {
                    buffer[pos] = 48 + (remainder % 10);
                    remainder = (remainder / 10) | 0;
                }
                state.set(midState);
                for (var offset = firstDynamicBlock * 64; offset < paddedLength; offset += 64) {
                    sha256Compress(state, schedule, buffer, offset);
                }
                if (hasLeadingZeroBits(state, difficulty)) return String(nonce);
            }
        }
        return null;
    }

    function buildApiHeaders(referer, isJson, cookie) {
        var headers = { "User-Agent": MBILE_UA, Accept: "*/*", Origin: BASE_URL, Referer: referer };
        if (isJson) headers["Content-Type"] = "application/json";
        if (cookie) headers.Cookie = cookie;
        return headers;
    }

    function buildPlaybackHeaders() {
        return { Referer: BASE_URL + "/", Origin: BASE_URL, "User-Agent": DSKTP_UA };
    }

    function createCookieJar() {
        var cookies = Object.create(null);
        return {
            update: function (response) {
                var rawCookies = [];
                try {
                    if (response && response.headers) {
                        var header = response.headers.get("set-cookie");
                        if (header) rawCookies = [header];
                    }
                } catch (error) {
                    rawCookies = [];
                }
                rawCookies.forEach(function (cookie) {
                    var pair = cookie.split(";")[0].split("=");
                    if (pair.length >= 2) cookies[pair[0].trim()] = pair.slice(1).join("=").trim();
                });
            },
            serialize: function () {
                return Object.keys(cookies).map(function (name) {
                    return name + "=" + cookies[name];
                }).join("; ");
            }
        };
    }

    function createSession(query) {
        var jar = createCookieJar();
        var referer = query.referer;

        function initPlayback(body) {
            return request(BASE_URL + "/api/playback-init", {
                method: "POST",
                headers: buildApiHeaders(referer, true, jar.serialize()),
                body: JSON.stringify(body)
            }).then(function (response) {
                if (!response) return null;
                jar.update(response);
                return response.json().then(null, nothing);
            });
        }

        function open(requestToken) {
            var payload = {
                mediaId: Number(tmdbId),
                mediaType: query.type,
                tv_slug: query.tvSlug,
                requestToken: requestToken
            };

            function opened(playbackToken) {
                return { requestToken: requestToken, playbackToken: playbackToken, jar: jar, referer: referer };
            }

            return initPlayback(payload).then(function (result) {
                if (result && result.success && result.token) return opened(result.token);
                if (!(result && result.requiresPow && result.pow)) return null;

                var nonce = solveProofOfWork(result.pow.challenge, result.pow.difficulty || 18);
                if (nonce === null) return null;
                return initPlayback({
                    mediaId: payload.mediaId,
                    mediaType: payload.mediaType,
                    tv_slug: payload.tv_slug,
                    requestToken: requestToken,
                    pow: { challengeId: result.pow.challengeId, nonce: nonce }
                }).then(function (second) {
                    return second && second.token ? opened(second.token) : null;
                });
            });
        }

        return request(BASE_URL + "/", {
            headers: { "User-Agent": MBILE_UA, Accept: "text/html" }
        }).then(function (home) {
            if (!home) return null;
            jar.update(home);
            return request(BASE_URL + "/api/ui/session", {
                method: "POST",
                headers: buildApiHeaders(referer, true, jar.serialize()),
                body: ""
            });
        }).then(function (tokenResponse) {
            if (!tokenResponse) return null;
            jar.update(tokenResponse);
            if (!tokenResponse.ok) return null;
            return tokenResponse.json().then(function (tokenData) {
                var requestToken = tokenData && tokenData.token;
                return requestToken ? open(requestToken) : null;
            }, nothing);
        }).then(null, nothing);
    }

    function resolvePlaylistUrl(entry, playlistUrl) {
        if (/^https?:\/\//i.test(entry)) return entry;
        var cleanUrl = playlistUrl.split("#")[0].split("?")[0];
        if (entry.charAt(0) === "/") {
            var origin = cleanUrl.match(/^(https?:\/\/[^\/]+)/i);
            return (origin ? origin[1] : "") + entry;
        }
        return cleanUrl.slice(0, cleanUrl.lastIndexOf("/") + 1) + entry;
    }

    function toStream(url, serverName, quality) {
        return {
            name: "Mapple \u2022 " + serverName,
            title: "Mapple \u2022 " + serverName,
            url: url,
            quality: quality,
            headers: buildPlaybackHeaders()
        };
    }

    function getResolutionLabel(width, height) {
        if (width >= 3200 || height >= 2000) return "2160p";
        if (width >= 1800 || height >= 1000) return "1080p";
        if (width >= 1200 || height >= 700) return "720p";
        return height + "p";
    }

    function parseMasterPlaylist(playlistUrl, serverName) {
        return request(playlistUrl, { headers: buildPlaybackHeaders() }).then(function (response) {
            if (!response || !response.ok) return null;
            return response.text().then(function (content) {
                if (content.indexOf("#EXT-X-STREAM-INF") === -1) return null;
                var lines = content.split("\n");
                var streams = [];
                var quality = "Unknown";
                for (var i = 0; i < lines.length; i++) {
                    var line = lines[i].trim();
                    if (line.indexOf("#EXT-X-STREAM-INF") === 0) {
                        var resolution = line.match(/RESOLUTION=(\d+)x(\d+)/);
                        quality = resolution ? getResolutionLabel(Number(resolution[1]), Number(resolution[2])) : "Unknown";
                    } else if (line && line.charAt(0) !== "#") {
                        streams.push(toStream(resolvePlaylistUrl(line, playlistUrl), serverName, quality));
                        quality = "Unknown";
                    }
                }
                return streams;
            }, nothing);
        });
    }

    function fetchServerStreams(server, query, session) {
        return fetchJson(BASE_URL + "/api/encrypt", {
            method: "POST",
            headers: buildApiHeaders(session.referer, true, session.jar.serialize()),
            body: JSON.stringify({
                data: { mediaId: Number(tmdbId), mediaType: query.type, tv_slug: query.tvSlug, source: server.source },
                endpoint: "stream-encrypted",
                requestToken: session.requestToken
            })
        }).then(function (encrypted) {
            if (!encrypted || !encrypted.url) {
                if (!encrypted && server === SERVERS[0]) session.down = true;
                return [];
            }

            var streamEndpoint = BASE_URL + encrypted.url + "&requestToken=" + encodeURIComponent(session.requestToken) +
                "&token=" + encodeURIComponent(session.playbackToken);
            return fetchJson(streamEndpoint, {
                headers: buildApiHeaders(session.referer, false, session.jar.serialize())
            }).then(function (streamData) {
                var streamUrl = streamData && streamData.success && streamData.data && streamData.data.stream_url;
                if (!/^https?:\/\//i.test(streamUrl || "") || String(streamUrl).indexOf("playback-unavailable") !== -1) return [];

                return parseMasterPlaylist(streamUrl, server.name).then(function (variants) {
                    if (variants && variants.length) return variants;
                    return [toStream(streamUrl, server.name, "Auto")];
                });
            });
        }).then(null, function () {
            return [];
        });
    }

    function getQualityRank(quality) {
        var value = String(quality || "").toLowerCase();
        if (value === "auto") return 5;
        if (/2160|4k|uhd/.test(value)) return 10;
        if (/1440|2k/.test(value)) return 8;
        if (/1080|fhd/.test(value)) return 6;
        if (/720|hd/.test(value)) return 4;
        if (/480/.test(value)) return 2;
        return 0;
    }

    function buildSortPrefix(rank) {
        var binary = Math.max(0, 10 - rank).toString(2);
        while (binary.length < 20) binary = "0" + binary;
        return binary.split("").map(function (bit) {
            return bit === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function selectStreams(streams) {
        var seenUrls = Object.create(null);
        var candidates = [];
        for (var i = 0; i < streams.length; i++) {
            var stream = streams[i];
            if (!stream || !stream.url || seenUrls[stream.url]) continue;
            seenUrls[stream.url] = true;
            var rank = getQualityRank(stream.quality);
            if (rank === 10 || rank === 6) candidates.push({ stream: stream, rank: rank, index: candidates.length });
        }
        candidates.sort(function (a, b) {
            return (b.rank - a.rank) || (a.index - b.index);
        });
        return candidates.slice(0, 20).map(function (candidate) {
            var prefix = IS_TV && mediaType === "tv" ? "" : buildSortPrefix(candidate.rank);
            var stream = candidate.stream;
            return {
                name: prefix + stream.name,
                title: prefix + stream.title,
                url: stream.url,
                quality: stream.quality,
                headers: stream.headers
            };
        });
    }

    var query = buildQuery();
    if (!query) return Promise.resolve([]);

    return createSession(query).then(function (session) {
        if (!session) return [];
        return runAll(SERVERS, function (server) {
            if (IS_TV && session.down) return [];
            return fetchServerStreams(server, query, session);
        }).then(function (results) {
            return selectStreams([].concat.apply([], results.map(function (list) { return list || []; })));
        });
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };