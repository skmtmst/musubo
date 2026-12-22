import type { RestaurantCustomerAvailability } from '@line-crm/shared';
import { accountCustomerLook } from './customer-look.js';
import { customerAvailability, type CustomerStore } from './restaurant-customer-booking.js';
export type CustomerAvailabilityDay=RestaurantCustomerAvailability|null|{error:'unavailable'};
/** Dates share the request snapshot and independent reads run in one D1 batch.
 * A failed day remains unknown; it must not turn every other day into a closure. */
export async function customerAvailabilityDays(db:D1Database,store:CustomerStore,dates:string[],count:number,courseId?:string|null):Promise<CustomerAvailabilityDay[]> {
 const [results,{look}]=await Promise.all([
  Promise.allSettled(dates.map(date=>customerAvailability(db,store,date,count,undefined,courseId))),
  accountCustomerLook(db,store.line_account_id),
 ]);
 return results.map(result=>{
  if(result.status==='rejected')return {error:'unavailable'};
  if(!result.value)return null;
  const day=result.value.data;
  if(look.showFullSlots===false){day.slots=day.slots.filter(slot=>slot.available||slot.unavailableReason&&slot.unavailableReason!=='full');if(day.unavailableReason==='full')delete day.unavailableReason;}
  return day;
 });
}
