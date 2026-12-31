
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';

import { fireOutgoingWebhooks } from '../services/event-bus.js';
import { moveHandoverFriend } from '../services/account-handover-move.js';


let s: SqliteD1; let remove: ReturnType<typeof vi.fn>; let seq = 0;
const UID = 'Usecretuid';
const run = (q: string, ...a: unknown[]) => s.raw.prepare(q).run(...a as never[]);
const get = (q: string, ...a: unknown[]) => s.raw.prepare(q).get(...a as never[]) as any;
const acct = (id: string, t = 't') => run("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES(?,?,?,'x','x',?)", id, id, id, t);
const friend = (id: string, uid: string, a: string) => run('INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES(?,?,?,?)', id, uid, a, 'NAME' + id);
const hook = (id: string, a: string, types: string[]) => run("INSERT INTO outgoing_webhooks(id,name,url,event_types,is_active,line_account_id,created_at,updated_at) VALUES(?,?,'https://hook.example.com/in',?,1,?,'now','now')", id, id, JSON.stringify(types), a);
const target = (f: string) => { const r = get('SELECT line_account_id a,line_user_id l FROM friends WHERE id=?', f); return { kind: 'friend_data' as const, id: f, friendId: f, accountId: r.a, lineUserId: r.l }; };
const env = () => ({ DB: s.db, IMAGES: { delete: remove } }) as never;
const del = (f = 'u') => deleteCustomerData(env(), target(f), 'owner');
const move = async (f: string, from: string, to: string) => { const id = `h${++seq}`; run("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,created_at,status) VALUES(?,?,?,?,'2099-01-01','2026-12-01','executing')", id, from, to, id); expect(await moveHandoverFriend(s.db, { handoverId: id, friendId: f, fromAccountId: from, toAccountId: to, targetFriendId: null })).toBe(true); };
const fire = (type: string, f: string | undefined, data: Record<string, unknown>, a = 'A') => fireOutgoingWebhooks(s.db, type, { friendId: f, sourceKind: 'line_webhook', sourceEventId: `e${++seq}`, occurredAt: '2026-12-01T00:00:00Z', eventData: data }, a);
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: any) => String(input?.url ?? input).includes('dns') ? new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] })) : new Response('ok')));
  s = createTestD1({ foreignKeys: true }); remove = vi.fn(async () => undefined);
  s.raw.exec("INSERT INTO tenants(id,name) VALUES('t','T'),('other','O')"); acct('A'); acct('B'); acct('X', 'other');
  friend('u', UID, 'A'); friend('v', 'Uv', 'A');
});
afterEach(() => { s.raw.close(); vi.unstubAllGlobals(); });


it.each(['friend_add','message_received','tag_change','form_submitted','booking_created','cv_fire','ec.order.confirmed'])('%s の本文を削除する', async type=>{
 hook('w','A',['*']);await fire(type,'u',{text:'SECRET'});
 await expect(del()).resolves.toMatchObject({deleted:true});
 expect(get("SELECT body_json FROM outgoing_webhook_deliveries")).toEqual({body_json:'{"redacted":true}'});
 expect(get("SELECT request_body_json FROM webhook_interaction_logs")).toEqual({request_body_json:null});
 const {retryWebhookInteraction}=await import('../services/webhook-interactions.js');
 await expect(retryWebhookInteraction(s.db,get("SELECT * FROM webhook_interaction_logs"))).rejects.toThrow();
});
it('画像削除中に増えた本人の送信本文も取引中に消す',async()=>{
 run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet','u','p','now','now')");
 run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('ph','u','pet','A','photo.png','https://e.test/x','image/png','now','now')");
 hook('w','A',['*']);remove.mockImplementationOnce(async()=>{await fire('message_received','u',{text:'SECRET'});});
 await expect(del()).resolves.toMatchObject({deleted:true});
 expect(get("SELECT body_json FROM outgoing_webhook_deliveries")).toEqual({body_json:'{"redacted":true}'});
});
it('中継の送信待ちは止め、送信終了後は本文を空にして通る',async()=>{
 hook('w','A',['*']);await fire('incoming_webhook.shop',undefined,{people:[UID,'Uv']});
 run("UPDATE outgoing_webhook_deliveries SET status='pending',queued_at=?",new Date().toISOString());
 await expect(del()).rejects.toMatchObject({status:409});
 run("UPDATE outgoing_webhook_deliveries SET status='delivered'");
 await expect(del()).resolves.toMatchObject({deleted:true});
 expect(get("SELECT body_json FROM outgoing_webhook_deliveries")).toEqual({body_json:'{"redacted":true}'});
});
it('送信中の期限後は取り消し、古いclaimと本文の書き戻しを拒む',async()=>{
 const {claimOutgoingDelivery,finishOutgoingDelivery}=await import('../services/outgoing-webhook-delivery.js');
 const {createWebhookInteraction}=await import('@line-crm/db');
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE outgoing_webhook_deliveries SET status='sending',lease_token='old',lease_until=?",new Date(Date.now()+300000).toISOString());
 const row=get("SELECT * FROM outgoing_webhook_deliveries");
 await expect(del()).rejects.toMatchObject({status:409});
 run("UPDATE outgoing_webhook_deliveries SET lease_until='2000-01-01'");
 await expect(del()).resolves.toMatchObject({deleted:true});
 expect(await finishOutgoingDelivery(s.db,row,'old',{kind:'delivered',responseStatus:200})).toBe('lost');
 expect(await claimOutgoingDelivery(s.db,row)).toBeNull();
 expect(await claimOutgoingDelivery(s.db,get("SELECT * FROM outgoing_webhook_deliveries"))).toBeNull();
 await createWebhookInteraction(s.db,{lineAccountId:'A',direction:'outgoing',webhookId:'w',webhookName:'w',eventType:'message_received',triggerSummary:'x',requestBodyJson:row.body_json,idempotencyKey:row.idempotency_key});
 expect(get("SELECT count(*) n FROM webhook_interaction_logs WHERE request_body_json IS NOT NULL").n).toBe(0);
});

it('照合値は受付から7日後に消える',async()=>{
 const {redactCustomerWorkflows}=await import('../services/customer-workflow-redaction.js');
 await move('u','A','B');await del();
 const before=JSON.parse(get("SELECT detail_json d FROM operation_audit WHERE target_kind='customer_deletion'").d);
 expect(before.recipientDigests).toHaveLength(2);
 await redactCustomerWorkflows(s.db,Date.now()+8*86400000);
 expect(get("SELECT detail_json d FROM operation_audit WHERE target_kind='customer_deletion'").d).not.toMatch(/recipientDigest/);
});
it('画像削除中に旧店へ同じLINE IDが増えた場合は確定しない',async()=>{
 run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet','u','p','now','now')");
 run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('ph','u','pet','A','photo.png','https://e.test/x','image/png','now','now')");
 await move('u','A','B');remove.mockImplementationOnce(async()=>{friend('dup','musubo-scope:dup:'+UID,'A');});
 await expect(del()).rejects.toMatchObject({status:503});
 expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();
});

it('本人の待機だけを止め、別人の通知は回収で送れる',async()=>{
 const {sweepOutgoingWebhookDeliveries}=await import('../services/outgoing-webhook-delivery.js');
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});await fire('message_received','v',{text:'KEEP'});
 run("UPDATE outgoing_webhook_deliveries SET status='retry_wait',next_retry_at='2000-01-01',queued_at='2026-12-30'");
 run("UPDATE webhook_interaction_logs SET status='failed'");
 await del();
 const sender=vi.fn(async()=>new Response('ok'));
 await sweepOutgoingWebhookDeliveries(s.db,{fetchImpl:sender,lookupHost:async()=>['93.184.216.34']});
 expect(sender).toHaveBeenCalledTimes(1);
 expect(JSON.stringify(sender.mock.calls)).not.toContain('SECRET');
 expect(get("SELECT status FROM outgoing_webhook_deliveries WHERE body_json LIKE '%KEEP%'")).toEqual({status:'delivered'});
});
it('画像削除中に中継が送信待ちへ変わった場合は取引を戻す',async()=>{
 run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet','u','p','now','now')");
 run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('ph','u','pet','A','photo.png','https://e.test/x','image/png','now','now')");
 hook('w','A',['*']);await fire('incoming_webhook.shop',undefined,{people:[UID,'Uv']});
 remove.mockImplementationOnce(async()=>{run("UPDATE outgoing_webhook_deliveries SET status='pending',queued_at=?",new Date().toISOString());});
 await expect(del()).rejects.toMatchObject({status:503});
 expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();
 expect(get("SELECT body_json FROM outgoing_webhook_deliveries").body_json).toContain(UID);
});

it('AIの本人番号だけを空にし別の人の下書きを残す',async()=>{
 run("INSERT INTO ai_connections(id,organization_id,account_id,name,expires_at,created_by,created_at) VALUES('c','t','A','c','2099','o','now')");
 for(const [id,person] of [['mine','u'],['other','v']]) run("INSERT INTO ai_inputs(id_hash,connection_id,account_id,screen,items_json,item_count,log_id,created_at,expires_at) VALUES(?,'c','A','x',?,1,'l','now','2099')",id,JSON.stringify([{value:person}]));
 await del();
 expect(get("SELECT items_json FROM ai_inputs WHERE id_hash='mine'")).toEqual({items_json:'[]'});
 expect(get("SELECT items_json FROM ai_inputs WHERE id_hash='other'").items_json).toContain('v');
});

it('削除前に読み込んだ手動再送の本文も登録し直せない',async()=>{
 const {claimWebhookInteractionRetryAndInsert}=await import('@line-crm/db');
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE webhook_interaction_logs SET status='failed'");
 const original=get("SELECT * FROM webhook_interaction_logs");
 await del();
 const retry=await claimWebhookInteractionRetryAndInsert(s.db,original,{webhookId:'w',webhookName:'w',eventType:'message_received',triggerSummary:'x',requestBodyJson:original.request_body_json,idempotencyKey:original.idempotency_key});
 expect(retry.claimed).toBe(false);
 expect(get("SELECT count(*) n FROM webhook_interaction_logs WHERE request_body_json IS NOT NULL").n).toBe(0);
});

it.each(['pending','retry_wait'])('本人だけの%sを取り消し理由を残す',async status=>{
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE outgoing_webhook_deliveries SET status=?,next_retry_at='2099-01-01'",status);
 await del();
 expect(get("SELECT status,error_code,next_retry_at,lease_token FROM outgoing_webhook_deliveries")).toEqual({status:'failed',error_code:'customer_deleted',next_retry_at:null,lease_token:null});
});
it('自動化の受信口起点を中継として待ち、24時間後に消せる',async()=>{
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE outgoing_webhook_deliveries SET event_type='automation.send_webhook',status='pending',queued_at=?,body_json=?",new Date().toISOString(),JSON.stringify({type:'incoming_webhook.shop',data:{friendId:'u',event:{type:'incoming_webhook.shop',people:[UID,'Uv']}}}));
 await expect(del()).rejects.toMatchObject({status:409});
 run("UPDATE outgoing_webhook_deliveries SET queued_at='2000-01-01'");
 await expect(del()).resolves.toMatchObject({deleted:true});
});
it('他社・別人の同じ本文を変更しない',async()=>{
 hook('w','A',['*']);await fire('message_received','v',{text:'KEEP'});
 hook('wx','X',['*']);await fire('message_received','u',{text:'KEEP-X'},'X');
 const rows=()=>JSON.stringify(s.raw.prepare("SELECT * FROM outgoing_webhook_deliveries ORDER BY id").all());
 const before=rows();await del();expect(rows()).toBe(before);
});

it('別人の通常通知の自由文が本人番号と一致しても変更しない',async()=>{
 hook('w','A',['*']);await fire('message_received','v',{text:'u',other:UID});
 const before=JSON.stringify(s.raw.prepare("SELECT * FROM outgoing_webhook_deliveries").all());
 await del();expect(JSON.stringify(s.raw.prepare("SELECT * FROM outgoing_webhook_deliveries").all())).toBe(before);
});

it('削除前に読んだ古い失敗行から配送本文を復活させない', async()=>{
 const {retryWebhookInteraction}=await import('../services/webhook-interactions.js');
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE webhook_interaction_logs SET status='failed'");
 const stale=get('SELECT * FROM webhook_interaction_logs');
 run('DELETE FROM outgoing_webhook_deliveries');
 await del();
 await expect(retryWebhookInteraction(s.db,stale)).rejects.toThrow();
 expect(get('SELECT count(*) n FROM outgoing_webhook_deliveries').n).toBe(0);
 expect(get('SELECT request_body_json FROM webhook_interaction_logs').request_body_json).toBeNull();
});
it('壊れたJSONは中身を残さず件数だけ記録する', async()=>{
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE outgoing_webhook_deliveries SET body_json='{broken'");
 run("UPDATE webhook_interaction_logs SET request_body_json='{broken'");
 await del();
 const detail=JSON.parse(get("SELECT detail_json FROM operation_audit WHERE target_kind='customer_deletion'").detail_json);
 expect(detail.unlinkedCandidates.malformedJsonRows).toBe(2);
 expect(JSON.stringify(detail)).not.toContain('broken');
});
it('再送の送信中は削除を確定せず、送信終了後の再試行で消す',async()=>{
 const {retryWebhookInteraction}=await import('../services/webhook-interactions.js');
 hook('w','A',['*']);await fire('message_received','u',{text:'SECRET'});
 run("UPDATE webhook_interaction_logs SET status='failed'");
 run("UPDATE outgoing_webhook_deliveries SET status='failed',next_retry_at=NULL");
 const original=get('SELECT * FROM webhook_interaction_logs');
 let started!:()=>void;let release!:(r:Response)=>void;
 const sending=new Promise<void>(r=>{started=r});
 const response=new Promise<Response>(r=>{release=r});
 vi.stubGlobal('fetch',vi.fn(async(input:any)=>{
  if(String(input?.url??input).includes('dns'))return new Response(JSON.stringify({Status:0,Answer:[{type:1,data:'93.184.216.34'}]}));
  started();return response;
 }));
 const retry=retryWebhookInteraction(s.db,original);
 await sending;
 await expect(del()).rejects.toMatchObject({status:409});
 expect(get("SELECT id FROM friends WHERE id='u'")).toBeTruthy();
 release(new Response('ok'));await retry;
 await del();
 expect(get('SELECT count(*) n FROM webhook_interaction_logs WHERE request_body_json IS NOT NULL').n).toBe(0);
});
it('壊れた工程本文でも予約の別列で本人と分かれば消す',async()=>{
 s.raw.exec(`INSERT INTO events(id,line_account_id,name) VALUES('e','A','試験');
 INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('slot','e','2099-01-01T00:00:00Z','2099-01-01T01:00:00Z',5);
 INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('booking','A','e','slot','u','requested','2090-01-01');
 PRAGMA ignore_check_constraints=ON;
 INSERT INTO event_booking_transition_runs(id,line_account_id,event_id,booking_id,booking_id_history,expected_booking_version,booking_version,operation_key,action,input_snapshot,before_json,after_json,created_at,updated_at)
 VALUES('broken','A','e','booking','booking',1,2,'broken','change','{broken','{}','{}','2090-01-01','2090-01-01');
 PRAGMA ignore_check_constraints=OFF;`);
 await del();
 expect(get("SELECT count(*) n FROM event_booking_transition_runs WHERE id='broken'").n).toBe(0);
});
