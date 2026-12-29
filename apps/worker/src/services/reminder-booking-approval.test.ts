import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LineClient } from '@line-crm/line-sdk';
import { claimReminderDeliveryRun, getPendingReminderDeliveries, verifyClaimedRunBeforeSend } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processReminderDeliveries } from './reminder-delivery.js';

let item: ReturnType<typeof createTestD1>;
const now = new Date('2026-08-28T09:00:00Z');
const claim = { lineAccountId:'a', reminderId:'r', friendReminderId:'en', friendId:'f', reminderStepId:'s',
  scheduledAt:now.toISOString(), now:now.toISOString(), leaseExpiresAt:'2026-08-28T09:05:00Z' };
beforeEach(() => {
  vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('unexpected external request');}));
  vi.useFakeTimers({toFake:['Date']}); vi.setSystemTime(now);
  item=createTestD1({now:()=>new Date()});
  item.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','A','token','secret');
    INSERT INTO friends(id,line_user_id,line_account_id,is_following) VALUES('f','U-f','a',1);
    INSERT INTO reminders(id,name,line_account_id,is_active,trigger_type,delivery_mode) VALUES('r','予約案内','a',1,'booking','countdown');
    INSERT INTO reminder_steps(id,reminder_id,offset_minutes,message_type,message_content) VALUES('s','r',-60,'text','予約のご案内');
    INSERT INTO friend_reminders(id,friend_id,reminder_id,target_date,status,source_kind,source_id,created_at,updated_at)
      VALUES('en','f','r','2026-08-28T10:00:00Z','active','booking','b','2026-08-01T00:00:00Z','2026-08-01T00:00:00Z');
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff','a','担当','担当');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','a','予約',60,0);
    INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
      VALUES('b','a','f','staff','menu','2026-08-28T10:00:00Z','2026-08-28T11:00:00Z','2026-08-28T11:00:00Z','requested',0,'2026-08-28T08:00:00Z');
    INSERT INTO events(id,line_account_id,name,target_type) VALUES('event','a','クラス','single');
    INSERT INTO event_slots(id,event_id,starts_at,ends_at) VALUES('slot','event','2026-08-28T10:00:00Z','2026-08-28T11:00:00Z');
    INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at)
      VALUES('eb','a','event','slot','f','requested','2026-08-28T08:00:00Z');`);
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();item.raw.close();vi.useRealTimers();});
function source(kind:'booking'|'event') {
  item.raw.prepare('UPDATE friend_reminders SET source_kind=?,source_id=?').run(kind,kind==='booking'?'b':'eb');
  return kind==='booking'?'bookings':'event_bookings';
}
function state(table:string,status:string) {item.raw.prepare(`UPDATE ${table} SET status=?`).run(status);}
function runner(beforePush?:()=>Promise<void>) {
  const send=vi.fn(async()=>({data:{},requestId:'accepted'}));
  const client={pushMessageWithRequestId:send} as unknown as LineClient;
  return {send,run:()=>processReminderDeliveries(item.db,client,{now:new Date(),pause:async()=>{},resolveClient:async()=>client,beforePush})};
}
it.each(['booking','event'] as const)('%s: 承認待ちは取得も貸出もせず承認後に一通だけ送る',async kind=>{
  const table=source(kind),r=runner();
  expect(await getPendingReminderDeliveries(item.db)).toEqual([]);
  expect(await claimReminderDeliveryRun(item.db,claim)).toBeNull();
  await r.run();expect(r.send).not.toHaveBeenCalled();
  expect(item.raw.prepare('SELECT COUNT(*) n FROM reminder_delivery_runs').get()).toEqual({n:0});
  state(table,'confirmed');await r.run();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 却下・期限切れ・取消では送らない',async kind=>{
  const table=source(kind),r=runner();
  for(const status of ['rejected','expired','cancelled']) {
    state(table,status);expect(await getPendingReminderDeliveries(item.db)).toEqual([]);
    expect(await claimReminderDeliveryRun(item.db,claim)).toBeNull();await r.run();
  }
  expect(r.send).not.toHaveBeenCalled();
});
it.each(['booking','event'] as const)('%s: 貸出後の承認待ちは回数を戻し、承認後に送信できる',async kind=>{
  const table=source(kind);state(table,'confirmed');
  const run=await claimReminderDeliveryRun(item.db,claim);expect(run).not.toBeNull();
  state(table,'requested');
  expect(await verifyClaimedRunBeforeSend(item.db,{id:run!.id,friendReminderId:'en',now:claim.now,
    leaseExpiresAt:'2026-08-28T09:06:00Z',expectedLeaseExpiresAt:claim.leaseExpiresAt})).toBe(false);
  expect(item.raw.prepare('SELECT status,attempt_count,retry_cycle_attempt_count FROM reminder_delivery_runs').get())
    .toEqual({status:'queued',attempt_count:0,retry_cycle_attempt_count:0});
  state(table,'confirmed');const r=runner();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 送信直前に承認待ちへ変わっても送らず回復する',async kind=>{
  const table=source(kind);state(table,'confirmed');
  const r=runner(async()=>{state(table,'requested');});await r.run();expect(r.send).not.toHaveBeenCalled();
  expect(item.raw.prepare('SELECT status,attempt_count,retry_cycle_attempt_count FROM reminder_delivery_runs').get())
    .toEqual({status:'queued',attempt_count:0,retry_cycle_attempt_count:0});
  state(table,'confirmed');const approved=runner();await approved.run();expect(approved.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 自動承認済みの予約は一通だけ送る',async kind=>{
  const table=source(kind);state(table,'confirmed');const r=runner();await r.run();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event','manual'] as const)('%s: 対応予約がない登録と予約以外の登録を妨げない',async kind=>{
  item.raw.prepare('UPDATE friend_reminders SET source_kind=?,source_id=?').run(kind,kind==='manual'?'b':'missing');
  const r=runner();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 送信権の最終更新で状態を読み直す',async kind=>{
  const table=source(kind);state(table,'confirmed');
  const prepare=item.db.prepare.bind(item.db);
  const spy=vi.spyOn(item.db,'prepare').mockImplementation(sql=>{
    if(sql.includes("SET last_error_code='delivery_started'")) state(table,'requested');
    return prepare(sql);
  });
  const r=runner();await r.run();expect(r.send).not.toHaveBeenCalled();spy.mockRestore();
  expect(item.raw.prepare('SELECT status,attempt_count FROM reminder_delivery_runs').get()).toEqual({status:'queued',attempt_count:0});
  state(table,'confirmed');const approved=runner();await approved.run();expect(approved.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 貸出後の却下・期限切れ・取消を送信直前に止める',async kind=>{
  const table=source(kind);
  for(const status of ['rejected','expired','cancelled']) {
    state(table,'confirmed');const run=await claimReminderDeliveryRun(item.db,claim);expect(run).not.toBeNull();
    state(table,status);
    expect(await verifyClaimedRunBeforeSend(item.db,{id:run!.id,friendReminderId:'en',now:claim.now,
      leaseExpiresAt:'2026-08-28T09:06:00Z',expectedLeaseExpiresAt:claim.leaseExpiresAt})).toBe(false);
    expect(item.raw.prepare('SELECT status FROM reminder_delivery_runs').get()).toEqual({status:'cancelled'});
    item.raw.exec('DELETE FROM reminder_delivery_runs');
  }
});
it.each(['booking','event'] as const)('%s: 承認待ちの間に過ぎた通を除き未来の通だけ送る',async kind=>{
  const table=source(kind),r=runner();await r.run();expect(r.send).not.toHaveBeenCalled();
  vi.setSystemTime(new Date('2026-08-28T09:30:00Z'));state(table,'confirmed');
  item.raw.prepare(`UPDATE ${table} SET decided_at=?`).run(new Date().toISOString());
  item.raw.exec("INSERT INTO reminder_steps(id,reminder_id,offset_minutes,message_type,message_content) VALUES('future','r',-10,'text','未来の案内')");
  await r.run();expect(r.send).not.toHaveBeenCalled();
  expect(item.raw.prepare('SELECT status,last_error_code FROM reminder_delivery_runs').get()).toEqual({status:'skipped',last_error_code:'scheduled_before_approval'});
  vi.setSystemTime(new Date('2026-08-28T09:50:00Z'));
  await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each((['booking','event'] as const).flatMap(kind=>['requested','rejected','expired','cancelled','confirmed'].map(status=>({kind,status}))))('$kind: 予約専用の配信経路は$statusで状態に従う',async ({kind,status})=>{
  const table=source(kind),sender=vi.fn(async()=>{});
  const {processDueReminders}=await import('../features/booking/booking-reminders.js');
  const {processDueEventReminders}=await import('./event-booking-reminders.js');
  state(table,status);
  if(kind==='booking') item.raw.exec("INSERT INTO booking_reminders(id,booking_id,kind,scheduled_at) VALUES('legacy','b','hours_before','2026-08-28T09:00:00.000Z')");
  else item.raw.exec("INSERT INTO event_booking_reminders(id,booking_id,kind,scheduled_at,booking_version) SELECT 'legacy','eb','hours_before','2026-08-28T09:00:00.000Z',lock_version FROM event_bookings WHERE id='eb'");
  const run=()=>kind==='booking'?processDueReminders(item.db,{now,sender}):processDueEventReminders(item.db,{now,sender});
  await run();await run();expect(sender).toHaveBeenCalledTimes(status==='confirmed'?1:0);
});

it.each(['booking','event'] as const)('%s: 承認後のcron遅延でも送信予定を失わない',async kind=>{
  const table=source(kind);state(table,'confirmed');
  item.raw.prepare(`UPDATE ${table} SET decided_at=?`).run('2026-08-28T08:30:00Z');
  vi.setSystemTime(new Date('2026-08-28T09:30:00Z'));const r=runner();await r.run();
  expect(r.send).toHaveBeenCalledOnce();
});

it.each(['booking','event'] as const)('%s: 承認と同時刻の予定は送る',async kind=>{
 const table=source(kind);state(table,'confirmed');
 item.raw.prepare(`UPDATE ${table} SET decided_at=?`).run(now.toISOString());
 const r=runner();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 試行済みの通を承認前の予定として捨てない',async kind=>{
 const table=source(kind);state(table,'confirmed');
 const run=await claimReminderDeliveryRun(item.db,claim);expect(run).not.toBeNull();
 item.raw.exec("UPDATE reminder_delivery_runs SET status='retry_wait',next_retry_at='2026-08-28T09:00:00Z',lease_expires_at=NULL,last_error_code='line_temporary_failure'");
 item.raw.prepare(`UPDATE ${table} SET decided_at=?`).run('2026-08-28T09:30:00Z');
 vi.setSystemTime(new Date('2026-08-28T09:30:00Z'));
 const r=runner();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 日時変更後も承認時刻で過去と未来を分ける',async kind=>{
 const table=source(kind);state(table,'confirmed');
 item.raw.prepare(`UPDATE ${table} SET decided_at=?`).run('2026-08-28T09:30:00Z');
 item.raw.exec("UPDATE friend_reminders SET target_date='2026-08-28T11:00:00Z'");
 vi.setSystemTime(new Date('2026-08-28T10:00:00Z'));
 const r=runner();await r.run();expect(r.send).toHaveBeenCalledOnce();
});
it.each(['booking','event'] as const)('%s: 予約専用経路も承認前の未送信予定を止める',async kind=>{
 const table=source(kind);state(table,'confirmed');
 item.raw.prepare(`UPDATE ${table} SET decided_at=?`).run('2026-08-28T09:30:00Z');
 const sender=vi.fn(async()=>{});
 if(kind==='booking') {
   item.raw.exec("INSERT INTO booking_reminders(id,booking_id,kind,scheduled_at) VALUES('old','b','hours_before','2026-08-28T09:00:00.000Z')");
   const {processDueReminders}=await import('../features/booking/booking-reminders.js');await processDueReminders(item.db,{now,sender});
 } else {
   item.raw.exec("INSERT INTO event_booking_reminders(id,booking_id,kind,scheduled_at,booking_version) SELECT 'old','eb','hours_before','2026-08-28T09:00:00.000Z',lock_version FROM event_bookings WHERE id='eb'");
   const {processDueEventReminders}=await import('./event-booking-reminders.js');await processDueEventReminders(item.db,{now,sender});
 }
 expect(sender).not.toHaveBeenCalled();
 const reminderTable=kind==='booking'?'booking_reminders':'event_booking_reminders';
 expect(item.raw.prepare(`SELECT status,last_error FROM ${reminderTable}`).get()).toEqual({status:'cancelled',last_error:'scheduled_before_approval'});
});
