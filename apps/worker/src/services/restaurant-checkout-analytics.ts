import type { StyleBooking } from '@line-crm/shared';
import { addDate, civilDate, instant } from './style-analytics-core.js';
import { restaurantCivilTime } from './restaurant-booking.js';

/** 実退店の日で集計。取消済みの退店・他業種・未入力は売上へ混ぜない。 */
export function restaurantCheckoutAnalytics(rows:StyleBooking[],from:number,to:number,previousFrom:number,previousTo:number,timeZone:string) {
 const departures=rows.filter(r=>r.kind==='restaurant'&&r.departedAt&&r.visited&&!['cancelled','no_show'].includes(r.status));
 const summary=(start:number,end:number)=>{
  const period=departures.filter(r=>instant(r.departedAt!)>=start&&instant(r.departedAt!)<end);
  const entered=period.filter(r=>r.checkoutAmount!=null);
  const total=entered.reduce((sum,r)=>sum+r.checkoutAmount!,0);
  return {total,average:entered.length?Math.round(total/entered.length):null,groups:period.length,enteredGroups:entered.length,missingGroups:period.length-entered.length};
 };
 const daily=[];
 for(let date=civilDate(from,timeZone);date<=civilDate(to-1,timeZone);date=addDate(date,1)) {
  const start=instant(restaurantCivilTime(date,0,timeZone)),end=instant(restaurantCivilTime(addDate(date,1),0,timeZone));
  const value=summary(Math.max(from,start),Math.min(to,end));
  daily.push({date,total:value.enteredGroups?value.total:null});
 }
 return {current:summary(from,to),previous:summary(previousFrom,previousTo),daily};
}
