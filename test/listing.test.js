import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseListingUrl, zipFromAddress } from '../src/lib/listingUrl.js';
import { rentVerdict, buyVerdict } from '../src/lib/verdict.js';
import { validMoveIn } from '../src/lib/validate.js';

test('parses addresses from listing URL text', () => {
  const cases = [
    ['https://www.zillow.com/homedetails/1234-Elm-St-APT-5-Dallas-TX-75204/123456_zpid/', '1234 Elm St APT 5 Dallas TX 75204'],
    ['https://www.realtor.com/realestateandhomes-detail/4500-Gaston-Ave_Dallas_TX_75246_M12345-67890', '4500 Gaston Ave Dallas TX 75246'],
    ['https://www.redfin.com/TX/Fort-Worth/2100-W-7th-St-76107/unit-210/home/123', '2100 W 7th St Fort Worth TX 76107'],
    ['https://hotpads.com/3000-n-hall-st-dallas-tx-75204-1abcd/pad', '3000 n hall st dallas tx 75204'],
  ];
  for (const [url, want] of cases) assert.equal(parseListingUrl(url).address, want, url);
});

test('a building-name URL gives no address', () => {
  const r = parseListingUrl('https://www.apartments.com/the-katy-dallas-tx/abc123/');
  assert.equal(r.address, null);
  assert.equal(r.host, 'apartments.com');
  assert.equal(parseListingUrl('not a url'), null);
});

test('zip from typed address', () => assert.equal(zipFromAddress('100 Main St, Dallas TX 75201'), '75201'));

test('rent verdict uses the crowd once there are 5 reports', () => {
  const r = rentVerdict({ price: 2000, beds: 1, crowd: [1500, 1550, 1600, 1650, 1700], safmr: 1600, acs: { rent: 1400, moe: 100 } });
  assert.equal(r.primary.key, 'crowd');
  assert.equal(r.verdict, 'high');
  assert.equal(r.primary.pct, 100);
  assert.deepEqual(r.others.map((o) => o.key), ['safmr', 'acs']);
});

test('rent verdict falls back to HUD SAFMR with a wider band', () => {
  assert.equal(rentVerdict({ price: 1900, beds: 1, crowd: [1, 2], safmr: 1600 }).verdict, 'fair');
  assert.equal(rentVerdict({ price: 1200, beds: 1, safmr: 1600 }).verdict, 'low');
  assert.equal(rentVerdict({ price: 1500, beds: 1 }).verdict, 'unknown');
});

test('buy verdict prefers $/sq ft when given', () => {
  const appraisal = { median: 400000, n: 900, psf: 200, beds: { 3: { n: 400, median: 380000 } }, district: 'Dallas CAD 2026' };
  const r = buyVerdict({ price: 700000, beds: 3, sqft: 2000, appraisal });
  assert.equal(r.primary.key, 'psf');
  assert.equal(r.verdict, 'high');
});

test('move-in month must be within 5 years', () => {
  const now = new Date('2026-12-28T00:00:00Z');
  assert.equal(validMoveIn('2026-06', now), true);
  assert.equal(validMoveIn('2020-01', now), false);
  assert.equal(validMoveIn('2027-05', now), false);
  assert.equal(validMoveIn('2026-13', now), false);
});
