import {expect,it,vi} from 'vitest';
import {fixture,call,buildApp,gapCall,readPaymentRow as payment,readResRow as reservation,sendWebhook} from './review-fixture.js';
import {expireRestaurantHolds} from '../../services/restaurant-booking.js';
const patch=(body:Record<string,unknown>,id='res')=>gapCall(buildApp(),'/api/restaurant-test/reservations/'+id+'?account_id=a','PATCH',{expectedVersion:reservation(id).customer_version,...body},'change-'+id);
const state=()=>fixture().raw.prepare("SELECT status,table_id,guest_count,starts_at,ends_at,course_id,hold_expires_at FROM rt_reservations WHERE id='res'").get();
async function checkout(){expect((await call('/reservations/res/checkout',{expectedVersion:reservation().confirmation_revision,policyAccepted:true})).status).toBe(201);}
async function paid(){await checkout();expect((await sendWebhook()).status).toBe(200);}
async function terminal(kind:string){
 if(kind==='cancelled'){await checkout();expect((await patch({status:'cancelled',cancellationReason:'仮取消'})).status).toBe(200);}
 if(kind==='expired'){await checkout();fixture().raw.exec("UPDATE rt_reservations SET hold_expires_at='2020-01-01' WHERE id='res'");await expireRestaurantHolds(fixture().db,new Date().toISOString(),'store');}
 if(kind==='retained'){
  const start=new Date(Date.now()+3600000).toISOString(),end=new Date(Date.now()+10800000).toISOString();
  fixture().raw.prepare("UPDATE rt_reservations SET starts_at=?,ends_at=? WHERE id='res'").run(start,end);await paid();
  expect((await call('/'+payment().id+'/cancel',{expectedVersion:payment().version,kind:'customer'},'cancel')).status).toBe(200);
 }
 if(kind==='refunded'){
  await paid();expect((await call('/'+payment().id+'/cancel',{expectedVersion:payment().version,kind:'store'},'cancel')).status).toBe(200);
  expect((await call('/'+payment().id+'/refund',{expectedVersion:payment().version,reason:'店都合',confirmed:true,confirmedIrreversible:true},'refund')).status).toBe(200);
 }
 expect(payment().status).toBe(kind);
}
it('R5 経路1 未入金の取消を仮押さえに戻して別卓・別人数を取れない。正規客の配席は妨げない',async()=>{
 await terminal('cancelled');const before=state();
 const r=await patch({status:'pending',tableId:'table2',guestCount:4});expect(r.status,await r.clone().text()).toBe(409);
 expect(await r.json()).toMatchObject({code:'restaurant_payment_operation_required'});expect(state()).toEqual(before);expect(payment().status).toBe('cancelled');
 fixture().raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('res2','store','manual','別の組',4,'2027-12-25T10:00:00.000Z','2027-12-25T12:00:00.000Z','confirmed')");
 expect((await patch({tableId:'table2'},'res2')).status).toBe(200);
});
it('R5 経路2 全額返金済み予約を期限なし仮押さえに戻して別卓を塞げない',async()=>{
 await terminal('refunded');const before=state();expect(before).toMatchObject({status:'cancelled',hold_expires_at:null});
 expect((await patch({status:'pending',tableId:'table2'})).status).toBe(409);expect(state()).toEqual(before);
 expect(payment()).toMatchObject({status:'refunded',refunded_amount:2520});
 await sendWebhook('evt_duplicate_after_refund');expect(state()).toEqual(before);expect(payment().status).toBe('refunded');
});
it('R5 経路3 入金確定済みを仮押さえに下げられず、正常な席替えは継続できる',async()=>{
 await paid();const before=state();expect((await patch({status:'pending'})).status).toBe(409);expect(state()).toEqual(before);expect(payment().status).toBe('paid');
 expect((await patch({tableId:'table2'})).status).toBe(200);expect(reservation().status).toBe('confirmed');
});
it.each(['cancelled','refunded','paid'])('R5 SQL 経路の%sも直接の仮押さえ復活・降格を拒否する',async kind=>{
 if(kind==='paid')await paid();else await terminal(kind);const before=state();
 expect(()=>fixture().raw.exec("UPDATE rt_reservations SET "+(kind==='paid'?"status='pending'":"status='pending',table_id='table2',guest_count=4")+" WHERE id='res'")).toThrow('restaurant_payment_operation_required');expect(state()).toEqual(before);
});
it.each(['cancelled','expired','refunded','retained'])('R5 終了した%sは状態を変えなくても卓・人数・日時・コースを変更できない',async kind=>{
 await terminal(kind);const before=state();
 expect((await patch({tableId:'table2',guestCount:3})).status).toBe(409);expect(state()).toEqual(before);
 for(const field of ["table_id='table2'","guest_count=3","starts_at='2028-01-01'","ends_at='2028-01-02'","course_id=NULL","status='pending'"]){
  expect(()=>fixture().raw.exec('UPDATE rt_reservations SET '+field+" WHERE id='res'")).toThrow('restaurant_payment_operation_required');
 }
 expect(state()).toEqual(before);
});
it('R5 APIは不正な降格を更新batchより前に拒否し、予約の作り直しを案内する',async()=>{
 await paid();const batch=vi.spyOn(fixture().db,'batch');const r=await patch({status:'pending'});
 expect(r.status).toBe(409);expect(await r.json()).toMatchObject({code:'restaurant_payment_operation_required',error:expect.stringContaining('新しい予約')});expect(batch).not.toHaveBeenCalled();
});
it.each(['unpaid','pending'])('R5 正常な%s・仮押さえ中の同じ状態とメモ更新は許可する',async kind=>{
 if(kind==='unpaid'){vi.mocked(fetch).mockRejectedValueOnce(new Error('fixture_timeout'));expect((await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true})).status).toBe(409);}else await checkout();
 expect(payment().status).toBe(kind);expect((await patch({status:'pending',note:'受付のメモ'})).status).toBe(200);expect(reservation().status).toBe('pending');
});
