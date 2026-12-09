function getStreams(tmdbId, mediaType, season, episode) {

    var API_BASE = "https://hicine.biz";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var count1080p = 0;

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function runAll(list, fn) {
        if (!IS_TV) {
            return Promise.all(list.map(function (item) {
                return Promise.resolve().then(function () {
                    return fn(item);
                }).then(null, function () {
                    return null;
                });
            }));
        }
        var results = [];
        return list.reduce(function (chain, item) {
            return chain.then(function () {
                return fn(item);
            }).then(function (r) {
                results.push(r);
            }, function () {
                results.push(null);
            });
        }, Promise.resolve()).then(function () {
            return results;
        });
    }

    function buildQuery(id, type, seasonNumber, episodeNumber) {
        if (!/^\d+$/.test(String(id))) return null;
        if (type !== "tv" && type !== "movie") return null;
        var isTv = type === "tv";
        if (isTv && (seasonNumber == null || episodeNumber == null)) return null;
        return {
            id: id,
            mediaType: type,
            season: isTv ? Number(seasonNumber) : null,
            episode: isTv ? Number(episodeNumber) : null
        };
    }

    function sorted(list, compare) {
        var slots = [];
        for (var i = 0; i < list.length; i++) slots.push({ index: i, value: list[i] });
        slots.sort(function (a, b) {
            var diff = compare(a.value, b.value);
            return diff !== 0 ? diff : a.index - b.index;
        });
        return slots.map(function (slot) {
            return slot.value;
        });
    }

    function getSortTag(rank) {
        var inv = 4 - Math.max(0, Math.min(4, rank));
        var bin = inv.toString(2);
        while (bin.length < 20) bin = "0" + bin;
        return bin.split("").map(function (b) {
            return b === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function fetchSafe(url, opts) {
        var given = opts || {};
        var options = {};
        var headers = {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.5"
        };
        var extra = given.headers || {};
        var key;
        for (key in given) {
            if (Object.prototype.hasOwnProperty.call(given, key)) options[key] = given[key];
        }
        for (key in extra) {
            if (Object.prototype.hasOwnProperty.call(extra, key)) headers[key] = extra[key];
        }
        options.headers = headers;
        try {
            return fetch(url, options).then(null, function () {
                return null;
            });
        } catch (e) {
            return Promise.resolve(null);
        }
    }

    function fetchJson(url, opts) {
        return fetchSafe(url, opts).then(function (r) {
            if (!r || !r.ok) return null;
            return r.text().then(function (text) {
                if (!text) return null;
                var trimmed = text.replace(/^\s+/, "");
                if (trimmed.charAt(0) !== "{") return null;
                try {
                    return JSON.parse(trimmed);
                } catch (e) {
                    return null;
                }
            }, function () {
                return null;
            });
        });
    }

    function hiFetchJson(path) {
        return fetchJson(API_BASE + path, { headers: { "User-Agent": USER_AGENT, "Accept": "application/json, text/plain, */*", "Referer": API_BASE + "/" } });
    }

    function dedupe(entries) {
        var seen = Object.create(null);
        var out = [];
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (!e || !e.stream || !e.stream.url || seen[e.stream.url] === true) continue;
            seen[e.stream.url] = true;
            out.push(e);
        }
        return out;
    }

    function dedupeBySize(entries) {
        var seen = Object.create(null);
        var out = [];
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (e.size) {
                var k = e.host + "|" + e.size;
                if (seen[k] === true) continue;
                seen[k] = true;
            }
            out.push(e);
        }
        return out;
    }

    function languageOf(t) {
        if (/dual|hindi\-eng|eng\-hin/i.test(t)) return "English \u2022 Hindi";
        var parts = [];
        if (/english|eng/i.test(t)) parts.push("English");
        if (/hindi|hin/i.test(t)) parts.push("Hindi");
        return parts.join(" \u2022 ") || "English";
    }

    function audioOf(t) {
        var audio = "AAC";
        var am = t.match(/(TrueHD\s*7\.1|DDP\s*7\.1|DDP\s*5\.1|DD\s*5\.1|5\.1|AAC)/i);
        if (am) {
            audio = am[1].toUpperCase().replace(/\s+/g, "");
            if (audio === "5.1") audio = "DDP5.1";
            if (audio.indexOf("TRUEHD") !== -1) audio = "TrueHD 7.1";
        } else if (/dolby\s*digital|dd/i.test(t)) {
            audio = "Dolby Digital";
        }
        if (/atmos/i.test(t)) audio += " \u2022 Atmos";
        return audio;
    }

    function makeStream(title, url, nq, headers, serverLabel) {
        if (!url || url.indexOf("https://") !== 0) return null;
        if (nq === "1080p" && count1080p >= 4) return null;

        var t = (title || "").replace(/[\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
        var sizeM = t.match(/\[\s*(\d+(?:\.\d+)?\s*[MG]B)\s*\]/i);
        var sizeStr = sizeM ? sizeM[1].trim() : null;
        var src = /bluray|blu\-ray|bdrip/i.test(t) ? "Blu-ray" : /hdrip|webrip/i.test(t) ? "WEBRip" : "WEB-DL";
        var imax = /imax/i.test(t) ? " \u2022 IMAX" : "";
        var range = /dolby\s*vision|dovi/i.test(t) ? "Dolby Vision" : /hdr10\+/i.test(t) ? "HDR10+" : /hdr10/i.test(t) ? "HDR10" : /hdr/i.test(t) ? "HDR" : /10\s*\-?bit/i.test(t) ? "10-Bit" : /sdr/i.test(t) ? "SDR" : "";
        var codec = /hevc|x265|h\.?265/i.test(t) ? "H.265" : /av1/i.test(t) ? "AV1" : "H.264";
        var audio = audioOf(t);
        var langs = languageOf(t);
        var label = serverLabel || "";

        if (nq === "1080p") count1080p++;

        var sortTag = IS_TV && mediaType === "tv" ? "" : getSortTag(nq === "2160p" ? 4 : 2);
        var shortLabel = "VegaMovies \u2022 " + nq.toUpperCase() + imax + (label ? " \u2022 " + label : "");
        var detailLine1 = langs + (sizeStr ? " \u2022 " + sizeStr : "");
        var detailLine2 = src + " \u2022 " + audio + (range ? " \u2022 " + range : "") + " \u2022 " + codec;

        return {
            host: label || shortLabel,
            size: sizeStr ? sizeStr.replace(/\s+/g, "").toUpperCase() : "",
            lang: langs,
            stream: {
                name: sortTag + shortLabel,
                title: sortTag + shortLabel,
                quality: nq + " \u2022 " + detailLine1 + "\n" + detailLine2,
                url: url,
                headers: headers || {}
            }
        };
    }

    function getTMDBInfo(id, type) {
        var kind = type === "tv" ? "tv" : "movie";
        return fetchJson(TMDB_API + "/" + kind + "/" + id + "?api_key=" + TMDB_KEY + "&append_to_response=external_ids").then(function (d) {
            if (!d) return null;
            return {
                title: kind === "tv" ? d.name : d.title,
                originalTitle: kind === "tv" ? d.original_name : d.original_title,
                year: (d.first_air_date || d.release_date || "").split("-")[0],
                imdb: d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || null
            };
        });
    }

    function hiQuality(text) {
        var m = String(text || "").match(/\b(2160p|1440p|1080p|720p|480p|360p)\b/i) || String(text || "").match(/\b4k\b/i);
        if (!m) return "";
        var q = m[1] ? m[1].toLowerCase() : "4k";
        return q === "4k" ? "2160p" : q;
    }

    function hiAllowedQ(q) {
        return q === "2160p" || q === "1080p";
    }

    function hiSize(text) {
        var m = String(text || "").match(/(\d+(?:\.\d+)?)\s*(GB|MB)/i);
        return m ? m[1] + m[2].toUpperCase() : "";
    }

    function hiLang(text) {
        var s = String(text || "").toLowerCase();
        var all = ["hindi", "punjabi", "urdu", "tamil", "telugu", "marathi", "kannada", "malayalam", "bengali", "gujarati", "english", "korean", "japanese", "chinese", "spanish", "arabic"];
        return all.filter(function (l) {
            return s.indexOf(l) !== -1;
        }).join("-");
    }

    function hiLangTier(lang) {
        if (!lang) return 3;
        if (lang.indexOf("hindi") !== -1) return 0;
        if (lang.indexOf("punjabi") !== -1 || lang.indexOf("urdu") !== -1) return 1;
        if (lang.indexOf("english") !== -1) return 4;
        return 2;
    }

    function hiOptionRank(id) {
        var i = ["pixel", "fsl2", "fsl", "server1", "gdirect"].indexOf(id);
        return i < 0 ? 5 : i;
    }

    function hiHostRank(id) {
        var i = ["vcloud", "gdirect", "vdrive"].indexOf(id);
        return i < 0 ? 3 : i;
    }

    function hiNorm(s) {
        return String(s || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
    }

    function hiGroupQuality(g) {
        return hiQuality((g.quality || "") + " " + (g.head || ""));
    }

    function hiSearch(query) {
        return hiFetchJson("/hapi/search?q=" + encodeURIComponent(query) + "&page=1").then(function (d) {
            return (d && Array.isArray(d.items)) ? d.items : [];
        });
    }

    function hiFindId(info, type) {
        var wantSeries = type === "tv";
        var queries = [info.title, info.originalTitle, String(info.title || "").replace(/[:\-\u2013\u2014]+/g, " ")]
            .map(function (q) {
                return String(q || "").replace(/\s+/g, " ").trim();
            })
            .filter(function (q, i, a) {
                return q && a.indexOf(q) === i;
            });
        if (IS_TV) queries = queries.slice(0, 2);
        if (!queries.length) return Promise.resolve(null);

        return runAll(queries, hiSearch).then(function (lists) {
            var names = [info.title, info.originalTitle].map(hiNorm).filter(Boolean);
            var year = parseInt(info.year, 10) || null;
            var seen = Object.create(null);
            var candidates = [];

            for (var a = 0; a < lists.length; a++) {
                var cards = lists[a] || [];
                for (var b = 0; b < cards.length; b++) {
                    var card = cards[b];
                    if (!card || !card.id || !card.title || seen[card.id] === true) continue;
                    seen[card.id] = true;
                    if ((card.kind === "series") !== wantSeries) continue;
                    var t = hiNorm(card.title);
                    if (!t) continue;
                    var exact = names.indexOf(t) >= 0;
                    var partial = false;
                    if (!exact) {
                        for (var n = 0; n < names.length; n++) {
                            if (names[n].length >= 3 && t.length >= 3 && (t.indexOf(names[n]) !== -1 || names[n].indexOf(t) !== -1)) {
                                partial = true;
                                break;
                            }
                        }
                    }
                    if (!exact && !partial) continue;
                    var diff = (year && card.year) ? Math.abs(card.year - year) : 0;
                    if (diff > 1 && !(wantSeries && exact)) continue;
                    candidates.push({ id: card.id, score: (exact ? 0 : 10) + diff });
                }
            }
            if (!candidates.length) return null;
            candidates = sorted(candidates, function (x, y) {
                return x.score - y.score;
            });

            return runAll(candidates.slice(0, IS_TV ? 2 : 3), function (c) {
                return hiFetchJson("/hapi/t?c=" + encodeURIComponent(c.id));
            }).then(function (list) {
                var details = list.filter(function (d) {
                    return d && d.title;
                });
                if (!details.length) return null;
                if (info.imdb) {
                    for (var i = 0; i < details.length; i++) {
                        if (details[i].imdb && String(details[i].imdb) === info.imdb) return details[i];
                    }
                }
                return details[0];
            });
        });
    }

    function hiDlOptions(k) {
        return hiFetchJson("/hapi/dl?k=" + encodeURIComponent(k)).then(function (d) {
            return (d && Array.isArray(d.options)) ? d.options : [];
        });
    }

    function hiCollectSlots(groups, ep) {
        return runAll(groups, function (group) {
            return hiFetchJson("/hapi/g?k=" + encodeURIComponent(group.k)).then(function (d) {
                var items = (d && Array.isArray(d.items)) ? d.items : [];
                var scoped;
                if (ep != null) {
                    var exact = items.filter(function (i) {
                        return i.ep === ep;
                    });
                    scoped = exact.length ? exact : items.filter(function (i) {
                        return i.ep == null;
                    });
                } else {
                    var noEp = items.filter(function (i) {
                        return i.ep == null;
                    });
                    scoped = noEp.length ? noEp : items.slice(0, 1);
                }
                var item = scoped[0];
                if (!item) return [];

                var seenHosts = Object.create(null);
                var uniqueHosts = (item.hosts || []).filter(function (h) {
                    if (!h || seenHosts[h.id] === true) return false;
                    seenHosts[h.id] = true;
                    return true;
                });
                var hosts = sorted(uniqueHosts, function (a, b) {
                    return hiHostRank(a.id) - hiHostRank(b.id);
                }).slice(0, 3).filter(function (h) {
                    return h.k;
                });

                return runAll(hosts, function (host) {
                    return hiDlOptions(host.k).then(function (list) {
                        var options = list.filter(function (o) {
                            return ["transferit", "buzzheavier", "vikingfile", "gofile", "ten"].indexOf(o.id) < 0 && (o.k || o.ks);
                        });
                        return options.length ? { group: group, hostKey: host.k, options: options } : null;
                    });
                }).then(function (slots) {
                    return slots.filter(Boolean);
                });
            });
        }).then(function (perGroup) {
            var out = [];
            for (var i = 0; i < perGroup.length; i++) out = out.concat(perGroup[i] || []);
            return out;
        });
    }

    function hiGoUrl(key) {
        return hiFetchJson("/hapi/go?k=" + encodeURIComponent(key) + "&m=u").then(function (d) {
            return d && typeof d.url === "string" && d.url.indexOf("http") === 0 ? d.url : null;
        });
    }

    function hiResolveOption(option) {
        var short = option.ks || null;
        var long = option.k || null;
        var first = short ? hiGoUrl(short) : Promise.resolve(null);
        return first.then(function (u) {
            if (u) return u;
            if (long && long !== short) return hiGoUrl(long);
            return null;
        });
    }

    function hiPixelDirect(pageUrl) {
        var id = pageUrl.split("?")[0].split("#")[0].replace(/\/+$/, "").split("/").pop();
        if (!id || id.length < 5 || id.length > 15) return null;
        return "https://pixeldrain.dev/api/file/" + id;
    }

    function hiBuild(option, url, group) {
        var finalUrl = url;
        if (option.id === "pixel" || url.indexOf("pixeldrain.dev/u/") >= 0) {
            finalUrl = hiPixelDirect(url);
            if (!finalUrl) return null;
        } else if (/transfer\.it|bzzhr\.co|buzzheavier|vikingfile|gofile\.io/i.test(url)) {
            return null;
        }
        var q = hiGroupQuality(group);
        var size = hiSize((group.size || "") + " " + (group.head || ""));
        var t = [group.head, q, size ? "[" + size + "]" : ""].filter(Boolean).join(" ");
        return makeStream(t, finalUrl, q, { "User-Agent": USER_AGENT }, { fsl: "FSL", fsl2: "FSLv2", pixel: "PixelDrain", gdirect: "G-Direct", server1: "Server 1" }[option.id] || option.name || option.id || "");
    }

    function hiResolveAll(slots) {
        var targets = [];
        slots.forEach(function (slot) {
            slot.options.forEach(function (option) {
                targets.push({ slot: slot, option: option, q: hiGroupQuality(slot.group), tier: hiLangTier(hiLang(slot.group.head)) });
            });
        });
        var qRank = { "2160p": 5, "1080p": 3 };
        targets = sorted(targets, function (a, b) {
            return (hiOptionRank(a.option.id) - hiOptionRank(b.option.id)) || (a.tier - b.tier) || ((qRank[b.q] || 0) - (qRank[a.q] || 0));
        });

        var entries = [];
        var failed = [];
        var deadStreak = 0;
        var misses = 0;

        function firstPass(i) {
            if (i >= targets.length || deadStreak >= (IS_TV ? 2 : 8)) return Promise.resolve();
            var t = targets[i];
            if (t.q === "1080p" && count1080p >= 4) return firstPass(i + 1);
            return hiResolveOption(t.option).then(function (url) {
                if (!url) {
                    failed.push({ slot: t.slot, option: t.option });
                    deadStreak++;
                    return firstPass(i + 1);
                }
                deadStreak = 0;
                var s = hiBuild(t.option, url, t.slot.group);
                if (s) entries.push(s);
                return firstPass(i + 1);
            });
        }

        function retryOptions(fresh, j, q, group) {
            if (j >= fresh.length) return Promise.resolve();
            if (q === "1080p" && count1080p >= 4) return Promise.resolve();
            return hiResolveOption(fresh[j]).then(function (url) {
                if (!url) {
                    misses++;
                } else {
                    misses = 0;
                    var s = hiBuild(fresh[j], url, group);
                    if (s) entries.push(s);
                }
                return retryOptions(fresh, j + 1, q, group);
            });
        }

        function retrySlots(wantedSlots, wantedIds, si) {
            if (si >= wantedSlots.length || misses >= 3) return Promise.resolve();
            var slot = wantedSlots[si];
            var ids = wantedIds[si];
            var q = hiGroupQuality(slot.group);
            return hiDlOptions(slot.hostKey).then(function (list) {
                var fresh = list.filter(function (o) {
                    return ids.indexOf(o.id) >= 0;
                });
                return retryOptions(fresh, 0, q, slot.group);
            }).then(function () {
                return retrySlots(wantedSlots, wantedIds, si + 1);
            });
        }

        return firstPass(0).then(function () {
            if (!failed.length) return entries;
            var wantedSlots = [];
            var wantedIds = [];
            failed.forEach(function (f) {
                var idx = wantedSlots.indexOf(f.slot);
                if (idx < 0) {
                    wantedSlots.push(f.slot);
                    wantedIds.push([]);
                    idx = wantedSlots.length - 1;
                }
                wantedIds[idx].push(f.option.id);
            });
            return retrySlots(wantedSlots, wantedIds, 0).then(function () {
                return entries;
            });
        });
    }

    function getHicineStreams(info, type, seasonNumber, episodeNumber) {
        return hiFindId(info, type).then(function (detail) {
            if (!detail) return [];

            var all = (detail.groups || []).filter(function (g) {
                return g && g.k;
            });
            var groups;
            if (type === "tv") {
                groups = all.filter(function (g) {
                    return g.season === seasonNumber;
                });
                if (!groups.length && !all.some(function (g) {
                    return g.season != null;
                })) groups = all;
            } else {
                groups = all.filter(function (g) {
                    return g.season == null;
                });
                if (!groups.length) groups = all;
            }
            groups = groups.filter(function (g) {
                return hiAllowedQ(hiGroupQuality(g));
            });
            if (!groups.length) return [];
            if (IS_TV) {
                groups = sorted(groups, function (x, y) {
                    return (hiLangTier(hiLang(x.head)) - hiLangTier(hiLang(y.head))) || (hiGroupQuality(y) === "2160p" ? 1 : 0) - (hiGroupQuality(x) === "2160p" ? 1 : 0);
                }).slice(0, 6);
            }

            return hiCollectSlots(groups, type === "tv" ? episodeNumber : null).then(function (slots) {
                if (!slots.length) return [];
                return hiResolveAll(slots).then(function (entries) {
                    var unique = dedupeBySize(dedupe(entries));
                    return sorted(unique, function (a, b) {
                        return hiLangTier(hiLang(a.lang)) - hiLangTier(hiLang(b.lang));
                    }).map(function (e) {
                        return e.stream;
                    });
                });
            });
        });
    }

    var query = buildQuery(tmdbId, mediaType, season, episode);
    if (!query) return Promise.resolve([]);

    return getTMDBInfo(query.id, query.mediaType).then(function (info) {
        if (!info || !info.title) return [];
        return getHicineStreams(info, query.mediaType, query.season, query.episode);
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };