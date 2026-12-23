import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {reconcileStampVisit,saveStampCard,stampWallet} from './visit-stamps.js';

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
