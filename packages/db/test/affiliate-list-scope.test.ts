import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { getAffiliates, type AffiliateScope } from '../src/affiliates.js';
import { asD1 } from './d1-test-helper.js';

// 集計に必要な列を持つ独立した模型で、旧計算との同値と集計入力件数を測る。
it('乱数の成果でも会社と店で絞った集計は旧計算と等しく、対象外を数えない', async () => {
  const sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE affiliates(id TEXT PRIMARY KEY, code TEXT, tenant_id TEXT, line_account_id TEXT, created_at TEXT);
    CREATE TABLE friends(id TEXT PRIMARY KEY, line_account_id TEXT);
    CREATE TABLE conversion_events(id TEXT, friend_id TEXT, affiliate_id TEXT, affiliate_code TEXT, approval_status TEXT);
    CREATE INDEX affiliate_scope ON affiliates(tenant_id, line_account_id);
    CREATE INDEX conversion_affiliate ON conversion_events(affiliate_id);
    CREATE INDEX conversion_friend ON conversion_events(friend_id);`);
  let seed = 19283;
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 4294967296 * n); };
  for (let i = 0; i < 80; i++) {
    sqlite.prepare('INSERT INTO affiliates VALUES (?,?,?,?,?)').run(`a${i}`, `code${i}`, `t${i % 4}`, i === 79 ? null : `s${i % 20}`, String(i));
    sqlite.prepare('INSERT INTO friends VALUES (?,?)').run(`f${i}`, `s${i % 20}`);
  }
  const statuses = [null, '', ' ', 'pending', ' pending ', 'approved', 'rejected'];
  for (let i = 0; i < 16000; i++) {
    const a = random(80);
    sqlite.prepare('INSERT INTO conversion_events VALUES (?,?,?,?,?)').run(String(i), `f${random(80)}`, random(3) ? `a${a}` : null, `code${a}`, statuses[random(statuses.length)]);
  }
  const oldSql = `SELECT a.*, COALESCE(p.n, 0) AS pending_conversions FROM affiliates a LEFT JOIN (
    SELECT x.id, COUNT(*) AS n FROM conversion_events ce JOIN friends f ON f.id = ce.friend_id
    JOIN affiliates x ON x.line_account_id = f.line_account_id
      AND x.id = COALESCE(ce.affiliate_id, (SELECT y.id FROM affiliates y WHERE y.code = ce.affiliate_code))
    WHERE COALESCE(NULLIF(TRIM(ce.approval_status), ''), 'pending') = 'pending' GROUP BY x.id
    ) p ON p.id = a.id ORDER BY a.created_at DESC`;
  let counted = 0;
  let scanned = 0;
  sqlite.function('scanned', () => { scanned++; return 1; });
  sqlite.function('counted', (id: unknown) => { counted++; return id; });
  const instrument = (sql: string) => sql.replace('COUNT(*)', 'COUNT(counted(ce.id))').replace('WHERE COALESCE(NULLIF', 'WHERE scanned() AND COALESCE(NULLIF');
  let currentSql = '';
  let currentBinds: unknown[] = [];
  const db = new Proxy(asD1(sqlite), { get(target, name) {
    if (name === 'prepare') return (sql: string) => {
      currentSql = sql;
      const prepared = target.prepare(instrument(sql));
      return { bind: (...values: unknown[]) => { currentBinds = values; return prepared.bind(...values); } };
    };
    return Reflect.get(target, name);
  } });
  try {
    const expected = sqlite.prepare(oldSql).all() as Array<{ tenant_id: string; line_account_id: string | null }>;
    for (let i = 0; i < 160; i++) {
      const scope: AffiliateScope = { tenantId: `t${random(4)}`, allowedLineAccountIds: [`s${random(20)}`, `s${random(20)}`], includeUnassigned: Boolean(random(2)) };
      expect(await getAffiliates(db, scope)).toEqual(expected.filter((a) => a.tenant_id === scope.tenantId && (a.line_account_id === null ? scope.includeUnassigned : scope.allowedLineAccountIds.includes(a.line_account_id))));
    }
    expect(await getAffiliates(db)).toEqual(expected);
    expect(await getAffiliates(db, { tenantId: 't0', allowedLineAccountIds: [] })).toEqual([]);
    counted = 0;
    scanned = 0;
    const beforeStart = performance.now();
    sqlite.prepare(instrument(oldSql)).all();
    const beforeMs = performance.now() - beforeStart;
    const beforeRows = counted;
    const beforeScanned = scanned;
    counted = 0;
    scanned = 0;
    const afterStart = performance.now();
    await getAffiliates(db, { tenantId: 't0', allowedLineAccountIds: ['s0'] });
    const afterMs = performance.now() - afterStart;
    const afterRows = counted;
    const metrics = JSON.stringify({ beforeMs, afterMs, beforeRows, afterRows, beforeScanned, afterScanned: scanned, plan: sqlite.prepare(`EXPLAIN QUERY PLAN ${currentSql}`).all(...currentBinds) });
    if (process.env.AFFILIATE_SCOPE_METRICS) writeFileSync(process.env.AFFILIATE_SCOPE_METRICS, metrics);
    expect(afterRows).toBeLessThan(beforeRows);
  } finally { sqlite.close(); }
});
