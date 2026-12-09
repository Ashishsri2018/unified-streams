import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    endpoint: { type: 'string' },
    token: { type: 'string' },
    limit: { type: 'string', default: '20' },
    fleet: { type: 'string' },
    level: { type: 'string' },
  },
  strict: false,
});

const endpoint = values.endpoint || process.env.CLOUDFLARE_WORKER_URL;
// Token via env only: argv is visible in process listings.
const token = process.env.CLOUDFLARE_TOKEN;

if (!endpoint) {
  console.log('No CLOUDFLARE_WORKER_URL specified. Provide via env or --endpoint.');
  process.exit(0);
}

async function queryLogs() {
  const url = new URL(`${endpoint.replace(/\/+$/, '')}/v1/query`);
  if (values.limit) url.searchParams.set('limit', values.limit);
  if (values.fleet) url.searchParams.set('fleet', values.fleet);

  const headers = {};
  if (token) headers['authorization'] = `Bearer ${token}`;

  const res = await fetch(url, { headers });
  if (!res.ok) {
    console.error(`Query failed: HTTP ${res.status}`);
    process.exit(1);
  }

  const logs = await res.json();
  // /v1/query has no level filter server-side; filter client-side.
  const filtered = values.level && Array.isArray(logs)
    ? logs.filter((e) => e && e.level === values.level)
    : logs;
  console.log(JSON.stringify(filtered, null, 2));
}

queryLogs().catch((err) => {
  console.error('Error querying logs:', err.message);
  process.exit(1);
});
