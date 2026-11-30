import crypto from 'node:crypto';

const ROLES = new Set(['admin', 'internal', 'manifest']);
const role = process.argv[2];
const secret = process.env.APP_SECRET?.trim();

if (!ROLES.has(role)) {
  console.error('Usage: APP_SECRET=... npm run secret:derive -- <admin|internal|manifest>');
  process.exit(1);
}
if (!secret) {
  console.error('APP_SECRET is required.');
  process.exit(1);
}

const token = Buffer.from(
  crypto.hkdfSync(
    'sha256',
    Buffer.from(secret, 'utf8'),
    Buffer.from('unified-streams', 'utf8'),
    Buffer.from(role, 'utf8'),
    32,
  ),
).toString('hex');

console.log(token);
