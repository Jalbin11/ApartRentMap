import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers/d1.js';
import { reserveProviderCall } from '../src/lib/providerBudget.js';
import { refreshProviders } from '../src/refresh.js';
import { PROVIDERS } from '../src/dataSources/providers.js';

const DEC = new Date('2026-12-15T12:00:00Z');

function fakeProvider({ cap = 45, zipCount = 45 } = {}) {
  const p = {
    id: 'fake', label: 'Fake', monthlyCap: cap, zipCount, calls: 0,
    isConfigured: (env) => Boolean(env.FAKE_KEY),
    fetchZip: async () => { p.calls++; return { n: 10, beds: { 1: { median: 1500, n: 10 } } }; },
  };
  return p;
}
function seedZips(db, n) {
  for (let i = 0; i < n; i++) db.raw.prepare('INSERT INTO zip_stats (zip, renters) VALUES (?, ?)').run(String(75000 + i), 1000 - i);
}

test('the pilot ships with no paid providers', () => assert.equal(PROVIDERS.length, 0));

test('no providers: refresh makes no calls', async () => {
  const db = makeD1();
  seedZips(db, 5);
  assert.deepEqual(await refreshProviders(db, {}, { now: DEC }), {});
});

test('an unconfigured provider is skipped without a call', async () => {
  const db = makeD1();
  seedZips(db, 5);
  const p = fakeProvider();
  const r = await refreshProviders(db, {}, { providers: [p], now: DEC });
  assert.equal(r.fake.skipped, 'not_configured');
  assert.equal(p.calls, 0);
});

test('the cap blocks the next call before it reaches the provider', async () => {
  const db = makeD1();
  seedZips(db, 60);
  const p = fakeProvider({ cap: 45, zipCount: 60 }); // more ZIPs than the cap allows
  for (let run = 0; run < 10; run++) await refreshProviders(db, { FAKE_KEY: 'x' }, { providers: [p], now: DEC });
  assert.equal(p.calls, 45);
  assert.equal((await reserveProviderCall(db, 'fake', { cap: 45, now: DEC })).allowed, false);
  const { n } = db.raw.prepare("SELECT COUNT(*) AS n FROM provider_stats WHERE provider = 'fake'").get();
  assert.equal(n, 45);
});

test('the budget resets each month and a bad cap allows nothing', async () => {
  const db = makeD1();
  for (let i = 0; i < 3; i++) await reserveProviderCall(db, 'fake', { cap: 3, now: DEC });
  assert.equal((await reserveProviderCall(db, 'fake', { cap: 3, now: DEC })).allowed, false);
  assert.equal((await reserveProviderCall(db, 'fake', { cap: 3, now: new Date('2027-01-02T00:00:00Z') })).allowed, true);
  assert.equal((await reserveProviderCall(db, 'other', { cap: 0, now: DEC })).allowed, false);
});
