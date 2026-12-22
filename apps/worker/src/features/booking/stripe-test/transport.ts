import { tracedFetch } from '@line-crm/shared/server';
import { GapError } from '../../../services/gap-common.js';
import { STRIPE_BOOKING_API_VERSION } from '../booking-stripe-webhooks/index.js';
export interface StripeTestEnv {
 DEPLOY_ENV?:string; BOOKING_STRIPE_TEST_ENABLED?:string; BOOKING_STRIPE_TEST_SECRET_KEY?:string;
 BOOKING_STRIPE_TEST_RETURN_ORIGIN?:string;
}
/** No fallback to the SaaS secret. Local tests inject synthetic configuration. */
export function requireStripeTest(env:StripeTestEnv):string {
 if(env.DEPLOY_ENV!=='staging'||env.BOOKING_STRIPE_TEST_ENABLED!=='true'
  ||!/^sk_test_[A-Za-z0-9]+$/.test(env.BOOKING_STRIPE_TEST_SECRET_KEY??''))throw new GapError('stripe_test_not_enabled',503);
 return env.BOOKING_STRIPE_TEST_SECRET_KEY!;
}
export function returnOrigin(env:StripeTestEnv):string {
 requireStripeTest(env);
 try { const u=new URL(env.BOOKING_STRIPE_TEST_RETURN_ORIGIN??'');
  if(u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/')return u.origin;
 } catch { /* fixed, sanitized error below */ }
 throw new GapError('stripe_test_return_not_configured',503);
}
export async function stripeRequest(env:StripeTestEnv,account:string,method:'GET'|'POST',path:string,
 params:URLSearchParams,key?:string,signal?:AbortSignal):Promise<Record<string,unknown>> {
 const secret=requireStripeTest(env);
 if(!/^acct_[A-Za-z0-9]+$/.test(account)||(!/^\/(customers(?:\/search)?|checkout\/sessions|payment_intents|setup_intents|refunds)(?:\/[A-Za-z0-9_]+)?$/.test(path)&&!/^\/(?:payment_intents\/pi_[A-Za-z0-9_]+\/cancel|checkout\/sessions\/cs_test_[A-Za-z0-9_]+\/expire)$/.test(path)))throw new GapError('stripe_test_invalid_target',409);
 const response=await tracedFetch('https://api.stripe.com/v1'+path+(method==='GET'&&params.size?'?'+params.toString():''),{
  method,redirect:'error',signal:signal??AbortSignal.timeout(10_000),
  headers:{Authorization:'Bearer '+secret,'Stripe-Account':account,'Stripe-Version':STRIPE_BOOKING_API_VERSION,
   ...(method==='POST'?{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':key!}:{})},
  ...(method==='POST'?{body:params.toString()}:{})});
 // Never log or propagate upstream bodies, request headers, or client_secret.
 if(response.status===402&&path==='/payment_intents'){
  const failure=await response.json() as {error?:{payment_intent?:Record<string,unknown>}};
  if(failure.error?.payment_intent)return failure.error.payment_intent;
  throw new GapError('stripe_test_provider_unconfirmed',503);
 }
 if(!response.ok){await response.body?.cancel();throw new GapError('stripe_test_provider_unconfirmed',503);}
 const value:unknown=await response.json();
 if(!value||typeof value!=='object'||Array.isArray(value))throw new GapError('stripe_test_invalid_response',503);
 return value as Record<string,unknown>;
}
