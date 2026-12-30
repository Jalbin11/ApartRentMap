// Builds the DFW pilot dataset from free public files and writes one SQL file
// for D1. Run from a dev machine (all inputs are yearly), never in the Worker.
//
//   node scripts/build-dfw.mjs <dataDir> [--local|--remote|--sql-only]
//
// <dataDir> must hold (see docs/DATA.md for the exact URLs):
//   cenpop.txt      Census 2020 block-group centers of population, Texas
//   b25064.dat      ACS 2024 5-yr median gross rent (table-based Summary File)
//   b25077.dat      ACS 2024 5-yr median home value
//   b25003.dat      ACS 2024 5-yr tenure (renter households)
//   rel.txt         Census 2020 ZCTA-to-tract relationship file
//   zcta.json       HUD SAFMR ZCTA layer (ZCTA5CE20, INTPTLAT20, INTPTLON20)
//   safmr.json      HUD FY2026 SAFMR table rows for Dallas + Fort Worth metros
//   dcad_zip.json   scripts/appraisal/dcad_agg.py output
//   tad_zip.json    scripts/appraisal/tad_agg.py output
//   Zip_zori_uc_sfrcondomfr_sm_month.csv                      Zillow ZORI (rent)
//   Zip_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv       Zillow ZHVI (value)
//   Zip_zhvi_bdrmcnt_{1..5}_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv  ZHVI by bedrooms
//   (files.zillowstatic.com/research/public_csvs/{zori,zhvi}/...; free research
//   data with attribution: fine while the product is free, ask Zillow before charging)

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { latLngToCell, gridDisk, cellToLatLng } from 'h3-js';

const [dataDir, mode = '--sql-only'] = process.argv.slice(2);
if (!dataDir || !['--local', '--remote', '--sql-only'].includes(mode)) {
  console.error('Usage: node scripts/build-dfw.mjs <dataDir> [--local|--remote|--sql-only]');
  process.exit(1);
}
const read = (f) => readFileSync(path.join(dataDir, f), 'utf8').replace(/^\uFEFF/, '');

export const COUNTIES = { '48113': 'Dallas', '48439': 'Tarrant' };
export const HEX_RES = 8;
const MAX_HEX_KM = 3;

// --- block groups -----------------------------------------------------------
const bgs = new Map();
for (const line of read('cenpop.txt').split('\n').slice(1)) {
  const [st, co, tr, bg, pop, lat, lon] = line.trim().split(',');
  if (!lat) continue;
  const county = st + co;
  if (!COUNTIES[county]) continue;
  bgs.set(county + tr + bg, { geoid: county + tr + bg, county, tract: county + tr, pop: +pop, lat: +lat, lon: +lon });
}

// ACS "not available" sentinels are large negatives; blanks too.
const num = (s) => {
  const n = Number(s);
  return s === '' || s == null || !Number.isFinite(n) || n < 0 ? null : n;
};
function readAcs(file, cols, prefix) {
  const lines = read(file).split('\n');
  const head = lines[0].split('|');
  const idx = cols.map((c) => head.indexOf(c));
  const out = new Map();
  for (const l of lines) {
    if (!l.startsWith(prefix)) continue;
    const p = l.split('|');
    out.set(p[0].slice(prefix.length), idx.map((i) => num(p[i])));
  }
  return out;
}
const BG = '1500000US';
const rent = readAcs('b25064.dat', ['B25064_E001', 'B25064_M001'], BG);
const value = readAcs('b25077.dat', ['B25077_E001', 'B25077_M001'], BG);
const tenureBg = readAcs('b25003.dat', ['B25003_E001', 'B25003_E003'], BG);
const tenureZip = readAcs('b25003.dat', ['B25003_E003'], '860Z200US');

// --- tract -> ZIP (largest land overlap) -------------------------------------
const tractZip = new Map();
for (const l of read('rel.txt').split('\n').slice(1)) {
  const p = l.split('|');
  const zip = p[1];
  const tract = p[9];
  const land = Number(p[15]);
  if (!zip || !tract || !COUNTIES[tract?.slice(0, 5)]) continue;
  const cur = tractZip.get(tract);
  if (!cur || land > cur.land) tractZip.set(tract, { zip, land });
}

for (const b of bgs.values()) {
  const [r, rm] = rent.get(b.geoid) ?? [];
  const [v, vm] = value.get(b.geoid) ?? [];
  const [hh, renters] = tenureBg.get(b.geoid) ?? [];
  Object.assign(b, { rent: r ?? null, rentMoe: rm ?? null, value: v ?? null, valueMoe: vm ?? null, households: hh ?? null, renters: renters ?? null, zip: tractZip.get(b.tract)?.zip ?? null });
}

// --- hexes: each res-8 cell near a block group takes its nearest block group --
function km(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180;
  const x = (bLon - aLon) * r * Math.cos(((aLat + bLat) / 2) * r);
  const y = (bLat - aLat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}
const hexes = new Map();
for (const b of bgs.values()) {
  for (const cell of gridDisk(latLngToCell(b.lat, b.lon, HEX_RES), 5)) {
    const [lat, lon] = cellToLatLng(cell);
    const d = km(lat, lon, b.lat, b.lon);
    if (d > MAX_HEX_KM) continue;
    const cur = hexes.get(cell);
    if (!cur || d < cur.d) hexes.set(cell, { h3: cell, lat, lon, bg: b.geoid, d });
  }
}

// --- ZIPs ---------------------------------------------------------------------
const zcta = new Map();
for (const f of JSON.parse(read('zcta.json')).features) {
  const a = f.attributes;
  zcta.set(a.ZCTA5CE20, { lat: Number(a.INTPTLAT20), lon: Number(a.INTPTLON20) });
}
const safmr = new Map();
for (const f of JSON.parse(read('safmr.json')).features) {
  const a = f.attributes;
  if (!/(Dallas|Fort Worth).*TX/.test(a.FMR_NAME) || !a.ID) continue;
  safmr.set(a.ID, { metro: a.FMR_NAME, b0: a.SAFMR_0BR, b1: a.SAFMR_1BR, b2: a.SAFMR_2BR, b3: a.SAFMR_3BR, b4: a.SAFMR_4BR });
}
// Zillow research CSVs: latest month per ZIP, plus the value 12 months earlier.
function splitCsv(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
function readZillow(file, wanted) {
  const lines = read(file).split('\n');
  const head = splitCsv(lines[0]);
  const zi = head.indexOf('RegionName');
  const si = head.indexOf('State');
  const firstDate = head.findIndex((h) => /^\d{4}-\d{2}-\d{2}$/.test(h));
  const out = new Map();
  for (const l of lines.slice(1)) {
    if (!l.includes(',TX,')) continue;
    const c = splitCsv(l);
    const zip = c[zi]?.padStart(5, '0');
    if (c[si] !== 'TX' || !wanted.has(zip)) continue;
    let last = -1;
    for (let i = c.length - 1; i >= firstDate; i--) if (c[i] !== '' && c[i] != null) { last = i; break; }
    if (last < 0) continue;
    const v = Math.round(Number(c[last]));
    const prev = last - 12 >= firstDate && c[last - 12] ? Number(c[last - 12]) : null;
    out.set(zip, { value: v, month: head[last].slice(0, 7), yoy: prev ? Math.round(((v - prev) / prev) * 1000) / 10 : null });
  }
  return out;
}

const dcad = JSON.parse(read('dcad_zip.json'));
const tad = JSON.parse(read('tad_zip.json'));

const zipSet = new Set([...bgs.values()].map((b) => b.zip).filter(Boolean));
const zori = readZillow('Zip_zori_uc_sfrcondomfr_sm_month.csv', zipSet);
const zhvi = readZillow('Zip_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv', zipSet);
const zhviBeds = [1, 2, 3, 4, 5].map((b) => readZillow(`Zip_zhvi_bdrmcnt_${b}_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv`, zipSet));
function zillowFor(zip) {
  const r = zori.get(zip);
  const v = zhvi.get(zip);
  const beds = {};
  zhviBeds.forEach((m, i) => { const x = m.get(zip); if (x) beds[i + 1] = x.value; });
  if (!r && !v) return null;
  return {
    zori: r ? { value: r.value, month: r.month, yoy: r.yoy } : null,
    zhvi: v ? { all: v.value, month: v.month, yoy: v.yoy, beds } : null,
  };
}
const zips = [...zipSet].map((zip) => {
  const c = zcta.get(zip);
  const appraisal = dcad[zip] ? { ...dcad[zip], district: 'Dallas CAD 2026' } : tad[zip] ? { ...tad[zip], district: 'Tarrant AD 2026 (homesteads)' } : null;
  return { zip, lat: c?.lat ?? null, lon: c?.lon ?? null, safmr: safmr.get(zip) ?? null, appraisal, zillow: zillowFor(zip), renters: tenureZip.get(zip)?.[0] ?? 0 };
});

// --- SQL ----------------------------------------------------------------------
const q = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const sql = ['DELETE FROM hex;', 'DELETE FROM bg;'];
function insertRows(table, cols, rows, extra = '') {
  for (let i = 0; i < rows.length; i += 150) {
    const chunk = rows.slice(i, i + 150).map((r) => `(${r.map(q).join(',')})`).join(',\n');
    sql.push(`INSERT INTO ${table} (${cols.join(',')}) VALUES\n${chunk}${extra};`);
  }
}
insertRows(
  'bg',
  ['geoid', 'county', 'zip', 'lat', 'lon', 'rent', 'rent_moe', 'value', 'value_moe', 'households', 'renters'],
  [...bgs.values()].map((b) => [b.geoid, COUNTIES[b.county], b.zip, +b.lat.toFixed(5), +b.lon.toFixed(5), b.rent, b.rentMoe, b.value, b.valueMoe, b.households, b.renters])
);
insertRows(
  'hex',
  ['h3', 'lat', 'lon', 'bg_geoid'],
  [...hexes.values()].map((h) => [h.h3, +h.lat.toFixed(5), +h.lon.toFixed(5), h.bg])
);
insertRows(
  'zip_stats',
  ['zip', 'lat', 'lon', 'renters', 'safmr_json', 'appraisal_json', 'zillow_json'],
  zips.map((z) => [z.zip, z.lat, z.lon, z.renters, z.safmr && JSON.stringify(z.safmr), z.appraisal && JSON.stringify(z.appraisal), z.zillow && JSON.stringify(z.zillow)]),
  ' ON CONFLICT(zip) DO UPDATE SET lat=excluded.lat, lon=excluded.lon, renters=excluded.renters, safmr_json=excluded.safmr_json, appraisal_json=excluded.appraisal_json, zillow_json=excluded.zillow_json'
);

const withRent = [...bgs.values()].filter((b) => b.rent != null).length;
console.log(`${bgs.size} block groups (${withRent} with rent), ${hexes.size} hexes, ${zips.length} ZIPs (${[...zips].filter((z) => z.safmr).length} with SAFMR, ${[...zips].filter((z) => z.appraisal).length} with appraisal, ${zips.filter((z) => z.zillow?.zori).length} with ZORI, ${zips.filter((z) => z.zillow?.zhvi).length} with ZHVI)`);

const out = path.join(dataDir, 'dfw.sql');
writeFileSync(out, sql.join('\n') + '\n');
if (mode === '--sql-only') console.log(out);
else execFileSync('npx', ['wrangler', 'd1', 'execute', 'apartrentmap-db', mode, '--yes', '--file', out], { stdio: 'inherit', cwd: path.resolve(new URL('.', import.meta.url).pathname, '..') });
