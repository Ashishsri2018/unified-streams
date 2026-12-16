function getStreams(tmdbId, mediaType) {
    var PROVIDER = "Fojik";
    var BASE_URL = "https://fojik.site";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var runtimeMinutes = null;

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function returnNull() { return null; }

    function runAll(items, task) {
        var results;
        if (!IS_TV) {
            return Promise.all(items.map(function (item) {
                return Promise.resolve().then(function () { return task(item); }).then(null, returnNull);
            }));
        }
        results = [];
        return items.reduce(function (chain, item) {
            return chain
                .then(function () { return task(item); })
                .then(function (result) { results.push(result); }, function () { results.push(null); });
        }, Promise.resolve()).then(function () { return results; });
    }

    function deferFetch(url, options) {
        return Promise.resolve().then(function () { return fetch(url, options); });
    }

    function sendRequest(method, url, headers, body) {
        var options = { method: method, headers: headers };
        if (body != null) options.body = body;
        return deferFetch(url, options).then(function (response) {
            return response ? response.text().then(function (text) { return { text: text, url: response.url || url }; }) : null;
        }).then(null, returnNull);
    }

    function fetchJson(url) {
        return deferFetch(url).then(function (response) {
            return response && response.ok ? response.json() : null;
        }).then(null, returnNull);
    }

    function refererHeaders(referer) {
        return { "Referer": referer, "User-Agent": USER_AGENT };
    }

    function fetchHtmlPage(url) {
        return sendRequest("GET", url, {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "bn,en-US;q=0.9,en;q=0.8"
        });
    }

    function postFormData(url, fields, referer) {
        return sendRequest("POST", url, {
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": referer,
            "User-Agent": USER_AGENT,
            "X-Requested-With": "XMLHttpRequest"
        }, Object.keys(fields).map(function (key) {
            return encodeURIComponent(key) + "=" + encodeURIComponent(fields[key]);
        }).join("&"));
    }

    function decodeHtmlEntities(text) {
        return String(text).replace(/&(#x[0-9a-f]+|#\d+|quot|lt|gt|nbsp|amp);/gi, function (match, entity) {
            var key = entity.toLowerCase();
            if (key.charAt(0) === "#") {
                return String.fromCharCode(key.charAt(1) === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10));
            }
            return { quot: "\"", lt: "<", gt: ">", nbsp: " ", amp: "&" }[key];
        });
    }

    function stripHtmlTags(html) {
        return decodeHtmlEntities(String(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    }

    function getHtmlAttribute(source, attributeName) {
        var match = new RegExp("(?:^|\\s)" + attributeName + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(source);
        return match ? decodeHtmlEntities(match[1] || match[2] || "") : null;
    }

    function getOrigin(url) {
        var match = /^(https?):\/\/([^\/:?#]+)/i.exec(url);
        return match ? match[1] + "://" + match[2] : "";
    }

    function getHostname(url) {
        return getOrigin(url).replace(/^https?:\/\//i, "").toLowerCase();
    }

    function resolveFormAction(action, baseUrl) {
        var origin = getOrigin(baseUrl);
        if (action.indexOf("http") === 0 || !origin) return action;
        return origin + (action.charAt(0) === "/" ? "" : "/") + action;
    }

    function parseQuality(text) {
        var match = /(\d{3,4})[pP]/.exec(text);
        if (match) return parseInt(match[1], 10);
        return /2160|4k/i.test(text) ? 2160 : 0;
    }

    function cleanMovieTitle(rawTitle) {
        return String(rawTitle)
            .split(/ \| | WEB-DL| WEBRip| HDRip| BluRay| Blu-ray| HDTVRip/)[0]
            .trim()
            .replace(/[\s:\-]+$/, "");
    }

    function normalizeTitle(title) {
        return decodeHtmlEntities(title).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
    }

    function parseSearchResults(html) {
        var results = [];
        var seenLinks = {};
        html.split(/<article\b/i).slice(1).forEach(function (card) {
            var linkMatch = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(card);
            var href = linkMatch ? decodeHtmlEntities(linkMatch[1]) : "";
            var imageTag = /<img\b[^>]*>/i.exec(card);
            var title = (imageTag && getHtmlAttribute(imageTag[0], "alt") || "").trim();
            var headingMatch;
            var yearMatch;
            if (href.indexOf(BASE_URL + "/") !== 0 || href.indexOf("/movie/") === -1 || seenLinks[href]) return;
            seenLinks[href] = true;
            if (!title) {
                headingMatch = /<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(card);
                title = headingMatch ? stripHtmlTags(headingMatch[1]) : "";
            }
            if (title.length < 3 || href.indexOf("/tvshows/") !== -1 ||
                /\bseason\s*\d|\bs\d{1,2}\s?[-:e]|\bepi(?:sode)?\s?\d|\bcomplete\b.*\bseason|web\s*series|\bkdrama\b|tv\s*\/\s*web/i.test(title)) return;
            yearMatch = /\b(?:19|20)\d{2}\b/.exec(title);
            results.push({
                href: href,
                title: title,
                baseTitle: cleanMovieTitle(title).split(/\s*[\(\[]\s*(?:19|20)\d{2}/)[0],
                year: yearMatch ? parseInt(yearMatch[0], 10) : 0
            });
        });
        return results;
    }

    function pickBestMatch(results, wantedTitle, wantedYear) {
        var normalizedWanted = normalizeTitle(wantedTitle);
        var bestMatch = null;
        var bestScore = 0;
        results.forEach(function (result) {
            var yearDiff = Math.abs(result.year - wantedYear);
            var score = !wantedYear || !result.year ? 1 : yearDiff === 0 ? 3 : yearDiff === 1 ? 2 : 0;
            if (normalizedWanted && normalizeTitle(result.baseTitle) === normalizedWanted && score > bestScore) {
                bestMatch = result;
                bestScore = score;
            }
        });
        return bestMatch;
    }

    function parseForms(html) {
        var forms = [];
        var formPattern = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
        var formMatch;
        var inputPattern;
        var inputMatch;
        var inputName;
        var inputs;
        while ((formMatch = formPattern.exec(html)) !== null) {
            inputs = [];
            inputPattern = /<input\b[^>]*>/gi;
            while ((inputMatch = inputPattern.exec(formMatch[2])) !== null) {
                inputName = getHtmlAttribute(inputMatch[0], "name");
                if (inputName !== null) {
                    inputs.push({
                        name: inputName,
                        type: getHtmlAttribute(inputMatch[0], "type") || "",
                        value: getHtmlAttribute(inputMatch[0], "value") || ""
                    });
                }
            }
            forms.push({ action: getHtmlAttribute(formMatch[1], "action") || "", inputs: inputs });
        }
        return forms;
    }

    function getInputValue(inputs, inputName) {
        var input = inputs.filter(function (candidate) { return candidate.name === inputName; })[0];
        return input ? input.value : null;
    }

    function parseDownloadRows(html, pageUrl) {
        var seenRows = {};
        return parseForms(html).reduce(function (rows, form) {
            var fu = getInputValue(form.inputs, "FU");
            var fn = getInputValue(form.inputs, "FN") || "";
            var action;
            var rowKey;
            if (fu === null) return rows;
            action = resolveFormAction(form.action || "https://search.technews24.site/blog.php", pageUrl);
            rowKey = fu + "|" + action + "|" + fn;
            if (!seenRows[rowKey]) {
                seenRows[rowKey] = true;
                rows.push({ FU: fu, FN: fn, action: action });
            }
            return rows;
        }, []);
    }

    function decodeBase64Path(encoded) {
        var decoded = "";
        try {
            encoded = encoded.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
            while (encoded.length % 4) encoded += "=";
            decoded = atob(encoded);
        } catch (e) { }
        return decoded.charAt(0) === "/" && decoded.length > 2 ? decoded : null;
    }

    function extractApiTokens(html) {
        var tokenMatch = /var\s+sss\s*=\s*'([^']+)'/.exec(html);
        var atobPattern = /atob\('([^']+)'\)/g;
        var literalPattern = /['"]([A-Za-z0-9+\/=_-]{8,60})['"]/g;
        var apiPath = null;
        var match;
        var versionMatch;
        if (!tokenMatch) return null;
        while (apiPath === null && (match = atobPattern.exec(html)) !== null) apiPath = decodeBase64Path(match[1]);
        while (apiPath === null && (match = literalPattern.exec(html)) !== null) apiPath = decodeBase64Path(match[1]);
        if (apiPath === null) return null;
        versionMatch = /v:\s*['"]([0-9a-f]{12,14})['"]/.exec(html) || /['"]([0-9a-f]{12,14})['"]/.exec(html);
        return { token: tokenMatch[1], version: versionMatch ? versionMatch[1] : "", apiPath: apiPath };
    }

    function fetchDestinationUrl(apiTokens, referer) {
        var origin = getOrigin(referer);
        var apiUrl = origin + apiTokens.apiPath;
        var payload = { s: apiTokens.token, v: apiTokens.version };
        var attempts = [
            { referer: referer, asJson: false },
            { referer: origin + "/", asJson: false },
            { referer: referer, asJson: true }
        ];
        function tryAttempt(index) {
            var attempt = attempts[index];
            if (!attempt) return Promise.resolve(null);
            return (attempt.asJson ? sendRequest("POST", apiUrl, {
                "Referer": attempt.referer,
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Requested-With": "XMLHttpRequest",
                "User-Agent": USER_AGENT
            }, JSON.stringify(payload)) : postFormData(apiUrl, payload, attempt.referer)).then(function (response) {
                var destination = response ? response.text.trim() : "";
                return destination.indexOf("http") === 0 ? destination : tryAttempt(index + 1);
            });
        }
        return origin ? tryAttempt(0) : Promise.resolve(null);
    }

    function resolveDestination(response, depth) {
        var apiTokens;
        var form;
        var fields = {};
        if (!response || (depth | 0) >= 10) return Promise.resolve(null);
        apiTokens = extractApiTokens(response.text);
        if (apiTokens) return fetchDestinationUrl(apiTokens, response.url);
        form = parseForms(response.text).filter(function (candidate) {
            return candidate.inputs.some(function (input) {
                return /^FU[257]?$/.test(input.name) || input.type === "hidden";
            });
        })[0];
        if (!form || !form.action) return Promise.resolve(null);
        form.inputs.forEach(function (input) { fields[input.name] = input.value; });
        return postFormData(resolveFormAction(form.action, response.url), fields, response.url).then(function (nextResponse) {
            return resolveDestination(nextResponse, (depth | 0) + 1);
        });
    }

    function resolveBoabdLink(url) {
        return postFormData(url, { clouddownload: "" }, url).then(function (response) {
            var match = response && (/URL='([^']+)'/.exec(response.text) || /url=([^"'>\s]+)/i.exec(response.text));
            return match ? match[1] : null;
        });
    }

    function isPlayableUrl(url) {
        return !!getHostname(url) && (
            /\.(mp4|mkv|avi|webm|mov|m4v)(\?|$)/.test(url.toLowerCase()) ||
            getHostname(url).indexOf("r2.cloudflarestorage.com") !== -1
        );
    }

    function parseSizeToBytes(text) {
        var match = /(\d+(?:\.\d+)?)\s*(gb|mb|kb)/i.exec(text);
        if (!match) return 0;
        return Math.round(parseFloat(match[1]) * Math.pow(1024, { gb: 3, mb: 2, kb: 1 }[match[2].toLowerCase()]));
    }

    function formatSize(bytes) {
        var gigabytes = bytes / (1024 * 1024 * 1024);
        return gigabytes >= 1 ? gigabytes.toFixed(1) + " GB" : Math.round(bytes / (1024 * 1024)) + " MB";
    }

    function formatBitrate(bytes, minutes) {
        if (!bytes || !minutes) return "";
        return ((bytes * 8) / (minutes * 60) / 1000000).toFixed(1) + " Mbps";
    }

    function enrichMetadata(source, qualityLabel, serverLabel, sizeLabel, sizeBytes) {
        var separator = " \u2022 ";
        var SURROUND_5_1 = "5[.\\s]?1";
        var SURROUND_7_1 = "7[.\\s]?1";
        var AUDIO_TABLE = [
            [new RegExp("ddp.?" + SURROUND_5_1 + ".*truehd.*" + SURROUND_7_1 + "|truehd.*" + SURROUND_7_1 + ".*ddp.?" + SURROUND_5_1, "i"), "DDP 5.1 + TrueHD 7.1"],
            [new RegExp("ddp.?" + SURROUND_5_1 + ".*ddp.?" + SURROUND_7_1 + "|ddp.?" + SURROUND_7_1 + ".*ddp.?" + SURROUND_5_1, "i"), "DDP 5.1 + DDP 7.1"],
            [new RegExp("ddp.?" + SURROUND_5_1 + ".*aac.?" + SURROUND_7_1 + "|aac.?" + SURROUND_7_1 + ".*ddp.?" + SURROUND_5_1, "i"), "DDP 5.1 + AAC 7.1"],
            [new RegExp("ddp.?" + SURROUND_5_1, "i"), "DDP 5.1"],
            [/truehd/i, "TrueHD 7.1"],
            [new RegExp("aac.*" + SURROUND_7_1 + "|" + SURROUND_7_1 + ".*aac", "i"), "AAC 7.1"],
            [/aac/i, "AAC 5.1"]
        ];
        var LANGUAGE_PATTERNS = [
            [/\b(?:english|eng)\b/i, "English"],
            [/\bhindi\b/i, "Hindi"],
            [/\btamil\b/i, "Tamil"],
            [/\btelugu\b/i, "Telugu"],
            [/\bmalayalam\b/i, "Malayalam"],
            [/\bkannada\b/i, "Kannada"],
            [/\b(?:bengali|bangla)\b/i, "Bengali"],
            [/\bpunjabi\b/i, "Punjabi"],
            [/\bmarathi\b/i, "Marathi"]
        ];
        var languages = [];
        var audioChannels;
        var sourceType = "WEB-DL";
        var isRemux = false;
        var isImax = /\bimax\b/i.test(source);
        var tenBitTag = /\b10[\s-]?bit\b/i.test(source) ? "10Bit" : "";
        var dolbyVisionTag = /\b(?:dv|dolby[\s-]?vision)\b/i.test(source) ? "DV" : "";
        var hdrTag = "";
        var codec = /\b(?:hevc|x265|h\.?265)\b/i.test(source) ? "H.265" : "H.264";
        var audio = "";
        var languageLine;
        var sourceLine;
        var techLine;
        var i;

        for (i = 0; i < LANGUAGE_PATTERNS.length; i++) {
            if (LANGUAGE_PATTERNS[i][0].test(source)) languages.push(LANGUAGE_PATTERNS[i][1]);
        }
        audioChannels = languages.length > 2 ? "Multi Audio" : languages.length === 2 ? "Dual Audio" : "";

        if (/\bremux\b/i.test(source)) {
            sourceType = "Blu-ray";
            isRemux = true;
        } else if (/\bblu[-\s]?ray\b/i.test(source)) {
            sourceType = "Blu-ray";
        } else if (/\b(?:webrip|hdrip)\b/i.test(source)) {
            sourceType = "WEB-Rip";
        }

        if (/\b(?:hdr10\+|hdr10p)\b/i.test(source)) hdrTag = "HDR10+";
        else if (/\bhdr10\b/i.test(source)) hdrTag = "HDR10";
        else if (/\bhdr\b/i.test(source)) hdrTag = "HDR";
        else if (/\bsdr\b/i.test(source)) hdrTag = "SDR";

        for (i = 0; i < AUDIO_TABLE.length; i++) {
            if (AUDIO_TABLE[i][0].test(source)) {
                audio = AUDIO_TABLE[i][1];
                break;
            }
        }
        if (/\batmos\b/i.test(source)) audio = audio ? audio + " Atmos" : "Atmos";

        languageLine = languages.length
            ? [String(qualityLabel || "").toUpperCase()].concat(languages).filter(Boolean).join(separator)
            : "";
        sourceLine = [
            sourceType,
            isRemux && "REMUX",
            isImax && "IMAX",
            serverLabel,
            formatBitrate(sizeBytes, runtimeMinutes)
        ].filter(Boolean).join(separator);
        techLine = [tenBitTag, dolbyVisionTag, hdrTag, codec, audio, audioChannels].filter(Boolean).join(separator);

        return {
            title: [PROVIDER, qualityLabel, sizeLabel].filter(Boolean).join(separator),
            quality: [languageLine, sourceLine, techLine].filter(Boolean).join("\n")
        };
    }

    function compareReleases(a, b) {
        return b.resolution - a.resolution || (b.bytes || 0) - (a.bytes || 0);
    }

    function createStreamEntry(target, url) {
        var metadata = enrichMetadata(
            target.source,
            target.resolution > 0 ? target.resolution + "p" : "",
            target.serverName,
            target.bytes ? formatSize(target.bytes) : "",
            target.bytes
        );
        return {
            title: metadata.title,
            quality: metadata.quality,
            url: url,
            resolution: target.resolution,
            bytes: target.bytes
        };
    }

    function resolveServerLink(target, linksPageUrl) {
        return sendRequest("GET", target.href, refererHeaders(linksPageUrl)).then(resolveDestination).then(function (destinationUrl) {
            if (!destinationUrl) return null;
            if (destinationUrl.indexOf("boabd.") !== -1) {
                return resolveBoabdLink(destinationUrl).then(function (directUrl) {
                    return directUrl && isPlayableUrl(directUrl) ? directUrl : null;
                });
            }
            return isPlayableUrl(destinationUrl) ? destinationUrl : null;
        }).then(function (streamUrl) {
            return streamUrl ? createStreamEntry(target, streamUrl) : null;
        });
    }

    function collectServerTargets(html, releaseText) {
        var targets = [];
        var seenLinks = {};
        var paragraphPattern = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
        var paragraphMatch;
        var linkPattern;
        var linkMatch;
        var paragraphText;
        var href;
        while ((paragraphMatch = paragraphPattern.exec(html)) !== null) {
            paragraphText = stripHtmlTags(paragraphMatch[1]);
            linkPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
            while ((linkMatch = linkPattern.exec(paragraphMatch[1])) !== null) {
                href = getHtmlAttribute(linkMatch[1], "href") || "";
                if (href.indexOf("http") !== 0 || href.charAt(href.length - 1) === "#" || seenLinks[href]) continue;
                seenLinks[href] = true;
                if (getHostname(href).indexOf("technews24") === -1) continue;
                targets.push({
                    paragraphText: paragraphText,
                    serverName: (stripHtmlTags(linkMatch[2]) || "Server").replace(/\bgds\b/i, "R2"),
                    href: href,
                    index: targets.length,
                    resolution: parseQuality(paragraphText),
                    bytes: parseSizeToBytes(paragraphText),
                    source: (releaseText + " " + paragraphText).toLowerCase()
                });
            }
        }
        return targets.sort(function (a, b) {
            return compareReleases(a, b) || a.index - b.index;
        }).slice(0, 4);
    }

    function resolveLinksPage(linksPageUrl, releaseText) {
        return sendRequest("GET", linksPageUrl, refererHeaders(BASE_URL)).then(function (response) {
            return response ? runAll(collectServerTargets(response.text, releaseText), function (target) {
                return resolveServerLink(target, linksPageUrl);
            }) : [];
        });
    }

    function buildSortPrefix(rank) {
        var prefix = "";
        var bit;
        for (bit = 19; bit >= 0; bit--) prefix += (rank >> bit) & 1 ? "\uFEFF" : "\u200B";
        return prefix;
    }

    function findMoviePage(titles, year) {
        function trySearch(index) {
            if (index >= titles.length) return Promise.resolve(null);
            return fetchHtmlPage(BASE_URL + "/?s=" + encodeURIComponent(titles[index].trim())).then(function (response) {
                var match = response ? pickBestMatch(parseSearchResults(response.text), titles[index], year) : null;
                return match || trySearch(index + 1);
            });
        }
        return trySearch(0);
    }

    function mergeAndSortStreams(rowResults) {
        var seenUrls = {};
        var entries = [];
        rowResults.forEach(function (streams) {
            (streams || []).forEach(function (stream) {
                if (!stream || seenUrls[stream.url]) return;
                seenUrls[stream.url] = true;
                entries.push({ stream: stream, index: entries.length });
            });
        });
        return entries.sort(function (a, b) {
            return compareReleases(a.stream, b.stream) || a.index - b.index;
        }).map(function (entry, rank) {
            var label = buildSortPrefix(rank) + entry.stream.title;
            return {
                name: label,
                title: label,
                url: entry.stream.url,
                quality: entry.stream.quality,
                headers: refererHeaders(BASE_URL + "/")
            };
        });
    }

    if (!/^\d+$/.test(String(tmdbId)) || mediaType !== "movie") return Promise.resolve([]);

    return fetchJson(TMDB_API + "/movie/" + tmdbId + "?api_key=" + TMDB_KEY).then(function (movie) {
        var details = movie || {};
        runtimeMinutes = details.runtime || null;
        var year = parseInt(String(details.release_date || "").split("-")[0], 10) || 0;
        var titles = [details.title, details.original_title].filter(function (title, index, allTitles) {
            return title && allTitles.indexOf(title) === index;
        });
        return titles.length ? findMoviePage(titles, year) : null;
    }).then(function (moviePage) {
        return moviePage ? fetchHtmlPage(moviePage.href).then(function (page) {
            var rows = page ? parseDownloadRows(page.text, moviePage.href).slice(0, 2) : [];
            return runAll(rows, function (row) {
                return postFormData(row.action, { FU: row.FU, FN: row.FN }, moviePage.href).then(resolveDestination).then(function (linksPageUrl) {
                    return linksPageUrl ? resolveLinksPage(linksPageUrl, moviePage.title + " " + row.FN) : null;
                });
            }).then(mergeAndSortStreams);
        }) : [];
    }).then(null, function () {
        return [];
    });
}

module.exports = { getStreams: getStreams };