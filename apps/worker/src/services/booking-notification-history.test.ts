import { runExpirer } from '../features/booking/booking-expirer.js';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {Message} from '@line-crm/line-sdk';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {notifyForBooking} from '../features/booking/booking-notification.js';
import {sendBookingNotification} from '../features/booking/booking-notifier.js';
import {bookingNoticeMessages} from '../features/booking/booking-notice-template.js';
vi.mock('../features/booking/booking-notifier.js',async original=>({...await original<typeof import('../features/booking/booking-notifier.js')>(),sendBookingNotification:vi.fn(async()=>{})}));
vi.mock('../features/booking/booking-notice-template.js',async original=>({...await original<typeof import('../features/booking/booking-notice-template.js')>(),bookingNoticeMessages:vi.fn(async(_db,input)=>input.fallback)}));
vi.mock('./feature-enforcement.js',()=>({featureJobCanRun:async()=>true}));
let item:SqliteD1;
const NOW=new Date('2026-11-02T00:00:00Z');
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(NOW);vi.clearAllMocks();item=createTestD1();
 item.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id)VALUES('a','c','A','token','secret','liff-a');
 INSERT INTO friends(id,line_user_id,line_account_id,is_following)VALUES('f','U-f','a',1);
 INSERT INTO staff(id,line_account_id,name,display_name)VALUES('s','a','teacher','teacher');
 INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,cancel_deadline_hours_before)VALUES('m','a','class-original',60,100,24);
 INSERT INTO booking_settings(id,line_account_id,timezone,cancel_deadline_minutes_before)VALUES('settings','a','Asia/Tokyo',60);
 INSERT INTO account_styles(line_account_id,style,updated_at)VALUES('a','lesson','2026-10-01');
 INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at,notification_policy_snapshot)
 VALUES('b','a','f','s','m','2026-11-04T00:00:00Z','2026-11-04T01:00:00Z','2026-11-04T01:00:00Z','confirmed',100,'2026-10-01','{}');`);
});
afterEach(()=>{item.raw.close();vi.useRealTimers();});

const history=()=>item.raw.prepare('SELECT friend_id,line_account_id,direction,delivery_type,source,message_type,content FROM messages_log ORDER BY id').all();
it('records exactly the confirmed text in the inbox once without changing recipient or retry key',async()=>{
 await notifyForBooking(item.db,'b','approved');
 const sent=vi.mocked(sendBookingNotification).mock.calls[0]![0];
 expect(sendBookingNotification).toHaveBeenCalledOnce();
 expect(sent.toLineUserId).toBe('U-f');
 const operation=item.raw.prepare('SELECT id FROM booking_operation_runs').get() as {id:string};
 expect(sent.retryKey).toBe(operation.id);
 const message=sent.messages![0]!;
 expect(message.type).toBe('text');
 expect(history()).toEqual([{friend_id:'f',line_account_id:'a',direction:'outgoing',delivery_type:'push',source:'booking',message_type:'text',content:message.type==='text'?message.text:''}]);
 await notifyForBooking(item.db,'b','approved');
 expect(sendBookingNotification).toHaveBeenCalledOnce();expect(history()).toHaveLength(1);
});
it('records each delivered card or text using the inbox payload format',async()=>{
 const messages:Message[]=[{type:'text',text:'sent text'},{type:'flex',altText:'booking card',contents:{type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'text',text:'sent card'}]}}}];
 vi.mocked(bookingNoticeMessages).mockResolvedValueOnce(messages);
 await notifyForBooking(item.db,'b','approved');
 expect(vi.mocked(sendBookingNotification).mock.calls[0]![0].messages).toEqual(messages);
 expect(history()).toEqual([
  expect.objectContaining({message_type:'text',content:'sent text'}),
  expect.objectContaining({message_type:'flex',content:JSON.stringify(messages[1]!.type==='flex'?messages[1]!.contents:null)}),
 ]);
});
it('does not invent delivered inbox history after an unknown send or resend it',async()=>{
 vi.mocked(sendBookingNotification).mockRejectedValueOnce(new Error('lost response'));
 await expect(notifyForBooking(item.db,'b','approved')).rejects.toThrow();
 expect(history()).toEqual([]);
 await expect(notifyForBooking(item.db,'b','approved')).rejects.toThrow('delivery_unknown');
 expect(sendBookingNotification).toHaveBeenCalledOnce();
});
it('does not record or send a confirmation blocked by the saved notification policy',async()=>{
 item.raw.exec(`UPDATE bookings SET notification_policy_snapshot='{"send_line_confirmation":false}'`);
 await expect(notifyForBooking(item.db,'b','approved')).rejects.toThrow();
 expect(sendBookingNotification).not.toHaveBeenCalled();expect(history()).toEqual([]);
});

it('rolls back history with a failed success checkpoint and never sends again',async()=>{
 item.raw.exec("CREATE TRIGGER fail_booking_history BEFORE INSERT ON messages_log BEGIN SELECT RAISE(ABORT,'test storage failure'); END");
 await expect(notifyForBooking(item.db,'b','approved')).rejects.toThrow();
 expect(history()).toEqual([]);
 expect(item.raw.prepare('SELECT status,error_code FROM booking_operation_runs').get()).toMatchObject({status:'permanent_failed',error_code:'delivery_unknown'});
 item.raw.exec('DROP TRIGGER fail_booking_history');
 await expect(notifyForBooking(item.db,'b','approved')).rejects.toThrow('delivery_unknown');
 expect(sendBookingNotification).toHaveBeenCalledOnce();expect(history()).toEqual([]);
});
it('does not attach an in-flight send to a friend moved into another account',async()=>{
 item.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret)VALUES('other','other','Other','token','secret')");
 vi.mocked(sendBookingNotification).mockImplementationOnce(async()=>{item.raw.exec("UPDATE friends SET line_account_id='other' WHERE id='f'");});
 await notifyForBooking(item.db,'b','approved');
 expect(sendBookingNotification).toHaveBeenCalledOnce();expect(history()).toEqual([]);
});

it.each(['requested', 'approved', 'rejected'] as const)('hotel: %s の通知を一度だけ送信し、承認前に確定と伝えない', async kind => {
 item.raw.exec("UPDATE account_styles SET style='hotel'; UPDATE bookings SET status='requested'");
 await notifyForBooking(item.db,'b','approved');
 expect(sendBookingNotification).not.toHaveBeenCalled();
 const status = kind === 'approved' ? 'confirmed' : kind === 'rejected' ? 'rejected' : 'requested';
 item.raw.prepare('UPDATE bookings SET status=?').run(status);
 await notifyForBooking(item.db,'b',kind);
 await notifyForBooking(item.db,'b',kind);
 expect(sendBookingNotification).toHaveBeenCalledOnce();
 const sent=vi.mocked(sendBookingNotification).mock.calls[0]![0];
 expect(sent.ctx.style).toBe('hotel');
 expect(sent.kind).toBe(kind);
 const message=sent.messages![0]!;
 expect(message.type).toBe('text');
 if(message.type==='text') {
   if(kind==='approved') expect(message.text).toContain('確定しました');
   else expect(message.text).not.toContain('確定しました');
 }
 expect(history()).toHaveLength(1);
});

it('期限切れ通知を同じ台帳と受信箱へ一度だけ残す',async()=>{
 item.raw.exec("UPDATE bookings SET status='expired'");
 await notifyForBooking(item.db,'b','expired');await notifyForBooking(item.db,'b','expired');
 expect(sendBookingNotification).toHaveBeenCalledOnce();expect(history()).toHaveLength(1);
 expect(item.raw.prepare('SELECT status,result_json FROM booking_operation_runs').get()).toMatchObject({status:'succeeded',result_json:expect.stringContaining('expired')});
});
it('期限切れ通知の結果不明は再送しない',async()=>{
 item.raw.exec("UPDATE bookings SET status='expired'");
 vi.mocked(sendBookingNotification).mockRejectedValueOnce(new Error('lost response'));
 await expect(notifyForBooking(item.db,'b','expired')).rejects.toThrow();
 await expect(notifyForBooking(item.db,'b','expired')).rejects.toThrow('delivery_unknown');
 expect(sendBookingNotification).toHaveBeenCalledOnce();expect(history()).toHaveLength(0);
});

it('開始時刻ちょうどで失効候補を選ぶ',async()=>{
 item.raw.exec("UPDATE bookings SET status='requested',requested_at='2026-11-01T23:00:00Z',starts_at='2026-11-02T00:00:00Z'");
 const sender=vi.fn(async()=>{});
 expect((await runExpirer(item.db,{now:NOW,sender})).expired).toBe(1);
 expect(item.raw.prepare('SELECT status FROM bookings').get()).toEqual({status:'expired'});
 expect(sender).toHaveBeenCalledOnce();
});
it('失効候補の取得後に開始時刻が延びた予約は失効させない',async()=>{
 item.raw.exec("UPDATE bookings SET status='requested',requested_at='2026-11-01T23:00:00Z',starts_at='2026-11-02T00:00:00Z'");
 const prepare=item.db.prepare.bind(item.db);
 vi.spyOn(item.db,'prepare').mockImplementation(sql=>{
   if(sql.includes("UPDATE bookings SET confirmation_revision = confirmation_revision + 1, status='expired'"))
     item.raw.exec("UPDATE bookings SET starts_at='2026-11-03T00:00:00Z'");
   return prepare(sql);
 });
 const sender=vi.fn(async()=>{});
 expect((await runExpirer(item.db,{now:NOW,sender})).expired).toBe(0);
 expect(sender).not.toHaveBeenCalled();
 expect(item.raw.prepare('SELECT status FROM bookings').get()).toEqual({status:'requested'});
});
