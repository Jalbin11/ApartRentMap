// ApartRentMap Worker: DFW pilot API + static frontend.
//
// Reads come only from D1. Two outbound calls exist:
//   - the free Census Geocoder, on a price check (no key, no cost);
// No paid or card-backed API is used. Optional providers (src/dataSources/
// providers.js, empty in the pilot) would run from the cron only, never from a
// visitor's request.

import { latLngToCell, gridDisk } from 'h3-js';
import { checkRateLimit } from './lib/ratelimit.js';
import { incrementCounter, getCounters } from './lib/usage.js';
import { refreshProviders } from './refresh.js';
import { PROVIDERS } from './dataSources/providers.js';
import { parseListingUrl, zipFromAddress } from './lib/listingUrl.js';
import { rentVerdict, buyVerdict, median, MIN_CROWD } from './lib/verdict.js';
import { validMoveIn } from './lib/validate.js';

const HEX_RES = 8;
const DFW_BOUNDS = { s: 32.4, w: -97.6, n: 33.1, e: -96.45 };
const inDfw = (lat, lon) => lat > DFW_BOUNDS.s && lat < DFW_BOUNDS.n && lon > DFW_BOUNDS.w && lon < DFW_BOUNDS.e;
const ZIP_ONLY = /^7[5-9]\d{3}$/;
const REPORTS_PER_IP_PER_DAY = 5;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, url, env, ctx);
      } catch (err) {
        console.error(err);
        return json({ error: 'server_error' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    if (PROVIDERS.length) ctx.waitUntil(refreshProviders(env.DB, env).then((r) => console.log('provider refresh', JSON.stringify(r))));
  },
};

async function handleApi(request, url, env, ctx) {
  const p = url.pathname;
  if (request.method === 'POST') {
    // Rate-limit writes only: reads are cached D1 lookups, and KV's free tier
    // allows just 1,000 writes a day. Fails open if KV is unavailable.
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const rl = await checkRateLimit(env.RATE_LIMIT_KV, ip).catch(() => ({ allowed: true }));
    if (!rl.allowed) return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(rl.retryAfterSeconds) });
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'bad_json' }, 400);
    if (p === '/api/check') return handleCheck(body, ip, env);
    if (p === '/api/report') return handleReport(body, ip, env);
    return json({ error: 'not_found' }, 404);
  }

  if (p === '/api/health') return json({ ok: true, time: new Date().toISOString() });
  if (p === '/api/stats') return json({ counters: await getCounters(env.DB) });
  if (p === '/api/meta') return handleMeta(env);
  if (p === '/api/hexes') return cached(request, ctx, 3600, () => handleHexes(env));
  if (p === '/api/crowd') return handleCrowd(env);
  if (p === '/api/cell') return handleCell(url, env);
  return json({ error: 'not_found' }, 404);
}

// --- reads -------------------------------------------------------------------

/** Every DFW hex with its block group's ACS rent and value (static, cached). */
async function handleHexes(env) {
  const { results } = await env.DB.prepare(
    `SELECT h.h3, b.rent, b.rent_moe, b.value, b.value_moe FROM hex h JOIN bg b ON b.geoid = h.bg_geoid`
  ).all();
  return json({
    fields: ['h3', 'rent', 'rentMoe', 'value', 'valueMoe'],
    rows: (results ?? []).map((r) => [r.h3, r.rent, r.rent_moe, r.value, r.value_moe]),
  });
}

/** Hexes with enough crowd reports to outrank Census on the map. */
async function handleCrowd(env) {
  const { results } = await env.DB.prepare(
    `SELECT h3, rent FROM reports WHERE created_at > datetime('now', '-24 months')`
  ).all();
  const by = new Map();
  for (const r of results ?? []) (by.get(r.h3) ?? by.set(r.h3, []).get(r.h3)).push(r.rent);
  const rows = [];
  for (const [h3, rents] of by) if (rents.length >= MIN_CROWD) rows.push([h3, rents.length, median(rents)]);
  return json({ min: MIN_CROWD, total: results?.length ?? 0, rows });
}

async function handleCell(url, env) {
  const h3 = url.searchParams.get('h3') ?? '';
  if (!/^[0-9a-f]{15}$/.test(h3)) return json({ error: 'bad_h3' }, 400);
  const place = await placeForHex(env, h3);
  if (!place) return json({ error: 'outside_pilot' }, 404);
  const zip = place.zip ? await zipRow(env, place.zip) : null;
  const { results } = await env.DB.prepare(
    `SELECT beds, rent, kind FROM reports WHERE h3 = ?1 AND created_at > datetime('now', '-24 months')`
  ).bind(h3).all();
  const crowd = {};
  for (const r of results ?? []) (crowd[r.beds] ??= []).push(r.rent);
  await incrementCounter(env.DB, 'cell_view');
  return json({
    h3,
    bg: place.bg,
    zip,
    crowd: {
      n: results?.length ?? 0,
      min: MIN_CROWD,
      byBeds: Object.fromEntries(Object.entries(crowd).map(([b, xs]) => [b, { n: xs.length, median: xs.length >= 3 ? median(xs) : null }])),
    },
  });
}

async function handleMeta(env) {
  const reports = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports').first();
  return json({
    area: 'Dallas & Tarrant counties, TX',
    bounds: DFW_BOUNDS,
    reports: reports?.n ?? 0,
    providers: PROVIDERS.map((p) => ({ id: p.id, label: p.label, configured: p.isConfigured(env) })),
    sources: [
      { id: 'acs', label: 'Census ACS 2020–24 (5-yr)', grain: 'block group', note: 'Median gross rent and owner-estimated home value, all unit sizes. Lags the market 2–3 years.' },
      { id: 'safmr', label: 'HUD Small Area FMR FY2026', grain: 'ZIP', note: '40th-percentile gross rent by bedrooms.' },
      { id: 'appraisal', label: 'Dallas CAD 2026 / Tarrant AD 2026', grain: 'ZIP', note: 'Appraised values. Texas is a non-disclosure state: sale prices are not public, and appraisals often run below them.' },
      { id: 'zillow', label: 'Zillow ZORI (rent) and ZHVI (home value)', grain: 'ZIP', note: 'Free research CSVs, monthly, with attribution. Used only while this product is free.' },
      { id: 'crowd', label: 'People on this site', grain: 'hex (~0.7 km²)', note: `Anonymous. Replaces Census on the map once a hex has ${MIN_CROWD}+ reports.` },
    ],
  });
}

// --- writes ------------------------------------------------------------------

async function handleCheck(body, ip, env) {
  const mode = body.mode === 'buy' ? 'buy' : 'rent';
  const price = Number(body.price);
  const beds = Math.trunc(Number(body.beds));
  const sqft = Number(body.sqft) || null;
  const input = String(body.input ?? '').trim().slice(0, 500);
  // A point picked from search suggestions or a tapped hex (street, neighborhood, building).
  const pt = body.point && Number.isFinite(+body.point.lat) && Number.isFinite(+body.point.lon) && inDfw(+body.point.lat, +body.point.lon)
    ? { lat: +body.point.lat, lon: +body.point.lon, matched: String(body.point.label ?? '').slice(0, 160) || null, zip: ZIP_ONLY.test(String(body.point.zip ?? '')) ? String(body.point.zip) : null }
    : null;
  if (!input && !pt) return json({ error: 'need_input', message: 'Paste a listing link or type an address.' }, 400);
  const [lo, hi] = mode === 'rent' ? [200, 20000] : [20000, 20000000];
  if (!(price >= lo && price <= hi)) return json({ error: 'bad_price', message: `Enter a ${mode === 'rent' ? 'monthly rent' : 'price'} between $${lo.toLocaleString()} and $${hi.toLocaleString()}.` }, 400);
  if (!(beds >= 0 && beds <= 4)) return json({ error: 'bad_beds' }, 400);

  let address = input;
  let zip = null;
  let host = null;
  if (/^https?:\/\//i.test(input)) {
    const parsed = parseListingUrl(input);
    if (!parsed) return json({ error: 'bad_url', message: "That link didn't parse. Type the address instead." }, 400);
    ({ address, zip, host } = parsed);
    if (!address && !zip) {
      return json({ error: 'need_address', message: `This ${parsed.host} link has no address in it. Type the address instead.` }, 400);
    }
  } else {
    zip = zipFromAddress(input) ?? pt?.zip ?? null;
  }

  let geo = null;
  // A typed house number is more exact than a picked street, so try it first.
  if (address && (!pt || /^\s*\d+\s+\S/.test(address))) geo = await geocode(address).catch(() => null);
  if (!geo && pt) geo = pt;
  let h3 = null;
  let place = null;
  if (geo) {
    h3 = latLngToCell(geo.lat, geo.lon, HEX_RES);
    place = await placeForHex(env, h3);
    zip = zip ?? place?.zip ?? geo.zip ?? null;
  }
  if (!place && !zip) {
    return json({ error: 'not_found', message: "Couldn't place that address. Add the city and ZIP, e.g. 123 Elm St, Dallas TX 75201." }, 422);
  }
  const z = zip ? await zipRow(env, zip) : null;
  if (!place && !z) return json({ error: 'outside_pilot', message: 'The pilot covers Dallas and Tarrant counties for now.' }, 422);

  let result;
  if (mode === 'rent') {
    const crowd = h3 && place ? await crowdNear(env, h3, beds) : [];
    result = rentVerdict({
      price, beds, crowd,
      market: (z?.providers ?? []).map((p) => ({ label: p.label, ...(p.stats?.beds?.[beds] ?? {}) })),
      safmr: z?.safmr?.[`b${beds}`] ?? null,
      zori: z?.zillow?.zori ?? null,
      acs: place?.bg ? { rent: place.bg.rent, moe: place.bg.rentMoe } : null,
    });
  } else {
    result = buyVerdict({ price, beds, sqft, zhvi: z?.zillow?.zhvi ?? null, appraisal: z?.appraisal ?? null, acs: place?.bg ? { value: place.bg.value, moe: place.bg.valueMoe } : null });
  }

  let shared = false;
  if (mode === 'rent' && body.share && h3 && place) {
    shared = await addReport(env, ip, { h3, zip: place.zip, beds, rent: price, kind: 'asking', moveIn: null, bgRent: place.bg?.rent });
  }
  await incrementCounter(env.DB, `check_${mode}`);
  return json({
    mode, price, beds, ...result,
    place: { grain: place ? (geo === pt && body.point?.kind !== 'house' ? 'area' : 'address') : 'zip', matched: geo?.matched ?? null, zip, h3: place ? h3 : null, lat: geo?.lat ?? null, lon: geo?.lon ?? null, host },
    shared: shared === true,
  });
}

async function handleReport(body, ip, env) {
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  const rent = Math.round(Number(body.rent));
  const beds = Math.trunc(Number(body.beds));
  const moveIn = String(body.moveIn ?? '');
  if (!(lat > DFW_BOUNDS.s && lat < DFW_BOUNDS.n && lon > DFW_BOUNDS.w && lon < DFW_BOUNDS.e)) {
    return json({ error: 'outside_pilot', message: 'The pilot covers Dallas and Tarrant counties for now.' }, 422);
  }
  if (!(rent >= 200 && rent <= 20000)) return json({ error: 'bad_rent', message: 'Enter your monthly rent.' }, 400);
  if (!(beds >= 0 && beds <= 4)) return json({ error: 'bad_beds' }, 400);
  if (!validMoveIn(moveIn)) return json({ error: 'bad_move_in', message: 'Pick the month you moved in (within the last 5 years).' }, 400);
  const h3 = latLngToCell(lat, lon, HEX_RES);
  const place = await placeForHex(env, h3);
  if (!place) return json({ error: 'outside_pilot', message: 'Move the pin onto Dallas or Tarrant County.' }, 422);
  const ok = await addReport(env, ip, { h3, zip: place.zip, beds, rent, kind: 'paid', moveIn, bgRent: place.bg?.rent });
  if (ok !== true) return json({ error: ok, message: ok === 'limit' ? "Thanks! You've hit today's limit." : "That rent looks off for this area, so we didn't add it." }, 422);
  await incrementCounter(env.DB, 'report');
  return json({ ok: true, h3 });
}

/** @returns {Promise<true|'limit'|'outlier'>} */
async function addReport(env, ip, r) {
  const ipHash = await hashIp(ip, env.IP_SALT);
  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM reports WHERE ip_hash = ?1 AND created_at > datetime('now', '-1 day')`
  ).bind(ipHash).first();
  if ((recent?.n ?? 0) >= REPORTS_PER_IP_PER_DAY) return 'limit';
  // Outliers: way off this block group's Census median, or this hex's crowd median.
  if (r.bgRent && (r.rent < r.bgRent * 0.25 || r.rent > r.bgRent * 5)) return 'outlier';
  const crowd = await crowdNear(env, r.h3, null, 0);
  if (crowd.length >= MIN_CROWD) {
    const m = median(crowd);
    if (r.rent < m / 3 || r.rent > m * 3) return 'outlier';
  }
  await env.DB.prepare(
    `INSERT INTO reports (h3, zip, beds, rent, kind, move_in, ip_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))`
  ).bind(r.h3, r.zip ?? null, r.beds, r.rent, r.kind, r.moveIn, ipHash).run();
  return true;
}

// --- helpers -----------------------------------------------------------------

async function placeForHex(env, h3) {
  const row = await env.DB.prepare(
    `SELECT b.geoid, b.zip, b.county, b.rent, b.rent_moe, b.value, b.value_moe, b.households, b.renters
     FROM hex h JOIN bg b ON b.geoid = h.bg_geoid WHERE h.h3 = ?1`
  ).bind(h3).first();
  if (!row) return null;
  return {
    zip: row.zip,
    bg: { geoid: row.geoid, county: row.county, rent: row.rent, rentMoe: row.rent_moe, value: row.value, valueMoe: row.value_moe, households: row.households, renters: row.renters },
  };
}

async function zipRow(env, zip) {
  const r = await env.DB.prepare('SELECT * FROM zip_stats WHERE zip = ?1').bind(zip).first();
  if (!r) return null;
  const parse = (s) => (s ? JSON.parse(s) : null);
  const { results: prov } = await env.DB.prepare('SELECT provider, month, json FROM provider_stats WHERE zip = ?1').bind(zip).all();
  const providers = (prov ?? [])
    .map((x) => ({ id: x.provider, label: PROVIDERS.find((p) => p.id === x.provider)?.label, month: x.month, stats: parse(x.json) }))
    .filter((x) => x.label);
  return { zip: r.zip, safmr: parse(r.safmr_json), appraisal: parse(r.appraisal_json), zillow: parse(r.zillow_json), providers };
}

/** Crowd rents in a hex and its ring of neighbors, optionally for one bed count. */
async function crowdNear(env, h3, beds, ring = 1) {
  const cells = gridDisk(h3, ring);
  const marks = cells.map((_, i) => `?${i + 1}`).join(',');
  let sql = `SELECT rent FROM reports WHERE h3 IN (${marks}) AND created_at > datetime('now', '-24 months')`;
  const args = [...cells];
  if (beds != null) {
    sql += ` AND beds = ?${args.length + 1}`;
    args.push(beds);
  }
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  return (results ?? []).map((r) => r.rent);
}

/** Free Census Geocoder (no key). Returns null when there's no match. */
async function geocode(address) {
  const a = /\btx\b|texas/i.test(address) ? address : `${address}, TX`;
  const u = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(a)}&benchmark=Public_AR_Current&format=json`;
  const res = await fetch(u, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const m = (await res.json())?.result?.addressMatches?.[0];
  if (!m) return null;
  return { lat: m.coordinates.y, lon: m.coordinates.x, matched: m.matchedAddress, zip: m.addressComponents?.zip ?? null };
}

async function hashIp(ip, salt = 'apartrentmap-dev-salt') {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${ip}`));
  return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function cached(request, ctx, seconds, build) {
  const cache = globalThis.caches?.default;
  const key = new Request(new URL(request.url).toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const res = await build();
  res.headers.set('Cache-Control', `public, max-age=${seconds}`);
  if (cache && res.ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extraHeaders } });
}
