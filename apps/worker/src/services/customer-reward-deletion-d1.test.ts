import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { conversions } from '../routes/conversions.js';
import { interceptCustomerDeletion } from '../test-utils/customer-deletion-interception.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setConversionApproval, previewAffiliateAccountSettlement, getConversionOfferActionPlan, closeAffiliateAccountSettlement, syncAffiliateConversionMileage, conversionOfferActionsLeft, deletedCustomerId, getOfferCapStatus } from '@line-crm/db';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { previewFriendBulkRun, startFriendBulkRun, processFriendBulkRun } from '../features/friends/friend-bulk-runs/index.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { all, ins, financialSnapshot, privateLeaks, rewardDeletionFixture, period } from '../test-utils/customer-reward-deletion-fixture.js';
let fixture: Awaited<ReturnType<typeof rewardDeletionFixture>>;
afterEach(async()=>{await fixture?.mf.dispose();});
const target={kind:'friend_data' as const,id:'buyer',friendId:'buyer',accountId:'acc1',lineUserId:'ERASE-ME-line'};
const remove=()=>deleteCustomerData({DB:fixture.db},target,'staff');
vi.mock('./affiliate-notifier.js',()=>({notifyAffiliateApproval:vi.fn(async()=>{})}));
describe('顧客削除後の報酬保持（実ローカルD1）',()=>{
 it('締め済み・取消・未締め・承認待ち・旧形式を保持し二度目も同じ、次の締めも同じ',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  const before=await financialSnapshot(db);const caps=await getOfferCapStatus(db,'off');const next=await previewAffiliateAccountSettlement(db,period);
  expect(await remove()).toMatchObject({replayed:false});
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await getOfferCapStatus(db,'off')).toEqual(caps);
  const keys=await all(db,"SELECT idempotency_key FROM conversion_events WHERE friend_id=?",deletedCustomerId('acc1'));
  expect(keys).toHaveLength(5);for(const row of keys)expect(row.idempotency_key).toMatch(/^deleted:/);
  expect(await remove()).toMatchObject({replayed:true});
  expect(await financialSnapshot(db)).toEqual(before);
  const after=await previewAffiliateAccountSettlement(db,period);
  expect(after).toEqual(next);
  expect(await db.prepare("SELECT id FROM friends WHERE id='buyer'").first()).toBeNull();
  expect(await privateLeaks(db)).toEqual([]);
  expect(await closeAffiliateAccountSettlement(db,{...period,actorId:'staff',expectedPreviewVersion:after.previewVersion,idempotencyKey:'close2',requestFingerprint:'f2'})).toMatchObject({kind:'created',totalAmount:next.totalAmount});
 },120000);
 it('削除後の承認は同じ500円で、顧客へのタグ・シナリオ・マイルの動作計画を返さない',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  await db.batch([
   db.prepare("INSERT INTO tags(id,name,line_account_id) VALUES('tag','印','acc1')"),
   db.prepare("INSERT INTO scenarios(id,name,trigger_type,is_active,line_account_id) VALUES('sc','案内','manual',1,'acc1')"),
   db.prepare("UPDATE affiliate_offers SET tag_id='tag',scenario_id='sc',reward_miles=50 WHERE id='off'"),
   db.prepare("UPDATE affiliate_offer_versions SET reward_miles=50 WHERE id='ov1'"),
  ]);
  await remove();
  const app=new Hono<Env>();
  app.use('*',async(c,next)=>{c.env={DB:db} as Env['Bindings'];c.set('staff',{id:'staff',name:'担当',role:'owner',tenantId:'t1',readOnly:false});await next();});
  app.route('/',conversions);
  const response=await app.request('/api/conversions/events/e_pending/approval',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:'approved',expectedStatus:'pending'})});
  expect(response.status,await response.text()).toBe(200);
  expect(await db.prepare("SELECT amount_minor FROM affiliate_reward_calculations WHERE conversion_event_id='e_pending'").first()).toEqual({amount_minor:500});
  expect(await getConversionOfferActionPlan(db,'e_pending')).toBeNull();
  expect(await conversionOfferActionsLeft(db,'e_pending')).toBe(false);
  await syncAffiliateConversionMileage(db,'e_pending','approved');
  expect(await db.prepare("SELECT subject_friend_id FROM engagement_events WHERE source_event_id='e_pending'").first()).toEqual({subject_friend_id:null});
  for(const t of ['friend_tags','friend_scenarios']) {
   const exists=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(t).first();
   if(exists)expect(await all(db,`SELECT * FROM ${t}`)).toEqual([]);
  }
  expect(await db.prepare('SELECT 1 FROM mileage_ledger WHERE beneficiary_friend_id=?').bind(deletedCustomerId('acc1')).first()).toBeNull();
 },120000);
 it('付替え先自体の削除を拒む',async()=>{
  fixture=await rewardDeletionFixture();await remove();
  const row=await fixture.db.prepare("SELECT id,line_user_id FROM friends WHERE line_account_id='acc1' AND is_hidden=1 AND is_following=0").first<{id:string;line_user_id:string}>();
  expect(row).not.toBeNull();
  await expect(deleteCustomerData({DB:fixture.db},{...target,id:row!.id,friendId:row!.id,lineUserId:row!.line_user_id},'staff')).rejects.toMatchObject({status:409});
 },120000);
 it('付替え先を一括操作の明示指定・全員選択から外す',async()=>{
  fixture=await rewardDeletionFixture();await remove();const {db}=fixture;
  const staff={id:'staff',name:'担当',role:'owner' as const,tenantId:'t1',readOnly:false};
  for(const id of [deletedCustomerId('acc1'),` ${deletedCustomerId('acc1')} `])await expect(previewFriendBulkRun(db,staff,{kind:'explicit',friendIds:[id]},{kind:'set_visibility',hidden:false})).rejects.toMatchObject({code:'internal_customer'});
  const hidden=await previewFriendBulkRun(db,staff,{kind:'conditions',conditions:{visibility:'hidden_only'}},{kind:'set_visibility',hidden:false});
  expect(hidden.targets).toEqual([]);
 },120000);
 it('付替え先の別店舗への衝突は全体を巻き戻す',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;const before=await financialSnapshot(db);
  await db.prepare("INSERT INTO friends(id,line_user_id,line_account_id,is_hidden,is_following) VALUES(?,?,'acc2',1,0)").bind(deletedCustomerId('acc1'),deletedCustomerId('acc1')).run();
  await expect(remove()).rejects.toMatchObject({status:503});
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await db.prepare("SELECT id FROM friends WHERE id='buyer'").first()).not.toBeNull();
 },120000);
 it('成果の別会社の所属は移さず巻き戻す',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  await db.prepare("INSERT INTO tenants(id,name) VALUES('t2','別会社')").run();
  await db.prepare("UPDATE conversion_events SET tenant_id='t2' WHERE id='e_pending'").run();
  const before=await financialSnapshot(db);
  await expect(remove()).rejects.toMatchObject({status:503});
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await db.prepare('SELECT id FROM friends WHERE id=?').bind(deletedCustomerId('acc1')).first()).toBeNull();
 },120000);
 it('同じ店の二人を消しても付替え先は一行で、他人の紹介者情報と金融行を維持する',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;const before=await financialSnapshot(db);
  const affiliate=await db.prepare("SELECT * FROM affiliates WHERE id='afA'").first();
  await remove();await deleteCustomerData({DB:db},{...target,id:'buyer2',friendId:'buyer2',lineUserId:'U-buyer2'},'staff');
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await db.prepare("SELECT * FROM affiliates WHERE id='afA'").first()).toEqual(affiliate);
  expect(await all(db,"SELECT id FROM friends WHERE id LIKE 'deleted-customer:%'")).toHaveLength(1);
 },120000);
 it('会社退会では付替え先と保持した金融記録も消える',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;await remove();
  await db.prepare("UPDATE tenants SET plan_status='canceled',retention_anchor_at='2026-01-01T00:00:00.000Z' WHERE id='t1'").run();
  const result=await processTenantDataPurge({DB:db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:'2026-12-30T00:00:00.000Z'});
  expect(result.failedTenants).toBe(0);expect(result.completed).toBe(1);
  expect(await db.prepare('SELECT id FROM friends WHERE id=?').bind(deletedCustomerId('acc1')).first()).toBeNull();
  for(const table of ['conversion_events','affiliate_reward_entries','affiliate_reward_calculations','conversion_event_reversals'])expect(await all(db,`SELECT * FROM ${table}`)).toEqual([]);
 },180000);

 it('末尾の失敗なら付替えと匿名化も元へ戻り、再試行で一度だけ消す',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;const before=await financialSnapshot(db);
  const failing=interceptCustomerDeletion(db,async()=>{},true);
  await expect(deleteCustomerData({DB:failing},target,'staff')).rejects.toMatchObject({status:503});
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await db.prepare('SELECT id FROM friends WHERE id=?').bind(deletedCustomerId('acc1')).first()).toBeNull();
  expect(await db.prepare("SELECT metadata FROM conversion_events WHERE id='e_pending'").first()).toMatchObject({metadata:expect.stringContaining('ERASE-ME-')});
  await remove();expect(await financialSnapshot(db)).toEqual(before);expect(await privateLeaks(db)).toEqual([]);
 },120000);
 it.each(['追加','個人項目の変更'] as const)('削除直前の%sを検出して全体を戻し、再試行で消す',async(kind)=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  const changing=interceptCustomerDeletion(db,async()=>{
   if(kind==='追加') {
    await db.prepare("INSERT INTO conversion_events(id,conversion_point_id,friend_id,tenant_id,metadata) VALUES('late','cp','buyer','t1','{\"name\":\"ERASE-ME-late\"}')").run();
    // 広告の控えが先に整理されても、成果自身の追加を検出する。
    await db.prepare("DELETE FROM ad_conversion_event_accounts WHERE conversion_event_id='late'").run();
   }
   else await db.prepare("UPDATE conversion_events SET metadata='{\"name\":\"ERASE-ME-changed\"}' WHERE id='e_pending'").run();
  });
  await expect(deleteCustomerData({DB:changing},target,'staff')).rejects.toMatchObject({status:503});
  expect(await db.prepare("SELECT id FROM friends WHERE id='buyer'").first()).not.toBeNull();
  expect(await db.prepare('SELECT id FROM friends WHERE id=?').bind(deletedCustomerId('acc1')).first()).toBeNull();
  await remove();expect(await privateLeaks(db)).toEqual([]);
  if(kind==='追加')expect(await db.prepare("SELECT friend_id FROM conversion_events WHERE id='late'").first()).toEqual({friend_id:deletedCustomerId('acc1')});
 },120000);

 it('別店舗・別会社の友だちと成果には触れない',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  await ins(db,'tenants',{id:'t2',name:'別会社'});
  await ins(db,'line_accounts',{id:'acc3',name:'別店',channel_id:'other',channel_access_token:'x',channel_secret:'x',tenant_id:'t2'});
  for(const [account,tenant] of [['acc2','t1'],['acc3','t2']]){
   await ins(db,'friends',{id:account,line_user_id:'KEEP-ME-'+account,display_name:'KEEP-ME-name',line_account_id:account});
   await ins(db,'conversion_points',{id:account,name:'KEEP-ME-point',event_type:'purchase',line_account_id:account,tenant_id:tenant});
   await ins(db,'conversion_events',{id:account,conversion_point_id:account,friend_id:account,tenant_id:tenant,metadata:'{"name":"KEEP-ME-person"}'});
  }
  const before=await all(db,"SELECT * FROM conversion_events WHERE id IN ('acc2','acc3') ORDER BY id");
  const friends=await all(db,"SELECT * FROM friends WHERE id IN ('acc2','acc3') ORDER BY id");
  await remove();
  expect(await all(db,"SELECT * FROM conversion_events WHERE id IN ('acc2','acc3') ORDER BY id")).toEqual(before);
  expect(await all(db,"SELECT * FROM friends WHERE id IN ('acc2','acc3') ORDER BY id")).toEqual(friends);
 },120000);

 it('開始済みの一括処理でも付替え先への操作を拒む',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;await remove();
  const staff={id:'staff',name:'担当',role:'owner' as const,tenantId:'t1',readOnly:false};
  const {run}=await startFriendBulkRun(db,staff,{selection:{kind:'explicit',friendIds:['buyer2']},operation:{kind:'set_visibility',hidden:false},idempotencyKey:crypto.randomUUID()});
  await db.prepare('UPDATE friend_bulk_run_items SET friend_id=? WHERE run_id=?').bind(deletedCustomerId('acc1'),run.id).run();
  await processFriendBulkRun(db,run.id);
  expect(await db.prepare('SELECT is_hidden FROM friends WHERE id=?').bind(deletedCustomerId('acc1')).first()).toEqual({is_hidden:1});
  expect(await db.prepare('SELECT status FROM friend_bulk_run_items WHERE run_id=?').bind(run.id).first()).toEqual({status:'permanent_failure'});
 },120000);

 it.each(['追加','解除'] as const)('紹介者本人かの判定後の%sは区分を読み直してやり直す',async(kind)=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  const insert=()=>ins(db,'affiliates',{id:'temporary-affiliate',name:'作り物',code:'temporary',tenant_id:'t1',line_account_id:'acc1',friend_id:'buyer'});
  if(kind==='解除')await insert();
  const before=await financialSnapshot(db);
  const changing=new Proxy(db,{get(native,key){
   if(key==='prepare')return (sql:string)=>{
    const statement=native.prepare(sql);
    if(sql!=='SELECT 1 FROM affiliates WHERE friend_id=? LIMIT 1')return statement;
    return new Proxy(statement,{get(st,method){
     if(method==='bind')return (...values:unknown[])=>{
      const bound=st.bind(...values);
      return new Proxy(bound,{get(query,operation){
       if(operation==='first')return async()=>{const result=await query.first();if(kind==='追加')await insert();else await db.prepare("DELETE FROM affiliates WHERE id='temporary-affiliate'").run();return result;};
       return Reflect.get(query,operation);
      }});
     };
     return Reflect.get(st,method);
    }});
   };
   return Reflect.get(native,key);
  }});
  await expect(deleteCustomerData({DB:changing},target,'staff')).rejects.toMatchObject({status:503});
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await db.prepare("SELECT id FROM friends WHERE id='buyer'").first()).not.toBeNull();
 },120000);

});
