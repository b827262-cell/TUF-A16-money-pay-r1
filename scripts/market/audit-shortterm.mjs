import { readFile } from 'node:fs/promises';

const shortTermKey = /^market\/shortterm\/(market_quotes|institutional_cash_flows|institutional_futures)\/.+/;
const utcInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const [inventoryPath, asOf = new Date().toISOString()] = process.argv.slice(2);
const now = Date.parse(asOf);
if (!inventoryPath || !utcInstant.test(asOf) || !Number.isFinite(now)) {
  throw new Error('Usage: node scripts/market/audit-shortterm.mjs <inventory.json> [UTC ISO time]');
}
const inventory = JSON.parse(await readFile(inventoryPath, 'utf8'));
if (!Array.isArray(inventory)) throw new Error('Inventory must be an array of {key, expires_at, size} objects');

const summary = { asOf, examined: 0, protected: 0, unknown: 0, expired: 0, expiredBytes: 0, deleted: 0 };
const seen = new Set();
for (const row of inventory) {
  const key = row?.key;
  if (typeof key !== 'string' || !shortTermKey.test(key)) {
    summary.protected += 1;
    continue;
  }
  if (seen.has(key)) throw new Error('Inventory contains duplicate short-term object keys');
  seen.add(key);
  summary.examined += 1;
  const expiresAt = typeof row.expires_at === 'string' ? row.expires_at : '';
  const expires = Date.parse(expiresAt);
  const canonical = Number.isFinite(expires) && new Date(expires).toISOString();
  if (!utcInstant.test(expiresAt) || (canonical !== expiresAt && canonical !== expiresAt.replace(/Z$/, '.000Z')) || !Number.isSafeInteger(row.size) || row.size < 0) {
    summary.unknown += 1;
    continue;
  }
  if (expires < now) {
    summary.expired += 1;
    summary.expiredBytes += row.size;
  }
}
console.log(JSON.stringify(summary));
