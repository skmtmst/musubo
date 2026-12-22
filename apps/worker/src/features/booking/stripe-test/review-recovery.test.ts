import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
const checkpoint=()=>f.raw.prepare("SELECT status FROM workflow_steps WHERE process_kind='booking_stripe_test' AND subject_id=? AND step_key='execute'");
it('H4a operationsだけprocessingに残ってもworkflowと同じ取引で回収する',async()=>{
 f.raw.exec("CREATE TRIGGER fail_unknown BEFORE UPDATE ON booking_stripe_test_operations WHEN NEW.status='unknown' BEGIN SELECT RAISE(ABORT,'temporary_storage'); END");
 f.mock(()=>{throw new Error('response lost');});expect((await f.charge()).status).toBe(503);
 const op=f.op();expect(op.status).toBe('processing');expect(checkpoint().get(op.id)).toEqual({status:'unknown'});
 f.raw.exec('DROP TRIGGER fail_unknown');f.mock(()=>({data:[f.pi()],has_more:false}));
 expect((await f.call('/operations/'+op.id+'/reconcile')).status).toBe(200);
 expect(f.op().status).toBe('succeeded');expect(checkpoint().get(op.id)).toEqual({status:'succeeded'});
 expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
});
it.each(['charge','payment'])('H4b 返金不明中の版更新でも外部成功を一度だけ反映 %s',async target=>{
 if(target==='charge')await f.charge();
 else{f.raw.exec("UPDATE bookings SET status='confirmed'");f.payment();f.mock(()=>({...f.session(),status:'complete',payment_status:'paid',payment_intent:'pi_fixture'}));expect((await f.call('/payments/p/checkout',{expectedVersion:1})).status).toBe(200);}
 const table=target==='charge'?'booking_charges':'booking_payments',column=target==='charge'?'version':'confirmation_revision',id=target==='charge'?'c':'p';
 const version=Number((f.raw.prepare(`SELECT ${column} version FROM ${table} WHERE id=?`).get(id) as {version:number}).version);
 f.mock(()=>{throw new Error('response lost');});
 expect(await (await f.call(`/${target==='charge'?'charges':'payments'}/${id}/refund`,{expectedVersion:version,reason:'試験',confirmed:true,confirmedIrreversible:true},'refund')).json()).toMatchObject({data:{status:'unknown'}});
 f.raw.prepare(`UPDATE ${table} SET ${column}=${column}+1 WHERE id=?`).run(id);f.mock(()=>({data:[f.refund()],has_more:false}));
 const op=f.op('refund');expect((await f.call('/operations/'+op.id+'/reconcile')).status).toBe(200);
 expect((await f.call('/operations/'+op.id+'/reconcile')).status).toBe(200);
 expect(f.raw.prepare(`SELECT status FROM ${table} WHERE id=?`).get(id)).toEqual({status:'refunded'});
 expect(checkpoint().get(op.id)).toEqual({status:'succeeded'});
 expect(f.raw.prepare(target==='charge'?"SELECT COUNT(*) n FROM booking_cancellation_events WHERE action='refund_stripe_test'":"SELECT COUNT(*) n FROM booking_payment_refunds").get()).toEqual({n:1});
 expect(fetch).toHaveBeenCalledTimes(1);expect(vi.mocked(fetch).mock.calls[0][1]?.method).toBe('GET');
});
it.each(['charge','payment'])('H4b 非同期pending返金の版更新も確定を妨げない %s',async target=>{
 if(target==='charge')await f.charge();else{f.raw.exec("UPDATE bookings SET status='confirmed'");f.payment();f.mock(()=>({...f.session(),status:'complete',payment_status:'paid',payment_intent:'pi_fixture'}));await f.call('/payments/p/checkout',{expectedVersion:1});}
 const table=target==='charge'?'booking_charges':'booking_payments',column=target==='charge'?'version':'confirmation_revision',id=target==='charge'?'c':'p';
 const version=Number((f.raw.prepare(`SELECT ${column} version FROM ${table} WHERE id=?`).get(id) as {version:number}).version);
 f.mock(()=>f.refund('pending'));await f.call(`/${target==='charge'?'charges':'payments'}/${id}/refund`,{expectedVersion:version,reason:'試験',confirmed:true,confirmedIrreversible:true},'refund');
 f.raw.prepare(`UPDATE ${table} SET ${column}=${column}+1 WHERE id=?`).run(id);f.mock(()=>f.refund());
 expect((await f.call('/operations/'+f.op('refund').id+'/reconcile')).status).toBe(200);
 expect(f.raw.prepare(`SELECT status FROM ${table} WHERE id=?`).get(id)).toEqual({status:'refunded'});
});
