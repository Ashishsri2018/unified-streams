// Minimal zero-dependency residential proxy for temporary WAF testing.
//
// Runs anywhere Node runs (Termux, VPS, laptop). Supports plain HTTP
// forwarding and HTTPS tunneling via CONNECT, which is what undici's
// ProxyAgent and curl need. Credentials come from env; nothing is hardcoded.
//
// Usage:
//   PROXY_USER=tester PROXY_PASS='long-random-pass' PORT=3128 node proxy.mjs
//
// Optional:
//   ALLOW_HOSTS='cinevood.plus,showbox.media'  comma-suffix allowlist
//                                              (default: allow all hosts)
//   STATS_PORT=3129                            stats HTTP port (default:
//                                              PORT+1; set 0 to disable)
//
// Binds loopback by default (set BIND_HOST=0.0.0.0 explicitly for tailnet
// exposure); auth is required for every request. Never expose it open to
// the internet.

import { createServer } from 'node:http';
import net from 'node:net';
import tls from 'node:tls';

const PORT = Number(process.env.PORT || 3128);
const USER = process.env.PROXY_USER;
const PASS = process.env.PROXY_PASS;
if (!USER || !PASS) {
  console.error('Set PROXY_USER and PROXY_PASS env vars before starting.');
  process.exit(1);
}
const ALLOW_HOSTS = (process.env.ALLOW_HOSTS || '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';

// Parse a CONNECT authority ("host:port" or "[ipv6]:port") without throwing.
function parseConnectAuthority(url) {
  const value = String(url || '');
  let hostname = '';
  let port = 443;
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end === -1) return null;
    hostname = value.slice(1, end);
    const rest = value.slice(end + 1);
    if (rest.startsWith(':')) port = Number(rest.slice(1));
    else if (rest) return null;
  } else {
    const idx = value.lastIndexOf(':');
    if (idx === -1) {
      hostname = value;
    } else {
      hostname = value.slice(0, idx);
      port = Number(value.slice(idx + 1));
    }
  }
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { hostname, port };
}

const EXPECTED_AUTH = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');

function authorized(req) {
  return req.headers['proxy-authorization'] === EXPECTED_AUTH;
}

function hostAllowed(hostname) {
  if (ALLOW_HOSTS.length === 0) return true;
  const h = hostname.toLowerCase();
  return ALLOW_HOSTS.some((suffix) => h === suffix || h.endsWith('.' + suffix));
}

// --- Connection tracking -------------------------------------------------
// Bounded maps so a long-running test cannot grow memory unboundedly.
const MAX_HOST_HISTORY = 50;
const startedAt = Date.now();
const stats = {
  active: 0,          // currently open proxy connections
  tunnels: 0,         // CONNECT tunnels opened
  forwarded: 0,       // plain HTTP requests forwarded
  authFailures: 0,
  hostBlocked: 0,
  upstreamErrors: 0,
  bytesUp: 0,         // bytes client -> upstream (best effort)
  bytesDown: 0,       // bytes upstream -> client (best effort)
  hosts: {},          // hostname -> count, capped at MAX_HOST_HISTORY
};

function trackHost(hostname) {
  const key = hostname.toLowerCase();
  stats.hosts[key] = (stats.hosts[key] || 0) + 1;
  if (Object.keys(stats.hosts).length > MAX_HOST_HISTORY) {
    // Drop the oldest entries; object key order is insertion order.
    for (const old of Object.keys(stats.hosts).slice(0, Object.keys(stats.hosts).length - MAX_HOST_HISTORY)) {
      delete stats.hosts[old];
    }
  }
}

function topHosts(limit = 10) {
  return Object.entries(stats.hosts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([host, count]) => ({ host, count }));
}

function countSocketBytes(socket) {
  // Count from the upstream socket itself instead of adding extra 'data'
  // listeners, which would switch a piped stream into flowing mode.
  socket.once('close', () => {
    stats.bytesUp += socket.bytesWritten || 0;
    stats.bytesDown += socket.bytesRead || 0;
  });
}

function deny(res, status, message, extraHeaders) {
  res.writeHead(status, { 'content-type': 'text/plain', ...(extraHeaders || {}) });
  res.end(message);
}

const server = createServer((req, res) => {
  if (!authorized(req)) {
    stats.authFailures += 1;
    // Chromium refuses to retry when the 407 challenge omits Proxy-Authenticate.
    return deny(res, 407, 'Proxy authentication required', { 'proxy-authenticate': 'Basic realm="residential-proxy"' });
  }

  // Plain HTTP: absolute-form URL in the request line.
  let target;
  try {
    target = new URL(req.url);
  } catch {
    return deny(res, 400, 'Bad request URL');
  }
  if (!hostAllowed(target.hostname)) {
    stats.hostBlocked += 1;
    return deny(res, 403, `Host not allowed: ${target.hostname}`);
  }

  stats.active += 1;
  stats.forwarded += 1;
  trackHost(target.hostname);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    stats.active -= 1;
  };
  res.on('finish', finish);
  res.on('close', finish);

  const headers = { ...req.headers };
  delete headers['proxy-connection'];
  delete headers['proxy-authorization'];
  const upstream = net.connect(Number(target.port || 80), target.hostname, () => {
    const path = (target.pathname + target.search) || '/';
    upstream.write(
      `${req.method} ${path} HTTP/1.1\r\n${Object.entries(headers)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
        .join('\r\n')}\r\n\r\n`,
    );
    countSocketBytes(upstream);
    upstream.pipe(res);
    req.pipe(upstream);
  });
  upstream.on('error', (err) => {
    stats.upstreamErrors += 1;
    if (!res.headersSent) deny(res, 502, `Upstream error: ${err.message}`);
    else res.destroy();
    finish();
  });
});

// HTTPS tunneling via CONNECT.
server.on('connect', (req, clientSocket, head) => {
  if (!authorized(req)) {
    stats.authFailures += 1;
    clientSocket.write(
      'HTTP/1.1 407 Proxy Authentication Required\r\n' +
      'Proxy-Authenticate: Basic realm="residential-proxy"\r\n' +
      '\r\n',
    );
    return clientSocket.end();
  }
  const authority = parseConnectAuthority(req.url);
  if (!authority) {
    clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    return clientSocket.end();
  }
  const { hostname, port } = authority;
  if (!hostAllowed(hostname)) {
    stats.hostBlocked += 1;
    clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return clientSocket.end();
  }

  stats.active += 1;
  stats.tunnels += 1;
  trackHost(hostname);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    stats.active -= 1;
  };
  clientSocket.on('close', finish);
  clientSocket.on('error', finish);

  let upstream;
  try {
    upstream = net.connect(port, hostname, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    countSocketBytes(upstream);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  } catch {
    clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    clientSocket.end();
    finish();
    return;
  }
  upstream.on('error', () => {
    stats.upstreamErrors += 1;
    clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    clientSocket.end();
    finish();
  });
  clientSocket.on('error', () => upstream.destroy());
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`Residential proxy listening on ${BIND_HOST}:${PORT} (user: ${USER})`);
});

// --- Stats endpoint ------------------------------------------------------
// Loopback-only HTTP server exposing live connection stats and egress IP.
const STATS_PORT = process.env.STATS_PORT !== undefined
  ? Number(process.env.STATS_PORT)
  : PORT + 1;
let statsServer;
if (STATS_PORT > 0) {
  statsServer = createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain' });
      return res.end('method not allowed');
    }
    if (req.url === '/stats' || req.url === '/stats/') {
      const body = JSON.stringify({
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        activeConnections: stats.active,
        tunnels: stats.tunnels,
        forwardedRequests: stats.forwarded,
        authFailures: stats.authFailures,
        hostBlocked: stats.hostBlocked,
        upstreamErrors: stats.upstreamErrors,
        bytesUp: stats.bytesUp,
        bytesDown: stats.bytesDown,
        topHosts: topHosts(),
      }, null, 2);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(body);
    }
    if (req.url === '/egress' || req.url === '/egress/') {
      // Resolve the public egress IP by tunneling through this proxy itself:
      // CONNECT to the proxy, speak TLS inside the tunnel, fetch ipify.
      const proxyAuth = Buffer.from(`${USER}:${PASS}`).toString('base64');
      const raw = net.connect(PORT, '127.0.0.1');
      let settled = false;
      let tlsSocket;
      const timer = setTimeout(() => finish({ error: 'egress check timeout' }), 10000);
      const finish = (body) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { raw.destroy(); } catch { /* socket already gone */ }
        try { tlsSocket?.destroy(); } catch { /* socket already gone */ }
        res.writeHead(body && body.error ? 502 : 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      raw.on('error', (err) => finish({ error: err.message || String(err) }));
      raw.setTimeout(10000, () => finish({ error: 'egress tunnel timeout' }));
      let connectBuf = '';
      let tunnelEstablished = false;
      raw.on('data', (chunk) => {
        if (tunnelEstablished) return;
        connectBuf += chunk.toString('latin1');
        const headerEnd = connectBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const head = connectBuf.slice(0, headerEnd);
        if (!head.startsWith('HTTP/1.1 200')) {
          return finish({ error: 'egress tunnel failed: ' + head.split('\r\n')[0] });
        }
        tunnelEstablished = true;
        tlsSocket = tls.connect(
          { socket: raw, servername: 'api.ipify.org' },
          () => {
            tlsSocket.write(
              'GET /?format=json HTTP/1.1\r\nHost: api.ipify.org\r\nConnection: close\r\n\r\n',
            );
          },
        );
        tlsSocket.on('error', (err) => finish({ error: err.message || String(err) }));
        let body = '';
        tlsSocket.on('data', (d) => {
          body += d.toString('utf8');
          const match = body.match(/"ip"\s*:\s*"([^"]+)"/);
          if (match) finish({ egressIp: match[1] });
        });
        tlsSocket.on('end', () => {
          const match = body.match(/"ip"\s*:\s*"([^"]+)"/);
          finish(match ? { egressIp: match[1] } : { error: 'egress response had no ip field' });
        });
      });
      raw.on('connect', () => {
        raw.write(
          `CONNECT api.ipify.org:443 HTTP/1.1\r\nHost: api.ipify.org:443\r\n` +
          `Proxy-Authorization: Basic ${proxyAuth}\r\n\r\n`,
        );
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  statsServer.listen(STATS_PORT, '127.0.0.1', () => {
    console.log(`Stats endpoint on 127.0.0.1:${STATS_PORT} (/stats, /egress)`);
  });
  statsServer.on('error', (err) => {
    console.error(`Stats server failed to start: ${err.message}`);
  });
}

// Basic lifecycle so Ctrl-C / process exit is clean.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (statsServer) statsServer.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}