import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../../test-utils/d1-sqlite.js';
import {useSqliteClock} from '../../test-utils/sqlite-clock.js';
import {gapApp,gapOwner} from '../../test-utils/gap1.js';
import {DEFAULT_TENANT_ID} from '@line-crm/shared';
import {getBroadcastById} from '@line-crm/db';
import {broadcasts} from '../../routes/broadcasts.js';
import {processScheduledBroadcasts,processQueuedBroadcasts} from './broadcast.js';
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return{promise,resolve};}
const transport=vi.hoisted(()=>({sent:[] as string[],hold:false,entered:()=>{},wait:Promise.resolve()}));
async function sent(to:string[]){transport.sent.push(...to);if(transport.hold){transport.hold=false;transport.entered();await transport.wait;}return{requestId:'test'};}
vi.mock('@line-crm/line-sdk',()=>({LineClient:class{
 broadcast(){return sent(['U1','U2','U3']);}
 multicast(to:string[]){return sent(to);}
 pushMessage(to:string){return sent([to]);}
 pushMessageWithRequestId(to:string){return sent([to]);}
 getMessageQuota(){return{type:'limited',value:100000};}
 getMessageQuotaConsumption(){return{totalUsage:0};}
}}));
vi.mock('../../services/stealth.js',async original=>({...await original<typeof import('../../services/stealth.js')>(),sleep:async()=>{}}));
let s:SqliteD1;
beforeEach(()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 s=createTestD1();useSqliteClock(s.raw,()=>new Date());transport.sent=[];transport.hold=false;
 s.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active) VALUES('a','ch','店','token','secret',1);
 INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','一','a',1),('f2','U2','二','a',1),('f3','U3','三','a',1);
 INSERT INTO tags(id,name,line_account_id) VALUES('tag','今のタグ','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('f1','tag');`);
 vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('external forbidden')}));
});
afterEach(()=>{s.raw.close();vi.useRealTimers();vi.unstubAllGlobals();});
function seed(type:'all'|'tag'|'segment',legacy=false){
 const tree=type==='segment'||legacy?JSON.stringify({operator:'AND',rules:[{type:'tag_exists',value:'tag'}]}):null;
 s.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,target_tag_id,segment_conditions,line_account_id,status,scheduled_at,batch_offset)
 VALUES('b','重なりの試験','text','本文',?,?,?,'a','scheduled','2026-12-31T23:59:00Z',0)`).run(type,type==='tag'?'tag':null,tree);
}
async function raceScheduled(){
 const entered=deferred(),release=deferred();transport.hold=true;transport.entered=entered.resolve;transport.wait=release.promise;
 const first=(async()=>{await processScheduledBroadcasts(s.db,{} as never);await processQueuedBroadcasts(s.db,{} as never);})();
 try{
  expect(await Promise.race([entered.promise.then(()=>true),first.then(()=>false)])).toBe(true);
  // 最初のLINE要求をまだ返さず、別のcronの実際の2入口を動かす。
  await Promise.all([processScheduledBroadcasts(s.db,{} as never),processQueuedBroadcasts(s.db,{} as never)]);
 }finally{release.resolve();await first;}
 await Promise.all([processScheduledBroadcasts(s.db,{} as never),processQueuedBroadcasts(s.db,{} as never)]);
}
it.each(['all','tag','segment'] as const)('予約%sが1回の読み取り失敗から戻り、次の送信中に別cronが重なっても1回だけ届く',async type=>{
 seed(type);let checks=0,failed=false;
 const db={...s.db,prepare(sql:string){if(sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients')&&++checks===2){failed=true;throw new Error('one temporary failure')}return s.db.prepare(sql)}} as D1Database;
 await processScheduledBroadcasts(db,{} as never);expect(failed).toBe(true);expect(transport.sent).toEqual([]);const restored=(await getBroadcastById(s.db,'b'))!;expect(restored.status).toBe('scheduled');
 if(type==='segment')expect(JSON.parse(restored.segment_conditions!)).toMatchObject({rules:[{type:'tag_exists',value:'tag'}]});else expect(restored.segment_conditions).toBeNull();
 await raceScheduled();expect(transport.sent.sort()).toEqual(type==='all'?['U1','U2','U3']:['U1']);
});
it.each(['all','tag','segment'] as const)('昔の条件を持つ予約%sも、失敗なしで別cronが重なって1回だけ届く',async type=>{
 seed(type,true);await raceScheduled();expect(transport.sent.sort()).toEqual(type==='all'?['U1','U2','U3']:['U1']);
});
it.each([{mode:'即時',from:'draft'},{mode:'即時',from:'scheduled'},{mode:'承認後',from:'draft'},{mode:'承認後',from:'scheduled'}] as const)('$mode / $from：全員配信のclaim直後にも別キューが入り込まない',async ({mode,from})=>{
 seed('all',true);s.raw.prepare("UPDATE broadcasts SET status=?,scheduled_at=CASE WHEN ?='draft' THEN NULL ELSE scheduled_at END,approval_status='approved' WHERE id='b'").run(from,from);
 if(mode==='承認後'){
  const {setBroadcastApprovalThreshold}=await import('./broadcast-approval.js');
  s.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys,is_active,invite_status)
   VALUES('one','操作役','owner','key-one','${DEFAULT_TENANT_ID}','all','[]',1,'active'),('two','承認役','admin','key-two','${DEFAULT_TENANT_ID}','all','[]',1,'active')`);
  expect(await setBroadcastApprovalThreshold(s.db,'a',1)).toEqual({ok:true,threshold:1});
 }
 const claimed=deferred(),proceed=deferred();let intercepted=false;
 const db={...s.db,prepare(sql:string){const stmt=s.db.prepare(sql);const wrap=(bound:D1PreparedStatement):D1PreparedStatement=>new Proxy(bound,{get(t,k){if(k==='bind')return(...a:unknown[])=>wrap(t.bind(...a));if(k==='run')return async()=>{const r=await t.run();if(!intercepted&&sql.includes("status = '"+from+"'")&&sql.includes("message_options_json = ?")&&sql.includes("SET status = 'sending'")&&r.meta.changes){intercepted=true;claimed.resolve();await proceed.promise;}return r;};const v=Reflect.get(t,k);return typeof v==='function'?v.bind(t):v;}});return wrap(stmt);}} as D1Database;
 const app=gapApp({...s,db},[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const first=Promise.resolve(app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'}));
 try{expect(await Promise.race([claimed.promise.then(()=>true),first.then(()=>false)])).toBe(true);await processQueuedBroadcasts(s.db,{} as never);}finally{proceed.resolve();}
 const response=await first;expect([200,202]).toContain(response.status);await processQueuedBroadcasts(s.db,{} as never);
 expect(transport.sent.sort()).toEqual(['U1','U2','U3']);
});

it.each(['all','tag'] as const)('参照不備で止める%s宛は下書きの不要なキュー条件を空にして知らせる',async type=>{
 seed(type,true);s.raw.exec("PRAGMA foreign_keys=OFF;UPDATE broadcasts SET status='draft',scheduled_at=NULL WHERE id='b';INSERT INTO saved_search_references(saved_search_id,line_account_id,reference_kind,reference_id,reference_name) VALUES('missing-search','a','broadcast','b','配信')");
 const app=gapApp(s,[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID});
 const response=await app.request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:'{}'});
 expect(response.status).toBe(422);const b=(await getBroadcastById(s.db,'b'))!;expect(b.status).toBe('draft');expect(b.segment_conditions).toBeNull();expect(s.raw.prepare('SELECT count(*) n FROM notifications').get()).toEqual({n:1});
 await Promise.all([processScheduledBroadcasts(s.db,{} as never),processQueuedBroadcasts(s.db,{} as never)]);expect(transport.sent).toEqual([]);
});

it.each(['scheduled','queued'] as const)('古い%sの読込みの後に別の処理が送信権を取っても、読取失敗でその権利を外さない',async phase=>{
 seed('all',phase==='queued');if(phase==='queued')s.raw.exec("UPDATE broadcasts SET status='sending' WHERE id='b'");
 const observed=deferred(),failRead=deferred(),entered=deferred(),finishSend=deferred();let intercepted=false;
 const db={...s.db,prepare(sql:string){const statement=s.db.prepare(sql);const wrap=(stmt:D1PreparedStatement):D1PreparedStatement=>new Proxy(stmt,{get(t,k){if(k==='bind')return(...args:unknown[])=>wrap(t.bind(...args));if(k==='first'&&sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients'))return async()=>{if(!intercepted){intercepted=true;observed.resolve();await failRead.promise;throw new Error('one temporary read failure')}return t.first();};const value=Reflect.get(t,k);return typeof value==='function'?value.bind(t):value;}});return wrap(statement);}} as D1Database;
 const loser=phase==='scheduled'?processScheduledBroadcasts(db,{} as never):processQueuedBroadcasts(db,{} as never);
 expect(await Promise.race([observed.promise.then(()=>true),loser.then(()=>false)])).toBe(true);
 transport.hold=true;transport.entered=entered.resolve;transport.wait=finishSend.promise;
 const winner=phase==='scheduled'?processScheduledBroadcasts(s.db,{} as never):processQueuedBroadcasts(s.db,{} as never);
 try{
  expect(await Promise.race([entered.promise.then(()=>true),winner.then(()=>false)])).toBe(true);
  const before=s.raw.prepare("SELECT status,batch_offset,batch_lock_at FROM broadcasts WHERE id='b'").get();
  failRead.resolve();await loser;
  expect(s.raw.prepare("SELECT status,batch_offset,batch_lock_at FROM broadcasts WHERE id='b'").get()).toEqual(before);
 }finally{failRead.resolve();finishSend.resolve();await Promise.all([winner,loser]);}
 expect(transport.sent.sort()).toEqual(['U1','U2','U3']);
});

it.each(['scheduled','queued'] as const)('古い%sの参照検査で欠落が見つかっても、別の所有者を下書きや停止へ動かさない',async phase=>{
 seed('all',phase==='queued');if(phase==='queued')s.raw.exec("UPDATE broadcasts SET status='sending' WHERE id='b'");
 const observed=deferred(),continueCheck=deferred(),entered=deferred(),finishSend=deferred();let intercepted=false;
 const db={...s.db,prepare(sql:string){const statement=s.db.prepare(sql);const wrap=(stmt:D1PreparedStatement):D1PreparedStatement=>new Proxy(stmt,{get(t,k){if(k==='bind')return(...args:unknown[])=>wrap(t.bind(...args));if(k==='first'&&sql.includes('UNION ALL SELECT 1 FROM broadcast_ab_live_recipients'))return async()=>{if(!intercepted){intercepted=true;const captured=await t.first();observed.resolve();await continueCheck.promise;return captured;}return t.first();};const value=Reflect.get(t,k);return typeof value==='function'?value.bind(t):value;}});return wrap(statement);}} as D1Database;
 const loser=phase==='scheduled'?processScheduledBroadcasts(db,{} as never):processQueuedBroadcasts(db,{} as never);
 expect(await Promise.race([observed.promise.then(()=>true),loser.then(()=>false)])).toBe(true);
 transport.hold=true;transport.entered=entered.resolve;transport.wait=finishSend.promise;
 const winner=phase==='scheduled'?processScheduledBroadcasts(s.db,{} as never):processQueuedBroadcasts(s.db,{} as never);
 try{
  expect(await Promise.race([entered.promise.then(()=>true),winner.then(()=>false)])).toBe(true);
  const before=s.raw.prepare("SELECT status,stopped_at,batch_offset,batch_lock_at FROM broadcasts WHERE id='b'").get();
  s.raw.exec("PRAGMA foreign_keys=OFF;INSERT INTO saved_search_references(saved_search_id,line_account_id,reference_kind,reference_id,reference_name) VALUES('missing-search','a','broadcast','b','配信')");
  continueCheck.resolve();await loser;
  expect(s.raw.prepare("SELECT status,stopped_at,batch_offset,batch_lock_at FROM broadcasts WHERE id='b'").get()).toEqual(before);
  expect(s.raw.prepare('SELECT count(*) n FROM notifications').get()).toEqual({n:0});
 }finally{continueCheck.resolve();finishSend.resolve();await Promise.all([winner,loser]);}
 expect(transport.sent.sort()).toEqual(['U1','U2','U3']);
});
