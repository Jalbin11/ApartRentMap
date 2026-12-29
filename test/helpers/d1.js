// Minimal D1 stand-in over node:sqlite, so tests run the real SQL.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8'));
  // node:sqlite can't bind D1-style ?1 ?2 positionally: rewrite to plain ?.
  const norm = (sql, args) => {
    const order = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]) - 1);
    return order.length ? [sql.replace(/\?\d+/g, '?'), order.map((i) => args[i])] : [sql, args];
  };
  const stmt = (rawSql, rawArgs = []) => {
    const [sql, args] = norm(rawSql, rawArgs);
    return {
    bind: (...a) => stmt(rawSql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
    };
  };
  return { prepare: (sql) => stmt(sql), raw: db };
}
