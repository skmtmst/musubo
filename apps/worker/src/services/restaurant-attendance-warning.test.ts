import { expect, it } from 'vitest';
import { restaurantAttendanceWarning } from './restaurant-attendance-warning.js';

const now=new Date('2026-12-22T16:00:00Z');
const reservation={status:'confirmed',starts_at:'2026-12-29 10:00:00',store_timezone:'Asia/Tokyo'};
it('予約とサーバーの現在時刻を店舗の暦に直し、6日先の来店確認情報を返す',()=>{
  expect(restaurantAttendanceWarning(reservation,now)).toEqual({code:'future_reservation',requiresConfirmation:true,reservationDate:'2026-12-29',today:'2026-12-23',timezone:'Asia/Tokyo',startsAt:'2026-12-29T10:00:00Z'});
});
it('今日・過去・来店済み・取消済み・退店済みでは未来の確認を要求しない',()=>{
  for(const starts_at of ['2026-12-23T02:00:00Z','2026-12-22T02:00:00Z'])expect(restaurantAttendanceWarning({...reservation,starts_at},now)).toBeNull();
  for(const status of ['visited','seated','cancelled','no_show'])expect(restaurantAttendanceWarning({...reservation,status},now)).toBeNull();
  expect(restaurantAttendanceWarning({...reservation,departed_at:'2026-12-22T16:00:00Z'},now)).toBeNull();
});
it('店舗の日付が同じならUTCの日が違っても警告せず、不明な値は推測しない',()=>{
  expect(restaurantAttendanceWarning({...reservation,store_timezone:'America/Los_Angeles',starts_at:'2026-12-23T01:00:00Z'},now)).toBeNull();
  expect(restaurantAttendanceWarning({...reservation,store_timezone:undefined},now)).toBeNull();
  expect(restaurantAttendanceWarning({...reservation,store_timezone:'not/timezone'},now)).toBeNull();
  expect(restaurantAttendanceWarning({...reservation,starts_at:'invalid'},now)).toBeNull();
});
it('来店の印がすでにある予約には確かめを求めない',()=>{
  expect(restaurantAttendanceWarning({...reservation,arrived_at:'2026-12-22T15:00:00Z'},now)).toBeNull();
});
