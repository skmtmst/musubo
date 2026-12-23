import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('M2 照合は100件を越える履歴のページをたどりGETだけで確定する',async()=>{
 f.mock(()=>{throw new Error('lost');});await f.charge();
 vi.stubGlobal('fetch',vi.fn(async url=>{
  const u=new URL(String(url));return Response.json(u.searchParams.has('starting_after')?{data:[f.pi()],has_more:false}:{data:Array.from({length:100},(_,i)=>({id:'pi_other'+i,metadata:{operation_id:'other'}})),has_more:true});
 }));
 expect(await (await f.call('/operations/'+f.op().id+'/reconcile')).json()).toMatchObject({data:{status:'succeeded'}});
 expect(fetch).toHaveBeenCalledTimes(2);expect(new URL(String(vi.mocked(fetch).mock.calls[1][0])).searchParams.get('starting_after')).toBe('pi_other99');
});
it('M2 失敗した請求は元のIntentを確実に取消して別キーで一度だけ再請求する',async()=>{
 f.mock(()=>f.pi('requires_payment_method'));await f.charge();const old=f.op(),snapshot=f.pi('requires_payment_method');
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  if(init?.method==='GET')return Response.json(snapshot);
  if(String(url).endsWith('/cancel'))return Response.json({...snapshot,status:'canceled'});
  return Response.json({...f.pi(),id:'pi_retry'});
 }));
 expect((await f.call('/charges/c/charge',{expectedVersion:f.version()},'retry')).status).toBe(200);
 expect(vi.mocked(fetch).mock.calls.filter(c=>String(c[0]).endsWith('/cancel'))).toHaveLength(1);
 expect(f.op().id).not.toBe(old.id);expect(f.raw.prepare('SELECT status FROM booking_charges').get()).toEqual({status:'succeeded'});
 expect(vi.mocked(fetch).mock.calls.filter(c=>c[1]?.method==='POST'&&!String(c[0]).endsWith('/cancel'))).toHaveLength(1);
});
it('M2 失効したCheckoutは有効な予約だけに再発行し旧キーは旧結果を返す',async()=>{
 f.raw.exec("UPDATE bookings SET status='confirmed'");f.payment();f.mock(()=>({...f.session(),status:'expired'}));
 await f.call('/payments/p/checkout',{expectedVersion:1});const old=f.op('checkout');
 f.mock(()=>({...f.session(),status:'expired'}));
 const current=f.raw.prepare('SELECT confirmation_revision version FROM booking_payments').get() as {version:number};
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>Response.json(init?.method==='GET'?{...f.session(),status:'expired'}:{...f.session(),id:'cs_test_retry'})));
 expect((await f.call('/payments/p/checkout',{expectedVersion:current.version},'retry')).status).toBe(200);
 expect(f.op('checkout').id).not.toBe(old.id);
 const count=vi.mocked(fetch).mock.calls.length;
 expect(await (await f.call('/payments/p/checkout',{expectedVersion:1})).json()).toMatchObject({data:{id:old.id,status:'expired'}});expect(fetch).toHaveBeenCalledTimes(count);
});
it('M2 unknownを別キーで作り直さない',async()=>{
 f.mock(()=>{throw new Error('lost');});await f.charge();
 expect((await f.call('/charges/c/charge',{expectedVersion:f.version()},'retry')).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(1);
});
it('M2 古い失敗記録のIntentが既に入金済みなら新しい請求を作らない',async()=>{
 f.mock(()=>f.pi('requires_payment_method'));await f.charge();f.mock(()=>f.pi());
 expect((await f.call('/charges/c/charge',{expectedVersion:f.version()},'retry')).status).toBe(409);
 expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM booking_stripe_test_operations WHERE kind='charge'").get()).toEqual({n:1});
});
it('M2 解放済みの予約は再発行で自動復活させない',async()=>{
 f.raw.exec("UPDATE bookings SET status='requested'");f.payment();f.mock(()=>({...f.session(),status:'expired'}));
 await f.call('/payments/p/checkout',{expectedVersion:1});vi.mocked(fetch).mockClear();
 const row=f.raw.prepare('SELECT confirmation_revision version FROM booking_payments').get() as {version:number};
 expect((await f.call('/payments/p/checkout',{expectedVersion:row.version},'retry')).status).toBe(409);
 expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
 expect(f.raw.prepare("SELECT status FROM bookings WHERE id='bk'").get()).toEqual({status:'expired'});
});
