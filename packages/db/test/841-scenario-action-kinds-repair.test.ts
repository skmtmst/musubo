import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = read('../migrations/841_scenario_action_kinds_repair.sql');

/** 327 の前の形（本番に残っていた形）。種類が少ない。 */
const OLD_ACTIONS = `CREATE TABLE scenario_actions (
  id TEXT PRIMARY KEY,
  scenario_id TEXT NOT NULL REFERENCES scenarios (id) ON DELETE CASCADE,
  hook TEXT NOT NULL CHECK (hook IN ('step_sent', 'scenario_completed', 'choice_selected')),
  step_id TEXT REFERENCES scenario_steps (id) ON DELETE CASCADE,
  choice_index INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  action_type TEXT NOT NULL CHECK (action_type IN ('tag', 'friend_field', 'support_mark', 'scenario', 'common_var')),
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  condition_json TEXT CHECK (condition_json IS NULL OR json_valid(condition_json)),
  repeat_on_refire INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')))`;
const OLD_TRIGGERS = `CREATE TABLE scenario_triggers (
  id TEXT PRIMARY KEY,
  scenario_id TEXT NOT NULL REFERENCES scenarios (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('friend_add', 'tag_added')),
  tag_id TEXT REFERENCES tags (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')))`;

function database(old: boolean) {
  const db = new Database(':memory:');
  db.exec(read('../bootstrap.sql'));
  db.pragma('foreign_keys=ON');
  if (old) {
    db.exec(`DROP TABLE scenario_actions; DROP TABLE scenario_triggers; ${OLD_ACTIONS}; ${OLD_TRIGGERS};
      CREATE INDEX idx_scenario_actions_lookup ON scenario_actions (scenario_id, hook, step_id, choice_index, sort_order);
      CREATE UNIQUE INDEX idx_scenario_triggers_unique ON scenario_triggers (scenario_id, kind, COALESCE(tag_id, ''));
      CREATE INDEX idx_scenario_triggers_lookup ON scenario_triggers (kind, tag_id);`);
  }
  db.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','店A','a','s','t');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('f','U1','a');
    INSERT INTO scenarios(id,name,trigger_type,line_account_id) VALUES('s','案内','friend_add','a');
    INSERT INTO scenario_actions(id,scenario_id,hook,action_type,config_json,condition_json,repeat_on_refire,sort_order)
      VALUES('x','s','scenario_completed','tag','{"tagId":"t"}','{}',0,3);
    INSERT INTO scenario_action_fires(action_id,friend_id,fired_at) VALUES('x','f','2026-12-24T10:00:00.000');
    INSERT INTO scenario_triggers(id,scenario_id,kind) VALUES('g','s','friend_add');`);
  return db;
}
const rows = (db: Database.Database) => ['scenario_actions', 'scenario_action_fires', 'scenario_triggers']
  .map(table => db.prepare(`SELECT * FROM ${table}`).all());
const schema = (db: Database.Database) => db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_schema
  WHERE tbl_name IN ('scenario_actions','scenario_action_fires','scenario_triggers') AND sql IS NOT NULL ORDER BY type,name`).all();
const addAction = (db: Database.Database, kind: string) => db.prepare(`INSERT INTO scenario_actions(id,scenario_id,hook,action_type,config_json)
  VALUES(?,'s','scenario_completed',?,'{}')`).run(`n-${kind}`, kind);
const addTrigger = (db: Database.Database, kind: string) =>
  db.prepare("INSERT INTO scenario_triggers(id,scenario_id,kind) VALUES(?,'s',?)").run(`n-${kind}`, kind);

for (const old of [true, false]) {
  it(`${old ? '327の中身が入っていない' : '327が入っている'}環境で、行と実行の記録を残したまま同じ形になる`, () => {
    const db = database(old);
    try {
      if (old) {
        expect(() => addAction(db, 'send_message')).toThrow(/CHECK/);
        expect(() => addTrigger(db, 'form_answer')).toThrow(/CHECK/);
      }
      const before = rows(db);
      // 当てる道具と同じく、外部キーは有効のまま1文ずつ流す。
      for (const statement of migration.split(/;\s*(?:\r?\n|$)/).map(sql => sql.trim()).filter(Boolean)) db.exec(statement);
      expect(rows(db)).toEqual(before);
      expect(before.every(list => list.length === 1)).toBe(true);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      const fresh = new Database(':memory:');
      fresh.exec(read('../bootstrap.sql'));
      expect(schema(db)).toEqual(schema(fresh));
      fresh.close();

      for (const kind of ['send_message', 'send_template', 'reminder', 'event_booking']) addAction(db, kind);
      for (const kind of ['form_answer', 'booking_confirmed']) addTrigger(db, kind);
      expect(() => addAction(db, 'unknown')).toThrow(/CHECK/);
      expect(() => addTrigger(db, 'friend_add')).toThrow(/UNIQUE/);

      // 親子のつながりも元どおり：アクションを消すと実行の記録も消える。
      db.prepare("DELETE FROM scenario_actions WHERE id='x'").run();
      expect(db.prepare('SELECT COUNT(*) n FROM scenario_action_fires').get()).toEqual({ n: 0 });
    } finally { db.close(); }
  });
}
