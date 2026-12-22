import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('M2 取消の応答不明は新請求を止め、取消済みのGET証拠で回収する',async()=>{
 f.mock(()=>f.pi('requires_payment_method'));await f.charge();const old=f.op(),failed=f.pi('requires_payment_method');
 vi.stubGlobal('fetch',vi.fn(async(_u,init)=>{if(init?.method==='GET')return Response.json(failed);throw new Error('cancel response lost');}));
 expect((await f.call('/charges/c/charge',{expectedVersion:f.version()},'retry-one')).status).toBe(409);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM booking_stripe_test_operations WHERE kind='charge'").get()).toEqual({n:1});
 vi.stubGlobal('fetch',vi.fn(async(_u,init)=>Response.json(init?.method==='GET'?{...failed,status:'canceled'}:{...f.pi(),id:'pi_retry'})));
 expect((await f.call('/charges/c/charge',{expectedVersion:f.version()},'retry-two')).status).toBe(200);
 expect(f.raw.prepare("SELECT status FROM workflow_steps WHERE process_kind='booking_stripe_test' AND subject_id=? AND step_key='retire'").get(old.id)).toEqual({status:'succeeded'});
 expect(vi.mocked(fetch).mock.calls.filter(c=>String(c[0]).endsWith('/cancel'))).toHaveLength(0);
 expect(vi.mocked(fetch).mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1);
});
it('M2 確定失敗した返金だけを読取り証拠で終了し再発行する',async()=>{
 await f.charge();const version=f.version(),input={expectedVersion:version,reason:'試験',confirmed:true,confirmedIrreversible:true};
 f.mock(()=>f.refund('failed'));await f.call('/charges/c/refund',input,'refund-one');const failed=f.refund('failed'),old=f.op('refund');
 vi.stubGlobal('fetch',vi.fn(async(_u,init)=>Response.json(init?.method==='GET'?failed:{...f.refund(),id:'re_retry'})));
 expect((await f.call('/charges/c/refund',input,'refund-two')).status).toBe(200);
 expect(f.op('refund').id).not.toBe(old.id);expect(f.raw.prepare('SELECT status FROM booking_charges').get()).toEqual({status:'refunded'});
 expect(vi.mocked(fetch).mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1);
});
it('M2 customer検索はnext_pageを使って照合する',async()=>{
 f.raw.exec('DELETE FROM booking_payment_methods');f.mock(()=>{throw new Error('lost');});
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true})).status).toBe(409);const op=f.op('customer');
 vi.stubGlobal('fetch',vi.fn(async url=>Response.json(new URL(String(url)).searchParams.get('page')==='page_two'?
  {data:[{id:'cus_found',object:'customer',livemode:false,metadata:{operation_id:op.id}}],has_more:false}:
  {data:[{id:'cus_other',metadata:{operation_id:'other'}}],has_more:true,next_page:'page_two'})));
 expect(await (await f.call('/operations/'+op.id+'/reconcile')).json()).toMatchObject({data:{status:'succeeded'}});expect(fetch).toHaveBeenCalledTimes(2);
 expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
});
it('M2 一覧読取りの上限に達しても不明を失敗や再請求へ変えない',async()=>{
 f.mock(()=>{throw new Error('lost');});await f.charge();let page=0;
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{id:'pi_other'+(++page),metadata:{operation_id:'other'}}],has_more:true})));
 expect(await (await f.call('/operations/'+f.op().id+'/reconcile')).json()).toMatchObject({data:{status:'unknown'}});
 expect(fetch).toHaveBeenCalledTimes(20);expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
});
it('M2 カード登録の期限切れも有効な同意のまま再発行できる',async()=>{
 f.mock(()=>({...f.session('setup'),status:'expired'}));await f.call('/bookings/bk/setup',{policyAccepted:true});const old=f.op('setup'),expired=f.session('setup','expired');
 vi.stubGlobal('fetch',vi.fn(async(_u,init)=>Response.json(init?.method==='GET'?expired:{...f.session('setup'),id:'cs_test_retry'})));
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true},'retry')).status).toBe(200);expect(f.op('setup').id).not.toBe(old.id);
});
