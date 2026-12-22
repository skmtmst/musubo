import {GapError} from '../../../services/gap-common.js';
// Card networks used by Japanese accounts share the eight-digit ceiling.
export const STRIPE_JPY_MAX=99_999_999;
export const BOOKING_PRICE_MAX=100_000_000;
export const MAX_PAYMENT_JPY=Math.min(STRIPE_JPY_MAX,BOOKING_PRICE_MAX);
export function requirePaymentAmount(amount:unknown):asserts amount is number{
 if(!Number.isSafeInteger(amount)||Number(amount)<50||Number(amount)>MAX_PAYMENT_JPY)throw new GapError('stripe_test_invalid_amount',409);
}
