import {requireRestaurantPaymentTest} from './actions.js';
import {expect,it,vi} from 'vitest';
import {fixture,call,buildApp,readPaymentRow as payment,readResRow as reservation,sendWebhook,deleteCustomerData,gapCall,gapOwner,baseEnv} from './review-fixture.js';
import {recoverRestaurantPayments} from './recovery.js';
import type {AuthenticatedStaff} from '../../middleware/auth/principal/auth.js';
const deletion=()=>deleteCustomerData({DB:fixture().db},{kind:'friend_data',id:'f',friendId:'f',accountId:'a',lineUserId:'Uf'},'o');
const refundBody=()=>({expectedVersion:payment().version,reason:'返金の確認',confirmed:true,confirmedIrreversible:true});
async function paid(){expect((await call('/reservations/res/checkout',{expectedVersion:reservation().confirmation_revision,policyAccepted:true})).status).toBe(201);expect((await sendWebhook()).status).toBe(200);}
async function cancel(){await paid();expect((await call('/'+payment().id+'/cancel',{expectedVersion:payment().version,kind:'store'},'cancel')).status).toBe(200);}
function admin(id:string,scoped=false):AuthenticatedStaff{
 fixture().raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,access_level,is_active) VALUES(?,?,'admin',?,'t',?,'full',1)").run(id,id,'fixture-'+id,scoped?'accounts':'all');
 if(scoped)fixture().raw.prepare("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES(?,'a','2026-12-21')").run(id);
 return {...gapOwner,id,name:id,role:'admin'};
}
it('R1 来店・精算完了後は削除でき、会計額を残して台帳と工程を匿名化しAPIから隠す',async()=>{
 await paid();fixture().raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='res'");
 expect((await call('/'+payment().id+'/onsite',{expectedVersion:payment().version},'onsite')).status).toBe(200);
 const id=payment().id;expect(await deletion()).toMatchObject({deleted:true});
 expect(payment()).toMatchObject({status:'paid',amount_total:8400,onsite_paid:5880,friend_id:'deleted:'+id});expect(payment().customer_redacted_at).toBeTruthy();
 expect((await call('/'+id,undefined,'read','GET')).status).toBe(404);
 expect(fixture().raw.prepare("SELECT customer_anonymized,line_uid,customer_name FROM rt_reservations WHERE id='res'").get()).toEqual({customer_anonymized:1,line_uid:null,customer_name:'削除済みのお客さま'});
 expect(fixture().raw.prepare("SELECT id FROM friends WHERE id='f'").get()).toBeUndefined();
});
it('R1 返金後の削除は自由記述を消し、金額・返金額・状態の変更を許さない',async()=>{
 await cancel();expect((await call('/'+payment().id+'/refund',{...refundBody(),reason:'連絡先を含む自由記述'},'refund')).status).toBe(200);
 const id=payment().id;expect(await deletion()).toMatchObject({deleted:true});
 expect(payment()).toMatchObject({status:'refunded',refunded_amount:2520,request_json:'{"redacted":true}'});expect(payment().customer_redacted_at).toBeTruthy();
 expect((await call('/'+id,undefined,'read','GET')).status).toBe(404);
 const ops=fixture().raw.prepare("SELECT request_json FROM booking_stripe_test_operations WHERE target_id=?").all(id) as {request_json:string}[];
 expect(ops.every(o=>!o.request_json.includes('自由記述'))).toBe(true);
 for(const update of ["deposit_amount=2521","status='paid'","customer_redacted_at=NULL","friend_id='f'"])expect(()=>fixture().raw.exec('UPDATE restaurant_reservation_payments SET '+update)).toThrow();
});
it.each(['pending','refund_required','paid'])('R1 未完了の%sは503ではなく409で削除を止める',async state=>{
 if(state==='pending')await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true});else if(state==='refund_required')await cancel();else await paid();
 await expect(deletion()).rejects.toMatchObject({status:409,code:'deletion_restaurant_payment_pending'});
 expect(payment().customer_redacted_at).toBeNull();expect(fixture().raw.prepare("SELECT id FROM friends WHERE id='f'").get()).toBeTruthy();
});
it('R2 入金確定後の未配席への割当・席替えは可能で、金額や日時は変更できない',async()=>{
 fixture().raw.exec("UPDATE rt_reservations SET table_id=NULL WHERE id='res'");await paid();
 for(const tableId of ['table','table2']){
  const r=await gapCall(buildApp(),'/api/restaurant-test/reservations/res?account_id=a','PATCH',{expectedVersion:reservation().customer_version,tableId},'assign-'+tableId);
  expect(r.status,await r.clone().text()).toBe(200);expect(reservation().table_id).toBe(tableId);
 }
 expect(payment()).toMatchObject({amount_total:8400,deposit_amount:2520,status:'paid'});
 expect(()=>fixture().raw.exec("UPDATE rt_reservations SET guest_count=3 WHERE id='res'")).toThrow('restaurant_payment_operation_required');
});
it.each(['cancelled','no_show'])('R2 旧予約APIの%sは未処理500ではなく409にする',async status=>{
 await paid();const r=await gapCall(buildApp(),'/api/restaurant-test/reservations/res?account_id=a','PATCH',{expectedVersion:reservation().customer_version,status,...(status==='cancelled'?{cancellationReason:'電話で連絡'}:{})},'cancel-old');
 expect(r.status,await r.clone().text()).toBe(409);expect(await r.json()).toMatchObject({code:'restaurant_payment_operation_required'});expect(payment().status).toBe('paid');
});
it('R2 既存の来店APIの無断も409を返し、支払い待ちの卓変更は禁止する',async()=>{
 await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true});expect(()=>fixture().raw.exec("UPDATE rt_reservations SET table_id='table2' WHERE id='res'")).toThrow('restaurant_payment_operation_required');await sendWebhook();
 const r=await gapCall(buildApp(),'/api/restaurant-test/reservations/res/attendance?account_id=a','POST',{action:'no_show',expectedVersion:reservation().customer_version,requestId:'fixture-no-show'},'no-show');
 expect(r.status,await r.clone().text()).toBe(409);expect(await r.json()).toMatchObject({code:'restaurant_payment_operation_required'});
});
it('R3 担当外になった管理者の回復は未送信行を作らず、現役オーナーは返金できる',async()=>{
 const a=admin('adminA',true);expect((await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true},'checkout','POST','a',a)).status).toBe(201);await sendWebhook();
 fixture().raw.exec("DELETE FROM staff_account_scopes WHERE staff_id='adminA'");await call('/'+payment().id+'/cancel',{expectedVersion:payment().version,kind:'store'},'cancel');
 await recoverRestaurantPayments(fixture().db,baseEnv as never);
 expect(fixture().raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").all()).toEqual([]);
 expect((await call('/'+payment().id+'/refund',refundBody(),'owner-refund')).status).toBe(200);expect(payment().status).toBe('refunded');
});
it('R3 失敗返金の担当者が退職しても現在のオーナーの権限で再発行する',async()=>{
 await cancel();const a=admin('adminB');const original=vi.mocked(fetch).getMockImplementation()!;let failed:Record<string,unknown>;
 vi.mocked(fetch).mockImplementation(async(url,init)=>{const r=await original(url,init);if(String(url).endsWith('/refunds')){failed={...await r.json() as Record<string,unknown>,status:'failed'};return Response.json(failed);}return r;});
 expect((await call('/'+payment().id+'/refund',refundBody(),'failed-refund','POST','a',a)).status).toBe(200);
 fixture().raw.exec("UPDATE staff_members SET is_active=0 WHERE id='adminB'");
 vi.mocked(fetch).mockImplementation(async(url,init)=>init?.method==='GET'?Response.json(failed):original(url,init));
 expect((await call('/'+payment().id+'/refund',refundBody(),'owner-retry')).status).toBe(200);expect(payment().status).toBe('refunded');
});
it.each([false,true])('R3 未送信の幽霊行（checkpoint=%s）も送信証拠が無い場合だけ現役オーナーが引き継ぐ',async checkpoint=>{
 await cancel();const p=payment();
 fixture().raw.prepare(`INSERT INTO booking_stripe_test_operations(id,line_account_id,tenant_id,friend_id,connected_account,connection_identity,kind,target_id,economic_key,request_key,request_json,amount,created_at,updated_at) VALUES('ghost','a','t','f','acct_fixture','2026-12-21','refund',?,'ghost','old','{"actorId":"former","actorLabel":"former","targetType":"restaurant_payment"}',2520,'2026-12-21','2026-12-21')`).run(p.id);
 if(checkpoint)fixture().raw.exec(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,attempt_count,max_attempts,retry_key,input_json,created_at,updated_at) VALUES('line:a','booking_stripe_test','ghost','execute','exhausted',0,1,'ghost-key','{}',0,0)`);
 expect((await call('/'+p.id+'/refund',refundBody(),'owner-reclaim')).status).toBe(200);expect(payment().status).toBe('refunded');
 expect(fixture().raw.prepare("SELECT active_slot,status FROM booking_stripe_test_operations WHERE id='ghost'").get()).toEqual({active_slot:0,status:'canceled'});
});
it.each(['false',undefined])('R4 飲食店の旗だけOFF（%s）でも外部送信しない',async value=>{
 expect((await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true},'request','POST','a',gapOwner,{...baseEnv,RESTAURANT_TEST_ENABLED:value})).status).toBe(503);expect(fetch).not.toHaveBeenCalled();
});
it('R4 非飲食店は見積・取得・変更も404、選択済み飲食店スタイルならパックなしでも利用可能',async()=>{
 fixture().raw.exec("UPDATE tenants SET feature_packs='[]' WHERE id='t'");
 expect((await call('/reservations/res/quote',undefined,'q','GET')).status).toBe(404);
 expect((await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true})).status).toBe(404);expect(fetch).not.toHaveBeenCalled();
 fixture().raw.exec("INSERT INTO account_styles(line_account_id,style,selection_mode,selected_at,updated_at) VALUES('a','restaurant','configured','2026-12-21','2026-12-21')");
 expect((await call('/reservations/res/quote',undefined,'q','GET')).status).toBe(200);
});
it('R1 匿名化の例外で金額や状態を変えることはできず、並行する未返金化も409で止める',async()=>{
 await paid();fixture().raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='res'");await call('/'+payment().id+'/onsite',{expectedVersion:payment().version},'onsite');
 expect(()=>fixture().raw.exec("UPDATE restaurant_reservation_payments SET customer_redacted_at='2026-12-22',status='refunded',refunded_amount=2520")).toThrow('restaurant_payment_snapshot_frozen');
 const db=fixture().db,batch=db.batch.bind(db);let injected=false;
 vi.spyOn(db,'batch').mockImplementation(async statements=>{
  if(!injected&&statements.some(s=>String((s as unknown as {sql:string}).sql).includes('PRAGMA defer_foreign_keys'))){injected=true;fixture().raw.exec("UPDATE restaurant_reservation_payments SET status='refund_required'");}
  return batch(statements);
 });
 await expect(deletion()).rejects.toMatchObject({status:409,code:'deletion_restaurant_payment_pending'});expect(injected).toBe(true);
 expect(payment().customer_redacted_at).toBeNull();expect(fixture().raw.prepare("SELECT customer_anonymized FROM rt_reservations WHERE id='res'").get()).toEqual({customer_anonymized:0});
});
it('R3 確認と保存の間に担当スコープが変わっても、未送信行を残さない',async()=>{
 await cancel();const a=admin('race-admin',true),db=fixture().db,batch=db.batch.bind(db);let injected=false;
 vi.spyOn(db,'batch').mockImplementation(async statements=>{
  if(!injected&&statements.some(s=>String((s as unknown as {sql:string}).sql).includes('INSERT INTO booking_stripe_test_operations'))){injected=true;fixture().raw.exec("DELETE FROM staff_account_scopes WHERE staff_id='race-admin'");}
  return batch(statements);
 });
 expect((await call('/'+payment().id+'/refund',refundBody(),'race-refund','POST','a',a)).status).toBe(409);
 expect(injected).toBe(true);expect(fixture().raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").all()).toEqual([]);expect(fetch).toHaveBeenCalledTimes(2);
});
it.each(['attempt','unknown','provider'])('R3 送信の可能性がある%sの行は新しい返金へ作り直さない',async kind=>{
 await cancel();const p=payment();
 fixture().raw.prepare(`INSERT INTO booking_stripe_test_operations(id,line_account_id,tenant_id,friend_id,connected_account,connection_identity,kind,target_id,economic_key,request_key,request_json,amount,created_at,updated_at,provider_object_id) VALUES('ghost','a','t','f','acct_fixture','2026-12-21','refund',?,'ghost','old','{"actorId":"former","targetType":"restaurant_payment"}',2520,'2026-12-21','2026-12-21',?)`).run(p.id,kind==='provider'?'re_unknown':null);
 if(kind!=='provider')fixture().raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,attempt_count,max_attempts,retry_key,input_json,created_at,updated_at) VALUES('line:a','booking_stripe_test','ghost','execute','unknown',?,1,'ghost-key','{}',0,0)`).run(kind==='attempt'?1:0);
 expect((await call('/'+p.id+'/refund',refundBody(),'owner-retry')).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(2);expect(payment().status).toBe('refund_required');
});
it('R4 機能OFFの回復処理も外部送信と未送信行の保存を止める',async()=>{
 await cancel();fixture().raw.exec("UPDATE tenants SET feature_packs='[]' WHERE id='t'");await recoverRestaurantPayments(fixture().db,baseEnv as never);
 expect(fetch).toHaveBeenCalledTimes(2);expect(fixture().raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").all()).toEqual([]);
});

it('R4 環境の遮断は飲食店機能の判定より手前の入口でも必須',()=>{
 for(const env of [{...baseEnv,RESTAURANT_TEST_ENABLED:'false'},{...baseEnv,RESTAURANT_TEST_ENABLED:undefined},{...baseEnv,BOOKING_STRIPE_TEST_ENABLED:'false'},{...baseEnv,DEPLOY_ENV:'production'}])expect(()=>requireRestaurantPaymentTest(env)).toThrow();
});
it('R1 予約への参照が外れた返金完了履歴も匿名化し、APIで返さない',async()=>{
 await cancel();await call('/'+payment().id+'/refund',refundBody(),'refund');const id=payment().id;
 fixture().raw.exec('UPDATE restaurant_reservation_payments SET reservation_id=NULL');expect(await deletion()).toMatchObject({deleted:true});
 expect(payment().customer_redacted_at).toBeTruthy();expect((await call('/'+id,undefined,'read','GET')).status).toBe(404);
});
