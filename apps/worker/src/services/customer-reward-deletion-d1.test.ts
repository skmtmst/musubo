import { afterEach, describe, expect, it } from 'vitest';
import { setConversionApproval, previewAffiliateAccountSettlement, getConversionOfferActionPlan } from '@line-crm/db';
import { deleteCustomerData } from './customer-data-deletion.js';
import { all, financialSnapshot, privateLeaks, rewardDeletionFixture, period } from './customer-reward-deletion-fixture.js';
let fixture: Awaited<ReturnType<typeof rewardDeletionFixture>>;
afterEach(async()=>{await fixture?.mf.dispose();});
const target={kind:'friend_data' as const,id:'buyer',friendId:'buyer',accountId:'acc1',lineUserId:'U-buyer'};
const remove=()=>deleteCustomerData({DB:fixture.db},target,'staff');
describe('顧客削除後の報酬保持（実ローカルD1）',()=>{
 it('締め済み・取消・未締め・承認待ち・旧形式を保持し二度目も同じ、次の締めも同じ',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  const before=await financialSnapshot(db);const next=await previewAffiliateAccountSettlement(db,period);
  expect(await remove()).toMatchObject({replayed:false});
  expect(await financialSnapshot(db)).toEqual(before);
  expect(await remove()).toMatchObject({replayed:true});
  expect(await financialSnapshot(db)).toEqual(before);
  const after=await previewAffiliateAccountSettlement(db,period);
  expect(after).toEqual(next);
  expect(await db.prepare("SELECT id FROM friends WHERE id='buyer'").first()).toBeNull();
  expect(await privateLeaks(db)).toEqual([]);
 },120000);
 it('削除後の承認は同じ500円で、顧客へのタグ・シナリオ・マイルの動作計画を返さない',async()=>{
  fixture=await rewardDeletionFixture();const {db}=fixture;
  await remove();
  expect(await setConversionApproval(db,'e_pending','approved')).toBe(true);
  expect(await db.prepare("SELECT amount_minor FROM affiliate_reward_calculations WHERE conversion_event_id='e_pending'").first()).toEqual({amount_minor:500});
  expect(await getConversionOfferActionPlan(db,'e_pending')).toBeNull();
  for(const t of ['friend_tags','friend_scenarios','mileage_ledger']) {
   const exists=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(t).first();
   if(exists)expect(await all(db,`SELECT * FROM ${t}`)).toEqual([]);
  }
 },120000);
 it('付替え先自体の削除を拒む',async()=>{
  fixture=await rewardDeletionFixture();await remove();
  const row=await fixture.db.prepare("SELECT id,line_user_id FROM friends WHERE line_account_id='acc1' AND is_hidden=1 AND is_following=0").first<{id:string;line_user_id:string}>();
  expect(row).not.toBeNull();
  await expect(deleteCustomerData({DB:fixture.db},{...target,id:row!.id,friendId:row!.id,lineUserId:row!.line_user_id},'staff')).rejects.toMatchObject({status:409});
 },120000);
});
