/*
 * 条件を全種類使うシナリオの複製を、本物の D1（workerd）と同じ上限で流す。
 * better-sqlite3 は1文で500個まで SELECT をつなげるので、D1 で失敗する文は手元の試験だけでは見つからない。
 */
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { runDuplicateOnce } from './duplicate-operation.js';
import { prepareScenarioDuplicate } from './scenario-duplicate.js';

const schema = (() => {
  const source = createTestD1();
  const rows = source.raw.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid`).all() as Array<{ sql: string }>;
  source.raw.close();
  return rows.map((row) => row.sql);
})();
const RULES = [
  { type: 'tag_exists', value: 'tag' }, { type: 'scenario_subscribed', value: 'other' }, { type: 'form_answered', value: 'form' },
  { type: 'broadcast_link_clicked', value: { broadcastId: 'bc', clicked: true } }, { type: 'member_tier', value: 'tier' },
  { type: 'support_mark', value: { markIds: ['mark'], exclude: false } }, { type: 'friend_field', value: { fieldId: 'field', op: 'exists' } },
];
const conditionOf = (count: number) => JSON.stringify({ operator: 'AND', rules: RULES.slice(0, count) });

let mf: Miniflare;
let db: D1Database;
beforeAll(async () => {
  mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] });
  db = await mf.getD1Database('DB') as unknown as D1Database;
  for (let at = 0; at < schema.length; at += 200) await db.batch(schema.slice(at, at + 200).map((sql) => db.prepare(sql)));
  await db.batch([
    `INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c1','店','t','s'),('b','c2','別店','t','s')`,
    `INSERT INTO tags(id,name,line_account_id) VALUES('tag','タグ','a'),('rank-tag','会員','a')`,
    `INSERT INTO member_rank_programs(account_id,updated_at) VALUES('a','now')`,
    `INSERT INTO member_rank_tiers(id,account_id,sort,name,threshold,tag_id) VALUES('tier','a',0,'一般',0,'rank-tag')`,
    `INSERT INTO forms(id,name) VALUES('form','フォーム')`,
    `INSERT INTO support_marks(id,name,color) VALUES('mark','対応','#444444')`,
    `INSERT INTO friend_fields(id,name,field_key,type,status) VALUES('field','欄','key','text','active')`,
    `INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id) VALUES('bc','配信','text','x','all','a')`,
    `INSERT INTO scenarios(id,name,trigger_type,line_account_id) VALUES('other','別','manual','a'),('source','元','manual','a')`,
    `INSERT INTO scenario_steps(id,scenario_id,step_order,delay_minutes,message_type,message_content) VALUES('step','source',0,0,'text','本文')`,
    `INSERT INTO scenario_actions(id,scenario_id,hook,sort_order,action_type,config_json) VALUES('action','source','scenario_completed',0,'support_mark','{"markId":null}')`,
  ].map((sql) => db.prepare(sql)));
}, 60_000);
afterAll(async () => { await mf.dispose(); });

const setConditions = (condition: string) => db.batch([
  db.prepare(`UPDATE scenarios SET audience_condition_json = ? WHERE id = 'source'`).bind(condition),
  db.prepare(`UPDATE scenario_steps SET target_condition_json = ? WHERE id = 'step'`).bind(condition),
  db.prepare(`UPDATE scenario_actions SET condition_json = ? WHERE id = 'action'`).bind(condition),
]);
const written = async () => (await db.prepare(`SELECT (SELECT COUNT(*) FROM scenarios) AS scenarios, (SELECT COUNT(*) FROM scenario_steps) AS steps,
  (SELECT COUNT(*) FROM operation_request_receipts) AS receipts`).first())!;
const copy = (target: D1Database) => runDuplicateOnce(target, {
  kind: 'scenario', key: crypto.randomUUID(), content: { id: 'source' }, staff: { id: 'env-owner', role: 'owner' } as never, lineAccountId: 'a',
}, (checks) => prepareScenarioDuplicate(target, checks, 'source', 'a', 'コピー'));
/** 書き込みの batch かどうかを見分け、流す直前の文を差し替える。 */
const intercepted = (change: (statements: D1PreparedStatement[], first: boolean) => Promise<D1PreparedStatement[]>) => {
  let calls = 0;
  return new Proxy(db, { get(target, key) {
    if (key === 'batch') return async (statements: D1PreparedStatement[]) => target.batch(await change(statements, ++calls === 2));
    const value = Reflect.get(target, key) as unknown;
    return typeof value === 'function' ? value.bind(target) : value;
  } });
};
beforeEach(() => setConditions(conditionOf(7)));

test.each([5, 6, 7])('配信対象・通・アクションの条件に%i種類の参照があっても写す', async (count) => {
  const condition = conditionOf(count);
  await setConditions(condition);
  const { resourceId, replayed } = await copy(db);
  expect(replayed).toBe(false);
  const saved = await db.prepare(`SELECT s.audience_condition_json AS a, t.target_condition_json AS b, x.condition_json AS c
    FROM scenarios s JOIN scenario_steps t ON t.scenario_id = s.id JOIN scenario_actions x ON x.scenario_id = s.id WHERE s.id = ?`).bind(resourceId).first<Record<'a' | 'b' | 'c', string>>();
  for (const value of Object.values(saved!)) expect(JSON.parse(value)).toEqual(JSON.parse(condition));
});

test('条件を分けて読む途中の文が失敗したら、書き込みを始めない', async () => {
  const before = await written();
  // 1回目の batch は元の読み込み、2回目が条件の参照の読み込み。
  const failing = intercepted(async (statements, checking) => checking ? [...statements.slice(0, -1), db.prepare('SELECT nothing FROM broadcasts')] : statements);
  await expect(copy(failing)).rejects.toThrow('nothing');
  expect(await written()).toEqual(before);
});

test.each([['最初の文で読んだタグ', 'tags', 'tag'], ['2つ目の文で読んだ配信', 'broadcasts', 'bc']])('%sが書き込む前に別の店の物になったら、何も書かずに断る', async (_label, table, id) => {
  const move = (accountId: string) => db.prepare(`UPDATE ${table} SET line_account_id = ? WHERE id = ?`).bind(accountId, id).run();
  const before = await written();
  let changed = false;
  // 元の読み込みは4文、条件の参照は2文。それより多い batch が書き込み。
  const racing = intercepted(async (statements) => {
    if (statements.length > 4) { changed = true; await move('b'); }
    return statements;
  });
  try {
    await expect(copy(racing)).rejects.toMatchObject({ status: 409 });
    expect(changed).toBe(true);
    expect(await written()).toEqual(before);
  } finally { await move('a'); }
});
