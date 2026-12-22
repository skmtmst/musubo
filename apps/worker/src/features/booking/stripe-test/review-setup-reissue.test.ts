import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each([false,true])('M2 失敗したsetupはCheckout自体の失効を証明して再発行する（応答不明=%s）',async lost=>{
 f.mock(()=>({...f.session('setup'),setup_intent:'seti_fixture'}));
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true},'old')).status).toBe(200);
 const old=f.op('setup');f.raw.prepare("UPDATE booking_stripe_test_operations SET status='failed' WHERE id=?").run(old.id);
 const oldSession={...f.session('setup'),setup_intent:'seti_fixture'};
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  if(init?.method==='GET')return Response.json(oldSession);
  if(String(url).endsWith('/'+old.provider_object_id+'/expire')){if(lost)throw new Error('response lost');return Response.json({...oldSession,status:'expired'});}
  if(String(url).endsWith('/checkout/sessions'))return Response.json({...f.session('setup'),id:'cs_test_retry'});
  throw new Error('unexpected endpoint');
 }));
 expect((await f.call('/bookings/bk/setup',{policyAccepted:true},'new')).status).toBe(lost?409:200);
 expect(vi.mocked(fetch).mock.calls.some(c=>String(c[0]).includes('/setup_intents/'))).toBe(false);
 expect(vi.mocked(fetch).mock.calls.filter(c=>String(c[0]).endsWith('/expire')&&c[1]?.method==='POST')).toHaveLength(1);
 if(lost){
  expect(f.raw.prepare("SELECT COUNT(*) n FROM booking_stripe_test_operations WHERE kind='setup'").get()).toEqual({n:1});
  vi.stubGlobal('fetch',vi.fn(async(_url,init)=>Response.json(init?.method==='GET'?{...oldSession,status:'expired'}:{...f.session('setup'),id:'cs_test_retry'})));
  expect((await f.call('/bookings/bk/setup',{policyAccepted:true},'new')).status).toBe(200);
  expect(vi.mocked(fetch).mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1);
 }
 expect(f.op('setup').id).not.toBe(old.id);
 expect(f.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id=? AND step_key='retire'").get(old.id)).toEqual({status:'succeeded'});
});
