// Fair / high / low, against the best benchmark we honestly have for a spot.
// Benchmarks are tried in order; the first with enough data is the primary,
// and the rest are shown for context.

export const MIN_CROWD = 5;

export function median(xs) {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function percentileOf(xs, v) {
  if (!xs.length) return null;
  return Math.round((xs.filter((x) => x < v).length / xs.length) * 100);
}

function band(ratio, low, high) {
  return ratio < low ? 'low' : ratio > high ? 'high' : 'fair';
}

const BED_LABEL = ['studio', '1BR', '2BR', '3BR', '4BR+'];
export const bedLabel = (b) => BED_LABEL[Math.max(0, Math.min(4, b))];

/**
 * @param {{price:number, beds:number, crowd:number[],
 *          market?: Array<{label:string, median:number, n?:number}>,  // optional providers, bedroom-matched
 *          safmr?:number|null, zori?:{value:number, month:string}|null,
 *          acs?:{rent:number|null, moe:number|null}|null}} i
 */
export function rentVerdict({ price, beds, crowd = [], market = [], safmr = null, zori = null, acs = null }) {
  const label = bedLabel(beds);
  const bench = [];
  if (crowd.length >= MIN_CROWD) {
    const m = median(crowd);
    bench.push({
      key: 'crowd', value: m, grain: 'this area (~0.7 km² + ring)', n: crowd.length,
      label: `Median of ${crowd.length} ${label} rents people reported nearby`,
      verdict: band(price / m, 0.9, 1.12), pct: percentileOf(crowd, price),
      confidence: crowd.length >= 10 ? 'high' : 'medium',
    });
  }
  for (const m of market) {
    if (!m?.median) continue;
    bench.push({
      key: 'market', value: m.median, grain: 'ZIP', n: m.n ?? null,
      label: `${m.label}, ${label}, this ZIP${m.n ? ` (${m.n} listings)` : ''}`,
      verdict: band(price / m.median, 0.9, 1.12), confidence: (m.n ?? 0) >= 20 ? 'medium' : 'low',
    });
  }
  if (safmr) {
    // HUD SAFMR is the 40th percentile of gross rent: a normal price sits above it.
    bench.push({
      key: 'safmr', value: safmr, grain: 'ZIP',
      label: `HUD fair market rent (40th percentile, incl. utilities), ${label}, this ZIP`,
      verdict: band(price / safmr, 0.85, 1.3), confidence: 'low',
    });
  }
  if (zori?.value) {
    bench.push({
      key: 'zori', value: zori.value, grain: 'ZIP', context: true,
      label: `Zillow typical asking rent (ZORI), all sizes, this ZIP, ${zori.month}`,
    });
  }
  if (acs?.rent) {
    bench.push({
      key: 'acs', value: acs.rent, grain: 'block group', context: true,
      label: `Census median rent, all sizes, this block group${acs.moe ? ` (±$${Math.round(acs.moe)})` : ''}, 2020–24`,
    });
  }
  const primary = bench.find((b) => !b.context) ?? null;
  return {
    verdict: primary?.verdict ?? 'unknown',
    confidence: primary?.confidence ?? null,
    primary,
    others: bench.filter((b) => b !== primary),
  };
}

/**
 * Buy side. Texas is a non-disclosure state: sale prices aren't public, so we
 * compare against appraisal-district values, which often trail the market.
 */
export function buyVerdict({ price, beds, sqft, zhvi = null, appraisal = null, acs = null }) {
  const bench = [];
  // Zillow ZHVI: typical (35th-65th percentile) value, smoothed, by bedrooms when
  // Zillow publishes it for this ZIP. Market-based, so it leads; appraisals trail.
  const zb = zhvi?.beds?.[String(Math.min(5, Math.max(1, beds)))];
  if (zb) {
    bench.push({
      key: 'zhvi_beds', value: zb, grain: 'ZIP',
      label: `Zillow typical ${beds >= 5 ? '5+BR' : bedLabel(Math.max(1, beds))} home value (ZHVI), this ZIP, ${zhvi.month}`,
      verdict: band(price / zb, 0.85, 1.2), confidence: 'medium',
    });
  } else if (zhvi?.all) {
    bench.push({
      key: 'zhvi', value: zhvi.all, grain: 'ZIP',
      label: `Zillow typical home value (ZHVI), all sizes, this ZIP, ${zhvi.month}`,
      verdict: band(price / zhvi.all, 0.75, 1.4), confidence: 'low',
    });
  }
  if (appraisal) {
    const b = appraisal.beds?.[String(Math.min(4, beds))];
    if (sqft && appraisal.psf) {
      bench.push({
        key: 'psf', value: appraisal.psf * sqft, grain: 'ZIP',
        label: `Appraised $${appraisal.psf}/sq ft × ${sqft} sq ft, this ZIP (${appraisal.district})`,
        verdict: band(price / (appraisal.psf * sqft), 0.85, 1.35), confidence: 'low',
      });
    }
    if (b?.median) {
      bench.push({
        key: 'appraisal_beds', value: b.median, grain: 'ZIP', n: b.n,
        label: `Median appraised ${bedLabel(beds)} home, this ZIP (${b.n} homes, ${appraisal.district})`,
        verdict: band(price / b.median, 0.85, 1.35), confidence: 'low',
      });
    }
    if (appraisal.median) {
      bench.push({
        key: 'appraisal', value: appraisal.median, grain: 'ZIP', n: appraisal.n,
        label: `Median appraised home, all sizes, this ZIP (${appraisal.n} homes, ${appraisal.district})`,
        verdict: band(price / appraisal.median, 0.8, 1.5), confidence: 'low',
      });
    }
  }
  if (acs?.value) {
    bench.push({
      key: 'acs', value: acs.value, grain: 'block group', context: true,
      label: `Census median owner-estimated value, this block group${acs.moe ? ` (±$${Math.round(acs.moe).toLocaleString('en-US')})` : ''}, 2020–24`,
    });
  }
  const primary = bench.find((b) => !b.context) ?? null;
  return { verdict: primary?.verdict ?? 'unknown', confidence: primary?.confidence ?? null, primary, others: bench.filter((b) => b !== primary) };
}
