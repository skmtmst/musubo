import { liffBookingInputError, liffBookingJson } from '../liff-booking-response.js';
import type { Env } from '../../worker-env.js';
import type { Hono } from 'hono';
import { openSeatTables } from '../../services/restaurant-closures.js';
import { restaurantOpenForCustomers } from '../../services/tenant-features.js';
import { resolveSelfBookingCaller } from './identity.js';

export function registerSeatAvailability(booking: Hono<Env>): void {
/** 本人確認済みのLINE/LIFFで使う席の空き。休業・貸切のメモは公開しない。 */
booking.get('/api/liff/booking/seat-availability',async c=>{
 const caller=await resolveSelfBookingCaller(c);if(!caller.ok)return liffBookingInputError(c, {error:caller.error}, caller.status, []);
 if(!await restaurantOpenForCustomers(c.env,caller.accountId))return liffBookingJson(c, {error:'not_found'},404);
 const storeId=c.req.query('store_id')||'',startsAt=c.req.query('starts_at')||'',endsAt=c.req.query('ends_at')||'',guestCount=Number(c.req.query('guest_count'));
 const store=await c.env.DB.prepare("SELECT id FROM rt_stores WHERE id=? AND line_account_id=? AND status='active'").bind(storeId,caller.accountId).first();
 if(!store)return liffBookingJson(c, {error:'not_found'},404);
 if(!Number.isFinite(Date.parse(startsAt))||!Number.isFinite(Date.parse(endsAt))||Date.parse(endsAt)<=Date.parse(startsAt)||!Number.isSafeInteger(guestCount)||guestCount<1||guestCount>100)return liffBookingJson(c, {error:'invalid_slot'},400);
 return liffBookingJson(c, {success:true,data:{storeId,startsAt,endsAt,guestCount,tables:await openSeatTables(c.env.DB,storeId,startsAt,endsAt,guestCount)}});
});
}
