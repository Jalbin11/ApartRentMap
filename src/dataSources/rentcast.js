// RentCast market statistics, one ZIP per call. Free Developer plan, market
// endpoint ONLY: no listing or AVM calls anywhere in this project.
// Docs: https://developers.rentcast.io/reference/market-statistics
// Terms (https://www.rentcast.io/terms-api) allow public display and storage,
// with no attribution required; we credit RentCast anyway.

import { reserveRentcastCall } from '../lib/rentcastBudget.js';

export const SOURCE_ID = 'rentcast';
const BASE = 'https://api.rentcast.io/v1/markets';

/**
 * Fetch rental market stats for one ZIP, but only if the monthly budget allows.
 * @returns {Promise<{blocked: true} | {blocked: false, stats: object|null, status: number}>}
 */
export async function fetchRentcastMarket(db, zip, { apiKey, fetchImpl = fetch, now = new Date(), cap } = {}) {
  if (!apiKey) throw new Error('RENTCAST_API_KEY not set');
  const budget = await reserveRentcastCall(db, { now, cap });
  if (!budget.allowed) return { blocked: true };
  const url = `${BASE}?zipCode=${encodeURIComponent(zip)}&dataType=Rental&historyRange=1`;
  const res = await fetchImpl(url, { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } });
  if (!res.ok) return { blocked: false, status: res.status, stats: null };
  return { blocked: false, status: res.status, stats: parseRentcastMarket(await res.json()) };
}

/** Keep only what the map uses. Bedrooms 4+ are folded into 4. */
export function parseRentcastMarket(json) {
  const r = json?.rentalData;
  if (!r) return null;
  const beds = {};
  for (const b of r.dataByBedrooms ?? []) {
    const k = Math.min(4, Number(b.bedrooms));
    if (!Number.isFinite(k) || beds[k]) continue;
    beds[k] = { avg: num(b.averageRent), median: num(b.medianRent), n: num(b.totalListings) };
  }
  return {
    avg: num(r.averageRent),
    median: num(r.medianRent),
    n: num(r.totalListings),
    updated: r.lastUpdatedDate ?? null,
    beds,
  };
}

const num = (v) => (Number.isFinite(Number(v)) && v !== null ? Math.round(Number(v)) : null);
