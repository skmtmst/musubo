import { afterEach, expect, it, vi } from 'vitest';
vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('External network is forbidden in this test'); }));
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
const line = vi.hoisted(() => ({ pushed: [] as string[], afterSend: undefined as (()=>void)|undefined }));
vi.mock('@line-crm/line-sdk', () => ({ LineClient: class {
  async broadcast() { line.pushed.push('ALL'); return { requestId: 'r' }; }
  async multicast(to: string[]) { line.pushed.push(...to); line.afterSend?.(); return { requestId: 'r' }; }
  async pushMessage(to: string) { line.pushed.push(to); return { requestId: 'r' }; }
  async pushMessageWithRequestId(to: string) { line.pushed.push(to); return { data: {}, requestId: 'r' }; }
} }));
afterEach(()=>{line.afterSend=undefined;});
vi.mock('../../services/stealth.js',async original=>({...await original<typeof import('../../services/stealth.js')>(),sleep:async()=>{}}));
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
 let failed=false;const broken={...s.db,prepare(sql:string){if(!failed){failed=true;throw new Error('temporary read failure')}return s.db.prepare(sql);}} as unknown as D1Database;
 expect(await holdUnavailableBroadcastCondition(broken,b)).toBe(true);
 expect((await getBroadcastById(s.db,'b'))!.status).toBe('scheduled');s.raw.close();
});
it.each([null,'2027-01-01T00:00:00'])('固定済みの宛先を使い切る：送達開始=%s',async dispatched=>{
 const s=seed();scheduled(s,{type:'tag_not_exists',value:'gone'});
 s.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state,dispatched_at) VALUES('b','f1','a',1,'claimed',?)").run(dispatched);
 expect(await holdUnavailableBroadcastCondition(s.db,(await getBroadcastById(s.db,'b'))!)).toBe(false);
 expect(s.raw.prepare('SELECT COUNT(*) n FROM broadcast_send_claims').get()).toEqual({n:1});
 expect((await getBroadcastById(s.db,'b'))!.stopped_at).toBeNull();s.raw.close();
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

it('途中の読み取り失敗はロックを外し、次回は残りの人だけに届く',async()=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_not_exists',value:'gone'});
 s.raw.exec("UPDATE broadcasts SET status='sending',batch_offset=0,total_count=2,success_count=1 WHERE id='b';INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state,dispatched_at) VALUES('b','f1','a',1,'sent','2027-01-01'),('b','f2','a',1,'claimed',NULL)");
 let failed=false;
 const db={...s.db,prepare(sql:string){if(!failed&&sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')){failed=true;throw new Error('temporary read failure')}return s.db.prepare(sql)}} as D1Database;
 await processQueuedBroadcasts(db,{} as never);expect(failed).toBe(true);expect(line.pushed).toEqual([]);
 const held=await getBroadcastById(s.db,'b');expect(held!.batch_lock_at).toBeNull();expect(s.raw.prepare("SELECT batch_offset FROM broadcasts WHERE id='b'").get()).toEqual({batch_offset:0});
 await processQueuedBroadcasts(s.db,{} as never);await processQueuedBroadcasts(s.db,{} as never);
 expect(line.pushed).toEqual(['U2']);s.raw.close();
});
it.each(['segment','multi-account-dedup'])('150人の%s差し込みは読み取り1000回以内で1回ずつ届く',async mode=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'is_following',value:true});
 for(let i=4;i<=150;i++)s.raw.prepare("INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES(?,?,?,'a',1)").run(`f${i}`,`U${i}`,`名前${i}`);
 s.raw.exec("UPDATE broadcasts SET status='sending',scheduled_at=NULL,batch_offset=0,message_content='こんにちは{{name}}' WHERE id='b'");
 if(mode==='multi-account-dedup')s.raw.exec(`UPDATE broadcasts SET target_type='multi-account-dedup',account_ids='[\"a\"]',dedup_priority='[\"a\"]' WHERE id='b'`);
 let reads=0;let guardReads=0;let referenceReads=0;let calls=0,inBatch=0;
 const wrap=(stmt:any,sql:string):any=>new Proxy(stmt,{get(target,key){if(key==='bind')return(...args:unknown[])=>wrap(target.bind(...args),sql);const value=target[key];if(typeof value!=='function')return value;return(...args:unknown[])=>{if(!inBatch&&(key==='all'||key==='first'||key==='run'))calls++;if(key==='all'||key==='first'){reads++;if(sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients'))guardReads++;if(sql.includes('FROM saved_search_references'))referenceReads++;}return value.apply(target,args);};}});
 const db={...s.db,prepare(sql:string){return wrap(s.db.prepare(sql),sql)},async batch(statements:D1PreparedStatement[]){calls++;inBatch++;try{return await s.db.batch(statements);}finally{inBatch--;}}} as D1Database;
 await processQueuedBroadcasts(db,{} as never);
 expect(line.pushed).toHaveLength(150);expect(new Set(line.pushed).size).toBe(150);expect(reads).toBeLessThanOrEqual(1000);expect(guardReads).toBeLessThanOrEqual(2);expect(referenceReads).toBeLessThanOrEqual(20);expect(calls+line.pushed.length).toBeLessThanOrEqual(1000);
 process.stdout.write(`personalized ${mode} delivery reads=${reads}, guard reads=${guardReads}, reference reads=${referenceReads}, D1 calls=${calls}, D1+LINE calls=${calls+line.pushed.length}\n`);s.raw.close();
});

it.each(['immediate','scheduled'])('欠落で止まった後に条件を直すと%sで正しい相手に一度だけ届く',async mode=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_not_exists',value:'gone'});await tick(s);
 expect((await getBroadcastById(s.db,'b'))!.stopped_at).toBeNull();expect(line.pushed).toEqual([]);
 s.raw.prepare('UPDATE broadcasts SET segment_conditions=? WHERE id=?').run(JSON.stringify({operator:'AND',rules:[{type:'tag_exists',value:'tag'}]}),'b');
 if(mode==='scheduled'){s.raw.exec("UPDATE broadcasts SET status='scheduled',scheduled_at='2026-01-01' WHERE id='b'");await tick(s);}
 else {const {processBroadcastSend}=await import('./broadcast.js');const {LineClient}=await import('@line-crm/line-sdk');await processBroadcastSend(s.db,new LineClient('test'),'b');await processQueuedBroadcasts(s.db,{} as never);}
 await tick(s);expect(line.pushed).toEqual(['U1']);s.raw.close();
});
it.each(['{bad',JSON.stringify({operator:'AND',rules:[{type:'unknown_rule',value:'x'}]})])('壊れた条件は黙って滞留せず下書きと案内を残す：%s',async raw=>{
 const s=seed();scheduled(s,{type:'is_following',value:true});s.raw.prepare('UPDATE broadcasts SET segment_conditions=?').run(raw);
 await tick(s);const b=await getBroadcastById(s.db,'b');expect(b!.status).toBe('draft');expect(b!.stopped_at).toBeNull();
 expect(s.raw.prepare('SELECT body,title FROM notifications').all()).toEqual(expect.arrayContaining([expect.objectContaining({body:expect.stringContaining('読み取れない'),title:expect.stringContaining('除外つき')})]));s.raw.close();
});

it('未送信の重複除外は条件を直して予約すると正しい相手に一度だけ届く',async()=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_not_exists',value:'gone'});
 s.raw.pragma('foreign_keys = OFF');
 s.raw.exec(`UPDATE broadcasts SET target_type='multi-account-dedup',segment_conditions=NULL,target_tag_id='gone',account_ids='["a"]',dedup_priority='["a"]' WHERE id='b'`);
 await tick(s);expect(line.pushed).toEqual([]);expect((await getBroadcastById(s.db,'b'))!.stopped_at).toBeNull();
 s.raw.exec("UPDATE broadcasts SET target_tag_id='tag',status='scheduled',scheduled_at='2026-01-01' WHERE id='b'");
 await tick(s);await tick(s);expect(line.pushed).toEqual(['U1']);s.raw.close();
});

it.each(['missing','read-failure'])('一束送った重複除外は%sから未送信の人だけに届く',async mode=>{
 const s=seed();s.raw.pragma('foreign_keys = OFF');line.pushed.length=0;scheduled(s,{type:'is_following',value:true});
 s.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES('repair','直した条件','a');DELETE FROM friend_tags;UPDATE broadcasts SET status='sending',batch_offset=0,target_type='multi-account-dedup',segment_conditions=NULL,target_tag_id='tag',account_ids='[\"a\"]',dedup_priority='[\"a\"]' WHERE id='b'");
 for(let i=4;i<=501;i++)s.raw.prepare("INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES(?,?,?,'a',1)").run(`f${i}`,`U${i}`,`名前${i}`);
 s.raw.exec("INSERT INTO friend_tags(friend_id,tag_id) SELECT id,'tag' FROM friends;INSERT INTO friend_tags(friend_id,tag_id) SELECT id,'repair' FROM friends");
 let trigger=false,failed=false;
 line.afterSend=()=>{line.afterSend=undefined;trigger=true;if(mode==='missing')s.raw.exec("DELETE FROM tags WHERE id='tag'");};
 const db={...s.db,prepare(sql:string){if(mode==='read-failure'&&trigger&&!failed&&sql.includes('FROM tags t')){failed=true;throw new Error('temporary read failure')}return s.db.prepare(sql)}} as D1Database;
 await processQueuedBroadcasts(db,{} as never);expect(line.pushed).toHaveLength(500);const held=(await getBroadcastById(s.db,'b'))!;
 if(mode==='missing'){expect(held.stopped_at).toBeTruthy();const {resumeBroadcastSending}=await import('@line-crm/db');expect(await resumeBroadcastSending(s.db,{id:'b',expectedVersion:held.lock_version??1,targetTagId:'repair'})).toBe(1);}
 else{expect(failed).toBe(true);expect(held.stopped_at).toBeNull();expect(held.batch_lock_at).toBeNull();}
 await processQueuedBroadcasts(db,{} as never);await processQueuedBroadcasts(db,{} as never);
 expect(line.pushed).toHaveLength(501);expect(new Set(line.pushed).size).toBe(501);s.raw.close();
});

it('タグへの即時配信も一束後の読取失敗から定期処理で残りだけ届く',async()=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'is_following',value:true});
 for(let i=4;i<=501;i++)s.raw.prepare("INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES(?,?,?,'a',1)").run(`f${i}`,`U${i}`,`名前${i}`);
 s.raw.exec("DELETE FROM friend_tags;INSERT INTO friend_tags(friend_id,tag_id) SELECT id,'tag' FROM friends;UPDATE broadcasts SET target_type='tag',target_tag_id='tag',segment_conditions=NULL,status='draft',scheduled_at=NULL WHERE id='b'");
 let trigger=false,failed=false;line.afterSend=()=>{line.afterSend=undefined;trigger=true;};
 const db={...s.db,prepare(sql:string){if(trigger&&!failed&&sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')){failed=true;throw new Error('temporary read failure')}return s.db.prepare(sql)}} as D1Database;
 const {processBroadcastSend}=await import('./broadcast.js');const {LineClient}=await import('@line-crm/line-sdk');await processBroadcastSend(db,new LineClient('test'),'b');
 expect(failed).toBe(true);expect(line.pushed).toHaveLength(500);expect((await getBroadcastById(s.db,'b'))!.segment_conditions).toBeTruthy();
 await processQueuedBroadcasts(db,{} as never);await processQueuedBroadcasts(db,{} as never);expect(line.pushed).toHaveLength(501);expect(new Set(line.pushed).size).toBe(501);s.raw.close();
});

it('予約の開始直後の読取失敗は予約へ戻し次回に一度だけ届く',async()=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_exists',value:'tag'});let reads=0;
 const db={...s.db,prepare(sql:string){if(sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')&&++reads===2)throw new Error('temporary startup read failure');return s.db.prepare(sql)}} as D1Database;
 await processScheduledBroadcasts(db,{} as never);expect(line.pushed).toEqual([]);expect((await getBroadcastById(s.db,'b'))!.status).toBe('scheduled');
 await processScheduledBroadcasts(db,{} as never);await processQueuedBroadcasts(db,{} as never);await tick(s);expect(line.pushed).toEqual(['U1']);s.raw.close();
});


it.each(['immediate','scheduled'])('保存HTTPで細かい条件からタグへ直すと%sで一度だけ届く',async mode=>{
 const {gapApp,gapCall,gapOwner}=await import('../../test-utils/gap1.js');const {broadcasts}=await import('../../routes/broadcasts.js');const {DEFAULT_TENANT_ID}=await import('@line-crm/shared');
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_not_exists',value:'gone'});await tick(s);
 const app=gapApp(s,[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const before=(await getBroadcastById(s.db,'b'))!;
 const saved=await gapCall(app,'/api/broadcasts/b','PUT',{targetType:'tag',targetTagId:'tag',expectedVersion:before.lock_version??1,saveAsDraft:true});
 expect(saved.status).toBe(200);expect((await getBroadcastById(s.db,'b'))!.segment_conditions).toBeNull();
 if(mode==='immediate'){
  const sent=await app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});expect([200,202]).toContain(sent.status);
 }else{
  const saved=(await getBroadcastById(s.db,'b'))!;
  const reserved=await gapCall(app,'/api/broadcasts/b','PUT',{expectedVersion:saved.lock_version??1,scheduledAt:'2099-01-01T00:00:00Z',confirmedRecipientCount:1});expect(reserved.status).toBe(200);
  // 予約を保存する口を通した後、試験時計として期日だけを進める。
  s.raw.exec("UPDATE broadcasts SET scheduled_at='2026-01-01' WHERE id='b'");
 }
 await tick(s);await tick(s);expect(line.pushed).toEqual(['U1']);s.raw.close();
});
it.each(['before-freeze','after-freeze'])('即時送信HTTPの受付後の%s読取失敗から定期処理が一度だけ送る',async phase=>{
 const {gapApp,gapOwner}=await import('../../test-utils/gap1.js');const {broadcasts}=await import('../../routes/broadcasts.js');const {DEFAULT_TENANT_ID}=await import('@line-crm/shared');
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_exists',value:'tag'});s.raw.exec("UPDATE broadcasts SET status='draft',scheduled_at=NULL WHERE id='b'");
 const app=gapApp(s,[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const response=await app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});expect(response.status).toBe(202);
 let failed=false;
 const db={...s.db,prepare(sql:string){const frozen=(s.raw.prepare("SELECT COUNT(*) n FROM broadcast_send_claims WHERE broadcast_id='b'").get() as {n:number}).n>0;if(!failed&&(phase==='before-freeze'?sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients'):frozen&&sql.includes('FROM saved_search_references'))){failed=true;throw new Error('one temporary read failure');}return s.db.prepare(sql);}} as D1Database;
 await processQueuedBroadcasts(db,{} as never);expect(failed).toBe(true);expect(line.pushed).toEqual([]);
 const waiting=(await getBroadcastById(s.db,'b'))!;expect(waiting.status).toBe('sending');expect(waiting.batch_lock_at).toBeNull();expect(waiting.stopped_at).toBeNull();
 await tick(s);await tick(s);expect(line.pushed).toEqual(['U1']);s.raw.close();
});
it('自動継続できない即時送信の読取失敗は下書きに戻して理由を通知する',async()=>{
 const {gapApp,gapOwner}=await import('../../test-utils/gap1.js');const {broadcasts}=await import('../../routes/broadcasts.js');const {DEFAULT_TENANT_ID}=await import('@line-crm/shared');
 const s=seed();line.pushed.length=0;scheduled(s,{type:'is_following',value:true});s.raw.exec("UPDATE broadcasts SET status='draft',scheduled_at=NULL,target_type='tag',target_tag_id='tag',segment_conditions=NULL WHERE id='b'");
 let checks=0,failed=false;const db={...s.db,prepare(sql:string){if(sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')&&++checks===2){failed=true;throw new Error('one temporary read failure');}return s.db.prepare(sql);}} as D1Database;
 const app=gapApp({...s,db},[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 await app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});
 expect(failed).toBe(true);expect(line.pushed).toEqual([]);expect((await getBroadcastById(s.db,'b'))!.status).toBe('draft');
 expect(s.raw.prepare("SELECT body FROM notifications WHERE event_type='broadcast.condition_missing'").all()).toEqual(expect.arrayContaining([expect.objectContaining({body:expect.stringContaining('読み取り')})]));s.raw.close();
});


it('有効な細かい条件の部分更新・下書き・複製を保ち、全員へ変えた時だけ条件を空にする',async()=>{
 const {gapApp,gapCall,gapOwner}=await import('../../test-utils/gap1.js');const {broadcasts}=await import('../../routes/broadcasts.js');const {DEFAULT_TENANT_ID}=await import('@line-crm/shared');
 const s=seed();scheduled(s,{type:'tag_exists',value:'tag'});s.raw.exec("UPDATE broadcasts SET status='draft',scheduled_at=NULL,target_tag_id='tag' WHERE id='b'");
 const app=gapApp(s,[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const original=(await getBroadcastById(s.db,'b'))!.segment_conditions;
 const saved=await gapCall(app,'/api/broadcasts/b','PUT',{title:'題だけ変更',expectedVersion:1,saveAsDraft:true});expect(saved.status).toBe(200);
 const b=(await getBroadcastById(s.db,'b'))!;expect(b.segment_conditions).toBe(original);expect(b.target_tag_id).toBeNull();
 const copied=await gapCall(app,'/api/broadcasts','POST',{title:'複製',messageType:'text',messageContent:b.message_content,targetType:'segment',segmentConditions:JSON.parse(original!),lineAccountId:'a',saveAsDraft:true});expect([200,201]).toContain(copied.status);
 const id=(await copied.json() as {data:{id:string}}).data.id;expect((await getBroadcastById(s.db,id))!.segment_conditions).toBe(original);
 const changed=await gapCall(app,'/api/broadcasts/b','PUT',{targetType:'all',targetTagId:'tag',expectedVersion:b.lock_version??1,saveAsDraft:true});expect(changed.status).toBe(200);
 const all=(await getBroadcastById(s.db,'b'))!;expect(all.segment_conditions).toBeNull();expect(all.target_tag_id).toBeNull();
 const payload=s.raw.prepare("SELECT draft_payload_json FROM broadcasts WHERE id='b'").get() as {draft_payload_json:string};expect(JSON.parse(payload.draft_payload_json)).toMatchObject({targetType:'all',segmentConditions:null,targetTagId:null});s.raw.close();
});

it.each(['tag','all'] as const)('古い細かい条件が残った%s宛でも、即時受付後の読取失敗から現在の宛先だけに一度送る',async targetType=>{
 const {gapApp,gapOwner}=await import('../../test-utils/gap1.js');const {broadcasts}=await import('../../routes/broadcasts.js');const {DEFAULT_TENANT_ID}=await import('@line-crm/shared');
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_exists',value:'old'});
 s.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES('old','昔の条件','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('f2','old')");
 s.raw.prepare("UPDATE broadcasts SET status='draft',scheduled_at=NULL,target_type=?,target_tag_id=? WHERE id='b'").run(targetType,targetType==='tag'?'tag':null);
 let reads=0,failed=false;
 const db={...s.db,prepare(sql:string){if(sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')&&++reads===2){failed=true;throw new Error('one temporary read failure')}return s.db.prepare(sql)}} as D1Database;
 const app=gapApp({...s,db},[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const response=await app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});
 expect([200,202]).toContain(response.status);expect(failed).toBe(true);expect(line.pushed).toEqual([]);
 const waiting=(await getBroadcastById(s.db,'b'))!;expect(waiting.status).toBe('sending');
 expect(JSON.parse(waiting.segment_conditions!)).toEqual({operator:'AND',rules:targetType==='tag'?[{type:'tag_exists',value:'tag'}]:[{type:'is_following',value:true}]});
 await tick(s);await tick(s);expect(line.pushed.sort()).toEqual(targetType==='tag'?['U1']:['U1','U2','U3']);s.raw.close();
});
it.each(['tag','all'] as const)('旧%s宛の送信待ちに古い条件が残っていても現在の宛先へ送る',async targetType=>{
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_exists',value:'old'});
 s.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES('old','昔の条件','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('f2','old')");
 s.raw.prepare("UPDATE broadcasts SET status='sending',scheduled_at=NULL,batch_offset=0,target_type=?,target_tag_id=? WHERE id='b'").run(targetType,targetType==='tag'?'tag':null);
 await tick(s);await tick(s);expect(line.pushed.sort()).toEqual(targetType==='tag'?['U1']:['U1','U2','U3']);s.raw.close();
});


it.each(['tag','all'] as const)('予約の旧%s宛も一度の読取失敗後は現在の宛先だけに送る',async targetType=>{
 const {useSqliteClock}=await import('../../test-utils/sqlite-clock.js');
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 const s=seed();useSqliteClock(s.raw,()=>new Date());line.pushed.length=0;
 try{
  scheduled(s,{type:'tag_exists',value:'old'});s.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES('old','昔の条件','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('f2','old')");
  s.raw.prepare("UPDATE broadcasts SET target_type=?,target_tag_id=?,scheduled_at='2026-12-31T23:59:00Z' WHERE id='b'").run(targetType,targetType==='tag'?'tag':null);
  let reads=0,failed=false;const db={...s.db,prepare(sql:string){if(sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')&&++reads===2){failed=true;throw new Error('one temporary read failure')}return s.db.prepare(sql)}} as D1Database;
  await processScheduledBroadcasts(db,{} as never);expect(failed).toBe(true);expect(line.pushed).toEqual([]);
  await tick(s);await tick(s);expect(line.pushed).toEqual(targetType==='tag'?['U1']:['ALL']);
 }finally{s.raw.close();vi.useRealTimers();}
});
it.each(['tag','all'] as const)('予約の旧%s宛の人数は使わない細かい条件から数えない',async targetType=>{
 const {countScheduledRecipients}=await import('./broadcast-recipient-count.js');const s=seed();scheduled(s,{type:'tag_exists',value:'old'});
 s.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES('old','昔の条件','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('f2','old'),('f3','old')");
 s.raw.prepare("UPDATE broadcasts SET target_type=?,target_tag_id=? WHERE id='b'").run(targetType,targetType==='tag'?'tag':null);
 expect(await countScheduledRecipients(s.db,(await getBroadcastById(s.db,'b'))!,'a')).toBe(targetType==='tag'?1:3);s.raw.close();
});

it.each(['tag','all'] as const)('旧%s宛の使わない条件が読めなくても、最初の送信は現在の宛先を使う',async targetType=>{
 const {gapApp,gapOwner}=await import('../../test-utils/gap1.js');const {broadcasts}=await import('../../routes/broadcasts.js');const {DEFAULT_TENANT_ID}=await import('@line-crm/shared');
 const s=seed();line.pushed.length=0;scheduled(s,{type:'tag_exists',value:'tag'});
 s.raw.prepare("UPDATE broadcasts SET status='draft',scheduled_at=NULL,target_type=?,target_tag_id=?,segment_conditions='{bad' WHERE id='b'").run(targetType,targetType==='tag'?'tag':null);
 const app=gapApp(s,[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const response=await app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});
 expect([200,202]).toContain(response.status);await tick(s);expect(line.pushed).toEqual(targetType==='tag'?['U1']:['ALL']);s.raw.close();
});
