import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
import {grantStamps,offerStampReward,processVisitStampQueue,reconcileStampVisit,saveStampCard,setStampPin,stampWallet,useStampReward} from './visit-stamps.js';

const tenant='00000000-0000-4000-8000-000000000001';
const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:2,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'特典',stamps:20}]};
let f:SqliteD1;
beforeEach(()=>{
 vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('external access forbidden');}));
 f=createTestD1({foreignKeys:true});
 f.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','fixture','fake','fake','${tenant}');
 INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','STORE','shop');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES
 ('visit-a','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend'),
 ('visit-b','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});

it.each(['balance','milestone'] as const)('来店の同時処理・再送・取消・復元を一回ずつ記録する（%s）',async(rule)=>{
 const original=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 const current=rule==='milestone'?await saveStampCard(f.db,tenant,{name:'案A',active:true,accountIds:['shop'],expectedVersion:original.version,settings,rewardRule:'milestone'},original.id):original;
 const listed:string[][]=[],prepare=f.db.prepare.bind(f.db);
 f.db.prepare=(sql:string)=>{
  const statement=prepare(sql);
  if(!sql.includes('SELECT c.* FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id WHERE a.line_account_id='))return statement;
  const bind=statement.bind.bind(statement);
  statement.bind=(...args:unknown[])=>{
   const bound=bind(...args),all=bound.all.bind(bound);
   bound.all=async<T>()=>{const result=await all<T>();listed.push((result.results as {id:string}[]).map(row=>row.id));return result;};
   return bound;
  };
  return statement;
 };
 const run=async(...ids:string[])=>{
  const results=await Promise.allSettled(ids.map(id=>reconcileStampVisit(f.db,'restaurant',id)));
  for(let n=0;n<results.length;n++){
   const result=results[n];if(result.status==='fulfilled')continue;
   expect(result.reason).toMatchObject({status:409});
   await reconcileStampVisit(f.db,'restaurant',ids[n]);
  }
 };
 const entryRows=(id:string)=>f.raw.prepare('SELECT kind,delta FROM visit_stamp_entries WHERE visit_key=? ORDER BY rowid').all('restaurant:'+id) as {kind:string;delta:number}[];
 const wallet=()=>stampWallet(f.db,original.id,'friend','shop');
 await run('visit-a','visit-a','visit-b');
 expect(entryRows('visit-a')).toHaveLength(1);expect(entryRows('visit-b')).toHaveLength(1);
 const initial=entryRows('visit-a')[0].delta;
 expect([...entryRows('visit-a'),...entryRows('visit-b')].map(row=>row.delta).sort()).toEqual([1,3]);
 expect((await wallet()).balance).toBe(4);
 await run('visit-a','visit-b');expect((await wallet()).balance).toBe(4);
 f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit-a'");
 await run('visit-a','visit-a');await run('visit-a');
 expect((await wallet()).balance).toBe(4-initial);
 expect(entryRows('visit-a')).toEqual([{kind:'visit',delta:initial},{kind:'reverse',delta:-initial}]);
 f.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit-a'");
 await run('visit-a','visit-a');await run('visit-a','visit-b');
 expect((await wallet()).balance).toBe(4);
 expect(entryRows('visit-a')).toEqual([{kind:'visit',delta:initial},{kind:'reverse',delta:-initial},{kind:'restore',delta:initial}]);
 expect(entryRows('visit-b')).toEqual([{kind:'visit',delta:4-initial}]);
 expect(listed.length).toBeGreaterThan(0);
 expect(listed).toEqual(listed.map(()=>[current.editionId??current.id]));
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('古い版の上がり先設定で別系列の旧カードをロックしない',async()=>{
 const target=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 const parent=await saveStampCard(f.db,tenant,{name:'案Aの前段',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:target.id}});
 await saveStampCard(f.db,tenant,{name:'独立した案A',active:true,accountIds:['shop'],expectedVersion:parent.version,rewardRule:'milestone',settings:{...settings,completion:'repeat'}},parent.id);
 await reconcileStampVisit(f.db,'restaurant','visit-a');
 expect((await stampWallet(f.db,target.id,'friend','shop')).balance).toBe(3);
 expect((await stampWallet(f.db,parent.id,'friend','shop')).progress).toBe(3);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-a' AND kind='visit'").get()).toEqual({n:2});
});

it('案Aにつながる旧カードの来店は同じプログラムの配分として一度だけ処理する',async()=>{
 const next=await saveStampCard(f.db,tenant,{name:'案Aの次段',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,tier:'silver'}});
 const parent=await saveStampCard(f.db,tenant,{name:'旧カードの前段',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,tier:'normal',completion:'next_card',nextCardId:next.id}});
 await reconcileStampVisit(f.db,'restaurant','visit-a');
 await reconcileStampVisit(f.db,'restaurant','visit-a');
 expect((await stampWallet(f.db,parent.id,'friend','shop')).balance).toBe(3);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-a' AND kind='visit'").get()).toEqual({n:1});
 expect(f.raw.prepare(`SELECT a.delta,a.kind FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations o ON o.id=a.operation_id
 WHERE o.operation_key='auto:restaurant:visit-a' AND a.legacy_member_id IS NOT NULL`).all()).toEqual([{delta:3,kind:'award'}]);
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it.each(['wallet','account'] as const)('名寄せの候補に別法人の同じ会員IDがあっても来店を本人の財布にだけ記録する（%s）',async(candidate)=>{
 const card=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other-tenant','別法人');
 INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('other-shop','別店舗','other-channel','fake','fake','other-tenant');
 INSERT INTO users(id,tenant_id) VALUES('shared-user','${tenant}');
 UPDATE friends SET user_id='shared-user' WHERE id='friend';
 INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('a-foreign','U-other','other-shop','shared-user');`);
 if(candidate==='wallet')f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,balance,earned_total) VALUES(?,'a-foreign',7,7)").run(card.id);
 else f.raw.prepare("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES(?,'other-shop')").run(card.id);
 await reconcileStampVisit(f.db,'restaurant','visit-a');
 expect(f.raw.prepare("SELECT friend_id,delta FROM visit_stamp_entries WHERE visit_key='restaurant:visit-a'").all()).toEqual([{friend_id:'friend',delta:3}]);
 expect((await stampWallet(f.db,card.id,'friend','shop')).balance).toBe(3);
 if(candidate==='wallet')expect(f.raw.prepare("SELECT balance FROM visit_stamp_wallets WHERE card_id=? AND friend_id='a-foreign'").get(card.id)).toEqual({balance:7});
});

function withWalPair(run:(primary:SqliteD1,secondary:SqliteD1)=>Promise<void>){
 return async()=>{
  const dir=mkdtempSync(join(tmpdir(),'stamp-guard-')),file=join(dir,'d1.sqlite');
  const primary=createTestD1({file,foreignKeys:true}),secondary=createTestD1({file,attach:true,foreignKeys:true});
  try{
   primary.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','fixture','fake','fake','${tenant}');
   INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop');
   INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fake','${tenant}');
   INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');
   INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','STORE','shop');
   INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES
   ('visit-1','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);
   await run(primary,secondary);
   expect(primary.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }finally{secondary.raw.close();primary.raw.close();rmSync(dir,{recursive:true,force:true});}
 };
}

function interruptBeforeWrite(target:SqliteD1,matchWrite:(sql:string)=>boolean,onBeforeWrite:()=>Promise<void>){
 const prepare=target.db.prepare.bind(target.db),batch=target.db.batch.bind(target.db);let fired=false;
 const fire=async()=>{if(!fired){fired=true;await onBeforeWrite();}};
 target.db.prepare=((sql:string)=>{
  const statement=prepare(sql);
  if(!matchWrite(sql))return statement;
  const bind=statement.bind.bind(statement);
  statement.bind=(...args:unknown[])=>{
   const bound=bind(...args),origRun=bound.run.bind(bound),origFirst=bound.first.bind(bound),origAll=bound.all.bind(bound);
   bound.run=async()=>{await fire();return origRun();};
   bound.first=(async<T>(col?:string)=>{await fire();return col===undefined?origFirst<T>():origFirst<T>(col);}) as typeof bound.first;
   bound.all=async<T>()=>{await fire();return origAll<T>();};
   return bound;
  };
  return statement;
 }) as typeof target.db.prepare;
 target.db.batch=async<T>(statements:D1PreparedStatement[])=>{
  if(statements.some(s=>matchWrite((s as unknown as {sql?:string}).sql??'')))await fire();
  return batch<T>(statements);
 };
 return ()=>fired;
}

it('読取後・書込前に案Aが公開された自動押印は409で未処理のまま残り、再実行で案Aへ1回だけ押して旧方式には押さない',withWalPair(async(primary,publisher)=>{
 const card=await saveStampCard(primary.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 const gen=(primary.raw.prepare("SELECT generation FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get() as {generation:number}).generation;
 const published=interruptBeforeWrite(primary,sql=>sql.includes('WITH subject AS'),async()=>{
  await saveStampCard(publisher.db,tenant,{name:'案Aカード',active:true,accountIds:['shop'],expectedVersion:card.version,settings,rewardRule:'milestone'},card.id);
 });
 await expect(reconcileStampVisit(primary.db,'restaurant','visit-1',gen)).rejects.toMatchObject({status:409});
 expect(published()).toBe(true);
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-1'").get()).toEqual({n:0});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get()).toEqual({n:1});

 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get()).toEqual({n:0});
 await reconcileStampVisit(primary.db,'restaurant','visit-1');

 const wallet=await stampWallet(primary.db,card.id,'friend','shop');
 expect(wallet.rewardRule).toBe('milestone');
 expect(wallet.progress).toBe(3);
 expect(primary.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries WHERE card_id=?').get(card.id)).toEqual({n:0});
 expect(primary.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_wallets WHERE card_id=?').get(card.id)).toEqual({n:0});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-1' AND kind='visit'").get()).toEqual({n:1});
}));

it('読取後・書込前に案Aが公開された来店取消は409で未処理のまま残り、再実行で案A管理下に1回だけ反映して旧残高に残さない',withWalPair(async(primary,publisher)=>{
 await setStampPin(primary.db,'shop','staff','1234');
 const card=await saveStampCard(primary.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 primary.raw.exec("UPDATE rt_reservations SET status='confirmed',customer_version=customer_version+1 WHERE id='visit-1'");
 const gen=(primary.raw.prepare("SELECT generation FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get() as {generation:number}).generation;

 const published=interruptBeforeWrite(primary,sql=>sql.includes("'来店記録の取消'"),async()=>{
  await saveStampCard(publisher.db,tenant,{name:'案Aカード',active:true,accountIds:['shop'],expectedVersion:card.version,settings,rewardRule:'milestone'},card.id);
 });
 await expect(reconcileStampVisit(primary.db,'restaurant','visit-1',gen)).rejects.toMatchObject({status:409});
 expect(published()).toBe(true);
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-1' AND kind='reverse'").get()).toEqual({n:0});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get()).toEqual({n:1});

 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get()).toEqual({n:0});
 await reconcileStampVisit(primary.db,'restaurant','visit-1');
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-1' AND kind='reverse'").get()).toEqual({n:1});
 const settled=await stampWallet(primary.db,card.id,'friend','shop');
 expect(settled.rewardRule).toBe('milestone');expect(settled.progress).toBe(0);

 const filled=await grantStamps(primary.db,{cardId:card.id,friendId:'friend',accountId:'shop',count:20,reason:'ゴール達成',actorId:'staff',requestId:'goal-20',kind:'manual'});
 const offer=await offerStampReward(primary.db,card.id,'friend','shop','goal','close-legacy',filled.issuedCardId);
 await useStampReward(primary.db,offer.id,'friend','shop','staff','1234');
 const nextWallet=await stampWallet(primary.db,card.id,'friend','shop');
 expect(nextWallet.rewardRule).toBe('milestone');
 expect(nextWallet.progress).toBe(0);
}));

it('読取後・書込前に案Aが公開された来店復元は409で未処理のまま残る',withWalPair(async(primary,publisher)=>{
 const card=await saveStampCard(primary.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 primary.raw.exec("UPDATE rt_reservations SET status='confirmed',customer_version=customer_version+1 WHERE id='visit-1'");
 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 primary.raw.exec("UPDATE rt_reservations SET status='visited',customer_version=customer_version+1 WHERE id='visit-1'");
 const gen=(primary.raw.prepare("SELECT generation FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get() as {generation:number}).generation;

 const published=interruptBeforeWrite(primary,sql=>sql.includes("'来店記録の再確認'"),async()=>{
  await saveStampCard(publisher.db,tenant,{name:'案Aカード',active:true,accountIds:['shop'],expectedVersion:card.version,settings,rewardRule:'milestone'},card.id);
 });
 await expect(reconcileStampVisit(primary.db,'restaurant','visit-1',gen)).rejects.toMatchObject({status:409});
 expect(published()).toBe(true);
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-1' AND kind='restore'").get()).toEqual({n:0});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get()).toEqual({n:1});
}));

it('読取後・書込前に案Aが公開された来店復元は再実行で1回だけ復元する',withWalPair(async(primary,publisher)=>{
 const card=await saveStampCard(primary.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 primary.raw.exec("UPDATE rt_reservations SET status='confirmed',customer_version=customer_version+1 WHERE id='visit-1'");
 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 primary.raw.exec("UPDATE rt_reservations SET status='visited',customer_version=customer_version+1 WHERE id='visit-1'");
 const gen=(primary.raw.prepare("SELECT generation FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get() as {generation:number}).generation;

 const published=interruptBeforeWrite(primary,sql=>sql.includes("'来店記録の再確認'"),async()=>{
  await saveStampCard(publisher.db,tenant,{name:'案Aカード',active:true,accountIds:['shop'],expectedVersion:card.version,settings,rewardRule:'milestone'},card.id);
 });
 await expect(reconcileStampVisit(primary.db,'restaurant','visit-1',gen)).rejects.toMatchObject({status:409});
 expect(published()).toBe(true);

 await processVisitStampQueue({DB:primary.db} as Env['Bindings'],{visitId:'visit-1'});
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_visit_queue WHERE visit_id='visit-1'").get()).toEqual({n:0});
 await reconcileStampVisit(primary.db,'restaurant','visit-1');

 const wallet=await stampWallet(primary.db,card.id,'friend','shop');
 expect(wallet.balance).toBe(3);
 expect(primary.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit-1' AND kind='restore'").get()).toEqual({n:1});
}));

it('上の種類のカードの財布を持つ人が来店した時は上の種類にだけ押し、下の種類には押さない',async()=>{
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fake',?)").run(tenant);
 await setStampPin(f.db,'shop','staff','1234');
 const silver=await saveStampCard(f.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,tier:'silver'}});
 const normal=await saveStampCard(f.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,tier:'normal',completion:'next_card',nextCardId:silver.id,upgradeAfterGoals:1}});
 await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:20,reason:'昇格用',actorId:'staff',requestId:'up-20',kind:'manual'});
 const offer=await offerStampReward(f.db,normal.id,'friend','shop','goal','up-offer');
 await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=?').get(normal.id)).toEqual({balance:0});
 expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=?').get(silver.id)).toEqual({balance:0});

 await reconcileStampVisit(f.db,'restaurant','visit-a');
 expect((await stampWallet(f.db,silver.id,'friend','shop')).balance).toBe(3);
 expect((await stampWallet(f.db,normal.id,'friend','shop')).balance).toBe(0);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries WHERE card_id=? AND visit_key=?').get(normal.id,'restaurant:visit-a')).toEqual({n:0});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries WHERE card_id=? AND visit_key=?').get(silver.id,'restaurant:visit-a')).toEqual({n:1});
});
