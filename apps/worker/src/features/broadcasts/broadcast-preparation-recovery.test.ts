import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DEFAULT_TENANT_ID} from '@line-crm/shared';
import {recoverStalledBroadcasts,requestBroadcastStop,resumeBroadcastSending} from '@line-crm/db';
import {createTestD1,type SqliteD1} from '../../test-utils/d1-sqlite.js';
import {gapApp,gapOwner} from '../../test-utils/gap1.js';
import {broadcasts} from '../../routes/broadcasts.js';
import {processScheduledBroadcasts,processQueuedBroadcasts} from './broadcast.js';
import {holdLimitedBroadcast} from './broadcast-delivery-limit.js';

const line=vi.hoisted(()=>({to:[] as string[],during:undefined as undefined|(()=>Promise<void>)}));
vi.mock('@line-crm/line-sdk',()=>{
 const send=async(to:string[])=>{line.to.push(...to);const during=line.during;line.during=undefined;await during?.();return{requestId:'test',data:{}};};
 return{LineClient:class{
  broadcast(){return send(['U1','U2','U3']);}
  multicast(to:string[]){return send(to);}
  pushMessage(to:string){return send([to]);}
  pushMessageWithRequestId(to:string){return send([to]);}
  getMessageQuota(){return{type:'limited',value:1000};}
  getMessageQuotaConsumption(){return{totalUsage:0};}
 }};
});
vi.mock('../../services/stealth.js',async original=>({...await original<typeof import('../../services/stealth.js')>(),sleep:async()=>{}}));
const start=Date.parse('2027-01-01T00:00:00Z');
type Kind='all'|'tag'|'segment'|'name'|'dedup'|'limited'|'limseg';
const variants:[Kind,boolean][]=[['all',false],['all',true],['tag',false],['tag',true],['segment',false],['name',false],['dedup',false],['limited',false],['limseg',false]];
const open:SqliteD1[]=[];
beforeEach(()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(start);
 vi.stubGlobal('fetch',vi.fn(async(input:unknown)=>new Response(JSON.stringify(String(input).endsWith('/consumption')?{totalUsage:0}:{type:'limited',value:1000}))));
 vi.spyOn(console,'error').mockImplementation(()=>{});
 vi.spyOn(console,'info').mockImplementation(()=>{});vi.spyOn(console,'warn').mockImplementation(()=>{});
});
afterEach(()=>{for(const s of open.splice(0))s.raw.close();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
function reset(){vi.setSystemTime(start);line.to=[];line.during=undefined;}
function make(kind:Kind,legacy=false){
 reset();const s=createTestD1({foreignKeys:true,now:()=>new Date()});open.push(s);
 s.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active) VALUES('a','ch','店','token','secret',1);
 INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','一','a',1),('f2','U2','二','a',1),('f3','U3','三','a',1);
 INSERT INTO tags(id,name,line_account_id) VALUES('tag','タグ','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('f1','tag'),('f2','tag');`);
 if(kind==='dedup'){
  s.raw.prepare('INSERT INTO users(id,tenant_id) VALUES(?,?)').run('linked',DEFAULT_TENANT_ID);
  s.raw.exec(`UPDATE friends SET user_id='linked' WHERE id='f1';
   INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active) VALUES('b','ch-b','別の店','token-b','secret-b',1);
   INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following,user_id) VALUES('fb1','UB1','重複','b',1,'linked'),('fb4','U4','四','b',1,NULL);`);
 }
 const condition=JSON.stringify({operator:'AND',rules:[{type:'tag_exists',value:'tag'}]});
 const type=kind==='dedup'?'multi-account-dedup':kind==='name'||kind==='limited'?'all':kind==='limseg'?'segment':kind;
 s.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,target_tag_id,segment_conditions,account_ids,dedup_priority,line_account_id,status,scheduled_at,message_options_json,track_links,measure_opens)
  VALUES('b','案内','text',?,?,?,?,?,?,?,'scheduled','2026-12-31T23:00:00.000Z',?,0,0)`).run(kind==='name'?'{{name}}さん':'本文',type,kind==='tag'?'tag':null,
   kind==='segment'||kind==='limseg'||legacy?condition:null,kind==='dedup'?'["a","b"]':null,kind==='dedup'?'["a","b"]':null,kind==='dedup'?null:'a',
   kind==='limited'||kind==='limseg'?JSON.stringify({deliveryLimit:{upToRemainingQuota:true},deliveryLimitConfirmation:{broadcastId:'b',recipientCount:kind==='limseg'?2:3,version:1}}):null);
 return s;
}
function copy(snapshot:Buffer){reset();const s=createTestD1({snapshot,foreignKeys:true,now:()=>new Date()});open.push(s);return s;}
function close(s:SqliteD1){s.raw.close();open.splice(open.indexOf(s),1);}
function row(s:SqliteD1){return s.raw.prepare("SELECT status,batch_offset,batch_lock_at,lock_version,stopped_at FROM broadcasts WHERE id='b'").get() as {status:string;batch_offset:number;batch_lock_at:string|null;lock_version:number;stopped_at:string|null};}
const expected=(kind:Kind)=>kind==='tag'||kind==='segment'||kind==='limseg'?['U1','U2']:kind==='dedup'?['U1','U2','U3','U4']:['U1','U2','U3'];
const both=async(db:D1Database)=>{await processScheduledBroadcasts(db,{} as never);await processQueuedBroadcasts(db,{} as never);};
async function settle(s:SqliteD1){for(let i=0;i<3;i++){vi.setSystemTime(Date.now()+31*60000);await recoverStalledBroadcasts(s.db);await both(s.db);}}
function hooked(db:D1Database,hook:(n:number,sql:string)=>Promise<void>){
 let n=0;const original=new WeakMap<object,{statement:D1PreparedStatement;sql:string}>();
 const wrap=(statement:D1PreparedStatement,sql:string):D1PreparedStatement=>{
  const proxy=new Proxy(statement,{get(t,k){const v=Reflect.get(t,k);
   if(k==='bind')return(...args:unknown[])=>wrap(t.bind(...args),sql);
   if(['first','all','run','raw'].includes(String(k)))return async(...args:unknown[])=>{await hook(++n,sql);return v.apply(t,args);};
   return typeof v==='function'?v.bind(t):v;
  }});original.set(proxy,{statement,sql});return proxy;
 };
 return{...db,prepare:(sql:string)=>wrap(db.prepare(sql),sql),batch:async(statements:D1PreparedStatement[])=>{
  await hook(++n,'BATCH '+statements.map(s=>original.get(s)?.sql??'').join(';'));
  return db.batch(statements.map(s=>original.get(s)?.statement??s));
 }} as D1Database;
}
async function callsFor(s:SqliteD1,kind:Kind){const sql:string[]=[];await both(hooked(s.db,async(_n,q)=>{sql.push(q);}));expect(line.to.sort()).toEqual(expected(kind));return sql;}
const isScheduledClaim=(sql:string)=>sql.includes("status = 'sending', batch_offset = -1")&&sql.includes("status = 'scheduled'");
it.each(['segment','dedup'] as const)('予約%sを取った直後からDBが落ちても、30分経過後に1回だけ届く',async kind=>{
 const base=make(kind);const snapshot=base.raw.serialize();const calls=await callsFor(base,kind);const claim=calls.findIndex(isScheduledClaim)+1;expect(claim).toBeGreaterThan(0);close(base);
 const s=copy(snapshot);const db=hooked(s.db,async n=>{if(n>claim)throw new Error('worker interrupted');});
 await both(db).catch(()=>{});expect(line.to).toEqual([]);expect(row(s)).toMatchObject({status:'sending',batch_offset:-1});
 vi.setSystemTime(start+29*60000);await recoverStalledBroadcasts(s.db);await both(s.db);expect(line.to).toEqual([]);
 vi.setSystemTime(start+32*60000);await recoverStalledBroadcasts(s.db);await both(s.db);await both(s.db);
 expect(line.to.sort()).toEqual(expected(kind));expect(row(s).status).toBe('sent');
});
it.each(variants)('予約%s legacy=%sの全DB呼出位置へ別の定期処理を割り込ませても1回だけ届く',async(kind,legacy)=>{
 const base=make(kind,legacy);const snapshot=base.raw.serialize();let total=0;await both(hooked(base.db,async n=>{total=n;}));expect(line.to.sort()).toEqual(expected(kind));close(base);
 for(let at=1;at<=total;at++){
  const s=copy(snapshot);await both(hooked(s.db,async n=>{if(n===at)await both(s.db);}));await both(s.db);
  expect(line.to.sort(),`${kind} legacy=${legacy} call=${at}/${total}`).toEqual(expected(kind));close(s);
 }
 process.stdout.write(`broadcast overlap ${kind} legacy=${legacy}: ${total} positions\n`);
},30000);
it.each(['segment','dedup'] as const)('予約%sの全DB呼出位置から接続が切れても回復後に重複も不着もない',async kind=>{
 const base=make(kind);const snapshot=base.raw.serialize();let total=0;await both(hooked(base.db,async n=>{total=n;}));expect(line.to.sort()).toEqual(expected(kind));close(base);
 for(let at=1;at<=total;at++){
  const s=copy(snapshot);await both(hooked(s.db,async n=>{if(n>=at)throw new Error('worker interrupted');})).catch(()=>{});await settle(s);
  expect(line.to.sort(),`${kind} crash=${at}/${total} state=${JSON.stringify(row(s))}`).toEqual(expected(kind));close(s);
 }
 process.stdout.write(`broadcast crash ${kind}: ${total} positions\n`);
},30000);
it('全員へ送った直後の結果不明を、準備の回復対象へ広げて再送しない',async()=>{
 const s=make('all',true);let down=false;line.during=async()=>{down=true;};
 await both(hooked(s.db,async()=>{if(down)throw new Error('worker interrupted');})).catch(()=>{});
 expect(line.to.sort()).toEqual(expected('all'));const lock=row(s).batch_lock_at;await settle(s);
 expect(line.to.sort()).toEqual(expected('all'));expect(lock).toBeNull();
});
async function fixed(kind:'limseg'|'limited'='limseg'){const s=make(kind);await processScheduledBroadcasts(s.db,{} as never);expect(line.to).toEqual([]);expect(s.raw.prepare("SELECT count(*) n FROM broadcast_send_claims WHERE broadcast_id='b'").get()).toEqual({n:expected(kind).length});return s;}
it('固定済みの細かい条件を再予約した時は回復待ちにせずキューへ引き渡す',async()=>{
 const s=await fixed();s.raw.exec("UPDATE broadcasts SET status='scheduled',batch_offset=0,batch_lock_at=NULL WHERE id='b'");
 await processScheduledBroadcasts(s.db,{} as never);expect(row(s).batch_offset).toBe(0);await processQueuedBroadcasts(s.db,{} as never);expect(line.to.sort()).toEqual(expected('limseg'));
});
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return{promise,resolve};}
it.each(['scheduled','immediate','handoff'] as const)('固定済み%sの古い準備処理は、回復・再開後の送信権を解除しない',async phase=>{
 const kind=phase==='immediate'?'limited':'limseg';const s=await fixed(kind);await holdLimitedBroadcast(s.db,s.raw.prepare("SELECT * FROM broadcasts WHERE id='b'").get() as never,'試験の停止');
 if(phase!=='immediate')s.raw.exec("UPDATE broadcasts SET status='scheduled',scheduled_at='2026-12-31T23:00:00.000Z' WHERE id='b'");
 const observed=deferred(),resume=deferred(),entered=deferred(),finish=deferred();let started=false,paused=false;
 const db=hooked(s.db,async(_n,sql)=>{
  if(sql.includes("UPDATE broadcasts SET status='sending' WHERE")||sql.startsWith('UPDATE broadcasts SET status = ?'))started=true;
  const at=phase==='handoff'?sql.includes('SET batch_offset=0,segment_conditions=COALESCE'):started&&sql.includes('SELECT b.*,');
  if(!paused&&at){paused=true;observed.resolve();await resume.promise;}
 });
 const old=phase==='immediate'
  ? Promise.resolve(gapApp({...s,db},[broadcasts],{...gapOwner,tenantId:DEFAULT_TENANT_ID}).request('/api/broadcasts/b/send',{method:'POST',headers:{'Content-Type':'application/json','x-confirm-irreversible':'broadcast-send'},body:JSON.stringify({expectedVersion:row(s).lock_version,confirmedRecipientCount:expected(kind).length})}))
  : processScheduledBroadcasts(db,{} as never);
 expect(await Promise.race([observed.promise.then(()=>true),old.then(()=>false)])).toBe(true);
 if(phase==='immediate'){
  await requestBroadcastStop(s.db,{id:'b',expectedVersion:row(s).lock_version});await resumeBroadcastSending(s.db,{id:'b',expectedVersion:row(s).lock_version});
 }else{vi.setSystemTime(start+32*60000);await recoverStalledBroadcasts(s.db);}
 line.during=async()=>{entered.resolve();await finish.promise;};const current=processQueuedBroadcasts(s.db,{} as never);
 try{
  expect(await Promise.race([entered.promise.then(()=>true),current.then(()=>false)])).toBe(true);const owner=row(s);
  resume.resolve();await old;expect(row(s)).toEqual(owner);
 }finally{resume.resolve();finish.resolve();await Promise.all([old,current]);}
 await both(s.db);expect(line.to.sort()).toEqual(expected(kind));
});
