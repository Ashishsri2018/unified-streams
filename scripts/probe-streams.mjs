// Probe every stream link for one title, full chain, capped reads only
// (never downloads a full file): file Range probe, or playlist -> variant
// -> EXT-X-MAP init -> first segment. Stream proxyHeaders are applied
// like a header-honouring player. Output is one redacted JSON record per
// stream (host/title/statuses only, never full URLs) plus a summary line.
//
// Usage (local gateway from source, default loopback base):
//   node scripts/probe-streams.mjs movie/tt15239678
//   node scripts/probe-streams.mjs 'series/tt0944947:1:1'
// Against a deployed instance (probes from your own IP):
//   GATEWAY_BASE_URL=https://unified-streams-production.up.railway.app \
//     node scripts/probe-streams.mjs movie/tt9362722
// From the Railway egress IP (matches fleet token minting): inject this
// file into the container over SSH and run it there (gateway listens on
// [::1]:$PORT inside the container, 8080 on Railway):
//   B64=$(base64 -w0 scripts/probe-streams.mjs)
//   railway ssh --service unified-streams --environment production \
//     "node -e \"require('fs').writeFileSync('/tmp/probe-streams.mjs',Buffer.from(process.argv[1],'base64'))\" $B64 && node /tmp/probe-streams.mjs 'series/tt13210838:2:5'"
// Diagnostic only: creates /tmp files in the container (ephemeral), and
// the stream-list fetch itself costs one normal gateway fan-out.
const ROUTE = process.argv[2] || 'movie/tt15239678';
const BASE_URL = (
  process.env.GATEWAY_BASE_URL ||
  process.argv[3] ||
  `http://[::1]:${process.env.PORT || 8080}`
).replace(/\/+$/, '');
const CAP_FILE = 262144;
const CAP_PLAYLIST = 524288;
const CAP_SEG = 65536;
const TIMEOUT_MS = 10000;
const CONCURRENCY = 6;

async function fetchCap(url, headers, cap, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal, redirect: 'follow' });
    const finalUrl = res.url;
    let body = Buffer.alloc(0);
    if (res.body) {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(Buffer.from(value));
          total += value.length;
          if (total >= cap) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
      }
      body = Buffer.concat(chunks);
    }
    return { status: res.status, headers: res.headers, body, finalUrl, error: null };
  } catch (e) {
    return {
      status: null,
      headers: null,
      body: Buffer.alloc(0),
      finalUrl: url,
      error: `${e.name}: ${e.message}`.slice(0, 120),
    };
  } finally {
    clearTimeout(t);
  }
}

function sniff(body) {
  if (!body || body.length === 0) return 'empty';
  const head = body.subarray(0, 4096).toString('utf8', 0, Math.min(4096, body.length));
  const text = head.replace(/^\uFEFF/, '').trimStart();
  if (text.startsWith('#EXTM3U')) return 'hls';
  if (/<mpd[\s>]/i.test(head.slice(0, 2000))) return 'dash';
  const low = head.toLowerCase();
  if (low.trimStart().startsWith('<!doctype html') || low.slice(0, 2000).includes('<html')) return 'html';
  if (body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3) return 'matroska';
  if (body.length > 12 && body.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  if (body[0] === 0x50 && body[1] === 0x4b) return 'zip';
  if (body[0] === 0x47) return 'ts';
  if (text.startsWith('{') || text.startsWith('[')) return 'json';
  return 'binary';
}

function hostOf(u) {
  try { return new URL(u).hostname; } catch { return '?'; }
}
function extOf(u) {
  try {
    const p = new URL(u).pathname;
    const m = p.match(/\.([a-z0-9]{2,5})$/i);
    return m ? m[1].toLowerCase() : '(none)';
  } catch { return '(none)'; }
}
function isPlaylistUrl(u) {
  try {
    const p = new URL(u);
    return (
      p.pathname.toLowerCase().endsWith('.m3u8') ||
      p.pathname.toLowerCase().endsWith('.m3u') ||
      p.pathname.includes('/proxy/manifest')
    );
  } catch { return false; }
}
function firstUriLine(text) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('#EXT-X-STREAM-INF') && lines[i + 1]) return lines[i + 1].trim();
  }
  for (const l of lines) {
    const t = l.trim();
    if (t && !t.startsWith('#')) return t;
  }
  return null;
}
function mapUri(text) {
  const line = text.split(/\r?\n/).find((l) => l.startsWith('#EXT-X-MAP'));
  if (!line) return null;
  const m = /URI="([^"]+)"/.exec(line);
  return m ? m[1] : null;
}
function resolve(base, rel) {
  try { return new URL(rel, base).toString(); } catch { return rel; }
}

function streamHeaders(s) {
  const req = (((s.behaviorHints || {}).proxyHeaders || {}).request) || {};
  const out = {};
  if (req && typeof req === 'object' && !Array.isArray(req)) {
    for (const [k, v] of Object.entries(req)) if (typeof v === 'string') out[k] = v;
  }
  if (!Object.keys(out).some((k) => k.toLowerCase() === 'user-agent')) {
    out['User-Agent'] =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
  }
  return out;
}

async function probeStream(s, idx) {
  const title = String(s.title || '')
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const rec = { i: idx, title, name: String(s.name || '').slice(0, 40) };
  if (s.ytId) return { ...rec, cls: 'yt', host: null };
  if (s.infoHash && !(s.url || s.externalUrl)) return { ...rec, cls: 'torrent', host: null };
  const kind = s.externalUrl ? 'external' : 'url';
  const raw = s.externalUrl || s.url || '';
  if (raw.startsWith('magnet:')) return { ...rec, cls: 'torrent', host: null };
  const url = raw.startsWith('/') ? BASE_URL + raw : raw;
  // Gateway proxy URLs may carry the public host; rewrite to the base in use.
  let fetchUrl = url;
  try {
    const u = new URL(url);
    if (u.pathname.startsWith('/proxy/')) fetchUrl = BASE_URL + u.pathname + u.search;
  } catch { /* keep raw */ }
  const headers = streamHeaders(s);
  rec.kind = kind;
  rec.host = hostOf(url);
  rec.ext = extOf(url);
  rec.isProxy = url.includes('/proxy/manifest');
  const playlistLike = isPlaylistUrl(url);

  if (kind === 'external') {
    const r = await fetchCap(fetchUrl, { ...headers, Range: `bytes=0-${CAP_SEG - 1}` }, CAP_SEG);
    rec.listStatus = r.status;
    rec.sniff = sniff(r.body);
    rec.cls = 'external';
    if (r.error) rec.error = r.error;
    return rec;
  }

  if (!playlistLike) {
    // Could still be an HLS playlist served from an extensionless endpoint;
    // a ranged fetch doubles as the probe (sniff decides).
    const r = await fetchCap(fetchUrl, { ...headers, Range: `bytes=0-${CAP_FILE - 1}` }, CAP_FILE);
    rec.listStatus = r.status;
    rec.sniff = sniff(r.body);
    if (r.error) {
      rec.cls = 'fail_network';
      rec.error = r.error;
      return rec;
    }
    if (r.status === 200 || r.status === 206) {
      if (rec.sniff === 'hls') {
        // Extensionless playlist: continue to variant stage below.
        rec.playlistBody = r.body.toString('utf8');
      } else if (rec.sniff === 'html' || rec.sniff === 'json' || rec.sniff === 'empty') {
        rec.cls = `fail_${rec.sniff}`;
        return rec;
      } else {
        rec.cls = 'playable_file';
        return rec;
      }
    } else {
      rec.cls = `fail_http_${r.status}`;
      return rec;
    }
  }

  // Playlist stage chain.
  let playlistText;
  if (rec.playlistBody) {
    playlistText = rec.playlistBody;
    delete rec.playlistBody;
  } else {
    const r = await fetchCap(fetchUrl, { ...headers, Accept: 'application/vnd.apple.mpegurl,*/*' }, CAP_PLAYLIST);
    rec.listStatus = r.status;
    rec.sniff = sniff(r.body);
    if (r.error) {
      rec.cls = 'fail_network';
      rec.error = r.error;
      return rec;
    }
    if (!(r.status >= 200 && r.status < 300) || rec.sniff !== 'hls') {
      rec.cls = r.status >= 400 ? `fail_http_${r.status}` : `fail_${rec.sniff}`;
      rec.bodyHead = r.body.subarray(0, 120).toString('utf8').replace(/\s+/g, ' ');
      return rec;
    }
    playlistText = r.body.toString('utf8');
  }
  const variantRel = firstUriLine(playlistText);
  if (!variantRel) {
    rec.cls = 'fail_no_variant';
    return rec;
  }
  const variantUrl = resolve(fetchUrl, variantRel);
  let variantFetch = variantUrl;
  try {
    const vu = new URL(variantUrl);
    if (vu.pathname.startsWith('/proxy/')) variantFetch = BASE_URL + vu.pathname + vu.search;
  } catch { /* keep */ }
  const vr = await fetchCap(variantFetch, { ...headers, Accept: 'application/vnd.apple.mpegurl,*/*' }, CAP_PLAYLIST);
  rec.variantStatus = vr.status;
  if (vr.error) {
    rec.cls = 'fail_variant_network';
    rec.error = vr.error;
    return rec;
  }
  const vText = vr.body.toString('utf8');
  if (!(vr.status >= 200 && vr.status < 300) || sniff(vr.body) !== 'hls') {
    rec.cls = vr.status >= 400 ? `fail_variant_http_${vr.status}` : 'fail_variant_bad';
    rec.bodyHead = vr.body.subarray(0, 120).toString('utf8').replace(/\s+/g, ' ');
    return rec;
  }
  const segRel = firstUriLine(vText);
  const mapRel = mapUri(vText);
  rec.segHost = segRel ? hostOf(resolve(variantFetch, segRel)) : null;
  let segOk = false;
  let initOk = null;
  if (mapRel) {
    const initUrl = resolve(variantFetch, mapRel);
    const ir = await fetchCap(initUrl, { ...headers, Range: `bytes=0-${CAP_SEG - 1}` }, CAP_SEG);
    rec.initStatus = ir.status;
    initOk = ir.status === 200 || ir.status === 206;
  }
  if (segRel) {
    const segUrl = resolve(variantFetch, segRel);
    const sr = await fetchCap(segUrl, { ...headers, Range: `bytes=0-${CAP_SEG - 1}` }, CAP_SEG);
    rec.segStatus = sr.status;
    rec.segSniff = sniff(sr.body);
    if (sr.error) rec.segError = sr.error;
    segOk =
      (sr.status === 200 || sr.status === 206) &&
      rec.segSniff !== 'html' &&
      rec.segSniff !== 'json' &&
      rec.segSniff !== 'empty';
    if (!segOk) rec.segHead = sr.body.subarray(0, 120).toString('utf8').replace(/\s+/g, ' ');
  }
  rec.cls = segOk ? (initOk === false ? 'playable_noinit' : 'playable_fullchain') : 'fail_segment';
  return rec;
}

async function main() {
  let egress = null;
  try {
    const r = await fetchCap('https://api.ipify.org', {}, 64, 8000);
    egress = r.body.toString('utf8').trim();
  } catch { /* ignore */ }
  console.log(JSON.stringify({ meta: 'egress_ip', ip: egress }));
  const res = await fetch(`${BASE_URL}/stream/${ROUTE}.json`, {
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json();
  const streams = data.streams || [];
  console.log(JSON.stringify({ meta: 'count', n: streams.length }));
  const results = new Array(streams.length);
  let next = 0;
  async function worker() {
    while (next < streams.length) {
      const i = next++;
      try {
        results[i] = await probeStream(streams[i], i);
      } catch (e) {
        results[i] = { i, cls: 'probe_crash', error: String(e).slice(0, 120) };
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  for (const r of results) console.log(JSON.stringify(r));
  const counts = {};
  for (const r of results) counts[r.cls] = (counts[r.cls] || 0) + 1;
  console.log(JSON.stringify({ meta: 'summary', counts }));
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exitCode = 1;
});
