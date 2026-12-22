import {createHmac} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {seedGapBooking} from '../../../test-utils/gap1.js';
import {runOperation} from './operations.js';
import {reviewFixture,reviewEnv} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
function mockCustomers(){let n=0;vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
 const params=new URLSearchParams(String(init?.body)),operation=params.get('metadata[operation_id]');
 if(String(url).endsWith('/customers'))return Response.json({id:'cus_created'+(++n),object:'customer',livemode:false,metadata:{operation_id:operation}});
 return Response.json({...f.session('setup'),id:'cs_test_setup'+n,customer:params.get('customer'),metadata:{operation_id:operation}});
}));}
it.each(['acct_fixture','acct_next'])('M1 再接続は元のcustomerを付け替えず新しい接続のcustomerを作る %s',async account=>{
 f.raw.exec('DELETE FROM booking_payment_methods');mockCustomers();
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true},'one')).status).toBe(200);
 const old=f.op('customer');f.raw.prepare("UPDATE booking_payment_connections SET provider_account_id=?,connected_at='2026-12-22'").run(account);seedGapBooking(f,'bk2');f.raw.exec("UPDATE bookings SET policy_snapshot_json='{}' WHERE id='bk2'");
 expect((await f.call('/bookings/bk2/setup',{policyAccepted:true},'two')).status).toBe(200);
 const rows=f.raw.prepare("SELECT id,connection_identity FROM booking_stripe_test_operations WHERE kind='customer' ORDER BY rowid").all();
 expect(rows).toHaveLength(2);expect(rows[0]).toEqual({id:old.id,connection_identity:'2026-12-21'});
 expect(vi.mocked(fetch).mock.calls.filter(c=>String(c[0]).endsWith('/customers'))).toHaveLength(2);
});
it('M1 内部customerキーは有効な管理者入力キーと衝突しない',async()=>{
 f.raw.exec('DELETE FROM booking_payment_methods');mockCustomers();
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true},'customer:f')).status).toBe(200);
});
it('M3 内部入口も別tenantの管理者を止める',async()=>{
 f.raw.exec("UPDATE staff_members SET tenant_id='other' WHERE id='o'");
 await expect(runOperation(f.db,reviewEnv,'a','charge','c','key',{expectedVersion:1,targetType:'charge'},{id:'o',name:'管理者'})).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();
});
it('M3 開始直前のtenant異動は同じbatchで止める',async()=>{
 const batch=f.db.batch.bind(f.db);let inject=true;
 vi.spyOn(f.db,'batch').mockImplementation(async statements=>{if(inject){inject=false;f.raw.exec("UPDATE staff_members SET tenant_id='other' WHERE id='o'");}return batch(statements);});
 expect((await f.charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it.each(['production','test',undefined])('L staging以外のWebhookは署名処理・保存より先に拒否 %s',async DEPLOY_ENV=>{
 const t=Math.floor(Date.now()/1000),body=JSON.stringify({id:'evt_fixture',account:'acct_fixture',api_version:'2024-06-20',created:t,type:'invoice.paid',livemode:false,data:{object:{id:'in_fixture',object:'invoice',livemode:false,customer:'cus_fixture',amount_due:8400,currency:'jpy',status:'paid'}}});
 const signature=`t=${t},v1=${createHmac('sha256',reviewEnv.BOOKING_STRIPE_TEST_CONNECT_WEBHOOK_SECRET).update(t+'.'+body).digest('hex')}`;
 const r=await f.app({DEPLOY_ENV}).request('/api/booking/stripe-test/webhook',{method:'POST',body,headers:{'stripe-signature':signature}});
 expect(r.status).toBe(503);expect(f.raw.prepare('SELECT COUNT(*) n FROM workflow_steps').get()).toEqual({n:0});expect(fetch).not.toHaveBeenCalled();
});
it('M1 同じ口座でも接続世代が違うカードを再利用しない',async()=>{
 f.raw.exec("UPDATE booking_payment_connections SET connected_at='2026-12-22'");mockCustomers();
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true})).status).toBe(200);
 expect(vi.mocked(fetch).mock.calls.filter(c=>String(c[0]).endsWith('/customers'))).toHaveLength(1);
});
it('M3 開始直前の管理者停止もbatchで拒否する',async()=>{
 const batch=f.db.batch.bind(f.db);let inject=true;
 vi.spyOn(f.db,'batch').mockImplementation(async statements=>{if(inject){inject=false;f.raw.exec("UPDATE staff_members SET is_active=0 WHERE id='o'");}return batch(statements);});
 expect((await f.charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
