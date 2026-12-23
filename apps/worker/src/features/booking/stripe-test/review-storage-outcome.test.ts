import {afterEach,beforeEach,expect,it,vi} from 'vitest';
vi.mock('../booking-external-step.js',async original=>{
 const actual=await original<typeof import('../booking-external-step.js')>();
 return {...actual,runBookingExternalStep:async(...args:Parameters<typeof actual.runBookingExternalStep>)=>{
  const result=await actual.runBookingExternalStep(...args);
  return result.kind==='unknown'?{...result,kind:'storage_error'}:result;
 }};
});
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});
it('H4a 書込み開始済みのstorage_error分類もunknownで保ちGETで両台帳を回収する',async()=>{
 f.mock(()=>{throw new Error('lost');});expect((await f.charge()).status).toBe(409);
 expect(f.op().status).toBe('unknown');const op=f.op();
 f.mock(()=>({data:[f.pi()],has_more:false}));expect((await f.call('/operations/'+op.id+'/reconcile')).status).toBe(200);
 expect(f.op().status).toBe('succeeded');expect(f.raw.prepare("SELECT status FROM workflow_steps WHERE process_kind='booking_stripe_test' AND subject_id=? AND step_key='execute'").get(op.id)).toEqual({status:'succeeded'});
 expect(vi.mocked(fetch).mock.calls.every(c=>c[1]?.method==='GET')).toBe(true);
});
