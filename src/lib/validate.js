// 'YYYY-MM', from 5 years ago to 3 months ahead.
export function validMoveIn(s, now = new Date()) {
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m) return false;
  const months = Number(m[1]) * 12 + Number(m[2]) - 1;
  const cur = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return Number(m[2]) >= 1 && Number(m[2]) <= 12 && months <= cur + 3 && months >= cur - 60;
}
