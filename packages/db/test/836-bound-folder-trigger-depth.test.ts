import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';

const migrations = new URL('../migrations/', import.meta.url);
const migration = readFileSync(new URL('../migrations/836_bound_folder_trigger_depth.sql', import.meta.url), 'utf8');
const statements = migration.split(/;\s*(?:\r?\n|$)/).map(sql => sql.trim()).filter(Boolean);

let historicalSchema: Buffer;
beforeAll(() => {
  const db = new Database(':memory:');
  try {
    db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql') && Number(name.split('_')[0]) <= 836)
      .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b))) {
      for (const statement of readFileSync(new URL(file, migrations), 'utf8').split(/;\s*(?:\r?\n|$)/).map(sql => sql.trim()).filter(Boolean)) {
        try { db.exec(statement); }
        catch (error) { if (!/duplicate column name|already exists/i.test(String(error))) throw new Error(`${file}: ${String(error)}`); }
      }
    }
    historicalSchema = db.serialize();
  } finally { db.close(); }
}, 60_000);

function database() {
  const db = new Database(historicalSchema);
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


it('839は既存行・所属を保持し、旧Workerの操作と色の競合確認を保つ', () => {
  const db = new Database(historicalSchema);
  const nextMigration = readFileSync(new URL('../migrations/839_folder_color_d1_compatibility.sql', import.meta.url), 'utf8');
  try {
    db.pragma('foreign_keys=ON');
    db.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','店A','a','s','t');
      INSERT INTO folders(id,kind,account_id,name) VALUES('friend','friend_add_rule','a','店頭');
      INSERT INTO friend_add_rules(id,line_account_id,friend_kind,name,folder_id,priority) VALUES('rule','a','first_time','設定','friend',1);
      INSERT INTO hq_template_folders(id,tenant_id,name) VALUES('template-folder','00000000-0000-4000-8000-000000000001','ひな形');
      INSERT INTO hq_broadcast_folders(id,tenant_id,name) VALUES('broadcast-folder','00000000-0000-4000-8000-000000000001','配信');
      INSERT INTO hq_banner_folders(id,tenant_id,kind,name) VALUES('banner-folder','00000000-0000-4000-8000-000000000001','project','バナー');
      INSERT INTO banner_projects(id,tenant_id,name,folder_id) VALUES('banner','00000000-0000-4000-8000-000000000001','案件','banner-folder');`);
    const before = snapshot(db).rows;
    const hqTables = ['hq_template_folders','hq_broadcast_folders','hq_banner_folders'];
    const hqBefore = hqTables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
    db.transaction(() => db.exec(nextMigration))();
    expect(snapshot(db).rows).toEqual(before);
    for (const [index,table] of hqTables.entries()) {
      expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual(hqBefore[index].map(row => ({...row as object, folder_color: null})));
      db.exec(`UPDATE ${table} SET folder_color='#3b82f6'; UPDATE ${table} SET name='旧Worker',color=NULL`);
      expect(db.prepare(`SELECT name,folder_color,color FROM ${table}`).get()).toEqual({name:'旧Worker',folder_color:'#3b82f6',color:null});
      expect(() => db.exec(`UPDATE ${table} SET folder_color='#12345g'`)).toThrow(/CHECK/);
    }
    expect(db.prepare("SELECT folder_id FROM banner_projects WHERE id='banner'").get()).toEqual({folder_id:'banner-folder'});
    db.exec("UPDATE folders SET color='#16a34a',updated_at='changed',revision=revision+1 WHERE id='friend'");
    expect(db.prepare("SELECT color,updated_at FROM friend_add_rule_folders WHERE id='friend'").get()).toEqual({color:null,updated_at:'changed'});
    db.exec("UPDATE friend_add_rule_folders SET name='旧Worker',color=NULL,updated_at='renamed' WHERE id='friend'");
    expect(db.prepare("SELECT name,color FROM folders WHERE id='friend'").get()).toEqual({name:'旧Worker',color:'#16a34a'});
    expect(db.prepare("SELECT folder_name,lock_version FROM friend_add_rules WHERE id='rule'").get()).toEqual({folder_name:'旧Worker',lock_version:2});
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // A complete replay is not allowed by SQLite. A rollback must leave all stored colors intact.
    const applied = snapshot(db);
    expect(() => db.transaction(() => db.exec(nextMigration))()).toThrow(/duplicate column name/);
    expect(snapshot(db)).toEqual(applied);
  } finally { db.close(); }
});
