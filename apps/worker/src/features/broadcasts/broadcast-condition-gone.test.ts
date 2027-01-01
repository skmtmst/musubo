import { expect, it, vi } from 'vitest';
vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('External network is forbidden in this test'); }));
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
const line = vi.hoisted(() => ({ pushed: [] as string[] }));
vi.mock('@line-crm/line-sdk', () => ({ LineClient: class {
  async broadcast() { line.pushed.push('ALL'); return { requestId: 'r' }; }
  async multicast(to: string[]) { line.pushed.push(...to); return { requestId: 'r' }; }
  async pushMessage(to: string) { line.pushed.push(to); return { requestId: 'r' }; }
  async pushMessageWithRequestId(to: string) { line.pushed.push(to); return { data: {}, requestId: 'r' }; }
} }));
const { processScheduledBroadcasts, processQueuedBroadcasts } = await import('./broadcast.js');

const { deleteScenario } = await import('@line-crm/db');
function seed() {
  const s = createTestD1({ foreignKeys: true } as never);
  s.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active) VALUES('a','ch','店','t','s',1);
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','済','a',1),('f2','U2','ほか','a',1),('f3','U3','ほか','a',1);
    INSERT INTO tags(id,name,color,line_account_id,normalized_name) VALUES('tag','購入済み','#000','a','購入済み');
    INSERT INTO friend_tags(friend_id,tag_id) VALUES('f1','tag');
    INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active) VALUES('sc','案内','manual','a',1);
    INSERT INTO friend_scenarios(id,friend_id,scenario_id,status,current_step_order,started_at,updated_at) VALUES('fs','f1','sc','active',0,'2026-01-01','2026-01-01');`);
  return s;
}
const scheduled = (s: ReturnType<typeof seed>, rule: unknown) => s.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,scheduled_at,line_account_id,segment_conditions)
  VALUES('b','除外つき','text','こんにちは','segment','scheduled','2026-01-01T00:00:00.000Z','a',?)`).run(JSON.stringify({ operator: 'AND', rules: [rule] }));
const tick = async (s: ReturnType<typeof seed>) => { for (let i = 0; i < 3; i++) { await processScheduledBroadcasts(s.db, {} as never); await processQueuedBroadcasts(s.db, {} as never); } };

it('条件から使われるシナリオの削除を断る', async () => {
  const s = seed();
  scheduled(s, { type: 'scenario_state', value: { scenarioId: 'sc', state: 'not_subscribed' } });
  await expect(deleteScenario(s.db, 'sc')).rejects.toThrow('SCENARIO_HAS_DEPENDENTS');
  s.raw.close();
});
it('削除済みの除外条件は再実行しても一通も送らず理由を知らせる', async () => {
  const s = seed(); line.pushed.length = 0;
  scheduled(s, { type: 'scenario_state', value: { scenarioId: 'gone', state: 'not_subscribed' } });
  await tick(s);
  expect(line.pushed).toEqual([]);
  expect(s.raw.prepare("SELECT status FROM broadcasts WHERE id='b'").get()).toEqual({status:'draft'});
  expect(s.raw.prepare("SELECT body FROM notifications").all()).toEqual(expect.arrayContaining([expect.objectContaining({body:expect.stringContaining('シナリオ')})]));
  s.raw.close();
});

it.each([
  {type:'tag_not_exists',value:'gone'},
  {type:'tag_not_all',value:['gone']},
  {type:'support_mark',value:{markIds:['gone'],exclude:true}},
  {type:'friend_field',value:{fieldId:'gone',op:'not_exists'}},
  {type:'member_tier',value:'gone'},
  {type:'form_answered',value:'gone'},
  {type:'broadcast_link_clicked',value:{broadcastId:'gone',clicked:false}},
])('参照がない $type は全員配信へ広げない',async rule => {
  const s=seed();line.pushed.length=0;scheduled(s,rule);
  await tick(s);
  expect(line.pushed).toEqual([]);
  expect(s.raw.prepare("SELECT status FROM broadcasts WHERE id='b'").get()).toEqual({status:'draft'});
  s.raw.close();
});

const {holdUnavailableBroadcastCondition}=await import('./broadcast-condition-guard.js');
const {getBroadcastById}=await import('@line-crm/db');
it('正常な参照とどのフォームでもは欠落として止めない',async()=>{
 const s=seed();scheduled(s,{type:'scenario_state',value:{scenarioId:'sc',state:'not_subscribed'}});
 expect(await holdUnavailableBroadcastCondition(s.db,(await getBroadcastById(s.db,'b'))!)).toBe(false);
 s.raw.prepare('UPDATE broadcasts SET segment_conditions=?').run(JSON.stringify({operator:'AND',rules:[{type:'form_answered',value:''}]}));
 expect(await holdUnavailableBroadcastCondition(s.db,(await getBroadcastById(s.db,'b'))!)).toBe(false);s.raw.close();
});
it('読取障害では予約を残して送らない',async()=>{
 const s=seed();scheduled(s,{type:'tag_not_exists',value:'tag'});const b=(await getBroadcastById(s.db,'b'))!;
 const broken={prepare(){throw new Error('temporary read failure')}} as unknown as D1Database;
 expect(await holdUnavailableBroadcastCondition(broken,b)).toBe(true);
 expect((await getBroadcastById(s.db,'b'))!.status).toBe('scheduled');s.raw.close();
});
it.each([null,'2027-01-01T00:00:00'])('停止時の宛先台帳：送達開始=%s',async dispatched=>{
 const s=seed();scheduled(s,{type:'tag_not_exists',value:'gone'});
 s.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state,dispatched_at) VALUES('b','f1','a',1,'claimed',?)").run(dispatched);
 expect(await holdUnavailableBroadcastCondition(s.db,(await getBroadcastById(s.db,'b'))!)).toBe(true);
 expect(s.raw.prepare('SELECT COUNT(*) n FROM broadcast_send_claims').get()).toEqual({n:dispatched?1:0});
 expect((await getBroadcastById(s.db,'b'))!.stopped_at).toBeTruthy();s.raw.close();
});
it('送信済みの配信の参照だけではシナリオ削除を妨げない',async()=>{
 const s=seed();scheduled(s,{type:'scenario_state',value:{scenarioId:'sc',state:'not_subscribed'}});
 s.raw.prepare("UPDATE broadcasts SET status='sent'").run();await expect(deleteScenario(s.db,'sc')).resolves.toBeUndefined();s.raw.close();
});

it('対象外の入口が使う欠落条件の現状を試験DBで調べる',async()=>{
 const s=seed();const {matchesCondition}=await import('../../services/segment-query.js');
 const {evaluateAudienceCondition,evaluateStepConditions}=await import('../../services/step-condition.js');
 const {pickMenuForFriend}=await import('../rich-menus/rich-menu-targeting.js');
 const missing={operator:'AND' as const,rules:[{type:'tag_not_exists' as const,value:'gone'}]};
 for(const id of ['f1','f2','f3']){
  expect((await evaluateAudienceCondition(s.db,id,JSON.stringify(missing))).matched).toBe(true);
  expect((await evaluateStepConditions(s.db,id,{condition_type:'tag_not_exists',condition_value:'gone'})).matched).toBe(true);
  // 自動化・リマインダは同じmatchesConditionを使う。入口全体の実行は今回の範囲外。
  expect(await matchesCondition(s.db,id,missing)).toBe(true);
  const menu={groupId:'menu',condition:JSON.stringify(missing)} as never;
  expect(await pickMenuForFriend(s.db,id,[menu])).toBe(menu);
  expect(await matchesCondition(s.db,id,{operator:'AND',rules:[{type:'ref_code',value:'gone'}]})).toBe(false);
  expect(await matchesCondition(s.db,id,{operator:'AND',rules:[{type:'operator_id',value:'gone'}]})).toBe(false);
 }s.raw.close();
});
