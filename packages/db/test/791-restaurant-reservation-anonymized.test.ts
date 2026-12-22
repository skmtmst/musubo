import { readFileSync, readdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

it('adds a durable marker without updating old reservations or firing update triggers', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE rt_reservations(id TEXT PRIMARY KEY, customer_name TEXT NOT NULL);
      CREATE TABLE update_count(n INTEGER NOT NULL);
      CREATE TRIGGER reservation_updated AFTER UPDATE ON rt_reservations BEGIN INSERT INTO update_count VALUES(1); END;
      INSERT INTO rt_reservations VALUES('old','削除済みのお客さま');`);
    db.exec(readFileSync(new URL('../migrations/791_restaurant_reservation_anonymized.sql', import.meta.url), 'utf8'));
    expect(db.prepare('SELECT id,customer_anonymized FROM rt_reservations').all()).toEqual([{ id: 'old', customer_anonymized: 0 }]);
    expect(db.prepare('SELECT count(*) n FROM update_count').get()).toEqual({ n: 0 });
    expect(() => db.prepare('UPDATE rt_reservations SET customer_anonymized=2').run()).toThrow();
  } finally { db.close(); }
});


it.each([false, true])('791の適用を後回し=%sにしても、依存する後続移行より先に当てて空DBから再生できる', async late => {
  const db = new Database(':memory:');
  const root = new URL('../', import.meta.url);
  const migration = '791_restaurant_reservation_anonymized.sql';
  let applied = false, count = 0;
  const apply791 = () => {
    const beforeFriends = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='friends' ORDER BY name").all();
    expect((db.pragma('table_xinfo(friends)') as { name: string }[]).some(c => c.name === 'line_platform_user_id')).toBe(late);
    expect((db.pragma('table_info(rt_reservations)') as { name: string }[]).some(c => c.name === 'customer_anonymized')).toBe(false);
    db.exec(readFileSync(new URL(`migrations/${migration}`, root), 'utf8'));
    expect((db.pragma('table_info(rt_reservations)') as { name: string; dflt_value: string }[]).find(c => c.name === 'customer_anonymized')?.dflt_value).toBe('0');
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='friends' ORDER BY name").all()).toEqual(beforeFriends);
    applied = true;
  };
  try {
    db.exec(readFileSync(new URL('schema.sql', root), 'utf8'));
    const files = readdirSync(new URL('migrations/', root)).filter(f => f.endsWith('.sql'))
      .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b));
    for (const file of files) {
      if (file === migration) { if (!late) apply791(); continue; }
      // 後回しでも797の新しい列を持つDBへの適用は検証する。
      // 791の列に依存する829と、そのトリガーを評価する831より前に当てる。
      if (late && file === '829_restaurant_reservation_payments.sql') apply791();
      for (const sql of readFileSync(new URL(`migrations/${file}`, root), 'utf8').split(/;\s*(?:\r?\n|$)/).map(s => s.trim()).filter(Boolean)) {
        try { db.exec(sql); }
        catch (error) { if (!/duplicate column name|already exists/i.test(String(error))) throw new Error(`${file}: ${String(error)}`); }
        if (++count % 50 === 0) await new Promise<void>(resolve => setImmediate(resolve));
      }
    }
    if (late && !applied) apply791();
    expect(applied).toBe(true);
    expect((db.pragma('table_xinfo(friends)') as { name: string }[]).some(c => c.name === 'line_platform_user_id')).toBe(true);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally { db.close(); }
}, 120_000);
