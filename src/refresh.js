// Cron-only refresh. The ONLY place RentCast is ever called: never from a
// visitor's request, and always inside the monthly cap (src/lib/rentcastBudget.js).
// Each run refreshes up to PER_RUN ZIPs that haven't been fetched this month,
// so the 45 ZIPs fill in over the first few days of each month.

import { fetchRentcastMarket } from './dataSources/rentcast.js';
import { monthKey } from './lib/rentcastBudget.js';
import { incrementCounter } from './lib/usage.js';

const PER_RUN = 15;

export async function refreshRentcast(db, env, { fetchImpl, now = new Date() } = {}) {
  const result = { fetched: 0, failed: 0, blocked: false, skipped: null };
  if (!env.RENTCAST_API_KEY) {
    result.skipped = 'no_key';
    return result;
  }
  const month = monthKey(now);
  const { results: due } = await db
    .prepare(
      `SELECT zip FROM zip_stats WHERE rentcast_enabled = 1
       AND (rentcast_month IS NULL OR rentcast_month != ?1) ORDER BY renters DESC LIMIT ?2`
    )
    .bind(month, PER_RUN)
    .all();

  for (const { zip } of due ?? []) {
    const r = await fetchRentcastMarket(db, zip, { apiKey: env.RENTCAST_API_KEY, fetchImpl, now });
    if (r.blocked) {
      result.blocked = true;
      break;
    }
    if (!r.stats) {
      result.failed += 1;
      continue;
    }
    await db
      .prepare('UPDATE zip_stats SET rentcast_json = ?1, rentcast_month = ?2 WHERE zip = ?3')
      .bind(JSON.stringify(r.stats), month, zip)
      .run();
    result.fetched += 1;
  }
  await incrementCounter(db, 'refresh_run');
  return result;
}
