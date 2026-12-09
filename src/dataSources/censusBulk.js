// Census ACS 5-Year table-based Summary File — the keyless alternative to the
// ACS API (which now redirects to "missing key" without a free API key).
// One pipe-delimited file per table, every geography in the US, published at
//   https://www2.census.gov/programs-surveys/acs/summary_file/<year>/table-based-SF/data/5YRData/acsdt5y<year>-b25031.dat
// ~38 MB, so it is loaded by scripts/load-acs-bulk.mjs from a dev machine or
// CI (data is annual), never parsed inside the Worker (free-tier CPU limit).
//
// B25031 = Median Gross Rent by Bedrooms. Columns used:
//   B25031_E002 studio, B25031_E003 one bedroom, B25031_E004 two bedroom
// ZCTA rows have GEO_ID "860Z200US<zip>".

export const BULK_YEAR = '2024';
export const BULK_URL = `https://www2.census.gov/programs-surveys/acs/summary_file/${BULK_YEAR}/table-based-SF/data/5YRData/acsdt5y${BULK_YEAR}-b25031.dat`;

const COL_TO_UNIT_TYPE = {
  B25031_E002: 'studio',
  B25031_E003: 'one-bed',
  B25031_E004: 'two-bed',
};
const ZCTA_PREFIX = '860Z200US';

/**
 * Parse the bulk B25031 file, keeping only the requested ZIPs.
 * Census "not available" sentinels (large negatives) are dropped.
 * @param {string} text
 * @param {Set<string>} wantedZips
 * @returns {Array<{zip: string, unitType: string, medianRent: number}>}
 */
export function parseAcsBulk(text, wantedZips) {
  const lines = text.split('\n');
  const header = lines[0].trim().split('|');
  const cols = Object.entries(COL_TO_UNIT_TYPE).map(([name, unitType]) => ({
    idx: header.indexOf(name),
    unitType,
  }));
  if (cols.some((c) => c.idx === -1)) throw new Error('B25031 bulk file header is missing expected columns');

  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith(ZCTA_PREFIX)) continue;
    const fields = line.trim().split('|');
    const zip = fields[0].slice(ZCTA_PREFIX.length);
    if (!wantedZips.has(zip)) continue;
    for (const { idx, unitType } of cols) {
      const n = Number(fields[idx]);
      if (Number.isFinite(n) && n > 0) out.push({ zip, unitType, medianRent: n });
    }
  }
  return out;
}
