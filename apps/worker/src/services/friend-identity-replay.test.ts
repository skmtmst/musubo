import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {LineClient,WebhookEvent} from '@line-crm/line-sdk';
import {getFriendByLineUserIdForAccount,updateFriendFollowStatus,upsertFriend} from '@line-crm/db';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {acquireWorkflow} from './workflow-execution.js';
import {ensureFriendFromWebhookUser,handleStoppedTenantEvent} from '../routes/webhook-definition-is-friend-scope-conflict.js';

const AT='2026-12-23T10:00:00.000+09:00';
const ref={scopeId:'line:a',processKind:'line_event',subjectId:'event'};
const client={getProfile:vi.fn(async()=>({userId:'U1',displayName:'花子'}))} as unknown as LineClient;
let item:SqliteD1;
beforeEach(()=>{
 item=createTestD1();
 item.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret)
   VALUES ('a','A','ca','ta','sa'),('b','B','cb','tb','sb')`);
});
afterEach(()=>item.raw.close());

const friends=()=>item.raw.prepare('SELECT id,line_account_id,is_following,unfollow_count FROM friends ORDER BY id').all() as Array<Record<string,unknown>>;
async function attempt<T>(work:(db:D1Database)=>Promise<T>,stopAfter=false):Promise<T>{
 const execution=(await acquireWorkflow(item.db,ref,{maxAttempts:50}))!;
 try{
  const result=await execution.step('relation',async()=>{
   const value=await work(execution.mutationDb('relation'));
   if(stopAfter)throw new Error('stopped');
   return value;
  });
  await execution.complete();
  return result;
 }catch(error){await execution.fail();throw error}
}
const block=async(db:D1Database)=>{
 const friend=await getFriendByLineUserIdForAccount(db,'U1','a');
 const applied=await updateFriendFollowStatus(db,'U1',false,'a',AT);
 return {friendId:friend?.id ?? null,applied};
};
const ensure=async(db:D1Database)=>(await ensureFriendFromWebhookUser(db,client,'U1','a',AT))?.id;
const follow=async(db:D1Database)=>(await upsertFriend(db,{lineUserId:'U1',lineAccountId:'a',displayName:'花子',followOccurredAt:AT})).id;
const event=(type:string,extra:object={})=>({type,webhookEventId:'event',timestamp:Date.parse(AT),source:{type:'user',userId:'U1'},...extra}) as unknown as WebhookEvent;
const stopped=(value:WebhookEvent)=>(db:D1Database)=>handleStoppedTenantEvent(db,client,value,'a','account:a');
const steps=()=>item.raw.prepare("SELECT step_key,result_json FROM workflow_steps WHERE step_key LIKE 'relation:%' ORDER BY step_key").all() as Array<{step_key:string;result_json:string|null}>;
/** 控えの無い版で、友だちを足した直後に止まった状態。書込の SQL は今の版が作る物と同じ。 */
const stopRightAfterFriendWrite=async(work:(db:D1Database)=>Promise<unknown>)=>{
 await expect(attempt(db=>work(new Proxy(db,{get(target,key){
  if(key!=='prepare')return Reflect.get(target,key);
  return(sql:string)=>{
   if(item.raw.prepare("SELECT 1 FROM workflow_steps WHERE step_key LIKE 'relation:sql:%' AND status='succeeded'").get())throw new Error('stopped');
   return target.prepare(sql);
  };
 }})))).rejects.toThrow('stopped');
};
const LEGACY='11111111-1111-4111-8111-111111111111';
/** 書込が stopAt 回終わったら止まり、友だちの更新の直前に未割当の行を別の店が引き当てる DB。 */
const stolen=(db:D1Database,stopAt:number)=>new Proxy(db,{get(target,key){
 if(key!=='prepare')return Reflect.get(target,key);
 return(sql:string)=>{
  const written=item.raw.prepare("SELECT count(*) n FROM workflow_steps WHERE step_key LIKE 'relation:sql:%' AND status='succeeded'").get() as {n:number};
  if(written.n>=stopAt)throw new Error('stopped');
  if(/^\s*UPDATE friends/.test(sql))item.raw.prepare("UPDATE friends SET line_account_id='b' WHERE id=? AND line_account_id IS NULL").run(LEGACY);
  return target.prepare(sql);
 };
}});

describe('友だちの行を足した直後に止まった処理のやり直し',()=>{
 it.each([['ブロック',block,{friendId:null,applied:true}],['フォロー',follow,null],['受信',ensure,null]] as const)(
  '登録前の人の%sを、同じ1行のまま終えられる',async(_name,work,expected)=>{
  await expect(attempt(work as (db:D1Database)=>Promise<unknown>,true)).rejects.toThrow('stopped');
  const saved=friends();
  expect(saved).toHaveLength(1);
  await expect(attempt(work as (db:D1Database)=>Promise<unknown>)).resolves.toEqual(expected ?? saved[0]!.id);
  expect(friends()).toEqual(saved);
 });
 it.each([['ブロック',block],['フォロー',follow],['受信',ensure]] as const)('足した行を読み直す前に止まった登録前の人の%sも終えられる',async(_name,work)=>{
  if(work===block)await expect(attempt(work,true)).rejects.toThrow('stopped');
  else await stopRightAfterFriendWrite(work);
  expect(steps().map(step=>step.step_key)).toEqual(['relation:sql:0']);
  const saved=friends();
  await attempt(work as (db:D1Database)=>Promise<unknown>);
  expect(friends()).toEqual(saved);
 });
 it.each([
  ['フォロー',event('follow'),1],['ブロック',event('unfollow'),0],
  ['メッセージ',event('message',{message:{id:'m1',type:'text',text:'こんにちは'}}),1],
  ['ボタン',event('postback',{postback:{data:'x=1'}}),1],
 ] as const)('停止中の統括で受けた登録前の人の%sは、後ろの書込まで二重にならず終えられる',async(_name,value,following)=>{
  await expect(attempt(stopped(value as WebhookEvent),true)).rejects.toThrow('stopped');
  const count=()=>item.raw.prepare('SELECT (SELECT count(*) FROM friends) f,(SELECT count(*) FROM messages_log) m,(SELECT count(*) FROM analytics_events) a').get();
  const before=count();
  await attempt(stopped(value as WebhookEvent));
  expect(count()).toEqual(before);
  expect(friends()).toMatchObject([{line_account_id:'a',is_following:following,unfollow_count:0}]);
 });
});

describe('友だちの照会の守り',()=>{
 it('足す前に止まり、その間に別の処理が登録したら、いまの行を更新して終える',async()=>{
  await expect(attempt(async db=>{await getFriendByLineUserIdForAccount(db,'U1','a');throw new Error('stopped')})).rejects.toThrow('stopped');
  const other=await upsertFriend(item.db,{lineUserId:'U1',lineAccountId:'a'});
  await expect(attempt(follow)).resolves.toBe(other.id);
  expect(friends()).toHaveLength(1);
 });
 it('未割当の行を引き当てた後に止まっても、後ろの書込まで終えられる',async()=>{
  item.raw.exec("INSERT INTO friends(id,line_user_id) VALUES ('legacy','U1')");
  const work=stopped(event('message',{message:{id:'m1',type:'text',text:'こんにちは'}}));
  await expect(attempt(work,true)).rejects.toThrow('stopped');
  await attempt(work);
  expect(friends()).toMatchObject([{id:'legacy',line_account_id:'a'}]);
  expect(item.raw.prepare('SELECT count(*) n FROM messages_log').get()).toEqual({n:1});
 });
 it.each([['引き当ての直後',1],['自店の行を足した直後',2],['受信箱へ入れた後',9]] as const)(
  '未割当の行を別の店に先に取られ、%sに止まっても、自店の行で終える',async(_name,stopAt)=>{
  item.raw.prepare('INSERT INTO friends(id,line_user_id) VALUES (?,?)').run(LEGACY,'U1');
  const work=stopped(event('message',{message:{id:'m1',type:'text',text:'こんにちは'}}));
  await expect(attempt(db=>work(stolen(db,stopAt)),true)).rejects.toThrow('stopped');
  const taken=item.raw.prepare('SELECT * FROM friends WHERE id=?').get(LEGACY);
  expect(taken).toMatchObject({line_account_id:'b'});
  await attempt(work);
  const own=friends().filter(row=>row.line_account_id==='a');
  expect(own).toHaveLength(1);
  expect(item.raw.prepare('SELECT friend_id,line_account_id FROM messages_log').all()).toEqual([{friend_id:own[0]!.id,line_account_id:'a'}]);
  expect(item.raw.prepare('SELECT * FROM friends WHERE id=?').get(LEGACY)).toEqual(taken);
  expect(friends()).toHaveLength(2);
 });
 it.each([['更新の直後',1],['自店の行を足した直後',2],['最後',9]] as const)(
  'フォローの更新の直前に未割当の行を別の店に取られ、%sに止まっても、自店の行で終える',async(_name,stopAt)=>{
  item.raw.prepare('INSERT INTO friends(id,line_user_id) VALUES (?,?)').run(LEGACY,'U1');
  await expect(attempt(db=>follow(stolen(db,stopAt)),true)).rejects.toThrow('stopped');
  const taken=item.raw.prepare('SELECT * FROM friends WHERE id=?').get(LEGACY);
  expect(taken).toMatchObject({line_account_id:'b'});
  const id=await attempt(async db=>{
   const id=await follow(db);
   await db.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('m1',?,'incoming','text','x','a')").bind(id).run();
   return id;
  });
  expect(id).not.toBe(LEGACY);
  expect(friends().filter(row=>row.line_account_id==='a').map(row=>row.id)).toEqual([id]);
  expect(item.raw.prepare('SELECT friend_id FROM messages_log').all()).toEqual([{friend_id:id}]);
  expect(item.raw.prepare('SELECT * FROM friends WHERE id=?').get(LEGACY)).toEqual(taken);
 });
 it('ブロックの更新先を別の店に取られ、後から自店の行ができたら、別の店の ID へ読み替えず止める',async()=>{
  item.raw.prepare('INSERT INTO friends(id,line_user_id) VALUES (?,?)').run(LEGACY,'U1');
  await expect(attempt(db=>block(stolen(db,9)),true)).rejects.toThrow('stopped');
  await upsertFriend(item.db,{lineUserId:'U1',lineAccountId:'a'});
  const saved=friends();
  await expect(attempt(block)).rejects.toThrow('workflow_plan_changed');
  expect(friends()).toEqual(saved);
 });
 it('引き当てた後に店の統括が変わっても、その店の行だけで終える',async()=>{
  item.raw.exec("INSERT INTO tenants(id,name) VALUES ('t2','別の統括');INSERT INTO friends(id,line_user_id) VALUES ('legacy','U1')");
  await expect(attempt(ensure,true)).rejects.toThrow('stopped');
  item.raw.exec("UPDATE line_accounts SET tenant_id='t2' WHERE id='a'");
  await expect(attempt(ensure)).resolves.toBe('legacy');
  expect(friends()).toMatchObject([{id:'legacy',line_account_id:'a'}]);
 });
 it('引き当てる前に店が別の統括へ移ったら、未割当の行に触れず自店の行を作る',async()=>{
  item.raw.exec("INSERT INTO tenants(id,name) VALUES ('t2','別の統括');INSERT INTO friends(id,line_user_id) VALUES ('legacy','U1')");
  await expect(attempt(async db=>{await getFriendByLineUserIdForAccount(db,'U1','a');throw new Error('stopped')})).rejects.toThrow('stopped');
  item.raw.exec("UPDATE line_accounts SET tenant_id='t2' WHERE id='a'");
  const id=await attempt(ensure);
  expect(id).not.toBe('legacy');
  expect(friends()).toEqual(expect.arrayContaining([expect.objectContaining({id:'legacy',line_account_id:null}),expect.objectContaining({id,line_account_id:'a'})]));
 });
 it('友だちを足した後の照会は、同じ処理の中でも足した行を見る',async()=>{
  const work=(stop:boolean)=>async(db:D1Database)=>{
   const id=await ensure(db);
   if(stop)throw new Error('stopped');
   return {id,applied:await updateFriendFollowStatus(db,'U1',false,'a','2026-12-23T11:00:00.000+09:00')};
  };
  await expect(attempt(work(true))).rejects.toThrow('stopped');
  const [saved]=friends();
  await expect(attempt(work(false))).resolves.toEqual({id:saved!.id,applied:true});
  expect(friends()).toMatchObject([{id:saved!.id,is_following:0}]);
 });
 it('別の店の同じ人の行は返さず、やり直しても触れない',async()=>{
  const other=await upsertFriend(item.db,{lineUserId:'U1',lineAccountId:'b'});
  const before=item.raw.prepare('SELECT * FROM friends WHERE id=?').get(other.id);
  await expect(attempt(block,true)).rejects.toThrow('stopped');
  await expect(attempt(block)).resolves.toEqual({friendId:null,applied:true});
  expect(item.raw.prepare('SELECT * FROM friends WHERE id=?').get(other.id)).toEqual(before);
  expect(friends()).toHaveLength(2);
 });
 it.each([['ブロック',block,0],['フォロー',follow,1]] as const)('登録済みの人の%sは、同じ行を1回だけ更新して終える',async(_name,work,following)=>{
  const known=await upsertFriend(item.db,{lineUserId:'U1',lineAccountId:'a',followOccurredAt:'2026-12-22T10:00:00.000+09:00'});
  await expect(attempt(work as (db:D1Database)=>Promise<unknown>,true)).rejects.toThrow('stopped');
  const saved=friends();
  const result=await attempt(work as (db:D1Database)=>Promise<unknown>);
  expect(result).toEqual(work===block?{friendId:known.id,applied:true}:known.id);
  expect(friends()).toEqual(saved);
  expect(saved).toMatchObject([{id:known.id,is_following:following,unfollow_count:following?0:1}]);
 });
 it('照会の結果は工程の記録に残さない',async()=>{
  await upsertFriend(item.db,{lineUserId:'U1',lineAccountId:'a',displayName:'花子'});
  await attempt(block);
  expect(steps().map(step=>step.step_key)).toEqual(['relation:sql:0']);
  expect(JSON.stringify(steps())).not.toContain('花子');
 });
 it.each([['ブロック',false],['フォロー',true]] as const)('変更行数にトリガーの分が混ざっても、反映した%sを反映済みと返す',async(_name,following)=>{
  await upsertFriend(item.db,{lineUserId:'U1',lineAccountId:'a',followOccurredAt:'2026-12-22T10:00:00.000+09:00'});
  const counted=new Proxy(item.db,{get(target,key){
   if(key!=='prepare')return Reflect.get(target,key);
   return(sql:string)=>({bind:(...args:unknown[])=>{
    const statement=target.prepare(sql).bind(...args);
    return {first:()=>statement.first(),run:async()=>{
     const result=await statement.run();
     return {...result,meta:{...result.meta,changes:result.meta.changes?result.meta.changes+2:0}};
    }};
   }});
  }});
  expect(await updateFriendFollowStatus(counted,'U1',following,'a',AT)).toBe(true);
  expect(await updateFriendFollowStatus(counted,'U1',following,'a','2026-12-21T10:00:00.000+09:00')).toBe(false);
 });
});

describe('友だちの追加が、同時に来た別の登録と衝突した時',()=>{
 /** 友だちの追加の直前に1回だけ、別の処理を割り込ませる DB。 */
 const racing=(work:()=>unknown)=>{
  let done=false;
  const real=item.db;
  item.db=new Proxy(real,{get(target,key){
   if(key!=='batch')return Reflect.get(target,key).bind(target);
   return async(statements:D1PreparedStatement[])=>{
    if(!done && item.raw.prepare("SELECT 1 FROM workflow_steps WHERE status='running' AND step_key='relation:sql:0' AND input_json LIKE '%INSERT INTO friends%'").get()){
     done=true;await work();
    }
    return target.batch(statements);
   };
  }});
  return real;
 };
 const step=(key:string)=>item.raw.prepare('SELECT status,result_json,error_code FROM workflow_steps WHERE step_key=?').get(`relation:${key}`) as {status:string;result_json:string|null;error_code:string|null};
 const register=(accountId:string)=>()=>upsertFriend(item.db,{lineUserId:'U1',lineAccountId:accountId});

 it.each([['フォロー',follow],['受信',ensure]] as const)('%sは、先に登録された自店の行を使ってその場で終える',async(_name,work)=>{
  racing(register('a'));
  const id=await attempt(work as (db:D1Database)=>Promise<string>);
  expect(friends()).toMatchObject([{id,line_account_id:'a',is_following:1}]);
  expect(step('sql:0')).toEqual({status:'succeeded',error_code:null,
   result_json:JSON.stringify({conflict:'friends.line_account_id, friends.line_platform_user_id'})});
 });
 it('衝突の後の更新まで終えて止まっても、やり直しで同じ行のまま終える',async()=>{
  racing(register('a'));
  const work=async(db:D1Database)=>{
   const id=await follow(db);
   await db.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES (?,?,'incoming','text','x','a')").bind(crypto.randomUUID(),id).run();
   return id;
  };
  await expect(attempt(work,true)).rejects.toThrow('stopped');
  const saved=friends();
  await expect(attempt(work)).resolves.toBe(saved[0]!.id);
  expect(friends()).toEqual(saved);
  expect(item.raw.prepare('SELECT friend_id FROM messages_log').all()).toEqual([{friend_id:saved[0]!.id}]);
 });
 it.each([
  ['行の ID の衝突の後に、友だちの更新が続いても','friends.id, friends.line_account_id',follow],
  ['会員番号の衝突の後に、友だちの更新が続いても','friends.line_account_id, friends.member_number',follow],
  ['同じ人の衝突の後に、友だちの登録ではない書込が続いても','friends.line_account_id, friends.line_platform_user_id',block],
 ] as const)('%s、失敗のまま残す',async(_name,columns,next)=>{
  await register('a')();
  item.raw.exec(`CREATE TRIGGER refused BEFORE INSERT ON friends BEGIN SELECT RAISE(ABORT,'UNIQUE constraint failed: ${columns}'); END`);
  await expect(attempt<unknown>(async db=>{
   await expect(db.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('x','U9','a')").run()).rejects.toThrow('UNIQUE');
   return next(db);
  })).rejects.toThrow('unfinished_step');
  expect(step('sql:0')).toMatchObject({status:'failed',result_json:null});
  expect(step('sql:1').status).toBe('succeeded');
 });
 it('衝突の直後に止まり、その行が消えても、やり直しで新しい行を足せる',async()=>{
  racing(async()=>{await register('a')()});
  await expect(attempt(db=>follow(new Proxy(db,{get(target,key){
   if(key!=='prepare')return Reflect.get(target,key);
   return(sql:string)=>{if(/^\s*UPDATE friends/.test(sql))throw new Error('stopped');return target.prepare(sql)};
  }})))).rejects.toThrow('stopped');
  expect(step('sql:0').status).toBe('failed');
  item.raw.exec('DELETE FROM friends');
  const id=await attempt(follow);
  expect(friends()).toMatchObject([{id,line_account_id:'a'}]);
 });
 it('衝突を失敗のまま残した記録も、やり直しで終えられる',async()=>{
  racing(register('a'));
  await expect(attempt(follow,true)).rejects.toThrow('stopped');
  item.raw.exec("UPDATE workflow_steps SET status='failed',result_json=NULL,error_code='processing_failed' WHERE step_key='relation:sql:0'");
  const saved=friends();
  await expect(attempt(follow)).resolves.toBe(saved[0]!.id);
  expect(friends()).toEqual(saved);
 });
 it.each([
  ['別の店の行との衝突',()=>item.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('other','U1','b');CREATE UNIQUE INDEX whole_user ON friends(line_platform_user_id)")],
  ['行の ID の衝突',()=>item.raw.exec("CREATE TRIGGER same_id BEFORE INSERT ON friends BEGIN SELECT RAISE(ABORT,'UNIQUE constraint failed: friends.id, friends.line_account_id'); END")],
  ['ほかの表の衝突',()=>item.raw.exec("CREATE TRIGGER other_table BEFORE INSERT ON friends BEGIN SELECT RAISE(ABORT,'UNIQUE constraint failed: chats.friend_id'); END")],
 ])('%sは失敗のままにし、別の店の行に触れない',async(_name,prepare)=>{
  prepare();
  const before=item.raw.prepare('SELECT * FROM friends').all();
  await expect(attempt(follow)).rejects.toThrow('UNIQUE constraint failed');
  expect(step('sql:0')).toMatchObject({status:'failed',result_json:null});
  expect(item.raw.prepare('SELECT * FROM friends').all()).toEqual(before);
 });
 it('D1 の前後に文が付くエラーも、同じ衝突として扱う',async()=>{
  const real=racing(register('a'));
  const raced=item.db;
  item.db=new Proxy(real,{get(target,key){
   if(key!=='batch')return Reflect.get(target,key).bind(target);
   return (statements:D1PreparedStatement[])=>raced.batch(statements).catch((error:Error)=>{throw new Error(`D1_ERROR: ${error.message}: SQLITE_CONSTRAINT`)});
  }});
  const id=await attempt(follow);
  expect(friends()).toMatchObject([{id,line_account_id:'a'}]);
 });
});
