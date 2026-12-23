import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gapFixture, seedGapBooking, gapApp, gapCall, gapOwner } from '../../../test-utils/gap1.js';
import { bookingStripeTest } from '../../../routes/booking-stripe-test.js';
import { requireStripeTest, stripeRequest } from './transport.js';
import { scheduleStripeTestCharges } from './schedule.js';
let f: ReturnType<typeof gapFixture>;
const env = { DEPLOY_ENV: 'staging', BOOKING_STRIPE_TEST_ENABLED: 'true', BOOKING_STRIPE_TEST_SECRET_KEY: 'sk_test_fixture', BOOKING_STRIPE_TEST_RETURN_ORIGIN: 'https://preview.example.test' };
const root='/api/booking/admin/stripe-test';
const app=(bindings={},staff=gapOwner)=>gapApp(f,[bookingStripeTest],staff,false,{...env,...bindings});
const call=(path:string,body:unknown={},key='key-one')=>gapCall(app(),root+path+'?account_id=a','POST',body,key);
const charge=()=>call('/charges/charge/charge',{expectedVersion:1});
const pi=(status='succeeded')=>({id:'pi_fixture',object:'payment_intent',livemode:false,status,amount:8400,amount_received:status==='succeeded'?8400:0,currency:'jpy',customer:'cus_fixture',payment_method:'pm_fixture',metadata:{operation_id:operationId()}});
function operationId(){return (f.raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='charge'").get() as {id:string})?.id;}
function mock(body:()=>unknown){vi.stubGlobal('fetch',vi.fn(async()=>Response.json(body())));}
beforeEach(()=>{
 f=gapFixture();seedGapBooking(f,'bk','cancelled');
 f.raw.exec(`INSERT INTO booking_payment_connections(line_account_id,provider,provider_account_id,test_mode,connected_at) VALUES('a','stripe','acct_fixture',1,'2026-12-21');
 INSERT INTO booking_payment_methods(id,friend_id,line_account_id,setup_id,stripe_customer_id,stripe_payment_method_id,test_mode,status,idempotency_key,created_at) VALUES('card','f','a','seti_fixture','cus_fixture','pm_fixture',1,'ready','card','2026-12-21');
 UPDATE booking_payment_methods SET connected_account='acct_fixture',connection_identity='2026-12-21';
 INSERT INTO booking_charges(id,booking_id,line_account_id,kind,amount,policy_snapshot_json,status,created_at,updated_at) VALUES('charge','bk','a','cancellation_fee',8400,'{"enabled":true}','pending','2026-12-21T00:00:00Z','2026-12-21T00:00:00Z');`);
 mock(()=>pi());
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});
it.each(['production','test','development','',undefined])('staging以外 %s は通信しない', async DEPLOY_ENV=>{
 expect(()=>requireStripeTest({...env,DEPLOY_ENV})).toThrow();
 expect((await gapCall(app({DEPLOY_ENV}),root+'/charges/charge/charge?account_id=a','POST',{expectedVersion:1})).status).toBe(503);expect(fetch).not.toHaveBeenCalled();
});
it.each(['sk_live_fixture','','rk_test_fixture',undefined])('test専用秘密の種類を必須にする %s',value=>{
 expect(()=>requireStripeTest({...env,BOOKING_STRIPE_TEST_SECRET_KEY:value})).toThrow();expect(fetch).not.toHaveBeenCalled();
});
it('明示ONなし・SaaS鍵だけでは動かない',()=>{
 expect(()=>requireStripeTest({...env,BOOKING_STRIPE_TEST_ENABLED:undefined})).toThrow();
 expect(()=>requireStripeTest({...env,BOOKING_STRIPE_TEST_SECRET_KEY:undefined})).toThrow();
});
it('同時・同じキー・別キー・別種類でも同じ予約への外部請求は1回',async()=>{
 const responses=await Promise.all([charge(),charge()]);expect(responses.some(r=>r.status===200)).toBe(true);
 expect((await charge()).status).toBe(200);
 expect((await call('/charges/charge/charge',{expectedVersion:1},'different')).status).toBe(409);
 f.raw.exec(`INSERT INTO booking_charges(id,booking_id,line_account_id,kind,amount,policy_snapshot_json,status,created_at,updated_at) VALUES('no-show','bk','a','no_show_fee',8400,'{}','pending','2026-12-21','2026-12-21')`);
 expect((await call('/charges/no-show/charge',{expectedVersion:1},'another')).status).toBe(409);
 expect(fetch).toHaveBeenCalledTimes(1);
 expect(f.raw.prepare('SELECT status,stripe_payment_intent_id FROM booking_charges WHERE id=?').get('charge')).toMatchObject({status:'succeeded',stripe_payment_intent_id:'pi_fixture'});
});
it('権限・別店舗・別本人・未分類会社・接続変更をサーバで拒否する',async()=>{
 for(const staff of [{...gapOwner,role:'staff' as const},{...gapOwner,readOnly:true}])expect((await gapCall(app({},staff),root+'/charges/charge/charge?account_id=a','POST',{expectedVersion:1})).status).toBe(403);
 expect((await gapCall(app(),root+'/charges/charge/charge?account_id=b','POST',{expectedVersion:1})).status).toBe(404);
 f.raw.exec("UPDATE line_accounts SET tenant_id=NULL WHERE id='a'");expect((await charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it.each([0,1.5])('凍結金額が正の円整数でなければ送らない %s',async amount=>{
 f.raw.prepare('UPDATE booking_charges SET amount=?').run(amount);
 expect((await charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it('同じキーで確認版・内容を変えると409、画面の金額は受け取らない',async()=>{
 expect((await charge()).status).toBe(200);
 expect((await call('/charges/charge/charge',{expectedVersion:2})).status).toBe(409);
 expect((await call('/charges/charge/charge',{expectedVersion:1,amount:1})).status).toBe(400);expect(fetch).toHaveBeenCalledTimes(1);
});
it('応答消失はunknownのまま。別キー・24時間後も書き直さずGETで照合',async()=>{
 mock(()=>{throw new Error('private provider payload');});
 expect(await (await charge()).json()).toMatchObject({data:{status:'unknown'}});
 expect(await (await charge()).json()).toMatchObject({data:{status:'unknown'}});expect(fetch).toHaveBeenCalledTimes(1);
 expect((await call('/charges/charge/charge',{expectedVersion:1},'new')).status).toBe(409);
 mock(()=>({object:'list',data:[pi()],has_more:false}));
 expect(await (await call('/operations/'+operationId()+'/reconcile')).json()).toMatchObject({data:{status:'succeeded'}});
 expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
 expect(JSON.stringify(f.raw.prepare('SELECT * FROM workflow_steps').all())).not.toContain('private provider payload');
});
it('外部成功後の台帳保存失敗は原子的に戻り、再送せず照合で1回反映',async()=>{
 f.raw.exec("CREATE TRIGGER fail_charge BEFORE UPDATE ON booking_charges WHEN NEW.status='succeeded' BEGIN SELECT RAISE(ABORT,'fixture'); END");
 expect(await (await charge()).json()).toMatchObject({data:{status:'unknown'}});
 expect(f.raw.prepare('SELECT status FROM booking_charges').get()).toMatchObject({status:'processing'});
 expect((await charge()).status).toBe(200);expect(fetch).toHaveBeenCalledTimes(1);
 f.raw.exec('DROP TRIGGER fail_charge');mock(()=>({object:'list',data:[pi()],has_more:false}));
 expect(await (await call('/operations/'+operationId()+'/reconcile')).json()).toMatchObject({data:{status:'succeeded'}});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_cancellation_events').get()).toEqual({n:1});
});
it.each(['requires_action','processing','requires_payment_method','canceled'])('追加認証・処理中・確定失敗を成功扱いしない %s',async status=>{
 mock(()=>pi(status));const r=await (await charge()).json();expect(r).toMatchObject({data:{status:status==='requires_payment_method'||status==='canceled'?'failed':status}});
 expect(f.raw.prepare('SELECT status FROM booking_charges').get()).not.toMatchObject({status:'succeeded'});
});
it.each([{livemode:true},{amount:1},{currency:'usd'},{customer:'cus_other'},{metadata:{operation_id:'other'}}])('外部応答不一致はunknown %j',async change=>{
 mock(()=>({...pi(),...change}));expect(await (await charge()).json()).toMatchObject({data:{status:'unknown'}});
});
it('全額返金は二段確認・実Stripe入金必須、重複と途中失敗でも外部は1回',async()=>{
 await charge();const refundPath='/charges/charge/refund',input={expectedVersion:3,reason:'試験取消',confirmed:true,confirmedIrreversible:true};
 const chargeRow=f.raw.prepare("SELECT version FROM booking_charges WHERE id='charge'").get() as {version:number};input.expectedVersion=chargeRow.version;
 expect((await call(refundPath,{...input,confirmedIrreversible:false},'refund')).status).toBe(400);
 mock(()=>({id:'re_fixture',object:'refund',amount:8400,currency:'jpy',payment_intent:'pi_fixture',status:'succeeded',metadata:{operation_id:(f.raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").get() as {id:string})?.id}}));
 expect((await call(refundPath,input,'refund')).status).toBe(200);expect((await call(refundPath,input,'refund')).status).toBe(200);
 expect((await call(refundPath,input,'other-refund')).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(1);
 expect(f.raw.prepare("SELECT status FROM booking_charges WHERE id='charge'").get()).toEqual({status:'refunded'});
});
it('自動は既定OFF、明示ONで確定+24h・1h前。dryRun通知は送信証明にしない',async()=>{
 expect(await scheduleStripeTestCharges(f.db,new Date('2026-12-22T00:00:00Z'))).toBe(0);
 f.raw.exec("INSERT INTO booking_stripe_test_settings(line_account_id,auto_charge) VALUES('a',1)");
 expect(await scheduleStripeTestCharges(f.db,new Date('2026-12-22T00:00:00Z'))).toBe(1);
 const row=f.raw.prepare('SELECT scheduled_at,notice_due_at,notice_status FROM booking_charges').get();
 expect(row).toEqual({scheduled_at:'2026-12-22T00:00:00.000Z',notice_due_at:'2026-12-21T23:00:00.000Z',notice_status:'held'});
 expect(await scheduleStripeTestCharges(f.db,new Date('2026-12-22T01:00:00Z'))).toBe(0);expect(fetch).not.toHaveBeenCalled();
});
it('transportは固定URL・Connectヘッダ・同じ冪等キー・redirect禁止、応答本文を診断に出さない',async()=>{
 mock(()=>pi());await stripeRequest(env,'acct_fixture','POST','/payment_intents',new URLSearchParams({amount:'8400'}),'stable');
 expect(fetch).toHaveBeenCalledWith('https://api.stripe.com/v1/payment_intents',expect.objectContaining({method:'POST',redirect:'error',headers:expect.objectContaining({'Idempotency-Key':'stable','Stripe-Account':'acct_fixture'})}));
});

it('送信開始前に免除・他の種類の請求が済んだときは0要求',async()=>{
 f.raw.exec("UPDATE booking_charges SET status='waived',version=version+1");expect((await charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it('返金の外部成功後DB失敗をunknownにし、同じキーを再送しない',async()=>{
 await charge();const version=(f.raw.prepare("SELECT version FROM booking_charges WHERE id='charge'").get() as {version:number}).version;
 f.raw.exec("CREATE TRIGGER fail_refund BEFORE UPDATE ON booking_charges WHEN NEW.status='refunded' BEGIN SELECT RAISE(ABORT,'fixture'); END");
 mock(()=>({id:'re_fixture',object:'refund',amount:8400,currency:'jpy',payment_intent:'pi_fixture',status:'succeeded',metadata:{operation_id:(f.raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").get() as {id:string}).id}}));
 const body={expectedVersion:version,reason:'試験',confirmed:true,confirmedIrreversible:true};
 expect(await (await call('/charges/charge/refund',body,'refund')).json()).toMatchObject({data:{status:'unknown'}});
 expect(await (await call('/charges/charge/refund',body,'refund')).json()).toMatchObject({data:{status:'unknown'}});expect(fetch).toHaveBeenCalledTimes(1);
 const op=f.raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").get() as {id:string};
 const data={id:'re_fixture',object:'refund',amount:8400,currency:'jpy',payment_intent:'pi_fixture',status:'succeeded',metadata:{operation_id:op.id}};
 f.raw.exec('DROP TRIGGER fail_refund');mock(()=>({data:[data],has_more:false}));
 expect(await (await call('/operations/'+op.id+'/reconcile')).json()).toMatchObject({data:{status:'succeeded'}});
 expect(f.raw.prepare("SELECT status FROM booking_charges").get()).toEqual({status:'refunded'});
});
it('再接続・顧客削除後は元の外部操作を送らず、照合もしない',async()=>{
 mock(()=>{throw new Error('disconnect');});await charge();
 f.raw.exec("UPDATE booking_payment_connections SET connected_at='2026-12-22'");
 expect((await charge()).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(1);
 expect((await call('/operations/'+operationId()+'/reconcile')).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(1);
});
it('402に埋め込まれた追加認証の対象も本人・金額を検証する',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:{payment_intent:pi('requires_action'),message:'private detail'}},{status:402})));
 expect(await (await charge()).json()).toMatchObject({data:{status:'requires_action'}});
 expect(JSON.stringify(f.raw.prepare('SELECT * FROM workflow_steps').all())).not.toContain('private detail');
});
it('顧客削除で新しい操作の自由記述とURLを残さず再実行を止める',async()=>{
 mock(()=>{throw new Error('offline');});await charge();
 f.raw.exec("DELETE FROM friends WHERE id='f'");
 expect(f.raw.prepare('SELECT friend_id,request_json,checkout_url FROM booking_stripe_test_operations').get()).toEqual({friend_id:'deleted',request_json:'{"redacted":true}',checkout_url:null});
 expect((await charge()).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(1);
});
it('年越しのJST確定から24時間・1時間前を守り、取消撤回後の再確定を基点にする',async()=>{
 f.raw.exec("UPDATE booking_charges SET status='waived'; UPDATE booking_charges SET status='pending',created_at='2026-01-01T00:00:00Z',updated_at='2026-12-31T14:30:00Z'; INSERT INTO booking_stripe_test_settings(line_account_id,auto_charge) VALUES('a',1)");
 await scheduleStripeTestCharges(f.db,new Date('2026-12-31T15:00:00Z'));
 expect(f.raw.prepare('SELECT scheduled_at,notice_due_at FROM booking_charges').get()).toEqual({scheduled_at:'2027-01-01T14:30:00.000Z',notice_due_at:'2027-01-01T13:30:00.000Z'});
 expect(fetch).not.toHaveBeenCalled();
});
it('無効な管理者は入口で拒否して送信しない',async()=>{
 f.raw.exec("UPDATE staff_members SET is_active=0 WHERE id='o'");
 expect((await charge()).status).toBe(403);expect(fetch).not.toHaveBeenCalled();
});
it('入金後に再接続した口座で返金しない',async()=>{
 await charge();const row=f.raw.prepare("SELECT version FROM booking_charges WHERE id='charge'").get() as {version:number};
 f.raw.exec("UPDATE booking_payment_connections SET provider_account_id='acct_other',connected_at='2026-12-22'");
 expect((await call('/charges/charge/refund',{expectedVersion:row.version,reason:'試験',confirmed:true,confirmedIrreversible:true},'refund')).status).toBe(409);
 expect(fetch).toHaveBeenCalledTimes(1);
});
it('別の模擬経路でも実試験の請求の横に満額請求を重ねない',async()=>{
 await charge();f.raw.exec(`INSERT INTO booking_charges(id,booking_id,line_account_id,kind,amount,policy_snapshot_json,status,created_at,updated_at)
 VALUES('other-charge','bk','a','no_show_fee',8400,'{}','pending','2026-12-21','2026-12-21')`);
 expect(()=>f.raw.exec("UPDATE booking_charges SET status='succeeded' WHERE id='other-charge'")).toThrow('stripe_test_booking_charge_conflict');
 expect(fetch).toHaveBeenCalledTimes(1);
});
it('元入金と予約の本人が違う場合は返金操作の本人を付け替えない',async()=>{
 await charge();const row=f.raw.prepare("SELECT version FROM booking_charges WHERE id='charge'").get() as {version:number};
 f.raw.exec("UPDATE bookings SET friend_id='f2' WHERE id='bk'");
 expect((await call('/charges/charge/refund',{expectedVersion:row.version,reason:'試験',confirmed:true,confirmedIrreversible:true},'refund')).status).toBe(409);
 expect(fetch).toHaveBeenCalledTimes(1);
});
