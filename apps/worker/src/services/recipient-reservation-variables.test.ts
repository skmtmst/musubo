import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { recipientReservationVariables,resolveRecipientReservationVariables } from './recipient-reservation-variables.js';
let f:SqliteD1;
const at=new Date('2026-12-12T00:00:00Z');
const input={accountId:'account-a',friendId:'friend-a',at};
function booking(id:string,start:string,url:string|null=null,friend='friend-a',status='confirmed') {
  f.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at,meeting_url)
    VALUES(?,'account-a',?,'staff-a','menu-a',?,?,?, ?,0,?,?)`).run(id,friend,start,start,start,status,start,url);
}
beforeEach(()=>{
  f=createTestD1();
  f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token) VALUES('account-a','channel-a','見本の店A','unused','unused'),('account-b','channel-b','見本の店B','unused','unused');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend-a','user-a','account-a'),('friend-b','user-b','account-b');
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff-a','account-a','社内専用の見本名','見本の担当');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu-a','account-a','見本の相談',60,0);
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org-a','account-a','見本の会社');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('store-a','org-a','見本の飲食店','sample-a','account-a','Asia/Tokyo');`);
});
afterEach(()=>f.raw.close());
describe('予約の値を同じ予約と本人の店から取り出す',()=>{
  it('通常送信は未来の有効予約・飲食優先を保つ',async()=>{
    booking('booking-a','2027-01-01T00:00:00Z');
    f.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status) VALUES
      ('dining-a','store-a','line','見本のお客さま','user-a',2,'2027-02-01T00:00:00Z','2027-02-01T02:00:00Z','confirmed')`);
    expect(await recipientReservationVariables(f.db,input)).toMatchObject({course_name:'席のみ',guest_count:'2'});
  });
  it('通知の予約IDを指定したら別の近い予約を選ばない',async()=>{
    booking('first','2027-01-01T00:00:00Z');booking('target','2027-02-01T00:00:00Z');
    const values=await recipientReservationVariables(f.db,{...input,reservation:{kind:'booking',id:'target'}});
    expect(values.reservation_datetime).toContain('2027-02-01');
  });
  it('指定の予約が取消・別人・別店なら他へ逃がさない',async()=>{
    booking('first','2027-01-01T00:00:00Z');booking('cancelled','2027-02-01T00:00:00Z',null,'friend-a','cancelled');
    await expect(recipientReservationVariables(f.db,{...input,reservation:{kind:'booking',id:'cancelled'}})).rejects.toThrow('reservation_interpolation_unavailable');
    await expect(recipientReservationVariables(f.db,{...input,accountId:'account-b',reservation:{kind:'booking',id:'first'}})).rejects.toThrow('reservation_interpolation_unavailable');
  });
  it('Meet URLと日時は同じ個別相談から読み、取消は選ばない',async()=>{
    f.raw.exec(`INSERT INTO meet_consultations(id,external_event_id,friend_id,title,starts_at,ends_at,meet_url,status) VALUES
      ('meet-a','event-a','friend-a','見本の相談','2027-01-01T00:00:00Z','2027-01-01T01:00:00Z','https://meet.google.com/sample-only','confirmed'),
      ('meet-x','event-x','friend-a','取消','2026-12-20T00:00:00Z','2026-12-20T01:00:00Z','https://meet.google.com/cancelled-only','cancelled')`);
    expect(await resolveRecipientReservationVariables(f.db,input,['meet_url','reservation_datetime'])).toMatchObject({meet_url:'https://meet.google.com/sample-only'});
  });
  it('最も近い予約にMeet URLがなければ別の相談のURLを混ぜない',async()=>{
    booking('first','2027-01-01T00:00:00Z');
    f.raw.exec(`INSERT INTO meet_consultations(id,external_event_id,friend_id,title,starts_at,ends_at,meet_url) VALUES
      ('meet-a','event-a','friend-a','見本の相談','2027-02-01T00:00:00Z','2027-02-01T01:00:00Z','https://meet.google.com/sample-only')`);
    await expect(resolveRecipientReservationVariables(f.db,input,['meet_url','reservation_datetime'])).rejects.toMatchObject({keys:['meet_url']});
  });
  it('カレンダーの接続先の店が違えば本人が同じでも使わない',async()=>{
    f.raw.exec(`INSERT INTO google_calendar_connections(id,calendar_id,line_account_id) VALUES('connection','sample-calendar','account-b');
      INSERT INTO calendar_bookings(id,connection_id,friend_id,title,start_at,end_at,status) VALUES('calendar-booking','connection','friend-a','見本の相談','2027-01-01T00:00:00Z','2027-01-01T01:00:00Z','confirmed')`);
    await expect(recipientReservationVariables(f.db,{...input,reservation:{kind:'calendar',id:'calendar-booking'}})).rejects.toThrow('reservation_interpolation_unavailable');
  });
  it('店の所属列がない旧カレンダーでも本人に紐づく予約は保つ',async()=>{
    f.raw.exec(`INSERT INTO google_calendar_connections(id,calendar_id,line_account_id) VALUES('connection','sample-calendar',NULL);
      INSERT INTO calendar_bookings(id,connection_id,friend_id,title,start_at,end_at,status) VALUES('calendar-booking','connection','friend-a','見本の旧予約','2027-01-01T00:00:00Z','2027-01-01T01:00:00Z','confirmed')`);
    expect(await recipientReservationVariables(f.db,{...input,reservation:{kind:'calendar',id:'calendar-booking'}})).toMatchObject({course_name:'見本の旧予約'});
  });
  it('同時刻は種別とIDで順序を固定し、メニューの旧別名も返す',async()=>{
    booking('b','2027-01-01T00:00:00Z');booking('a','2027-01-01T00:00:00Z');
    expect(await recipientReservationVariables(f.db,input)).toMatchObject({course_name:'見本の相談',menu_name:'見本の相談',staff_name:'見本の担当'});
  });
  it('通常予約に紐づくMeetと人数を同じ予約から読む',async()=>{
    booking('a','2027-01-01T00:00:00Z');
    f.raw.exec(`INSERT INTO meet_consultations(id,external_event_id,friend_id,title,starts_at,ends_at,meet_url,booking_id) VALUES
      ('linked','linked-event','friend-a','見本の相談','2027-01-01T00:00:00Z','2027-01-01T01:00:00Z','https://meet.google.com/linked-only','a')`);
    expect(await resolveRecipientReservationVariables(f.db,input,['guest_count','meet_url','staff_name'])).toMatchObject({guest_count:'1',meet_url:'https://meet.google.com/linked-only',staff_name:'見本の担当'});
  });
  it.each(['expired','departed','anonymized'])('期限切れ・退店・匿名化の飲食予約を選ばない: %s',async kind=>{
    booking('a','2027-01-01T00:00:00Z');
    f.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status) VALUES
      ('dining','store-a','line','見本のお客さま','user-a',2,'2027-02-01T00:00:00Z','2027-02-01T02:00:00Z','confirmed')`);
    if(kind==='expired') f.raw.exec("UPDATE rt_reservations SET status='pending',hold_expires_at='2020-01-01T00:00:00Z' WHERE id='dining'");
    if(kind==='departed') f.raw.exec("INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('visited','dining','store-a','visited','2026-12-01T00:00:00Z'); UPDATE rt_reservations SET status='seated',departed_at='2026-12-01T01:00:00Z' WHERE id='dining'");
    if(kind==='anonymized') f.raw.exec("UPDATE rt_reservations SET customer_anonymized=1 WHERE id='dining'");
    expect((await recipientReservationVariables(f.db,input)).course_name).toBe('見本の相談');
  });
  it('明示予約の日時が壊れていれば構造化した理由で止める',async()=>{
    booking('a','not-a-date');
    await expect(recipientReservationVariables(f.db,{...input,reservation:{kind:'booking',id:'a'}})).rejects.toMatchObject({name:'ReservationInterpolationError',keys:['reservation_datetime']});
  });
  it('旧カレンダーのスタッフが別店なら本人予約でも使わない',async()=>{
    f.raw.exec(`INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff-b','account-b','社内名','見本担当B');
      INSERT INTO google_calendar_connections(id,calendar_id,line_account_id,staff_id) VALUES('connection','sample-calendar',NULL,'staff-b');
      INSERT INTO calendar_bookings(id,connection_id,friend_id,title,start_at,end_at,status) VALUES('calendar-booking','connection','friend-a','見本の予約','2027-01-01T00:00:00Z','2027-01-01T01:00:00Z','confirmed')`);
    await expect(recipientReservationVariables(f.db,{...input,reservation:{kind:'calendar',id:'calendar-booking'}})).rejects.toThrow('reservation_interpolation_unavailable');
  });
  it('イベントも対象の枠・本人・公開用担当名・人数をそろえる',async()=>{
    f.raw.exec(`INSERT INTO events(id,line_account_id,name) VALUES('event-a','account-a','見本の教室');
      INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,instructor_id) VALUES('slot-a','event-a','2027-01-01T00:00:00Z','2027-01-01T01:00:00Z',10,'staff-a');
      INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,party_size) VALUES('event-booking','account-a','event-a','slot-a','friend-a','confirmed','2026-12-12',2)`);
    expect(await recipientReservationVariables(f.db,{...input,reservation:{kind:'event',id:'event-booking'}})).toMatchObject({course_name:'見本の教室',guest_count:'2',staff_name:'見本の担当'});
  });
  it('店の時間帯で表示する',async()=>{
    booking('a','2027-01-01T09:00:00Z');f.raw.exec("INSERT INTO booking_settings(id,line_account_id,timezone) VALUES('settings-a','account-a','America/New_York')");
    expect((await recipientReservationVariables(f.db,input)).reservation_datetime).toContain('04:00');
  });
  it('予約がない時は空の辞書、必須値を使う送信は停止する',async()=>{
    expect(await recipientReservationVariables(f.db,input)).toEqual({});
    await expect(resolveRecipientReservationVariables(f.db,input,['reservation_datetime'])).rejects.toThrow('reservation_interpolation_unavailable');
  });
});
