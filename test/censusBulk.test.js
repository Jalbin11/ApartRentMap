import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAcsBulk } from '../src/dataSources/censusBulk.js';

// Rows copied from the real 2024 acsdt5y2024-b25031.dat file.
const SAMPLE = [
  'GEO_ID|B25031_E001|B25031_M001|B25031_E002|B25031_M002|B25031_E003|B25031_M003|B25031_E004|B25031_M004|B25031_E005|B25031_M005',
  '0100000US|1413|2|1248|5|1235|2|1407|2|1584|4',
  '860Z200US78701|2759|156|1426|320|2727|118|3406|374|-666666666|-222222222',
  '860Z200US78702|2041|141|1735|270|1918|173|2099|358|2616|525',
  '860Z200US99999|900|1|-666666666|-222222222|800|1|950|1|1000|1',
  '',
].join('\n');

test('parseAcsBulk keeps only wanted ZCTAs and maps E002-E004 to unit types', () => {
  const out = parseAcsBulk(SAMPLE, new Set(['78701', '78702']));
  assert.equal(out.length, 6);
  assert.deepEqual(
    out.filter((r) => r.zip === '78701'),
    [
      { zip: '78701', unitType: 'studio', medianRent: 1426 },
      { zip: '78701', unitType: 'one-bed', medianRent: 2727 },
      { zip: '78701', unitType: 'two-bed', medianRent: 3406 },
    ]
  );
});

test('parseAcsBulk drops Census sentinel values', () => {
  const out = parseAcsBulk(SAMPLE, new Set(['99999']));
  assert.deepEqual(out.map((r) => r.unitType), ['one-bed', 'two-bed']);
});

test('parseAcsBulk rejects a file without B25031 columns', () => {
  assert.throws(() => parseAcsBulk('GEO_ID|X\n', new Set()));
});
