# ApartRentMap: rethink (plan only, 2026-12-27)

## What Jacob actually wants

Pan or draw a box over **any** area and see what rent (and sale price) really
is there, at the finest grain the data honestly supports, pooled across
listing sites. Then answer two questions without opening five tabs:

1. **Is this price fair?** For a specific listing, is it high, low or normal
   for this block and unit type?
2. **Where should I move?** Which nearby pockets give the most for the money?

Users: renters, buyers, landlords setting a price, and people choosing a city
or neighborhood.

What ships today (18 hand-picked Texas ZIPs, Census ACS ZIP medians) misses
all of that: the grain is too coarse, it's limited to three metros, the data is
1 to 5 years stale, and it can't tell you anything about one listing.

## The rule: no scraping

Zillow, Apartments.com, Realtor.com, Redfin and Craigslist all forbid
automated collection in their terms. CoStar, which owns Apartments.com, has
sued scrapers and won: a permanent injunction against Apartment Hunters, with
damages per copied listing and per photo. Zillow's current terms ban automated
queries, scraping, robots and crawlers. (Zillow's and CoStar's pages return
403 to our fetcher, so this comes from secondary write-ups of the October 2025
Zillow terms and CoStar's own press releases, not a direct read.)

**We don't scrape, and we don't plan on it.** "Pooled across listing sites"
has to come from a licensed aggregator that already gathers listings legally,
plus what users choose to give us.

## Legal data sources

| Source | What it gives | Finest grain | Freshness | Cost | Terms |
|---|---|---|---|---|---|
| **RentCast API** | Active rental and sale listings (address, lat/lon, price, beds, baths, listed date); rent and value AVM per address; market stats | **Single listing / address.** Search by lat/lon + radius | Listings updated at least daily; 12M+ rental listing records | Free 50 req/mo; **Foundation $74/mo** for 1,000 req; Growth $199/mo for 5,000; Scale $449/mo for 25,000. Overage $0.20 to $0.015 per request. Only HTTP 200s billed, unused requests don't roll over, **no hard cap** | API terms §1 allow displaying, distributing and reselling the data, including in public commercial apps, and storing it. §3.4: no attribution required. §2 requires reasonable anti-scraping measures on our side. §7: they can make us delete specific data on 30 days' notice |
| **Census ACS 5-year** | Median gross rent (B25064), rent by bedrooms (B25031), home value (B25077), with margins of error | **Block group** for overall median rent and value; tract or ZIP for the bedroom split (small cells get suppressed) | Yearly; describes a 5-year window, so it lags the market by about 2 to 3 years | Free; free API key | Public domain |
| **HUD Small Area FMR** | 40th-percentile gross rent by bedroom (0 to 4 BR) | **ZIP** (inside metro areas) | Yearly (FY2026 is current) | Free; free bearer token from HUD User | Public domain. A policy benchmark: a floor for "reasonable," not a market median |
| **Zillow Research CSVs** (ZORI rent, ZHVI value) | Smoothed typical rent and home-value index | **ZIP**, plus neighborhood and city for ZHVI | Monthly (around the 16th) | Free download | Attribution required. Zillow positions the downloads for research; commercial use isn't clearly licensed. **Ask Zillow Research in writing before using this in a paid product.** Fine for a free MVP with attribution |
| **MLS feeds** (RESO Web API via Bridge, Spark, Trestle) | Sold prices, closed leases, the most accurate data there is | Listing | Real time | Each MLS charges its own fee, and you need a sponsoring **broker** for an IDX/VOW license | IDX rules bar handing the database to outside parties, and displays must be broker-controlled. **Not viable for a nationwide map** without becoming, or partnering with, a brokerage. Revisit if an agent partner turns up |
| **ATTOM** | Rental AVM for 72M single-family homes, plus property and tax records | Address | Varies | Sales quote only; no public price | License terms set per contract. Enterprise-shaped; skip for now |
| **Our own pastes** (below) | Real asking or actual rent a user reports | Address | Live | Free | Ours, with consent in the paste form |

**Bottom line: RentCast is the only source that's legal, listing-level,
nationwide, priced for one person, and allows public display.** Everything
else is a free baseline to fill gaps and to show "official" context.

## The finest grain each source can honestly support

- **Listings (RentCast + pastes): hex cells.** We bin listings into H3 hexagons:
  res 9 (~0.1 km², about a few blocks) when the visible area has enough
  listings, res 8 (~0.7 km²) otherwise. A cell is shown only when it holds
  **at least 5 comparable listings** (same bedroom count, active in the last
  90 days). Fewer than that and the map falls back to the next level up.
- **ACS: block group** for overall median rent and value, **tract** for the
  bedroom split. Always shown with its margin of error.
- **HUD SAFMR and Zillow ZORI: ZIP.** A baseline layer, never presented as
  block-level.

### Showing uncertainty on the map

- **Color = median price. Opacity = confidence.** Confidence comes from the
  listing count *n* and the spread (IQR). A thin, noisy cell looks washed out.
- **Hatching** marks any cell filled from a coarser source (tract or ZIP), so
  it's obvious it isn't block-level.
- **Tapping a cell** shows: median, middle 50% range, *n*, data age, and source
  mix ("31 listings, RentCast, last 60 days; ACS tract median $1,640 ± $120").
- **Asking vs. actual.** Listing prices are *asking* rents, and ACS reports what
  current tenants *pay*. The gap between them is useful ("new leases here run
  18% above what current tenants pay") and gets labeled, not blended away.

## User side: paste a listing, get a verdict

1. The user pastes a listing URL **or** types an address, then adds price,
   beds and baths.
2. We **don't fetch the URL.** Fetching a Zillow page would be scraping. The
   address is already in the URL slug of most listing sites
   (`/homedetails/123-Main-St-Austin-TX-78704/...`), so we parse that string
   locally, and the user fills or confirms the rest.
3. We geocode with the free Census Geocoder (no key), then compare:
   - comparable listings in the same hex and ring (from our cache),
   - one RentCast rent AVM call for that address (1 request),
   - the ACS block group and the HUD SAFMR for context.
4. The verdict: **"Low / Fair / High for 2BR within ~0.3 mi"**, with the
   percentile ("pricier than 78% of 23 comparable 2BRs"), the confidence, and
   the three closest comps.
5. **Every paste grows the dataset.** We store address, price, beds, baths,
   date, and whether the price is asking or signed. It goes into a separate
   "community" layer, shown only once a cell has enough points, and never as a
   single person's address. One optional extra tap ("I signed at $X") gives us
   *actual* lease prices, which no free source has.

Abuse control: a rate limit per IP (already built), outlier rejection against
the cell's range, and pastes kept out of the median until the cell has more
than 5 points.

## Architecture (changes to today's Worker)

Keep the current rule, **no pay-per-call API reachable from a public request**,
because RentCast has no hard spending cap:

- `refresh.js` cron: pulls RentCast rental and sale listings for each
  "watched area" by lat/lon and radius (500 per request, paginated), writes to
  D1, and precomputes hex aggregates.
- A user pans to an area we don't cover: we serve the free baselines (ACS,
  HUD, ZORI) right away and **queue** the area. The next cron run fetches it,
  inside a hard monthly budget enforced in code (`usage.js` already counts calls).
- The verdict's AVM call comes from a small daily allowance in the budget,
  falling back to "comps only" when the allowance is spent.
- Frontend: swap the ZIP heatmap for an H3 hex layer (`h3-js`, client-side),
  a bed-count filter, a rent/buy toggle, and the paste box as the main action
  on phone.

## MVP Jacob can try on his phone (1 to 2 days of build)

- One metro (Austin or DFW) fully covered with RentCast listings, rent and buy.
- Hex map with confidence opacity, tap-for-detail, and a bedroom filter.
- Paste box giving the verdict, plus the community layer.
- ACS block-group and HUD SAFMR baselines nationwide, so panning anywhere shows
  *something*, clearly hatched as coarse.
- Zillow ZORI as a ZIP trend line in the tap detail, with attribution.

## Monthly cost

| Item | Cost |
|---|---|
| Cloudflare Workers, D1, KV | $0 (free tier; $5/mo Workers Paid if D1 writes outgrow it) |
| Census, HUD, Zillow CSVs, Census Geocoder | $0 |
| **RentCast Foundation** (1,000 req/mo) | **$74** |

What 1,000 requests buys: a metro like Austin has roughly 10 to 20k active
rentals, which is 20 to 40 paginated requests per full pull. A **weekly** pull
of one metro, rent and sale, is about 300 to 350 requests a month. That leaves
roughly 600 for queued new areas and per-address AVM checks. **MVP total: about
$74/mo.** Daily refresh, or five metros, moves to Growth at **$199/mo**.

## Who's already doing this

| Product | What it does | Gap we fill |
|---|---|---|
| **Zillow Rent Zestimate** | Per-home rent estimate, Zillow's own inventory | No area-pooled "what does a 2BR cost on these blocks" view; shows one platform only; no fairness verdict on someone else's listing |
| **RentCast** (web app) | Rent estimate and comps per address, market stats by ZIP | Built for landlords; per-address lookup, not a map you pan |
| **Rentometer** | Radius comps for an address; Pro is about $199/yr or $29/mo (their pages disagree) | Paywalled after a few lookups; no map of the whole area; no community lease prices |
| **HelloData** | Multifamily unit-level comps for operators; $300/user/mo | Enterprise; not for renters |

**Honest take:** the data is the same RentCast-grade data others resell, so
data alone isn't the moat. What would be different:
1. **Free, map-first and phone-first** for renters. Pan anywhere and get a
   verdict in seconds.
2. **Paste any listing from any site** and get a verdict. Nobody else stays
   platform-neutral like that.
3. **Real signed-lease prices** from the community layer, plus the
   asking-vs-paying gap. That's the one dataset nobody can buy, and it grows
   with use.
4. **Honest uncertainty**: we show *n* and spread, and never fake block-level
   precision.

## Who pays

- **Renters and buyers: free.** That's the growth loop that feeds the community layer.
- **Landlords and small investors** (most likely): about $10 to $20/mo for
  pricing reports on their own units, rent-change alerts, and the
  asking-vs-paying gap. This competes directly with Rentometer Pro, so it's
  proven demand at a known price.
- **Relocation and HR teams**: neighborhood comparison reports per employee
  move. Higher price, fewer customers, sales effort.
- **Agents**: leads from "where should I move" users. A later option, and it
  could open an MLS partnership.

## Risks

- RentCast's §7 deletion right and repricing: we depend on one vendor. Keep
  ACS, HUD and community data as a floor that works without it.
- Zillow CSV commercial use is unclear: get written OK before charging, or drop ZORI.
- Fair-housing: never label areas by who lives there. Price only.
- No hard spending cap at RentCast: the in-code budget is the only guard, so
  test it before turning on billing.

## The one decision for Jacob

**Pay RentCast $74/mo (Foundation) for listing-level data?** Without it, the
map is limited to government and Zillow ZIP and tract data, which is the
coarse version he already called useless. He creates the account and puts the
key in Keychain (account `albin`). We never create it.
