import {beforeEach,afterEach,it,expect} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,grantStamps,setStampPin,offerStampReward,useStampReward,inspectStampWallet,reconcileStampVisit} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,receiptBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(async()=>{f=createTestD1({foreignKeys:true});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'shop','staff','1234');});
afterEach(()=>f.raw.close());
async function visitCard(count:number,slots:number){
 const c=await saveStampCard(f.db,tenant,{name:'来店カード',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,firstVisitBonus:count-1,slotCount:slots,rewards:[{id:'five',name:'5個',stamps:Math.min(5,slots)},{id:'goal',name:'ゴール',stamps:slots}]},rewardRule:'milestone'});
 f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','FIXTURE','shop');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);return c;
}
it('大量押印の途中に来店を取り消しても、完了と逆仕訳の間に権利を公開しない',async()=>{
 const c=await visitCard(80,1);await expect(reconcileStampVisit(f.db,'restaurant','visit')).rejects.toMatchObject({status:409});f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");
 const batch=f.db.batch.bind(f.db);let checked=false;
 f.db.batch=async<T>(statements:D1PreparedStatement[])=>{const r=await batch<T>(statements);
  if(!checked&&f.raw.prepare("SELECT 1 FROM visit_stamp_award_operations o JOIN visit_stamp_entries e ON e.id=o.source_entry_id WHERE o.operation_key='auto:restaurant:visit' AND o.status='completed' AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries inverse WHERE inverse.original_id=e.id)").get()){
   checked=true;await expect(stampWallet(f.db,c.id,'friend','shop')).rejects.toMatchObject({status:409});
   const issue=f.raw.prepare('SELECT id FROM visit_stamp_issued_cards WHERE progress=1 LIMIT 1').get() as {id:string};await expect(offerStampReward(f.db,c.id,'friend','shop','goal','private-gap',issue.id)).rejects.toMatchObject({status:409});
  }return r;};
 for(let i=0;i<20;i++){try{await reconcileStampVisit(f.db,'restaurant','visit');break;}catch(e){expect(e).toMatchObject({status:409});}}
 expect(checked).toBe(true);expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:0});
 f.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit'");for(let i=0;i<20;i++){try{await reconcileStampVisit(f.db,'restaurant','visit');break;}catch(e){expect(e).toMatchObject({status:409});}}
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:80});
});
it('PIN確認後に来店が取り消されても、使用の同じ取引で拒否する',async()=>{
 const c=await visitCard(6,20);await reconcileStampVisit(f.db,'restaurant','visit');const w=await stampWallet(f.db,c.id,'friend','shop');const offered=await offerStampReward(f.db,c.id,'friend','shop','five','use',w.issuedCardId);
 const batch=f.db.batch.bind(f.db);let calls=0;f.db.batch=async<T>(statements:D1PreparedStatement[])=>{calls++;if(calls===2)f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");return batch<T>(statements);};
 await expect(useStampReward(f.db,offered.id,'friend','shop','staff','1234')).rejects.toMatchObject({status:409});expect(f.raw.prepare('SELECT status FROM visit_stamp_redemptions WHERE id=?').get(offered.id)).toEqual({status:'offered'});
});
