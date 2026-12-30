import { afterEach, expect, it, vi } from 'vitest';
import { setConversionApproval, createAffiliate, getAffiliates, getAffiliateById, updateAffiliate, getAffiliateByFriendId, createAffiliateLink, saveAffiliateBankProfile, previewAffiliateAccountSettlement } from '@line-crm/db';
import { deleteCustomerData } from './customer-data-deletion.js';
import { rewardDeletionFixture, ins, all, period } from '../test-utils/customer-reward-deletion-fixture.js';
vi.mock('./affiliate-notifier.js',()=>({notifyAffiliateApproval:vi.fn(async()=>{})}));
let fixture:Awaited<ReturnType<typeof rewardDeletionFixture>>;
afterEach(async()=>{await fixture?.mf.dispose();});
async function remove(id:string){
 const friend=await fixture.db.prepare('SELECT line_account_id,line_platform_user_id FROM friends WHERE id=?').bind(id).first<{line_account_id:string;line_platform_user_id:string}>();
 await expect(deleteCustomerData({DB:fixture.db},{kind:'friend_data',id,friendId:id,accountId:friend!.line_account_id,lineUserId:friend!.line_platform_user_id},'staff')).resolves.toMatchObject({deleted:true});
}
for(const customerFirst of [true,false])it(`紹介者とお客さまを${customerFirst?'顧客から':'紹介者から'}消しても金額と旧形式の成果を残す`,async()=>{
 fixture=await rewardDeletionFixture();const {db}=fixture;
 await ins(db,'friends',{id:'partnerB',line_user_id:'U-partnerB',line_account_id:'acc1'});
 await db.prepare("UPDATE affiliates SET friend_id='partnerB' WHERE id='afB'").run();
 const money=await all(db,'SELECT id,amount_minor FROM affiliate_reward_entries ORDER BY id');
 const before=await previewAffiliateAccountSettlement(db,period);
 if(customerFirst)await remove('buyer');
 await remove('partner');await remove('partnerB');
 if(!customerFirst)await remove('buyer');
 expect(await all(db,'SELECT id,amount_minor FROM affiliate_reward_entries ORDER BY id')).toEqual(money);
 expect((await previewAffiliateAccountSettlement(db,period)).totalAmount).toBe(before.totalAmount);
 expect(await db.prepare("SELECT affiliate_id FROM conversion_events WHERE id='e_codeonly'").first()).toEqual({affiliate_id:'afB'});
 expect(await db.prepare("SELECT friend_id,name,code,email,is_active FROM affiliates WHERE id='afA'").first()).toEqual({friend_id:null,name:'削除済みの紹介者',code:'deleted-affiliate:afA',email:null,is_active:0});
 expect(await getAffiliates(db)).toEqual([]);
 expect(await getAffiliateById(db,'afA')).toBeNull();
 expect(await getAffiliateByFriendId(db,'partner')).toBeNull();
 await expect(saveAffiliateBankProfile(db,{tenantId:'t1',lineAccountId:'acc1',affiliateId:'afA',bankCode:'0001',bankName:'銀行',branchCode:'001',branchName:'本店',accountType:'ordinary',encryptedAccountNumber:'secret',accountLast4:'1234',accountHolderName:'復活',accountFingerprint:'f',expectedVersion:0,idempotencyKey:'bank-key',requestFingerprint:'request'})).rejects.toThrow();
 expect(await all(db,"SELECT * FROM affiliate_bank_profiles WHERE affiliate_id='afA'")).toEqual([]);
 expect(await updateAffiliate(db,'afA',{name:'復活',is_active:1})).toBeNull();
 await expect(createAffiliateLink(db,{affiliateId:'afA',lineAccountId:'acc1'})).rejects.toThrow();
 expect(await deleteCustomerData({DB:db},{kind:'friend_data',id:'partner',friendId:'partner',accountId:'acc1',lineUserId:'U-partner'},'staff')).toMatchObject({replayed:true});
},120000);

for(const customerFirst of [true,false])it(`別店舗の顧客と紹介者の削除順序（顧客先=${customerFirst}）`,async()=>{
 fixture=await rewardDeletionFixture();const {db}=fixture;
 await db.batch([db.prepare("UPDATE friends SET line_account_id='acc2' WHERE id='buyer2'"),db.prepare("UPDATE conversion_points SET line_account_id=NULL WHERE id='cp'")]);
 const money=await all(db,'SELECT id,amount_minor FROM affiliate_reward_entries ORDER BY id');
 if(customerFirst)await remove('buyer2');
 await remove('partner');
 if(!customerFirst)await remove('buyer2');
 expect(await all(db,'SELECT id,amount_minor FROM affiliate_reward_entries ORDER BY id')).toEqual(money);
 expect(await db.prepare("SELECT affiliate_id FROM conversion_events WHERE id='e_other'").first()).toEqual({affiliate_id:'afA'});
 expect(await db.prepare("SELECT id FROM affiliates WHERE id='afB' AND code='codeB'").first()).toEqual({id:'afB'});
},120000);

it('紹介者を消した後も承認待ちの額と予約接頭辞の拒否を保つ',async()=>{
 fixture=await rewardDeletionFixture();const {db}=fixture;
 await remove('partner');
 await setConversionApproval(db,'e_pending','approved');
 expect(await db.prepare("SELECT amount_minor FROM affiliate_reward_calculations WHERE conversion_event_id='e_pending'").first()).toEqual({amount_minor:500});
 await expect(createAffiliate(db,{tenantId:'t1',lineAccountId:'acc1',name:'入力',code:'deleted-affiliate:manual'})).rejects.toThrow('affiliate_code_reserved');
},120000);
it('読取直後に匿名化されてもリンクを追加しない',async()=>{
 fixture=await rewardDeletionFixture();const {db}=fixture;
 const before=await all(db,'SELECT id FROM affiliate_links ORDER BY id');
 const guarded=new Proxy(db,{get(target,key){
  if(key==='prepare')return (sql:string)=>{
   const wrap=(statement:D1PreparedStatement):D1PreparedStatement=>new Proxy(statement,{get(row,method){
    if(method==='bind')return (...values:unknown[])=>wrap(row.bind(...values));
    if(method==='first' && sql.startsWith('SELECT line_account_id FROM affiliates'))return async()=>{
     const found=await row.first();
     await db.prepare("UPDATE affiliates SET code='deleted-affiliate:afA',friend_id=NULL,is_active=0 WHERE id='afA'").run();return found;
    };
    const value=Reflect.get(row,method);return typeof value==='function'?value.bind(row):value;
   }});
   return wrap(target.prepare(sql));
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await expect(createAffiliateLink(guarded,{affiliateId:'afA',lineAccountId:'acc1',label:'保存しない'})).rejects.toThrow();
 expect(await all(db,'SELECT id FROM affiliate_links ORDER BY id')).toEqual(before);
},120000);
