// Hard monthly cap on RentCast API calls.
//
// RentCast bills $0.20 for every call over a plan's quota, including on the
// free Developer plan (50 calls/month). We refresh 45 ZIPs once a month, so the
// cap is 45: call 46 and beyond in a calendar month (UTC) is refused here,
// before any network request is made. The counter lives in D1 and is bumped in
// a single atomic statement, so concurrent cron runs can't race past it.
//
// Every RentCast request in this codebase must go through reserveRentcastCall().

export const MONTHLY_CAP = 45;

export function monthKey(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

/**
 * Atomically take one call from this month's budget.
 * @param {D1Database} db
 * @param {{cap?: number, now?: Date}} [opts]
 * @returns {Promise<{allowed: boolean, month: string, calls: number}>}
 */
export async function reserveRentcastCall(db, { cap = MONTHLY_CAP, now = new Date() } = {}) {
  const month = monthKey(now);
  if (!(cap >= 1)) return { allowed: false, month, calls: 0 };
  const row = await db
    .prepare(
      `INSERT INTO rentcast_usage (month, calls) VALUES (?1, 1)
       ON CONFLICT(month) DO UPDATE SET calls = calls + 1 WHERE calls < ?2
       RETURNING calls`
    )
    .bind(month, cap)
    .first();
  if (!row) return { allowed: false, month, calls: cap };
  return { allowed: true, month, calls: row.calls };
}

/** @param {D1Database} db */
export async function callsThisMonth(db, now = new Date()) {
  const row = await db.prepare('SELECT calls FROM rentcast_usage WHERE month = ?1').bind(monthKey(now)).first();
  return row?.calls ?? 0;
}
