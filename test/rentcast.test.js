import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers/d1.js';
import { reserveRentcastCall, MONTHLY_CAP, callsThisMonth } from '../src/lib/rentcastBudget.js';
import { fetchRentcastMarket, parseRentcastMarket } from '../src/dataSources/rentcast.js';
import { refreshRentcast } from '../src/refresh.js';

const FIXTURE = {
  id: '75204', zipCode: '75204',
  rentalData: {
    lastUpdatedDate: '2026-12-01T00:00:00.000Z', averageRent: 2010, medianRent: 1850, totalListings: 412,
    dataByBedrooms: [
      { bedrooms: 0, averageRent: 1310, medianRent: 1275, totalListings: 60 },
      { bedrooms: 1, averageRent: 1625, medianRent: 1580, totalListings: 210 },
      { bedrooms: 2, averageRent: 2480, medianRent: 2350, totalListings: 110 },
      { bedrooms: 5, averageRent: 6100, medianRent: 6000, totalListings: 2 },
    ],
  },
};
const okFetch = () => { const f = async () => { f.calls++; return new Response(JSON.stringify(FIXTURE), { status: 200 }); }; f.calls = 0; return f; };
const DEC = new Date('2026-12-15T12:00:00Z');

test('cap is 45 calls a month', () => assert.equal(MONTHLY_CAP, 45));

test('call 46 in a calendar month is blocked before any network request', async () => {
  const db = makeD1();
  const f = okFetch();
  for (let i = 1; i <= 45; i++) {
    const r = await fetchRentcastMarket(db, '75204', { apiKey: 'test', fetchImpl: f, now: DEC });
    assert.equal(r.blocked, false, `call ${i} should be allowed`);
  }
  assert.equal(f.calls, 45);
  const r46 = await fetchRentcastMarket(db, '75204', { apiKey: 'test', fetchImpl: f, now: DEC });
  assert.equal(r46.blocked, true);
  assert.equal(f.calls, 45, 'no 46th request reached the network');
  for (let i = 0; i < 10; i++) assert.equal((await reserveRentcastCall(db, { now: DEC })).allowed, false);
  assert.equal(await callsThisMonth(db, DEC), 45);
});

test('the budget resets in a new month', async () => {
  const db = makeD1();
  for (let i = 0; i < 45; i++) await reserveRentcastCall(db, { now: DEC });
  assert.equal((await reserveRentcastCall(db, { now: DEC })).allowed, false);
  const jan = await reserveRentcastCall(db, { now: new Date('2027-01-01T00:00:01Z') });
  assert.deepEqual(jan, { allowed: true, month: '2027-01', calls: 1 });
});

test('a zero or bad cap allows nothing', async () => {
  const db = makeD1();
  assert.equal((await reserveRentcastCall(db, { cap: 0, now: DEC })).allowed, false);
  assert.equal((await reserveRentcastCall(db, { cap: NaN, now: DEC })).allowed, false);
});

test('parses market stats by bedrooms, folding 5+ into 4', () => {
  const s = parseRentcastMarket(FIXTURE);
  assert.equal(s.median, 1850);
  assert.deepEqual(s.beds[1], { avg: 1625, median: 1580, n: 210 });
  assert.equal(s.beds[4].median, 6000);
  assert.equal(parseRentcastMarket({}), null);
});

function seedZips(db, n) {
  for (let i = 0; i < n; i++) db.raw.prepare('INSERT INTO zip_stats (zip, renters, rentcast_enabled) VALUES (?, ?, 1)').run(String(75000 + i), 1000 - i);
}

test('refresh skips cleanly without a key', async () => {
  const db = makeD1();
  seedZips(db, 3);
  const f = okFetch();
  const r = await refreshRentcast(db, {}, { fetchImpl: f, now: DEC });
  assert.equal(r.skipped, 'no_key');
  assert.equal(f.calls, 0);
});

test('refresh fills 45 ZIPs over a few runs, then makes no more calls that month', async () => {
  const db = makeD1();
  seedZips(db, 60); // more enabled ZIPs than the cap
  const f = okFetch();
  const env = { RENTCAST_API_KEY: 'test' };
  for (let run = 0; run < 10; run++) await refreshRentcast(db, env, { fetchImpl: f, now: DEC });
  assert.equal(f.calls, 45);
  const { n } = db.raw.prepare("SELECT COUNT(*) AS n FROM zip_stats WHERE rentcast_month = '2026-12'").get();
  assert.equal(n, 45);
});
