// D1 は文を準備する時にトリガーの入れ子を10段までに制限する。古い SQLite と
// miniflare 既定の workerd にはこの検査が無いので、上限が効く workerd の D1 で測る。
// 使い方: node apps/worker/scripts/check-folder-trigger-depth.mjs [スキーマの.sql ...]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import workerd from 'workerd';

// workerd は CommonJS の default に実行ファイルの場所を入れて公開している。
process.env.MINIFLARE_WORKERD_PATH = workerd.default;

const D1_LIMIT = 10;
const FOLDER_BUDGET = 8;
const FOLDER_TABLES = ['folders', 'friend_add_rule_folders', 'mileage_reward_folders', 'friend_add_rules', 'mileage_rewards'];
const TOO_DEEP = /triggers nested too deep|too many levels of trigger recursion/;
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const message = (error) => (error instanceof Error ? error.message : String(error));

/** トリガーの本文の ; では切らずに、1文ずつへ分ける。 */
function splitStatements(sql) {
  const statements = [];
  let current = '';
  for (const line of sql.split(/\r?\n/)) {
    if (!current && (!line.trim() || line.trimStart().startsWith('--'))) continue;
    current += `${line}\n`;
    const trigger = /^\s*CREATE\s+TRIGGER\b/i.test(current);
    if (trigger ? /\bEND\s*;\s*$/i.test(current) : /;\s*$/.test(current)) {
      statements.push(current.trim());
      current = '';
    }
  }
  assert.equal(current.trim(), '', 'スキーマの最後の文が閉じていません');
  return statements;
}

async function batch(db, statements, size = 200) {
  for (let i = 0; i < statements.length; i += size) {
    await db.batch(statements.slice(i, i + size).map((sql) => db.prepare(sql)));
  }
}

async function chain(db, prefix, length) {
  const statements = Array.from({ length: length + 1 }, (_, i) => `CREATE TABLE ${prefix}${i}(x)`);
  for (let i = 0; i < length; i += 1) {
    statements.push(`CREATE TRIGGER ${prefix}_t${i} AFTER INSERT ON ${prefix}${i} WHEN 0 BEGIN INSERT INTO ${prefix}${i + 1} VALUES(1); END`);
  }
  await batch(db, statements);
  return db.prepare(`INSERT INTO ${prefix}0 VALUES(1)`).run();
}

/** 測る道具の確かめ。上限が効かない環境では、何も見ずに緑になるのを防ぐ。 */
async function checkLimitIsEnforced(db) {
  await chain(db, 'depth_ok_', D1_LIMIT);
  let refused = '';
  try { await chain(db, 'depth_over_', D1_LIMIT + 2); } catch (error) { refused = message(error); }
  assert.match(refused, TOO_DEEP, `この環境はトリガーの深さの上限${D1_LIMIT}を見ていないため、検査になりません`);
}

async function statementsFor(db, table) {
  const name = quote(table);
  const { results } = await db.prepare(`PRAGMA table_xinfo(${name})`).all();
  const columns = results.filter((column) => column.hidden === 0).map((column) => quote(column.name));
  assert.ok(columns.length > 0, `${table} がありません`);
  const nulls = columns.map(() => 'NULL').join(',');
  const insert = `INTO ${name}(${columns.join(',')}) VALUES(${nulls})`;
  return [
    ['DELETE', `DELETE FROM ${name} WHERE 0`],
    ['INSERT', `INSERT ${insert}`],
    ['UPSERT', `INSERT ${insert} ON CONFLICT DO UPDATE SET ${columns.map((column) => `${column}=excluded.${column}`).join(',')}`],
    ['UPDATE *', `UPDATE ${name} SET ${columns.map((column) => `${column}=${column}`).join(',')} WHERE 0`],
    ...columns.map((column) => [`UPDATE ${column}`, `UPDATE ${name} SET ${column}=${column} WHERE 0`]),
  ].map(([operation, sql]) => [`${table} ${operation}`, sql]);
}

/** 空のトリガーで包み、余裕を残して準備できるかを見る。WHEN 0 なので行は書かれない。 */
async function checkPreparation(db) {
  const targets = (await Promise.all(FOLDER_TABLES.map((table) => statementsFor(db, table)))).flat();
  // フォルダ保存・接続失敗の後片付け・保持期限の消去が実際に使う形。
  targets.push(
    ['タグ分類の保存', "UPDATE folders SET name='x',color='x',updated_at='x' WHERE id='x' AND kind='tag'"],
    ['フォルダの保存', "UPDATE folders SET color='x',name='x',parent_id=NULL,display_order=1,updated_at='x',revision=revision+1 WHERE id='x'"],
    ['フォルダの並べ替え', "UPDATE folders SET display_order=1,updated_at='x',revision=revision+1 WHERE id='x'"],
    ['アカウントの後片付け', "DELETE FROM line_accounts WHERE id='x'"],
    ['保持期限の消去', "DELETE FROM line_accounts WHERE rowid IN (SELECT line_accounts.rowid FROM line_accounts WHERE line_accounts.tenant_id='x' ORDER BY line_accounts.rowid LIMIT 1)"],
  );
  const padding = D1_LIMIT - FOLDER_BUDGET;
  const failures = [];
  for (const [index, [label, sql]] of targets.entries()) {
    const prefix = `depth_pad_${index}_`;
    const statements = Array.from({ length: padding }, (_, i) => `CREATE TABLE ${prefix}${i}(x)`);
    for (let i = 0; i < padding; i += 1) {
      const body = i === padding - 1 ? sql : `INSERT INTO ${prefix}${i + 1} VALUES(1)`;
      statements.push(`CREATE TRIGGER ${prefix}t${i} AFTER INSERT ON ${prefix}${i} WHEN 0 BEGIN ${body}; END`);
    }
    await batch(db, statements);
    try { await db.prepare(`INSERT INTO ${prefix}0 VALUES(1)`).run(); } catch (error) { failures.push(`${label}: ${message(error)}`); }
    await batch(db, Array.from({ length: padding }, (_, i) => `DROP TABLE ${prefix}${i}`));
  }
  assert.deepEqual(failures, [], `深さ${FOLDER_BUDGET}を超えた文:\n${failures.join('\n')}`);
  return targets.length;
}

async function checkOperations(db) {
  const run = (sql, ...values) => db.prepare(sql).bind(...values).run();
  const row = async (sql, ...values) => (await db.prepare(sql).bind(...values).raw())[0] ?? null;
  const same = async (expected, sql, ...values) => assert.deepEqual(await row(sql, ...values), expected, sql);

  await run("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','A','a','fixture','fixture'),('b','B','b','fixture','fixture')");
  const [schema] = await row("SELECT sql FROM sqlite_schema WHERE name='folders'");
  const kinds = [...schema.match(/CHECK\s*\(kind IN\s*\(([\s\S]*?)\)\)/)[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  for (const kind of ['tag', 'friend_add_rule', 'mileage_reward']) assert.ok(kinds.includes(kind));

  for (const kind of kinds) {
    const color = '#3b82f6';
    const parent = `${kind}-parent`;
    const child = `${kind}-child`;
    const createPair = async () => {
      await run('INSERT INTO folders(id,kind,account_id,name) VALUES(?,?,?,?)', parent, kind, 'a', parent);
      await run('INSERT INTO folders(id,kind,account_id,name,parent_id,color) VALUES(?,?,?,?,?,?)', child, kind, 'a', child, parent, '#16a34a');
    };
    await createPair();
    await same([2], 'SELECT revision FROM folders WHERE id=?', parent);
    await run("UPDATE folders SET name=?,updated_at='renamed',revision=revision+1 WHERE id=?", `${child}-renamed`, child);
    await run("UPDATE folders SET color=?,updated_at='colored',revision=revision+1 WHERE id=?", color, child);
    await run("UPDATE folders SET display_order=9,updated_at='ordered',revision=revision+1 WHERE id=?", child);
    await run("UPDATE folders SET name=?,color=?,updated_at='saved',revision=revision+1 WHERE id=?", `${child}-saved`, color, child);
    await same([`${child}-saved`, color, 9, 5, 'saved'], 'SELECT name,color,display_order,revision,updated_at FROM folders WHERE id=?', child);
    if (kind === 'friend_add_rule') await same([`${child}-saved`, null], 'SELECT name,color FROM friend_add_rule_folders WHERE id=?', child);
    if (kind === 'mileage_reward') await same([`${child}-saved`, 9], 'SELECT name,display_order FROM mileage_reward_folders WHERE id=?', child);
    await run('DELETE FROM folders WHERE id=?', child);
    await same([3], 'SELECT revision FROM folders WHERE id=?', parent);
    await run('DELETE FROM folders WHERE id=?', parent);
    // 親を消すと、外部キーの連鎖で子と旧表も消える。
    await createPair();
    await run('DELETE FROM folders WHERE id=?', parent);
    await same(null, 'SELECT id FROM folders WHERE kind=?', kind);
  }
  await same([0], 'SELECT COUNT(*) FROM friend_add_rule_folders');
  await same([0], 'SELECT COUNT(*) FROM mileage_reward_folders');

  await batch(db, [
    `INSERT INTO friend_add_rule_folders(id,line_account_id,name,color,created_at,updated_at,create_idempotency_key,created_by_staff_id)
     VALUES('friend','a','Old',NULL,'now','now','key-a','staff'),('other','b','Old',NULL,'now','now','key-b','staff')`,
    `INSERT INTO friend_add_rules(id,line_account_id,friend_kind,name,folder_name,priority,status)
     VALUES('rule','a','first_time','rule','Old',1,'published'),('foreign','b','first_time','foreign','Old',1,'draft')`,
    "INSERT INTO friend_add_rule_versions(id,rule_id,version_number,definition_snapshot,status) VALUES('version','rule',1,'{}','published')",
    "INSERT INTO mileage_reward_folders(id,line_account_id,name,display_order,created_at,updated_at) VALUES('reward','a','Old',2,'now','now')",
    "INSERT INTO mileage_programs(id,code,name,created_at,updated_at) VALUES('p','p','program','now','now')",
    "INSERT INTO mileage_rewards(id,line_account_id,program_id,name,reward_kind,folder_id) VALUES('reward-item','a','p','reward','tag','reward')",
  ]);
  const rule = () => row("SELECT folder_id,folder_name,lock_version FROM friend_add_rules WHERE id='rule'");
  const ruleIs = async (...expected) => assert.deepEqual(await rule(), expected);
  await ruleIs('friend', 'Old', 1);
  const [revision] = await row("SELECT revision FROM folders WHERE id='friend'");
  await run("UPDATE friend_add_rule_folders SET name='New',updated_at='legacy' WHERE id='friend'");
  await same(['New', revision + 1, 'legacy'], "SELECT name,revision,updated_at FROM folders WHERE id='friend'");
  await ruleIs('friend', 'New', 2);
  await run("UPDATE folders SET name='Common',updated_at='common',revision=revision+1 WHERE id='friend'");
  await same(['Common', 'common', 'key-a', 'staff'], "SELECT name,updated_at,create_idempotency_key,created_by_staff_id FROM friend_add_rule_folders WHERE id='friend'");
  await ruleIs('friend', 'Common', 3);
  await run("UPDATE folders SET color='#3b82f6',updated_at='colored',revision=revision+1 WHERE id='friend'");
  await same([null, 'colored'], "SELECT color,updated_at FROM friend_add_rule_folders WHERE id='friend'");
  await ruleIs('friend', 'Common', 3);
  await run("UPDATE friend_add_rule_folders SET color=NULL,updated_at='old-worker' WHERE id='friend'");
  await same(['#3b82f6'], "SELECT color FROM folders WHERE id='friend'");
  await run("UPDATE folders SET color=NULL,updated_at='cleared',revision=revision+1 WHERE id='friend'");
  await same([null, 'cleared'], "SELECT color,updated_at FROM friend_add_rule_folders WHERE id='friend'");
  await ruleIs('friend', 'Common', 3);
  await run("UPDATE folders SET display_order=4,revision=revision+1 WHERE id='friend'");
  await ruleIs('friend', 'Common', 3);
  await same(['Old', 1], "SELECT folder_name,lock_version FROM friend_add_rules WHERE id='foreign'");
  // 名前だけの指定はフォルダを作って ID を決める。古い版の保存は通さない。
  await run("UPDATE friend_add_rules SET folder_name='Stale' WHERE id='rule' AND lock_version=2");
  await ruleIs('friend', 'Common', 3);
  await run("UPDATE friend_add_rules SET folder_name='Another',lock_version=lock_version+1 WHERE id='rule' AND lock_version=3");
  const [anotherId] = await rule();
  assert.notEqual(anotherId, 'friend');
  await ruleIs(anotherId, 'Another', 4);
  await same(['Another'], 'SELECT name FROM friend_add_rule_folders WHERE id=?', anotherId);
  await run("UPDATE friend_add_rules SET folder_id='friend' WHERE id='rule'");
  await ruleIs('friend', 'Common', 5);
  // 両方を指定して食い違う時は ID が勝つ。名前のフォルダも従来どおり作る。
  await run("UPDATE friend_add_rules SET folder_id=?,folder_name='Unused' WHERE id='rule'", anotherId);
  await ruleIs(anotherId, 'Another', 6);
  await same(['Unused'], "SELECT name FROM folders WHERE kind='friend_add_rule' AND account_id='a' AND name='Unused'");
  await run("UPDATE friend_add_rules SET folder_id='friend',folder_name='Common' WHERE id='rule'");
  await ruleIs('friend', 'Common', 6);
  await run("DELETE FROM friend_add_rule_folders WHERE id='friend'");
  await same(null, "SELECT id FROM folders WHERE id='friend'");
  await ruleIs(null, null, 7);
  await same(['published'], "SELECT status FROM friend_add_rule_versions WHERE id='version'");
  await same(['Old'], "SELECT name FROM friend_add_rule_folders WHERE id='other'");
  await run("UPDATE mileage_reward_folders SET name='Legacy',display_order=8,updated_at='legacy' WHERE id='reward'");
  await same(['Legacy', 8, 'legacy', 3], "SELECT name,display_order,updated_at,revision FROM folders WHERE id='reward'");
  await run("UPDATE folders SET name='Common',display_order=3,updated_at='common',revision=revision+1 WHERE id='reward'");
  await same(['Common', 3, 'common'], "SELECT name,display_order,updated_at FROM mileage_reward_folders WHERE id='reward'");
  await run("DELETE FROM mileage_reward_folders WHERE id='reward'");
  await same(null, "SELECT id FROM folders WHERE id='reward'");
  await same([null], "SELECT folder_id FROM mileage_rewards WHERE id='reward-item'");

  // 接続に失敗した LINE アカウントの後片付け。
  await batch(db, [
    "INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('pending','Pending','pending','fixture','fixture')",
    "INSERT INTO folders(id,kind,account_id,name) VALUES('pending-friend','friend_add_rule','pending','pending'),('pending-reward','mileage_reward','pending','pending')",
    "INSERT INTO account_settings(id,line_account_id,key,value) VALUES('pending-setting','pending','example','old')",
    "INSERT INTO account_settings(id,line_account_id,key,value) VALUES('pending-setting','pending','example','new') ON CONFLICT(line_account_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
  ]);
  await same(['new'], "SELECT value FROM account_settings WHERE id='pending-setting'");
  for (const table of ['account_settings', 'line_account_tag_links', 'line_account_connection_checks']) {
    await run(`DELETE FROM ${table} WHERE line_account_id='pending'`);
  }
  await run("DELETE FROM line_accounts WHERE id='pending'");
  await same(null, "SELECT id FROM line_accounts WHERE id='pending'");
  await same(null, "SELECT id FROM folders WHERE account_id='pending'");
  await same(null, "SELECT id FROM friend_add_rule_folders WHERE line_account_id='pending'");
  await same(null, "SELECT id FROM mileage_reward_folders WHERE line_account_id='pending'");
  await same([2], "SELECT COUNT(*) FROM line_accounts WHERE id IN ('a','b')");
  const tenant = '00000000-0000-4000-8000-000000000001';
  const hqFolders = ['hq_template_folders', 'hq_broadcast_folders', 'hq_banner_folders'];
  for (const table of hqFolders) {
    const kindColumn = table === 'hq_banner_folders' ? ',kind' : '';
    const kindValue = kindColumn ? ",'project'" : '';
    await run(`INSERT INTO ${table}(id,tenant_id,name,folder_color${kindColumn}) VALUES(?,?,?,?${kindValue})`, table, tenant, '新規', '#16a34a');
    await same(['#16a34a', null], `SELECT folder_color,color FROM ${table} WHERE id=?`, table);
    await run(`UPDATE ${table} SET folder_color='#3b82f6',revision=revision+1 WHERE id=?`, table);
    await same(['#3b82f6', null, 2], `SELECT folder_color,color,revision FROM ${table} WHERE id=?`, table);
    await assert.rejects(run(`UPDATE ${table} SET folder_color='#16a34z' WHERE id=?`, table), /CHECK constraint failed/);
    // Older Workers write the old column, so renaming with NULL must retain the new color.
    await run(`UPDATE ${table} SET name='旧Worker',color=NULL,display_order=2,revision=revision+1 WHERE id=?`, table);
    await same(['旧Worker', '#3b82f6', 2, 3], `SELECT name,folder_color,display_order,revision FROM ${table} WHERE id=?`, table);
    await run(`UPDATE ${table} SET folder_color=NULL WHERE id=?`, table);
    await same([null], `SELECT folder_color FROM ${table} WHERE id=?`, table);
    await run(`DELETE FROM ${table} WHERE id=?`, table);
    await same(null, `SELECT id FROM ${table} WHERE id=?`, table);
  }
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  return kinds.length;
}

async function checkSchema(file) {
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("local"); } }', d1Databases: ['CONTROL', 'DB'] });
  try {
    await checkLimitIsEnforced(await mf.getD1Database('CONTROL'));
    const db = await mf.getD1Database('DB');
    await batch(db, splitStatements(readFileSync(file, 'utf8')));
    const prepared = await checkPreparation(db);
    const kinds = await checkOperations(db);
    console.log(`OK ${file}: ${prepared}文が深さ${FOLDER_BUDGET}以内、フォルダ${kinds}種類と旧表の同期も合格（D1の上限${D1_LIMIT}）`);
  } finally {
    await mf.dispose();
  }
}

const files = process.argv.slice(2);
if (files.length === 0) files.push(fileURLToPath(new URL('../../../packages/db/bootstrap.sql', import.meta.url)));
for (const file of files) await checkSchema(file);
