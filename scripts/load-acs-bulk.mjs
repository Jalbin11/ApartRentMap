// Loads real Census ACS 5-year median rent by bedroom count (table B25031)
// for every ZIP in src/lib/cities.js into D1, with no API key.
// Downloads the public table-based Summary File (~38 MB), keeps only our ZIPs,
// and writes them as source='census-acs'. Also clears any 'fixture' demo rows.
//
// Usage:
//   node scripts/load-acs-bulk.mjs --local    # local D1 (wrangler dev)
//   node scripts/load-acs-bulk.mjs --remote   # deployed D1
//   node scripts/load-acs-bulk.mjs --sql-only # just print the SQL file path
//
// ACS publishes once a year (December). Rerun after bumping BULK_YEAR.

import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { allZips } from '../src/lib/cities.js';
import { BULK_URL, BULK_YEAR, parseAcsBulk } from '../src/dataSources/censusBulk.js';

const mode = process.argv[2] ?? '--sql-only';
if (!['--local', '--remote', '--sql-only'].includes(mode)) {
  console.error('Usage: node scripts/load-acs-bulk.mjs [--local|--remote|--sql-only]');
  process.exit(1);
}

const index = allZips();
const byZip = new Map(index.map((z) => [z.zip, z]));

console.log(`Downloading ${BULK_URL} ...`);
const res = await fetch(BULK_URL);
if (!res.ok) throw new Error(`Census bulk file returned ${res.status}`);
const rows = parseAcsBulk(await res.text(), new Set(byZip.keys()));

const now = new Date().toISOString();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = [`DELETE FROM rent_observations WHERE source = 'fixture';`];
for (const r of rows) {
  const z = byZip.get(r.zip);
  sql.push(
    `INSERT OR REPLACE INTO rent_observations (city, zip, unit_type, median_rent, lat, lon, source, source_period, updated_at) VALUES (${q(z.city)}, ${q(r.zip)}, ${q(r.unitType)}, ${r.medianRent}, ${z.lat}, ${z.lon}, 'census-acs', ${q(BULK_YEAR)}, ${q(now)});`
  );
}

const missing = index.length * 3 - rows.length;
console.log(`Parsed ${rows.length} observations for ${index.length} ZIPs (${missing} ZIP/unit combos suppressed by Census).`);

const dir = mkdtempSync(path.join(tmpdir(), 'apartrentmap-acs-'));
const sqlPath = path.join(dir, 'acs.sql');
writeFileSync(sqlPath, sql.join('\n') + '\n');

if (mode === '--sql-only') {
  console.log(sqlPath);
} else {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'apartrentmap-db', mode, '--file', sqlPath], {
    stdio: 'inherit',
    cwd: path.resolve(new URL('.', import.meta.url).pathname, '..'),
  });
}
