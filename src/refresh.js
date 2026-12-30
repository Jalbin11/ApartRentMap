// Cron-only refresh for optional data providers (src/dataSources/providers.js).
// With no providers configured, as in the $0 pilot, this does nothing.
// Never called from a visitor's request.

import { PROVIDERS } from './dataSources/providers.js';
import { reserveProviderCall, monthKey } from './lib/providerBudget.js';

const PER_RUN = 15;

export async function refreshProviders(db, env, { providers = PROVIDERS, fetchImpl = fetch, now = new Date() } = {}) {
  const out = {};
  const month = monthKey(now);
  for (const p of providers) {
    const r = (out[p.id] = { fetched: 0, failed: 0, blocked: false, skipped: null });
    if (!p.isConfigured(env)) {
      r.skipped = 'not_configured';
      continue;
    }
    const { results: due } = await db
      .prepare(
        `SELECT z.zip FROM (SELECT zip, renters FROM zip_stats ORDER BY renters DESC LIMIT ?1) z
         WHERE NOT EXISTS (SELECT 1 FROM provider_stats s WHERE s.provider = ?2 AND s.zip = z.zip AND s.month = ?3)
         ORDER BY z.renters DESC LIMIT ?4`
      )
      .bind(p.zipCount, p.id, month, PER_RUN)
      .all();
    for (const { zip } of due ?? []) {
      const budget = await reserveProviderCall(db, p.id, { cap: p.monthlyCap, now });
      if (!budget.allowed) {
        r.blocked = true;
        break;
      }
      const stats = await p.fetchZip(zip, env, { fetchImpl }).catch(() => null);
      if (!stats) {
        r.failed += 1;
        continue;
      }
      await db
        .prepare(
          `INSERT INTO provider_stats (provider, zip, month, json) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(provider, zip) DO UPDATE SET month = excluded.month, json = excluded.json`
        )
        .bind(p.id, zip, month, JSON.stringify(stats))
        .run();
      r.fetched += 1;
    }
  }
  return out;
}
