import type { RestaurantFollowupTrigger } from '@line-crm/shared';
import { hasDatabaseTable } from './schema-presence.js';
import type { RestaurantBookingContext } from './restaurant-booking-context.js';
import type { RestaurantFollowupMessageScope } from './restaurant-followup-card-values.js';

interface SampleStore {id:string;name:string;timezone:string;line_account_id:string}
interface SampleFriend {id:string;line_user_id:string}
/** 見本の予約と無効な返事。実際の予約・招待・確認の状態は変えない。 */
export function restaurantFollowupSample(trigger:RestaurantFollowupTrigger,store:SampleStore,friend:SampleFriend){
 const booking:RestaurantBookingContext={reservation_id:'test',store_id:store.id,line_account_id:store.line_account_id,friend_id:friend.id,
  starts_at:'2030-04-01T09:00:00Z',ends_at:'2030-04-01T11:00:00Z',guest_count:2,status:'confirmed',departed_at:null,customer_version:0,
  line_uid:friend.line_user_id,timezone:store.timezone,store_name:store.name,course_name:'見本のコース'};
 // 前日の確認は前の日、それ以外は当日に届いた時の見え方にする。
 const sentAt=new Date(trigger==='reservation_24h'?'2030-03-31T00:00:00Z':'2030-04-01T00:00:00Z');
 // 誕生日前のご案内には予約が無い。本番で使えない予約の値を、試す時だけ通さない。
 const visit=trigger==='anniversary_before'?null:booking;
 const restaurantFollowup:RestaurantFollowupMessageScope={trigger,storeId:store.id,accountId:store.line_account_id,sentAt,visit,sample:true};
 return {sentAt,options:{restaurantContext:visit,restaurantFollowup,restaurantVariables:{store_name:store.name,
  ...(trigger==='reservation_24h'?{restaurant_going:'test:restaurant_going',restaurant_change:'test:restaurant_change',restaurant_cancel:'test:restaurant_cancel'}:{}),
  ...(trigger==='waitlist_invited'?{waitlist_book_url:'https://example.com/?test=reservation',waitlist_decline_url:'https://example.com/?test=decline'}:{})} as Record<string,string>}};
}
/** リマインダの詳細画面から試す時も、来店フォローの物なら同じ見本を使う。ほかのリマインダは null。 */
export async function reminderFollowupSample(db:D1Database,reminderId:string,friend:SampleFriend){
 if(!await hasDatabaseTable(db,'rt_store_followup_targets'))return null;
 const row=await db.prepare(`SELECT ft.trigger,s.id,s.name,s.timezone,s.line_account_id FROM rt_store_followup_targets ft
   JOIN rt_stores s ON s.id=ft.store_id JOIN reminders r ON r.id=ft.reminder_id AND r.line_account_id=s.line_account_id
   WHERE ft.reminder_id=? AND ft.engine='reminder'`).bind(reminderId).first<SampleStore&{trigger:RestaurantFollowupTrigger}>();
 return row?restaurantFollowupSample(row.trigger,row,friend).options:null;
}
