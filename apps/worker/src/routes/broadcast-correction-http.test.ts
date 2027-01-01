import { beforeEach,afterEach,expect,test,vi } from 'vitest';
import { Hono } from 'hono';
import { BROADCAST_DEFINITION_EDIT_KEY,BROADCAST_DEFINITION_PUBLISH_KEY,BROADCAST_JOB_STOP_KEY,BROADCAST_JOB_RETRY_KEY } from '@line-crm/shared';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import type { Env } from '../worker-env.js';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { broadcasts } from './broadcasts.js';
import { processQueuedBroadcasts } from '../features/broadcasts/broadcast.js';
const transport=vi.hoisted(()=>({multicast:vi.fn(),push:vi.fn(),broadcast:vi.fn()}));
vi.mock('@line-crm/line-sdk',async original=>({...await original<typeof import('@line-crm/line-sdk')>(),LineClient:class {multicast=transport.multicast;pushMessageWithRequestId=transport.push;pushMessage=transport.push;broadcast=transport.broadcast;}}));
let d:SqliteD1;
const permissions=['/broadcasts',BROADCAST_DEFINITION_EDIT_KEY,BROADCAST_DEFINITION_PUBLISH_KEY,BROADCAST_JOB_STOP_KEY,BROADCAST_JOB_RETRY_KEY];
const owner:AuthenticatedStaff={id:'o',name:'管理者',role:'owner',tenantId:'t',readOnly:false};
const staffB:AuthenticatedStaff={id:'b',name:'B',role:'staff',tenantId:'t',readOnly:false,permissionKeys:permissions};
function app(actor=owner){const a=new Hono<Env>();a.use('*',async(c,next)=>{c.env={DB:d.db,LINE_CHANNEL_ACCESS_TOKEN:'mock'} as Env['Bindings'];c.set('staff',actor);await next()});a.route('/',broadcasts);return a;}
function req(method:string,body:unknown={}){return {method,headers:{'Content-Type':'application/json','X-Confirm-Irreversible':'broadcast-send'},body:JSON.stringify(body)}}
async function correction(){const res=await app().request('/api/broadcasts/original/correction',{method:'POST',headers:{'Idempotency-Key':'correction-http'}});expect(res.status).toBe(201);return (await res.json() as any).data.broadcastId as string;}
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-21T03:00:00Z'));for(const fn of Object.values(transport))fn.mockReset().mockResolvedValue({requestId:'mock'});
 vi.stubGlobal('fetch',vi.fn(async input=>{const url=String(input);if(url.endsWith('/quota'))return new Response('{"type":"limited","value":10000}');if(url.endsWith('/consumption'))return new Response('{"totalUsage":0}');throw new Error('Unexpected network: '+url)}));
 d=createTestD1({foreignKeys:true});d.raw.exec(`INSERT INTO tenants(id,name) VALUES('t','店');INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('acc','ch','店','mock','mock','t');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys) VALUES('o','管理者','owner','ko','t','all','[]'),('a','A','staff','ka','t','all','${JSON.stringify(permissions)}'),('b','B','staff','kb','t','all','${JSON.stringify(permissions)}');
 INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('sent','Usent','成功者','acc'),('failed','Ufailed','失敗者','acc'),('new','Unew','新規','acc');
 INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status,total_count,success_count) VALUES('original','元配信','text','元の本文','tag','acc','sent',2,1);
 INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,broadcast_id) VALUES('m','sent','outgoing','text','元の本文','broadcast','acc','original');`);
});
afterEach(()=>{d.raw.close();vi.useRealTimers();vi.unstubAllGlobals()});
test('HTTP /send は訂正の固定宛先だけを台帳へ展開して送信し、再実行で増やさない',async()=>{
 const id=await correction();const before=d.raw.prepare("SELECT * FROM broadcasts WHERE id='original'").get();
 const res=await app().request(`/api/broadcasts/${id}/send`,req('POST'));expect(res.status).toBe(202);expect(await res.json()).toMatchObject({data:{totalCount:1}});
 expect(d.raw.prepare('SELECT friend_id FROM broadcast_send_claims WHERE broadcast_id=?').all(id)).toEqual([{friend_id:'sent'}]);
 await processQueuedBroadcasts(d.db,{} as never);expect(transport.multicast).toHaveBeenCalledTimes(1);expect(transport.multicast.mock.calls[0][0]).toEqual(['Usent']);
 expect(d.raw.prepare('SELECT status,stopped_at FROM broadcasts WHERE id=?').get(id)).toEqual({status:'sent',stopped_at:null});
 await processQueuedBroadcasts(d.db,{} as never);expect(transport.multicast).toHaveBeenCalledTimes(1);expect(d.raw.prepare("SELECT * FROM broadcasts WHERE id='original'").get()).toEqual(before);
});
test('send-preview と承認の人数は同じ固定1人。全フォロワー3人で承認を要求しない',async()=>{
 d.raw.exec("INSERT INTO account_settings(line_account_id,key,value) VALUES('acc','broadcast_approval_threshold','2')");const id=await correction();
 const preview=await app().request(`/api/broadcasts/${id}/send-preview`);const {data}=await preview.json() as any;expect(data).toMatchObject({recipients:1,needsApproval:false});
 const sent=await app().request(`/api/broadcasts/${id}/send`,req('POST',{expectedVersion:data.expectedVersion,confirmedRecipientCount:data.recipients}));expect(sent.status).toBe(202);expect(await sent.json()).toMatchObject({data:{totalCount:data.recipients}});
});
test('固定対象外の名前欠けでは止めず、対象内の名前欠けは台帳作成前に止める',async()=>{
 const id=await correction();d.raw.exec("UPDATE friends SET display_name=NULL WHERE id='new'");d.raw.prepare('UPDATE broadcasts SET message_content=?,message_bubbles_json=NULL WHERE id=?').run('{{name}}さんへ',id);
 const ok=await app().request(`/api/broadcasts/${id}/send`,req('POST'));expect(ok.status).toBe(202);
});
test.each([undefined,'personal-a'])('B は A の本人用送り手を維持して PUT で予約できない（senderId=%s）',async senderId=>{
 d.raw.exec(`INSERT INTO line_senders(id,account_id,name,visibility,owner_staff_id,created_by,updated_at,idempotency_key,request_json) VALUES('personal-a','acc','A本人','owner_only','a','a','2026-12-21','pa','{}');
 INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status,sender_id,sender_snapshot_json) VALUES('private','下書き','text','Aの本文','all','acc','draft','personal-a','{"name":"A本人"}');`);
 const original=d.raw.prepare("SELECT * FROM broadcasts WHERE id='private'").get();const res=await app(staffB).request('/api/broadcasts/private',req('PUT',{expectedVersion:1,messageContent:'Bの本文',scheduledAt:'2027-01-01T03:00:00Z',...(senderId?{senderId}:{})}));expect(res.status).toBe(403);expect(d.raw.prepare("SELECT * FROM broadcasts WHERE id='private'").get()).toEqual(original);
});
test('固定宛先の名前が欠けた場合は送信開始も宛先展開もしない',async()=>{
 const id=await correction();d.raw.exec("UPDATE friends SET display_name=NULL WHERE id='sent'");d.raw.prepare('UPDATE broadcasts SET message_content=?,message_bubbles_json=NULL WHERE id=?').run('{{name}}さんへ',id);
 expect((await app().request(`/api/broadcasts/${id}/send`,req('POST'))).status).toBe(400);expect(d.raw.prepare('SELECT status FROM broadcasts WHERE id=?').get(id)).toEqual({status:'draft'});expect(d.raw.prepare('SELECT count(*) n FROM broadcast_send_claims WHERE broadcast_id=?').get(id)).toEqual({n:0});
});
test('台帳展開中のDB失敗は開始状態も含めてロールバックする',async()=>{
 const id=await correction();const batch=d.db.batch.bind(d.db);let injected=false;vi.spyOn(d.db,'batch').mockImplementation(statements=>{const target=statements.some(stmt=>(stmt as unknown as {sql?:string}).sql?.includes("SET status='sending',batch_offset=0,total_count=(SELECT COUNT(*)"));if(!target)return batch(statements);injected=true;return batch([...statements,d.db.prepare("INSERT INTO broadcast_corrections(broadcast_id,original_id,account_id,request_key,created_by,created_at) VALUES('missing','missing','missing','fail','b','now')")]);});
 expect((await app().request(`/api/broadcasts/${id}/send`,req('POST'))).status).toBeGreaterThanOrEqual(500);
 expect(injected).toBe(true);expect(d.raw.prepare('SELECT status FROM broadcasts WHERE id=?').get(id)).toEqual({status:'draft'});expect(d.raw.prepare('SELECT count(*) n FROM broadcast_send_claims WHERE broadcast_id=?').get(id)).toEqual({n:0});
});
test.each(['resume','retry-failed'])('B は A の本人用送り手の %s を操作できない',async action=>{
 d.raw.exec(`INSERT INTO line_senders(id,account_id,name,visibility,owner_staff_id,created_by,updated_at,idempotency_key,request_json) VALUES('personal-a','acc','A本人','owner_only','a','a','2026-12-21','pa','{}');
 INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status,stopped_at,sender_id,sender_snapshot_json,segment_conditions) VALUES('private','停止中','text','本文','segment','acc','sending','2026-12-21','personal-a','{"name":"A本人"}','{"operator":"AND","rules":[{"type":"is_following","value":true}]}');`);
 const before=d.raw.prepare("SELECT * FROM broadcasts WHERE id='private'").get();expect((await app(staffB).request(`/api/broadcasts/private/${action}`,req('POST',{expectedVersion:1}))).status).toBe(403);expect(d.raw.prepare("SELECT * FROM broadcasts WHERE id='private'").get()).toEqual(before);
});
test('テスト送信も送り手を記録し、訂正の宛先には混ぜない',async()=>{
 const id=await correction();d.raw.exec(`INSERT INTO line_senders(id,account_id,name,visibility,created_by,updated_at,idempotency_key,request_json) VALUES('s','acc','予約係','all','o','2026-12-21','s','{}');INSERT INTO account_settings(line_account_id,key,value) VALUES('acc','test_recipients','["new"]');`);d.raw.prepare('UPDATE broadcasts SET sender_id=?,sender_snapshot_json=? WHERE id=?').run('s','{"name":"予約係"}',id);
 const res=await app().request(`/api/broadcasts/${id}/test-send`,req('POST',{recipientIds:['new']}));expect(res.status).toBe(200);expect(await res.json()).toMatchObject({sent:1,failed:0});expect(d.raw.prepare("SELECT sender_id,sender_snapshot_json,line_account_id FROM messages_log WHERE delivery_type='test'").get()).toEqual({sender_id:'s',sender_snapshot_json:'{"name":"予約係"}',line_account_id:'acc'});
 expect(d.raw.prepare('SELECT friend_id FROM broadcast_correction_recipients WHERE broadcast_id=?').all(id)).toEqual([{friend_id:'sent'}]);
});
test('固定宛先2人をまとめて展開し、全フォロワーへは拡大しない',async()=>{
 d.raw.exec("INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,broadcast_id) VALUES('m2','failed','outgoing','text','本文','broadcast','acc','original');UPDATE broadcasts SET success_count=2 WHERE id='original'");const id=await correction();
 const res=await app().request(`/api/broadcasts/${id}/send`,req('POST'));expect(res.status).toBe(202);expect((await res.json() as any).data.totalCount).toBe(2);expect(d.raw.prepare('SELECT friend_id FROM broadcast_send_claims WHERE broadcast_id=? ORDER BY friend_id').all(id)).toEqual([{friend_id:'failed'},{friend_id:'sent'}]);
 await processQueuedBroadcasts(d.db,{} as never);expect(transport.multicast.mock.calls[0][0].sort()).toEqual(['Ufailed','Usent']);
});

test('送り手を残したまま複数アカウントの下書きに変更できない',async()=>{
 const id=await correction();d.raw.exec(`INSERT INTO line_senders(id,account_id,name,visibility,created_by,updated_at,idempotency_key,request_json) VALUES('s','acc','予約係','all','o','2026-12-21','s','{}');`);d.raw.prepare('UPDATE broadcasts SET sender_id=?,sender_snapshot_json=? WHERE id=?').run('s','{"name":"予約係"}',id);
 const before=d.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get(id);const result=await app().request(`/api/broadcasts/${id}`,req('PUT',{expectedVersion:1,targetType:'multi-account-dedup'}));expect(result.status).toBe(400);expect((await result.json() as any).error).toBe('sender_requires_single_account');expect(d.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get(id)).toEqual(before);
});
