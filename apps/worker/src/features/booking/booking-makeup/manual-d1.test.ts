import {readFileSync} from 'node:fs';
import {Miniflare} from 'miniflare';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {grantMakeup} from './grant.js';
import {operateMakeup} from './operate.js';
import {deleteCustomerData} from '../../../services/customer-data-deletion.js';
import {useMakeup} from '../booking-makeup.js';
let mf:Miniflare,db:D1Database;
const env={DEPLOY_ENV:'staging',BOOKING_MAKEUP_TEST_ENABLED:'true'},actor={id:'o',role:'owner'};
const future=(days:number)=>new Date(Date.now()+days*86400000).toISOString();
const body=()=>({friendId:'f',sourceEventId:'e',expiresAt:future(30),reason:'休講'});
beforeAll(async()=>{
 mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
 db=await mf.getD1Database('DB') as unknown as D1Database;
 const sql=readFileSync(new URL('../../../../../../packages/db/bootstrap.sql',import.meta.url),'utf8');
 const statements=sql.split('\n').filter(line=>!line.trimStart().startsWith('--')).reduce<string[]>((all,line)=>{all[all.length-1]+='\n'+line;if(line.trimEnd().endsWith(';'))all.push('');return all;},['']).map(s=>s.trim()).filter(Boolean);
 for(let i=0;i<statements.length;i+=50)await db.batch(statements.slice(i,i+50).map(s=>db.prepare(s)));
 await db.batch([
  db.prepare("INSERT INTO tenants(id,name) VALUES('t','店')"),
  db.prepare("INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('a','t','ch','店','synthetic','synthetic')"),
  db.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope) VALUES('o','店長','owner','synthetic','t','all')"),
  db.prepare("INSERT INTO friends(id,line_user_id,line_account_id,is_following) VALUES('f','Uf','a',1)"),
  db.prepare(`INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status,makeup_rule_json) VALUES('e','a','教室',1,'published','{"enabled":true,"cutoffHours":3,"validDays":30,"monthlyCap":20,"target":"same_kind","targetIds":[]}')`),
  db.prepare("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('slot','e',?,?,2,1)").bind(future(2),future(3)),
 ]);
},120000);
afterAll(async()=>{await mf?.dispose();});
it('実D1でも同じキーの並列付与・取消は1回だけで、履歴失敗は戻る',async()=>{
 const input=body();const results=await Promise.all([grantMakeup(db,env,'a',actor,'grant',input),grantMakeup(db,env,'a',actor,'grant',input)]);
 expect(results[0].credit.id).toBe(results[1].credit.id);
 const id=results[0].credit.id;
 await db.prepare("CREATE TRIGGER fail_manual_history BEFORE INSERT ON booking_makeup_operations BEGIN SELECT RAISE(ABORT,'storage_failure'); END").run();
 await expect(grantMakeup(db,env,'a',actor,'failed',input)).rejects.toThrow('makeup_unavailable');
 await expect(operateMakeup(db,env,'a',actor,id,'failed-revoke',{action:'revoke',expectedVersion:1,reason:'誤付与'})).rejects.toThrow('makeup_unavailable');
 expect(await db.prepare('SELECT status,version FROM booking_makeup_credits WHERE id=?').bind(id).first()).toEqual({status:'open',version:1});
 await db.prepare('DROP TRIGGER fail_manual_history').run();
 const revoke={action:'revoke',expectedVersion:1,reason:'誤付与'};
 const receipts=await Promise.all([operateMakeup(db,env,'a',actor,id,'revoke',revoke),operateMakeup(db,env,'a',actor,id,'revoke',revoke)]);
 expect(receipts[0]).toEqual(receipts[1]);
 expect(await db.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').first()).toEqual({n:1});
 expect(await db.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').first()).toEqual({n:2});
});
it('実D1の利用と取消の競合は片方だけ成功し、負け側の予約も履歴も残らない',async()=>{
 const {credit}=await grantMakeup(db,env,'a',actor,'race',body());
 const results=await Promise.allSettled([useMakeup(db,'a','f',credit.id,'slot','use'),operateMakeup(db,env,'a',actor,credit.id,'race-revoke',{action:'revoke',expectedVersion:1,reason:'誤付与'})]);
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 const row=await db.prepare('SELECT status FROM booking_makeup_credits WHERE id=?').bind(credit.id).first<{status:string}>();
 const bookings=await db.prepare('SELECT COUNT(*) n FROM event_bookings WHERE status IN(\'confirmed\',\'requested\')').first<{n:number}>();
 const operations=await db.prepare("SELECT COUNT(*) n FROM booking_makeup_operations WHERE credit_id=? AND kind='revoke'").bind(credit.id).first<{n:number}>();
 expect(bookings?.n).toBe(row?.status==='used'?1:0);expect(operations?.n).toBe(row?.status==='revoked'?1:0);
});

it('実D1の本人削除で振替と通知を消し、操作履歴は匿名化して保持する',async()=>{
 await db.batch([
  db.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('delete-f','Udelete','a')"),
  db.prepare("UPDATE events SET makeup_rule_json=json_set(makeup_rule_json,'$.expiryNoticeEnabled',json('true')) WHERE id='e'"),
 ]);
 const {credit}=await grantMakeup(db,env,'a',actor,'delete-grant',{...body(),friendId:'delete-f'});
 expect(await deleteCustomerData({DB:db},{kind:'friend_data',id:'delete-f',friendId:'delete-f',accountId:'a',lineUserId:'Udelete'},'o')).toMatchObject({deleted:true});
 expect(await db.prepare('SELECT id FROM booking_makeup_credits WHERE id=?').bind(credit.id).first()).toBeNull();
 expect(await db.prepare('SELECT credit_id FROM booking_makeup_notices WHERE credit_id=?').bind(credit.id).first()).toBeNull();
 expect(await db.prepare('SELECT friend_id,credit_id,reason,request_json,after_json FROM booking_makeup_operations WHERE credit_id_history=?').bind(credit.id).first()).toEqual({friend_id:null,credit_id:null,reason:'customer_deleted',request_json:'{"redacted":true}',after_json:'{"redacted":true}'});
});
