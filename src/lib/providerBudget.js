// Hard monthly cap on calls to any external data provider. The counter lives in
// D1 and is bumped in one atomic statement, so concurrent cron runs can't race
// past it. The cap is checked BEFORE the network request is made.

export function monthKey(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

/**
 * Take one call from this month's budget for a provider.
 * @param {D1Database} db
 * @param {string} provider
 * @param {{cap: number, now?: Date}} opts
 * @returns {Promise<{allowed: boolean, month: string, calls: number}>}
 */
export async function reserveProviderCall(db, provider, { cap, now = new Date() }) {
  const month = monthKey(now);
  if (!(cap >= 1)) return { allowed: false, month, calls: 0 };
  const row = await db
    .prepare(
      `INSERT INTO provider_usage (provider, month, calls) VALUES (?1, ?2, 1)
       ON CONFLICT(provider, month) DO UPDATE SET calls = calls + 1 WHERE calls < ?3
       RETURNING calls`
    )
    .bind(provider, month, cap)
    .first();
  if (!row) return { allowed: false, month, calls: cap };
  return { allowed: true, month, calls: row.calls };
}
