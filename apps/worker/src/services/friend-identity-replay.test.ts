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
