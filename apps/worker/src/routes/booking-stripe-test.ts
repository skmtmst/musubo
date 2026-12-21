import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { gapAccount,gapBody,gapKey,gapWrite,GapError } from '../services/gap-common.js';
import { requireStripeTest } from '../features/booking/stripe-test/transport.js';
import { readOperation, retrieveOperation, runOperation } from '../features/booking/stripe-test/operations.js';
import { operationDto, type Kind } from '../features/booking/stripe-test/types.js';
import { scheduleStripeTestCharges } from '../features/booking/stripe-test/schedule.js';
export const bookingStripeTest=new Hono<Env>();
bookingStripeTest.onError((e,c)=>c.json({success:false,error:e instanceof GapError?e.code:'stripe_test_unavailable'},e instanceof GapError?e.status:503));
bookingStripeTest.use('/api/booking/admin/stripe-test/*',async(c,next)=>{
 gapWrite(c,{admin:true});
 if(!['owner','admin'].includes(c.get('staff').role))throw new GapError('forbidden',403);
 requireStripeTest(c.env);await next();
});
async function execute(c:Context<Env>,kind:Exclude<Kind,'customer'>,targetType:'charge'|'payment'|'booking'){
 const account=await gapAccount(c),input=await gapBody(c),key=gapKey(c);
 const allowed=kind==='setup'?['policyAccepted']:kind==='refund'?['expectedVersion','reason','confirmed','confirmedIrreversible']:['expectedVersion'];
 if(Object.keys(input).some(k=>!allowed.includes(k)))throw new GapError('invalid_body');
 if(kind==='refund'&&(input.confirmed!==true||input.confirmedIrreversible!==true||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500))throw new GapError('refund_confirmation_required');
 const o=await runOperation(c.env.DB,c.env,account,kind,c.req.param('id')!,key,{...input,targetType},c.get('staff'));
 return c.json({success:true,data:operationDto(o)});
}
const base='/api/booking/admin/stripe-test';
bookingStripeTest.post(base+'/bookings/:id/setup',c=>execute(c,'setup','booking'));
bookingStripeTest.post(base+'/payments/:id/checkout',c=>execute(c,'checkout','payment'));
bookingStripeTest.post(base+'/charges/:id/charge',c=>execute(c,'charge','charge'));
bookingStripeTest.post(base+'/charges/:id/refund',c=>execute(c,'refund','charge'));
bookingStripeTest.post(base+'/payments/:id/refund',c=>execute(c,'refund','payment'));
bookingStripeTest.get(base+'/operations/:id',async c=>c.json({success:true,data:operationDto(await readOperation(c.env.DB,await gapAccount(c),c.req.param('id')!))}));
bookingStripeTest.post(base+'/operations/:id/reconcile',async c=>c.json({success:true,data:operationDto(await retrieveOperation(c.env.DB,c.env,await gapAccount(c),c.req.param('id')!))}));
bookingStripeTest.put(base+'/auto-charge',async c=>{
 const account=await gapAccount(c),b=await gapBody(c);
 if(typeof b.enabled!=='boolean'||Object.keys(b).some(k=>k!=='enabled'))throw new GapError('invalid_body');
 await c.env.DB.prepare(`INSERT INTO booking_stripe_test_settings(line_account_id,auto_charge) VALUES(?,?)
 ON CONFLICT(line_account_id) DO UPDATE SET auto_charge=excluded.auto_charge`).bind(account,b.enabled?1:0).run();
 // This endpoint only schedules. No delivery proof is available; charging remains held.
 await scheduleStripeTestCharges(c.env.DB);
 return c.json({success:true,data:{enabled:b.enabled,status:'held',dryRun:true,sent:false}});
});
