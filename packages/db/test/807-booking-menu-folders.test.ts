import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

const bootstrap = readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/807_booking_menu_folders.sql', import.meta.url), 'utf8');
// CIでは全migrationの適用と表再建に時間がかかる。比較条件は変えず上限を明示する。
const MIGRATION_TIMEOUT_MS = 60_000;
let previousSchema: Buffer;
let mainlineSchema: Buffer;
const directory = new URL('../migrations/', import.meta.url);
const laterMigrations = readdirSync(directory).filter(name => name.endsWith('.sql') && Number(name.split('_')[0]) > 807)
  .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b));
// 814 needs the rebuilt folder column; 815/816 add media triggers that 807 must
// reject as unknown. 822 adds a mileage_rewards trigger and 836/839 replace
// folder triggers. 865 replaces triggers created by 854. Apply these only after the rebuild, in both test paths.
const afterRebuild = new Set(['814_booking_menu_folder_index.sql', '815_hq_media_boundaries.sql', '816_hq_media_cleanup.sql', '822_hq_reward_origin.sql', '836_bound_folder_trigger_depth.sql', '839_folder_color_d1_compatibility.sql', '854_tenant_personal_data_guards.sql', '865_trigger_depth_limits.sql']);
function applyLaterMigrations(db: Database.Database, beforeRebuild = false) {
  for (const name of laterMigrations) {
    if (beforeRebuild && afterRebuild.has(name)) continue;
    db.exec(readFileSync(new URL(name, directory), 'utf8'));
  }
}
beforeAll(() => {
  const raw = new Database(':memory:');
  try {
    raw.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
    for (const name of readdirSync(directory).filter(name => name.endsWith('.sql') && Number(name.split('_')[0]) < 807).sort((a,b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b))) {
      for (const statement of readFileSync(new URL(name, directory), 'utf8').split(/;\s*(?:\r?\n|$)/).map(sql => sql.trim()).filter(Boolean)) {
        try { raw.exec(statement); } catch (error) { if (!/duplicate column name|already exists/i.test(String(error))) throw error; }
      }
    }
    previousSchema = raw.serialize();
    applyLaterMigrations(raw, true);
    mainlineSchema = raw.serialize();
  } finally { raw.close(); }
}, MIGRATION_TIMEOUT_MS);
function database(before = true) {
  const db = new Database(before ? mainlineSchema : ':memory:');
  if (!before) db.exec(bootstrap);
  db.pragma('foreign_keys=ON');
  db.pragma('recursive_triggers=ON');
  return db;
}
function migrate(db: Database.Database, finishRebuild = true) {
  db.transaction(() => {
    db.exec(migration);
    if (finishRebuild) for (const name of laterMigrations.filter(name => afterRebuild.has(name))) {
      db.exec(readFileSync(new URL(name, directory), 'utf8'));
    }
  })();
}
function seed(db: Database.Database) {
  db.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','見本の店A','a','s','t'),('b','見本の店B','b','s','t');
    INSERT INTO folders(id,kind,name,account_id,color,revision) VALUES('parent','template','親','a','#123456',8);
    INSERT INTO folders(id,kind,name,account_id,parent_id,revision) VALUES('child','template','子','a','parent',4);
    INSERT INTO templates(id,name,message_type,message_content,line_account_id,folder_id) VALUES('template','見本','text','本文','a','child');
    INSERT INTO folders(id,kind,name,account_id) VALUES('automation','automation','動き','a');
    INSERT INTO automation_definitions(id,line_account_id,name,status,folder_id) VALUES('automation','a','動き','draft','automation');
    INSERT INTO folders(id,kind,name,account_id) VALUES('friend-add','friend_add_rule','店頭','a');
    INSERT INTO friend_add_rules(id,line_account_id,friend_kind,name,folder_id,priority) VALUES('rule','a','first_time','設定','friend-add',1);
    INSERT INTO menus(id,line_account_id,name,category_label,duration_minutes,base_price) VALUES('menu','a','見本メニュー','既存カテゴリ',60,1000);`);
}
function rows(db: Database.Database, table: string) { return db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(); }

describe('807 予約メニューの共通フォルダ', { timeout: MIGRATION_TIMEOUT_MS }, () => {
  it('外部キーを有効にした再建で既存の所属・親子・色・版・子の更新日時を保つ', () => {
    const db = database();
    try {
      seed(db);
      const tables = ['folders', 'templates', 'automation_definitions', 'friend_add_rules'];
      const before = tables.map(table => rows(db, table));
      const triggers = db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all();
      migrate(db, false);
      expect(tables.map(table => rows(db, table))).toEqual(before);
      expect(db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all()).toEqual(expect.arrayContaining(triggers));
      for (const name of laterMigrations.filter(name => afterRebuild.has(name))) {
        db.exec(readFileSync(new URL(name, directory), 'utf8'));
      }
      expect(tables.map(table => rows(db, table))).toEqual(before);
      expect(db.prepare("SELECT folder_id,category_label FROM menus WHERE id='menu'").get()).toEqual({ folder_id: null, category_label: '既存カテゴリ' });
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally { db.close(); }
  });
  it('最新本線のDBからの移行とbootstrapが同じ表・索引・トリガーになる', () => {
    const db = database(), fresh = database(false);
    try {
      migrate(db);
      for (const table of ['folders', 'menus', 'menu_versions']) {
        expect(db.pragma(`table_info(${table})`)).toEqual(fresh.pragma(`table_info(${table})`));
        expect(db.pragma(`foreign_key_list(${table})`)).toEqual(fresh.pragma(`foreign_key_list(${table})`));
      }
      const schema = (target: Database.Database) => target.prepare("SELECT type,name,sql FROM sqlite_schema WHERE type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").all();
      expect(schema(db)).toEqual(schema(fresh));
    } finally { db.close(); fresh.close(); }
  });
  it('番号順に適用しても最新本線の後に適用しても同じスキーマになる', () => {
    const ordered = new Database(previousSchema), current = database();
    try {
      ordered.pragma('foreign_keys=ON');
      ordered.pragma('recursive_triggers=ON');
      migrate(ordered, false);
      applyLaterMigrations(ordered);
      migrate(current);
      const schema = (target: Database.Database) => target.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").all();
      expect(schema(ordered)).toEqual(schema(current));
      expect(ordered.pragma('foreign_key_check')).toEqual([]);
      expect(current.pragma('foreign_key_check')).toEqual([]);
    } finally { ordered.close(); current.close(); }
  });
  it('815の追加トリガーがあるDBへの807再実行を拒み、既存行とスキーマを保つ', () => {
    const db = database();
    try {
      seed(db);
      migrate(db, false);
      for (const name of laterMigrations.filter(name => afterRebuild.has(name))) db.exec(readFileSync(new URL(name, directory), 'utf8'));
      const before = rows(db, 'folders');
      const schema = db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").all();
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name='hq_media_copy_update'").get()).toBeDefined();
      expect(() => db.transaction(() => db.exec(migration))()).toThrow(/malformed JSON/);
      expect(rows(db, 'folders')).toEqual(before);
      expect(db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").all()).toEqual(schema);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally { db.close(); }
  });
  it.each(['reference', 'trigger'])('未知の%sがあれば変更前に止まり元データを残す', variant => {
    const db = database();
    try {
      seed(db);
      db.exec(variant === 'reference' ? 'CREATE TABLE future_item(id TEXT,folder_id TEXT REFERENCES folders(id))' : 'CREATE TRIGGER future_folder AFTER UPDATE ON folders BEGIN SELECT 1; END;');
      const before = rows(db, 'folders');
      expect(() => migrate(db)).toThrow();
      expect(rows(db, 'folders')).toEqual(before);
      expect(db.prepare("SELECT folder_id FROM templates WHERE id='template'").get()).toEqual({ folder_id: 'child' });
    } finally { db.close(); }
  });
  it('別の店・種類の所属を拒み、所属変更と表示対象の出入りは祖先の確認版も進める', () => {
    const db = database();
    try {
      seed(db); migrate(db);
      db.exec("INSERT INTO folders(id,kind,name,account_id) VALUES('booking-root','booking_menu','予約','a'),('other','booking_menu','別店','b'); INSERT INTO folders(id,kind,name,account_id,parent_id) VALUES('booking-child','booking_menu','子','a','booking-root')");
      expect(() => db.exec("UPDATE menus SET folder_id='other' WHERE id='menu'")).toThrow(/folder_assignment_invalid/);
      expect(() => db.exec("UPDATE menus SET folder_id='child' WHERE id='menu'")).toThrow(/folder_assignment_invalid/);
      const revision = () => (db.prepare("SELECT revision FROM folders WHERE id='booking-root'").get() as {revision:number}).revision;
      let previous = revision();
      db.exec("UPDATE menus SET folder_id='booking-child' WHERE id='menu'");
      expect(revision()).toBeGreaterThan(previous); previous = revision();
      db.exec("UPDATE menus SET deleted_at='2026-12-12' WHERE id='menu'");
      expect(revision()).toBeGreaterThan(previous);
      db.exec("DELETE FROM folders WHERE id='booking-root'");
      expect(db.prepare("SELECT folder_id,category_label FROM menus WHERE id='menu'").get()).toEqual({ folder_id: null, category_label: '既存カテゴリ' });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally { db.close(); }
  });
});
