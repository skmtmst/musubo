import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('838は既存の経路・履歴を残したまま再適用できる', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    db.exec("CREATE TABLE entry_routes(id TEXT PRIMARY KEY, ref_code TEXT); INSERT INTO entry_routes VALUES('r','original')");
    const migration = readFileSync(new URL('../migrations/838_entry_route_slugs.sql', import.meta.url), 'utf8');
    const before = db.prepare("SELECT sql FROM sqlite_schema WHERE name='entry_routes'").get();
    db.exec(migration);
    db.exec("INSERT INTO entry_route_slugs VALUES('former','r',0,'now'),('current','r',1,'now')");
    db.exec(migration);
    expect(db.prepare('SELECT * FROM entry_routes').all()).toEqual([{ id: 'r', ref_code: 'original' }]);
    expect(db.prepare("SELECT sql FROM sqlite_schema WHERE name='entry_routes'").get()).toEqual(before);
    expect(db.prepare('SELECT slug,is_current FROM entry_route_slugs ORDER BY slug').all()).toEqual([
      { slug: 'current', is_current: 1 }, { slug: 'former', is_current: 0 },
    ]);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all()).toEqual([]);
    db.exec("DELETE FROM entry_routes WHERE id='r'");
    expect(db.prepare('SELECT * FROM entry_route_slugs').all()).toEqual([]);
  } finally { db.close(); }
});
