import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const bootstrap = readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/836_bound_folder_trigger_depth.sql', import.meta.url), 'utf8');
const statements = migration.split(/;\s*(?:\r?\n|$)/).map(sql => sql.trim()).filter(Boolean);

function database() {
  const db = new Database(':memory:');
  db.exec(bootstrap);
  db.pragma('foreign_keys=ON');
  db.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','店A','a','s','t');
    INSERT INTO folders(id,kind,account_id,name,color) VALUES('friend','friend_add_rule','a','店頭','#16a34a'),('reward','mileage_reward','a','特典',NULL);
    INSERT INTO friend_add_rules(id,line_account_id,friend_kind,name,folder_id,priority) VALUES('rule','a','first_time','設定','friend',1);`);
  return db;
}
function snapshot(db: Database.Database) {
  return {
    schema: db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").all(),
    rows: ['folders', 'friend_add_rule_folders', 'mileage_reward_folders', 'friend_add_rules']
      .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()),
  };
}

it('続けて2回当てても、途中で止まった後に最初から当てても、同じ定義とデータになる', () => {
  const db = database();
  try {
    const before = snapshot(db);
    db.exec(migration);
    db.exec(migration);
    expect(snapshot(db)).toEqual(before);
    for (let count = 1; count < statements.length; count += 1) {
      for (const statement of statements.slice(0, count)) db.exec(statement);
      db.exec(migration);
      expect(snapshot(db)).toEqual(before);
    }
  } finally { db.close(); }
});

it('2回目の適用の後も、友だち追加フォルダの名前と色を新旧の表とルールへ1回だけ同期する', () => {
  const db = database();
  try {
    db.exec(migration);
    const legacy = () => db.prepare("SELECT name,color FROM friend_add_rule_folders WHERE id='friend'").get();
    const common = () => db.prepare("SELECT name,color,revision FROM folders WHERE id='friend'").get();
    const rule = () => db.prepare("SELECT folder_id,folder_name,lock_version FROM friend_add_rules WHERE id='rule'").get();
    const { revision } = common() as { revision: number };
    db.exec("UPDATE folders SET name='紹介',color='#3b82f6',updated_at='saved' WHERE id='friend'");
    expect(legacy()).toEqual({ name: '紹介', color: '#3b82f6' });
    expect(rule()).toEqual({ folder_id: 'friend', folder_name: '紹介', lock_version: 2 });
    db.exec("UPDATE friend_add_rule_folders SET color='#ef4444',updated_at='legacy' WHERE id='friend'");
    expect(common()).toEqual({ name: '紹介', color: '#ef4444', revision: revision + 1 });
    expect(rule()).toEqual({ folder_id: 'friend', folder_name: '紹介', lock_version: 2 });
  } finally { db.close(); }
});
