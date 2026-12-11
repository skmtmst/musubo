import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import { createAutomationActionExecutors } from '../automations/automation-action-executors.js';
import { processBroadcastAfterActions, sweepBroadcastAfterActions } from './broadcast-after-actions.js';

/*
 * 一斉配信の送信後動作は、LINEが受け付けた宛先にだけ実行する。
 *
 * 送信前に動かすと届かなかった人にもタグが付く。失敗した宛先に動かすと
 * 「届いた人」の印が嘘になる。受理（send_claims = sent）を確認してから
 * 固定した公開版を実行し、失敗・送達不明の宛先には触れない。
 */
let db: SqliteD1;

const TAG_CONFIG = JSON.stringify([
  { id: 'a1', type: 'add_tag', params: { tagId: 'tag-done' }, onFailure: 'continue' },
]);

beforeEach(() => {
  db = createTestD1();
  db.raw.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
    VALUES ('account-a', 'channel-a', '本店', 'token', 'secret');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
    VALUES ('friend-ok', 'U-ok', '届いた人', 'account-a', 1),
           ('friend-ng', 'U-ng', '届かなかった人', 'account-a', 1),
           ('friend-unknown', 'U-unknown', '分からない人', 'account-a', 1);
    INSERT INTO tags (id, line_account_id, name) VALUES ('tag-done', 'account-a', '配信済み');
    INSERT INTO common_actions (id, line_account_id, name, status)
    VALUES ('ca-1', 'account-a', '配信済みタグ', 'published');
    INSERT INTO common_action_versions (id, common_action_id, version_number, status, action_config)
    VALUES ('cav-1', 'ca-1', 1, 'published', '${TAG_CONFIG.replace(/'/g, "''")}');
    INSERT INTO broadcasts (id, title, message_type, message_content, target_type, status, line_account_id, after_action_version_id)
    VALUES ('bc-1', '案内', 'text', '本文', 'tag', 'sending', 'account-a', 'cav-1');
    INSERT INTO broadcast_send_claims (broadcast_id, friend_id, line_account_id, attempt_no, state)
    VALUES ('bc-1', 'friend-ok', 'account-a', 1, 'sent'),
           ('bc-1', 'friend-ng', 'account-a', 1, 'failed'),
           ('bc-1', 'friend-unknown', 'account-a', 1, 'unknown');
  `);
});
afterEach(() => { db.raw.close(); });

function hasTag(friendId: string): boolean {
  const row = db.raw.prepare(
    `SELECT 1 FROM friend_tags WHERE friend_id = ? AND tag_id = 'tag-done'`,
  ).get(friendId);
  return row !== undefined;
}

describe('送信後動作は受理後に実行し失敗宛先に触れない (P1-06)', () => {
  it('受理した宛先にだけ固定版を実行する', async () => {
    const result = await processBroadcastAfterActions(db.db, {
      broadcastId: 'bc-1',
      executors: createAutomationActionExecutors(),
    });
    expect(result.done).toBe(1);
    expect(hasTag('friend-ok')).toBe(true);
    expect(hasTag('friend-ng')).toBe(false);
    expect(hasTag('friend-unknown')).toBe(false);
    const runs = db.raw.prepare(
      `SELECT friend_id, status FROM broadcast_after_action_runs WHERE broadcast_id = 'bc-1'`,
    ).all() as Array<{ friend_id: string; status: string }>;
    // 失敗・送達不明の宛先には台帳の行すら作らない。
    expect(runs).toEqual([{ friend_id: 'friend-ok', status: 'done' }]);
  });

  it('二度走っても二重に実行しない', async () => {
    const executors = createAutomationActionExecutors();
    await processBroadcastAfterActions(db.db, { broadcastId: 'bc-1', executors });
    const second = await processBroadcastAfterActions(db.db, { broadcastId: 'bc-1', executors });
    expect(second.done).toBe(0);
    expect(second.failed).toBe(0);
    // 実行済みの宛先は拾い直さない（タグ付けは1回きり）。
    expect(hasTag('friend-ok')).toBe(true);
    const tagCount = db.raw.prepare(
      `SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id = 'friend-ok' AND tag_id = 'tag-done'`,
    ).get() as { n: number };
    expect(tagCount.n).toBe(1);
  });

  it('止める指定の失敗で後続を止め、無指定は続ける', async () => {
    // 公開版は不変なので、別アクションの別版を用意する。
    const stopConfig = JSON.stringify([
      { id: 'a1', type: 'add_tag', params: { tagId: 'tag-missing' }, onFailure: 'stop' },
      { id: 'a2', type: 'add_tag', params: { tagId: 'tag-done' }, onFailure: 'continue' },
    ]).replace(/'/g, "''");
    db.raw.exec(`
      INSERT INTO common_actions (id, line_account_id, name, status)
      VALUES ('ca-2', 'account-a', '止める試し', 'published');
      INSERT INTO common_action_versions (id, common_action_id, version_number, status, action_config)
      VALUES ('cav-2', 'ca-2', 1, 'published', '${stopConfig}');
      INSERT INTO broadcasts (id, title, message_type, message_content, target_type, status, line_account_id, after_action_version_id)
      VALUES ('bc-2', '案内2', 'text', '本文', 'tag', 'sending', 'account-a', 'cav-2');
      INSERT INTO broadcast_send_claims (broadcast_id, friend_id, line_account_id, attempt_no, state)
      VALUES ('bc-2', 'friend-ok', 'account-a', 1, 'sent');
    `);
    const result = await processBroadcastAfterActions(db.db, {
      broadcastId: 'bc-2',
      executors: createAutomationActionExecutors(),
    });
    expect(result.failed).toBe(1);
    // 止める指定で落ちたので2つ目は実行しない。
    expect(hasTag('friend-ok')).toBe(false);
    const runs = db.raw.prepare(
      `SELECT action_id, status FROM broadcast_after_action_runs WHERE broadcast_id = 'bc-2' AND friend_id = 'friend-ok' ORDER BY action_id`,
    ).all() as Array<{ action_id: string; status: string }>;
    expect(runs).toEqual([
      { action_id: 'a1', status: 'failed' },
      { action_id: 'a2', status: 'pending' },
    ]);
  });
});

it.each([false, true])('recovers unfinished actions without repeating completed ones (crash=%s)', async (crash) => {
  const plan = [1,2].map(n => ({ id: `a${n}`, type: 'add_tag', params: {tagId:'tag-done'}, onFailure:'stop' }));
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('cav-2','ca-1',2,'published',?)").run(JSON.stringify(plan));
  db.raw.prepare("UPDATE broadcasts SET after_action_version_id='cav-2' WHERE id='bc-1'").run();
  const action = vi.fn(async (context) => {
    if (context.action.id === 'a2' && action.mock.calls.length === 2) throw new Error('temporary');
  });
  await processBroadcastAfterActions(db.db, {broadcastId:'bc-1',executors:{add_tag:action}});
  if (crash) db.raw.prepare("DELETE FROM broadcast_after_action_runs WHERE action_id='a2'").run();
  expect(await sweepBroadcastAfterActions(db.db,{executors:{add_tag:action}})).toMatchObject({done:1,failed:0});
  expect(action.mock.calls.map(([c])=>c.action.id)).toEqual(['a1','a2','a2']);
});

it('terminal failures and running rows do not block later recipients', async () => {
  for (let n=0;n<205;n++) {
    const id = `a-${n}`;
    db.raw.prepare("INSERT INTO friends(id,line_user_id,line_account_id,is_following) VALUES(?,?, 'account-a',1)").run(id,`U-${id}`);
    db.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,state) VALUES('bc-1',?,'account-a','sent')").run(id);
    db.raw.prepare("INSERT INTO broadcast_after_action_runs(id,broadcast_id,friend_id,common_action_version_id,action_id,status,attempt_count,max_attempts) VALUES(?,'bc-1',?,'cav-1','a1',?,5,5)").run(id,id,n%2?'failed':'running');
  }
  const run = vi.fn(async()=>{});
  expect(await processBroadcastAfterActions(db.db,{broadcastId:'bc-1',limit:1,executors:{add_tag:run}})).toMatchObject({done:1,failed:0});
  expect(run).toHaveBeenCalledTimes(1);
});

it('uses the saved nested execution plan after a nested action is republished', async () => {
  db.raw.exec("INSERT INTO common_actions(id,line_account_id,name,status) VALUES('nested','account-a','nested','published')");
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('nested-1','nested',1,'published',?)").run(TAG_CONFIG);
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('parent-2','ca-1',2,'published',?)")
    .run(JSON.stringify([{id:'nested-ref',type:'common_action',params:{commonActionId:'nested'}}]));
  db.raw.exec("UPDATE broadcasts SET after_action_version_id='parent-2' WHERE id='bc-1'");
  const run=vi.fn(async()=>{});
  await processBroadcastAfterActions(db.db,{broadcastId:'bc-1',executors:{add_tag:run}});
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('nested-2','nested',2,'published',?)")
    .run(JSON.stringify([{id:'new',type:'add_tag',params:{tagId:'tag-done'}}]));
  expect(await processBroadcastAfterActions(db.db,{broadcastId:'bc-1',executors:{add_tag:run}})).toMatchObject({done:0,failed:0});
  expect(run).toHaveBeenCalledTimes(1);
});

it('closes the remainder only when a stop action exhausts its retries', async () => {
  const plan=[1,2].map(n=>({id:`a${n}`,type:'add_tag',params:{tagId:'tag-done'},onFailure:'stop'}));
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('cav-2','ca-1',2,'published',?)").run(JSON.stringify(plan));
  db.raw.exec("UPDATE broadcasts SET after_action_version_id='cav-2' WHERE id='bc-1'");
  const action=vi.fn(async()=>{throw new Error('temporary')});
  for(let n=0;n<5;n++) await processBroadcastAfterActions(db.db,{broadcastId:'bc-1',executors:{add_tag:action}});
  expect(action.mock.calls).toHaveLength(5);
  expect(db.raw.prepare("SELECT status,attempt_count,error_code FROM broadcast_after_action_runs WHERE action_id='a2'").get())
    .toEqual({status:'failed',attempt_count:5,error_code:'stopped_by_previous'});
  expect(await sweepBroadcastAfterActions(db.db,{executors:{add_tag:action}})).toMatchObject({broadcasts:0,done:0,failed:0});
});

it('recovers a legacy partial run with a missing later action row', async () => {
  const plan=[1,2].map(n=>({id:`a${n}`,type:'add_tag',params:{tagId:'tag-done'},onFailure:'stop'}));
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('cav-2','ca-1',2,'published',?)").run(JSON.stringify(plan));
  db.raw.exec("UPDATE broadcasts SET after_action_version_id='cav-2' WHERE id='bc-1'");
  db.raw.exec("INSERT INTO broadcast_after_action_runs(id,broadcast_id,friend_id,common_action_version_id,action_id,status) VALUES('legacy','bc-1','friend-ok','cav-2','a1','done')");
  const action=vi.fn(async (_context: {action:{id:string}})=>{});
  expect(await sweepBroadcastAfterActions(db.db,{executors:{add_tag:action}})).toMatchObject({done:1,failed:0});
  expect(action.mock.calls).toHaveLength(1);
});

it('completed broadcasts do not consume the sweep limit', async () => {
  for(let n=0;n<55;n++) {
    const id=`a-completed-${n}`;
    db.raw.prepare("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,line_account_id,after_action_version_id) VALUES(?,'done','text','body','all','sent','account-a','cav-1')").run(id);
    db.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,state) VALUES(?,'friend-ok','account-a','sent')").run(id);
    db.raw.prepare("INSERT INTO broadcast_after_action_runs(id,broadcast_id,friend_id,common_action_version_id,action_id,status) VALUES(?,?,'friend-ok','cav-1','a1','done')").run(id,id);
  }
  const action=vi.fn(async (_context: {action:{id:string}})=>{});
  expect(await sweepBroadcastAfterActions(db.db,{limit:1,executors:{add_tag:action}})).toMatchObject({broadcasts:1,done:1,failed:0});
  expect(action).toHaveBeenCalledTimes(1);
});

it.each([true,false])('recovers legacy nested omissions using the original version (pin=%s)', async (pinned) => {
  db.raw.exec("INSERT INTO common_actions(id,line_account_id,name,status) VALUES('nested','account-a','nested','published')");
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config,published_at) VALUES('old-nested','nested',1,'published',?,'2026-12-01T00:00:00Z')")
    .run(JSON.stringify([{id:'old',type:'add_tag',params:{tagId:'tag-done'}}]));
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config,published_at) VALUES('new-nested','nested',2,'published',?,'2026-12-03T00:00:00Z')")
    .run(JSON.stringify([{id:'new',type:'add_tag',params:{tagId:'tag-done'}}]));
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('parent','ca-1',2,'published',?)")
    .run(JSON.stringify([{id:'a1',type:'add_tag',params:{tagId:'tag-done'}},{id:'ref',type:'common_action',params:{commonActionId:'nested',...(pinned ? {commonActionVersionId:'old-nested'} : {})}}]));
  db.raw.exec("UPDATE broadcasts SET after_action_version_id='parent' WHERE id='bc-1'");
  db.raw.exec("INSERT INTO broadcast_after_action_runs(id,broadcast_id,friend_id,common_action_version_id,action_id,status,created_at) VALUES('legacy','bc-1','friend-ok','parent','a1','done','2026-12-02T00:00:00Z')");
  const action=vi.fn(async (_context: {action:{id:string}})=>{});
  expect(await sweepBroadcastAfterActions(db.db,{executors:{add_tag:action}})).toMatchObject({done:1,failed:0});
  expect(action.mock.calls[0][0].action.id).toBe('ref/old');
  expect(await sweepBroadcastAfterActions(db.db,{executors:{add_tag:action}})).toMatchObject({done:0,failed:0});
});

it.each(['broken','["broken"]'])('a corrupt action definition does not prevent other broadcasts being recovered (%s)', async (config) => {
  db.raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('bad-version','ca-1',2,'published',?)").run(config);
  db.raw.exec("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,line_account_id,after_action_version_id) VALUES('a-bad','bad','text','body','all','sent','account-a','bad-version')");
  db.raw.exec("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,state) VALUES('a-bad','friend-ok','account-a','sent')");
  const action=vi.fn(async (_context: {action:{id:string}})=>{});
  expect(await sweepBroadcastAfterActions(db.db,{executors:{add_tag:action}})).toMatchObject({done:1,failed:0});
  expect(action).toHaveBeenCalledTimes(1);
});

it('does not create pending actions for a recipient moved after selection', async () => {
  db.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('account-b','channel-b','B','','')");
  const prepare=db.db.prepare.bind(db.db);
  const raced={...db.db,prepare:(sql:string)=>{
    const statement=prepare(sql);
    if(!sql.includes('SELECT c.friend_id AS friend_id'))return statement;
    return {...statement,bind:(...args:unknown[])=>{
      const bound=statement.bind(...args);
      return {...bound,all:async()=>{
        const selected=await bound.all();
        db.raw.exec("UPDATE friends SET line_account_id='account-b' WHERE id='friend-ok'");
        return selected;
      }};
    }};
  }} as D1Database;
  const action=vi.fn(async (_context: {action:{id:string}})=>{});
  expect(await processBroadcastAfterActions(raced,{broadcastId:'bc-1',executors:{add_tag:action}})).toMatchObject({done:0,failed:0,skipped:1});
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM broadcast_after_action_runs').get()).toEqual({n:0});
  expect(action).not.toHaveBeenCalled();
});
