import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const migration = readFileSync(new URL('migrations/814_booking_menu_folder_index.sql', root), 'utf8');

describe('814: 予約メニューのフォルダ削除で全件を走査しない', () => {
  it('削除済みも対象に索引で探し、再適用しても所属解除と既存データを保つ', () => {
    const db = new Database(':memory:');
    try {
      db.exec(readFileSync(new URL('bootstrap.sql', root), 'utf8'));
      db.pragma('foreign_keys=ON');
      db.pragma('recursive_triggers=ON');
      db.exec(`DROP INDEX idx_menus_folder_id;
        INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token)
          VALUES('account','テスト店舗','channel','dummy','dummy');
        INSERT INTO folders(id,kind,name,account_id) VALUES('folder','booking_menu','分類','account');
        INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,folder_id,deleted_at)
          VALUES('live','account','公開',30,1000,'folder',NULL),
                ('deleted','account','削除済み',30,1000,'folder','2026-12-01');`);
      const queries = [
        "SELECT rowid FROM menus WHERE folder_id = 'folder'",
        "UPDATE menus SET folder_id = NULL WHERE folder_id = 'folder'",
        "DELETE FROM folders WHERE id = 'folder'",
      ];
      const plan = (sql: string) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[];
      for (const query of queries) expect(plan(query)).toEqual(expect.arrayContaining([
        expect.objectContaining({ detail: 'SCAN menus' }),
      ]));
      db.exec(migration);
      db.exec(migration);
      for (const query of queries) expect(plan(query).some(row =>
        /SEARCH menus USING COVERING INDEX idx_menus_folder_id \(folder_id=\?\)/.test(row.detail),
      )).toBe(true);
      db.exec("DELETE FROM folders WHERE id = 'folder'");
      expect(db.prepare('SELECT id,folder_id,deleted_at FROM menus ORDER BY id').all()).toEqual([
        { id: 'deleted', folder_id: null, deleted_at: '2026-12-01' },
        { id: 'live', folder_id: null, deleted_at: null },
      ]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally { db.close(); }
  });
});
