# ApartRentMap: rethink (plan 2026-12-27, revised 2026-12-29)

> **Status:** building the DFW pilot on **free public data plus our own crowd
> data, with zero paid or card-backed APIs**. Preview:
> https://apartrentmap-preview.orph.workers.dev

## What Jacob actually wants

Pan or draw a box over **any** area and see what rent (and sale price) really
is there, at the finest grain the data honestly supports. Then answer two
questions without opening five tabs:

1. **Is this price fair?** For a specific listing, is it high, low or normal
   for this block and unit type?
2. **Where should I move?** Which nearby pockets give the most for the money?

Users: renters, buyers, landlords setting a price, and people choosing a
neighborhood.

What shipped before (18 hand-picked Texas ZIPs, Census ZIP medians) missed
all of that: the grain was too coarse, it covered three metros, the data was
years stale, and it couldn't say anything about one listing.

## Rules

- **No scraping.** Zillow, Apartments.com, Realtor.com, Redfin and Craigslist
  all forbid automated collection. CoStar (Apartments.com) has sued scrapers
  and won: a permanent injunction against Apartment Hunters, with damages per
  listing and per photo. Zillow's terms ban automated queries, scraping,
  robots and crawlers. (Their pages block our fetcher, so this comes from
  secondary write-ups and CoStar's press releases, not a direct read.)
- **No paid or card-backed APIs.** Jacob wants zero spend risk.
  - **RentCast was dropped:** even its free plan needs a card on file and
    bills $0.20 per call over quota.
- **Our own data is the core.** Pasted listing prices and anonymous "what do
  you pay?" reports are the one dataset nobody can buy.

## Data sources (all free)

| Source | What it gives | Finest grain | Freshness | Terms |
|---|---|---|---|---|
| **Census ACS 5-year** (bulk Summary File, no key) | Median gross rent (B25064) and owner-estimated home value (B25077), with margins of error | **Block group** (bedroom split only at tract/ZIP) | Yearly; a 5-year window, so it lags 2 to 3 years | Public domain |
| **HUD Small Area FMR FY2026** (HUD's public ArcGIS table, no token) | 40th-percentile gross rent (incl. utilities) by bedroom, 0 to 4 | **ZIP** | Yearly | Public domain. A policy benchmark, more floor than median |
| **Zillow Research CSVs**: ZORI rent, ZHVI value (overall and by bedrooms 1 to 5) | Smoothed typical asking rent and home value | **ZIP** | Monthly | Free download with attribution, positioned for research. **Use only while the product is free**; get Zillow's written OK or drop it before charging |
| **Dallas CAD 2026, Tarrant AD 2026** bulk exports | Appraised values, $/sq ft, bedrooms (Dallas) | Parcel, **rolled up to ZIP**; owner names dropped | Yearly | Public records. Tarrant has no property ZIP, so we use homestead (owner-occupied) accounts, whose mailing ZIP is the home's |
| **Our users** | Listing prices they paste, rents they pay | **Hex (~0.7 km²)** | Live | Ours; anonymous, with a consent checkbox on pastes |

**Texas is a non-disclosure state:** sale prices aren't public. The buy side
leans on Zillow ZHVI and appraisals and says so in the UI.

Ruled out for now:
- **MLS feeds** (RESO via Bridge/Spark/Trestle): need a sponsoring broker and
  per-MLS fees, and IDX rules bar redistribution.
- **ATTOM**: sales-quote only.

## Finest honest grain, and showing uncertainty

- **Map grid:** H3 res-8 hexes (~0.7 km²). Each hex shows its nearest Census
  block group's value. That's block-group grain drawn on a hex grid, and the
  UI says so.
- **Crowd outranks Census** in a hex once it has **5+ reports** in the last
  24 months. Those hexes get an outline.
- **ZIP-level layers** (HUD, Zillow, appraisal) appear in tap detail and the
  price check, always labeled "ZIP", never painted as block-level.
- **Opacity = confidence:**
  - ACS: from the margin of error; at half the estimate or worse, the hex is faint.
  - Crowd: from the report count.
  - Census-suppressed block groups are left nearly clear.
- **Verdict honesty:** low-confidence verdicts read "Looks low / fair / high",
  name their benchmark and grain, and list every other source for context.

## Price check: paste a listing, get a verdict

1. The user pastes a listing link **or** types an address, then adds price,
   bedrooms, and sq ft for a purchase.
2. **We never fetch the listing page.** Most sites put the address in the
   URL path, so we parse the text. Building-name URLs (Apartments.com) ask the
   user to type the address.
3. The free Census Geocoder places it, which gives us the hex, block group and ZIP.
4. **Rent benchmarks**, in order:
   1. Crowd median for that bedroom count in the hex and its ring (5+ reports).
   2. Any plugged-in provider (none yet).
   3. HUD SAFMR for that bedroom count.

   Context lines: Zillow ZORI (ZIP, all sizes) and the ACS block group.
5. **Buy benchmarks**, in order:
   1. Zillow ZHVI for that bedroom count (ZIP).
   2. Appraised $/sq ft × sq ft.
   3. Appraised median by bedrooms, then overall.

   Context: the ACS block group.
6. With consent, the asking price joins the crowd layer as `asking`. Only the
   hex is stored, never the address.

**"What do you pay?"** form: rent, bedrooms, move-in month, and a spot picked
by moving the map under a circle (or "use my location", resolved on the
phone). We store the hex only. Spam controls:
- a salted IP hash with a cap of 5 reports a day;
- a per-IP rate limit;
- outlier rejection against the block group and the hex's crowd median.

**Seeding:** Jacob's own network can add reports to light up a few
neighborhoods first.

## Plugging in a listings provider later

`src/dataSources/providers.js` is an empty registry. A provider is one
object:
- `id`, `label`, `monthlyCap`, `zipCount`;
- `isConfigured(env)`;
- `fetchZip(zip)`, which returns `{ n, beds: { 0..4: { median, n } } }`.

Adding one wires up the rest:
- The daily cron (`src/refresh.js`) fills `provider_stats` (cron only, never
  from a visitor's request).
- `src/lib/providerBudget.js` enforces a hard monthly cap before any network
  call. Tests prove call N+1 is blocked.
- Tap detail and the price check show it as a bedroom-matched benchmark ahead
  of HUD.

Only plug one in if it earns money, its terms allow public display, and it
needs no card-backed overage risk.

## Architecture

- `scripts/build-dfw.mjs` (dev machine, yearly; Zillow monthly) turns the
  public files into D1 rows: `bg`, `hex` and `zip_stats`.
  `scripts/appraisal/*.py` roll the appraisal exports up to ZIP.
- The Worker reads only from D1. Its one outbound call is the free Census
  Geocoder on a price check. Address suggestions come from the public
  Photon instance (OSM, no key, fair use), called from the browser; if it
  throttles us, self-host Photon (Apache-2.0) or drop to typed addresses.
- The frontend is Leaflet plus h3-js (vendored) on OpenStreetMap tiles.
  Phone-first, checked at iPhone width.
- The preview is a separate Worker and D1 (`wrangler deploy --env preview`);
  production stays on the old map until merged and deployed.

**Monthly cost: $0** (Cloudflare free tier, free public data).

## Who's already doing this

| Product | What it does | Gap we fill |
|---|---|---|
| **Zillow Rent Zestimate** | Per-home rent estimate, Zillow's own inventory | No area view of "what a 2BR costs on these blocks"; one platform; no verdict on someone else's listing |
| **Rentometer** | Radius comps for an address; Pro about $199/yr or $29/mo (their pages disagree) | Paywalled after a few lookups; no map; no community lease prices |
| **HelloData** | Multifamily unit-level comps for operators; $300/user/mo | Enterprise; not for renters |

What would make this different:
1. **Free, map-first, phone-first** for renters.
2. **Paste any listing from any site** for a verdict; platform-neutral.
3. **Real rents people pay**, plus the asking-vs-paying gap, from the crowd
   layer. This grows with use, and nobody can buy it.
4. **Honest uncertainty**: grain and confidence on everything.

## Who pays

- **Renters and buyers: free.** They feed the crowd layer.
- **Landlords and small investors** (most likely): about $10 to $20/mo for
  pricing reports, rent-change alerts and the asking-vs-paying gap. This is
  Rentometer Pro's market.
- **Relocation/HR**: neighborhood comparison reports. Higher price, sales effort.
- **Agents**: "where should I move" leads, later. Could open an MLS partnership.

Charging means dropping Zillow data or getting Zillow's written OK first.

## Risks

- **Cold start:** until hexes reach 5 reports, verdicts lean on HUD and
  Zillow ZIP figures. HUD includes utilities and runs high in some ZIPs.
  Seeding through Jacob's network is the fix.
- **Zillow terms:** free product only (see above).
- **Fair housing:** never label areas by who lives there. Price only.
- **Crowd abuse:** daily caps, rate limits and outlier checks; no accounts yet.
