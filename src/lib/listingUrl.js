// Pull an address out of a listing URL's TEXT. We never fetch the listing page:
// that would be scraping, which the listing sites' terms forbid. Most sites
// put the street address and ZIP in the path, e.g.
//   zillow.com/homedetails/1234-Elm-St-APT-5-Dallas-TX-75204/123_zpid/
//   realtor.com/realestateandhomes-detail/1234-Elm-St_Dallas_TX_75204_M12345-67890
//   redfin.com/TX/Dallas/1234-Elm-St-75204/unit-5/home/123
//   hotpads.com/1234-elm-st-dallas-tx-75204-1abc/pad
// Sites that show only a building name (Apartments.com) give us no address:
// the user types it instead.

const ZIP_RE = /(?:^|[^0-9])(7[5-9]\d{3})(?=$|[^0-9])/;

/**
 * @param {string} raw
 * @returns {{address: string|null, zip: string|null, host: string} | null}
 */
export function parseListingUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  let path;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    path = u.pathname;
  }
  const segs = path.split('/').filter(Boolean);

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (!/^\d+[a-z]?[-_ +]/i.test(s)) continue;
    const m = s.match(ZIP_RE);
    if (!m) continue;
    let street = s.slice(0, m.index + m[0].length).replace(/[-_+]+/g, ' ').trim();
    // Redfin-style: /TX/Dallas/1234-Elm-St-75204: city and state live in earlier segments.
    const st = segs[i - 2];
    const city = segs[i - 1];
    if (!/\bTX\s+\d{5}$/i.test(street) && st && /^[a-z]{2}$/i.test(st) && city && /^[a-z-]+$/i.test(city)) {
      const zip = m[1];
      street = `${street.slice(0, -5).trim()} ${city.replace(/-/g, ' ')} ${st.toUpperCase()} ${zip}`;
    }
    return { address: street.replace(/\s+/g, ' '), zip: m[1], host };
  }
  const anyZip = path.match(ZIP_RE);
  return { address: null, zip: anyZip ? anyZip[1] : null, host };
}

/** A typed address (not a URL): pull a ZIP out if there is one. */
export function zipFromAddress(text) {
  const m = String(text).match(ZIP_RE);
  return m ? m[1] : null;
}
