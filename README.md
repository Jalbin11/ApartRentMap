# ApartRentMap: RentMap DFW pilot

Pan a map of Dallas and Tarrant counties and see what rent and home values
really are, at the finest grain free public data allows. Paste any listing
link and get **low, fair or high** for that spot. Tell us what you pay,
anonymously, and the map gets sharper. Plan and data research:
[`docs/RETHINK.md`](docs/RETHINK.md).

**Preview:** https://apartrentmap-preview.orph.workers.dev (separate Worker
and D1; production at rentmap.albinautomation.com still runs the old ZIP
map until this merges and deploys).

## Data ($0/month)

| Layer | Grain | Source |
|---|---|---|
| Median gross rent, median home value (± margin of error) | block group | Census ACS 2020–24 5-yr, bulk Summary File (no key) |
| Fair market rent by bedrooms | ZIP | HUD FY2026 Small Area FMR (HUD's public ArcGIS table) |
| Appraised values, $/sq ft, by bedrooms | ZIP | Dallas CAD 2026, Tarrant AD 2026 (homesteads) bulk exports |
| Asking rents by bedrooms | ZIP (45 ZIPs) | RentCast free plan, market stats only, monthly, **hard cap 45 calls/month** |
| What people pay / listing prices | hex (~0.7 km²) | This site, anonymous |

Texas is a non-disclosure state: sale prices aren't public. No scraping
anywhere. Listing links are parsed as text and never fetched.

## How it works

- `scripts/build-dfw.mjs` turns the public files into D1 rows: block groups,
  H3 res-8 hexes mapped to their nearest block group, and per-ZIP stats.
  `scripts/appraisal/*.py` roll the appraisal exports up to ZIP, dropping
  owner names. Data is yearly; run it from a dev machine.
- `src/index.js` serves the API from D1 and the static map in `public/`
  (Leaflet + h3-js, vendored). The free Census Geocoder places pasted
  addresses.
- `src/refresh.js` runs on the daily cron and is the only code that calls
  RentCast, always through `src/lib/rentcastBudget.js`, which refuses call
  46+ in a calendar month before any request is sent.

## Run it

```bash
npm install
npm test
npx wrangler d1 execute apartrentmap-db --local --file=db/schema.sql
node scripts/build-dfw.mjs <dataDir> --local
npx wrangler dev
```

Preview deploy: `npx wrangler deploy --env preview`.

Connect RentCast (free Developer plan, key in Keychain):

```bash
security find-generic-password -a albin -s albin/rentcast-api-key -w | npx wrangler secret put RENTCAST_API_KEY --env preview
```
