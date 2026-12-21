import { runOperation } from './operations.js';
import type { StripeTestEnv } from './transport.js';
export { readOperation, retrieveOperation, runOperation } from './operations.js';
export { requireStripeTest } from './transport.js';
export { operationDto } from './types.js';
export { scheduleStripeTestCharges } from './schedule.js';
export { applyStripeTestEvent, drainStripeTestReceipts, connectTestRefundEnvelope } from './webhooks.js';
export type { Kind,Operation,ProviderResult } from './types.js';
export { registerRestaurantPaymentConsumer } from './consumers.js';
export type { StripeTestConsumer } from './consumers.js';
export type { RequestSnapshot } from './types.js';
export type { Target as StripeTestTarget } from './targets.js';
export interface StripeTestAction {
 db:D1Database; env:StripeTestEnv; account:string; targetId:string; key:string;
 input:Record<string,unknown>; actor:{id:string;name:string};
}
const execute=(kind:'setup'|'checkout'|'charge'|'refund',a:StripeTestAction)=>runOperation(a.db,a.env,a.account,kind,a.targetId,a.key,a.input,a.actor);
export const startCheckout=(a:StripeTestAction)=>execute('checkout',a);
export const setupCard=(a:StripeTestAction)=>execute('setup',a);
export const charge=(a:StripeTestAction)=>execute('charge',a);
export const refund=(a:StripeTestAction)=>execute('refund',a);
export { requireAccountAdmin } from './admin.js';

export { operationScope } from './targets.js';
