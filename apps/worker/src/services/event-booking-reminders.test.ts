import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { BookingExternalCircuits } from '../features/booking/booking-external-circuits.js';
import { afterEach,describe, expect, test, vi } from 'vitest';
import {
  computeRemindersForBooking,
  insertRemindersForBooking,
  cancelPendingRemindersFor,
} from './event-booking-reminders.js';

describe('computeRemindersForBooking', () => {
  const now = new Date('2026-05-09T00:00:00Z');

  test('day_before only when enabled', () => {
    const out = computeRemindersForBooking({
      starts_at_utc: '2099-06-01T01:00:00Z', // 10:00 JST
      reminder_day_before_enabled: true,
      reminder_hours_before: null,
      now,
    });
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('day_before');
    // 2099-05-31 の18時 JST は09時 UTCになる。
    expect(out[0].scheduled_at).toBe('2099-05-31T09:00:00.000Z');
  });

  test('hours_before only when set', () => {
    const out = computeRemindersForBooking({
      starts_at_utc: '2099-06-01T10:00:00Z',
      reminder_day_before_enabled: false,
      reminder_hours_before: 2,
      now,
    });
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('hours_before');
    expect(out[0].scheduled_at).toBe('2099-06-01T08:00:00.000Z');
  });

  test('both when configured', () => {
    const out = computeRemindersForBooking({
      starts_at_utc: '2099-06-01T01:00:00Z',
      reminder_day_before_enabled: true,
      reminder_hours_before: 1,
      now,
    });
    expect(out).toHaveLength(2);
    expect(out.map((r) => r.kind).sort()).toEqual(['day_before', 'hours_before']);
  });

  test('past day_before is dropped', () => {
    const out = computeRemindersForBooking({
      starts_at_utc: '2026-05-08T10:00:00Z', // already past relative to now
      reminder_day_before_enabled: true,
      reminder_hours_before: null,
      now,
    });
    expect(out).toHaveLength(0);
  });

  test('past hours_before is dropped', () => {
    const out = computeRemindersForBooking({
      starts_at_utc: '2026-05-09T01:00:00Z',
      reminder_day_before_enabled: false,
      reminder_hours_before: 2,
      now,
    });
    expect(out).toHaveLength(0);
  });

  test('hours_before <= 0 is ignored', () => {
    const out = computeRemindersForBooking({
      starts_at_utc: '2099-06-01T10:00:00Z',
      reminder_day_before_enabled: false,
      reminder_hours_before: 0,
      now,
    });
    expect(out).toHaveLength(0);
  });

  test('日跨ぎ JST 23:00 → UTC 14:00 の前日計算が正しい', () => {
    // 2099-06-01 23:00 JST = 2099-06-01 14:00 UTC
    // 前日通知は2099-05-31の18時 JST、09時 UTCを予定する。
    const out = computeRemindersForBooking({
      starts_at_utc: '2099-06-01T14:00:00Z',
      reminder_day_before_enabled: true,
      reminder_hours_before: null,
      now,
    });
    expect(out[0].scheduled_at).toBe('2099-05-31T09:00:00.000Z');
  });
});

interface ReminderRow {
  id: string;
  booking_id: string;
  kind: string;
  scheduled_at: string;
  status: string;
  retry_count: number;
}

function memDB(state: { rows: ReminderRow[] }): D1Database {
  return {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T>() { return null as T | null; },
        async all() { return { results: [] }; },
        async run() {
          if (sql.startsWith('INSERT INTO event_booking_reminders')) {
            const [id, booking_id, kind, scheduled_at] = bound as [string, string, string, string];
            if (state.rows.some((row) => (
              row.booking_id === booking_id
              && row.kind === kind
              && row.scheduled_at === scheduled_at
            ))) {
              return { success: true, meta: { changes: 0 } };
            }
            state.rows.push({ id, booking_id, kind, scheduled_at, status: 'pending', retry_count: 0 });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.startsWith('UPDATE event_booking_reminders')) {
            const [booking_id] = bound as [string];
            let n = 0;
            for (const r of state.rows) {
              if (r.booking_id === booking_id && r.status === 'pending') {
                r.status = 'cancelled';
                n++;
              }
            }
            return { success: true, meta: { changes: n } };
          }
          return { success: true, meta: {} };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;
}

describe('insertRemindersForBooking', () => {
  test('inserts each reminder with status=pending', async () => {
    const state = { rows: [] as ReminderRow[] };
    const db = memDB(state);
    await insertRemindersForBooking(db, 'b1', [
      { kind: 'day_before', scheduled_at: '2099-05-31T09:00:00.000Z' },
      { kind: 'hours_before', scheduled_at: '2099-06-01T08:00:00.000Z' },
    ]);
    expect(state.rows).toHaveLength(2);
    expect(state.rows.every((r) => r.status === 'pending')).toBe(true);
    expect(state.rows.every((r) => r.booking_id === 'b1')).toBe(true);
  });

  test('empty input is a no-op', async () => {
    const state = { rows: [] as ReminderRow[] };
    const db = memDB(state);
    await insertRemindersForBooking(db, 'b1', []);
    expect(state.rows).toHaveLength(0);
  });

  test('同じ予約の同じ通知を再登録しても重複しない', async () => {
    const state = { rows: [] as ReminderRow[] };
    const db = memDB(state);
    const reminders = [
      { kind: 'day_before' as const, scheduled_at: '2099-05-31T09:00:00.000Z' },
      { kind: 'hours_before' as const, scheduled_at: '2099-06-01T08:00:00.000Z' },
    ];

    await insertRemindersForBooking(db, 'b1', reminders);
    await insertRemindersForBooking(db, 'b1', reminders);

    expect(state.rows).toHaveLength(2);
  });
});

describe('cancelPendingRemindersFor', () => {
  test('cancels only pending reminders for the given booking', async () => {
    const state = {
      rows: [
        { id: 'r1', booking_id: 'b1', kind: 'day_before', scheduled_at: 'x', status: 'pending', retry_count: 0 },
        { id: 'r2', booking_id: 'b1', kind: 'hours_before', scheduled_at: 'x', status: 'sent', retry_count: 0 },
        { id: 'r3', booking_id: 'b2', kind: 'day_before', scheduled_at: 'x', status: 'pending', retry_count: 0 },
      ],
    };
    const db = memDB(state);
    await cancelPendingRemindersFor(db, 'b1');
    expect(state.rows[0].status).toBe('cancelled');
    expect(state.rows[1].status).toBe('sent');
    expect(state.rows[2].status).toBe('pending');
  });
});

import { processDueEventReminders } from './event-booking-reminders.js';

interface DueRow {
  id: string;
  booking_id: string;
  kind: string;
  retry_count: number;
  event_name: string;
  venue_name: string | null;
  venue_url: string | null;
  starts_at: string;
  channel_access_token: string;
  line_user_id: string;
  reminder_hours_before: number | null;
  status: string;
  scheduled_at: string;
  sent_at: string | null;
  last_error: string | null;
}

const opened:Array<ReturnType<typeof createTestD1>>=[];
afterEach(()=>{for(const item of opened.splice(0))item.raw.close()});
function dueDB(state: { rows: DueRow[] }): D1Database {
  const item=createTestD1();opened.push(item);const raw=item.raw;
  raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret)VALUES('a','c','account','tok','s');
    INSERT INTO friends(id,line_user_id,line_account_id,is_following)VALUES('f','U1','a',1)`);
  for(const row of state.rows){
    raw.prepare(`INSERT INTO events(id,line_account_id,name,target_type,venue_name,venue_url,reminder_hours_before)
      VALUES(?,'a',?,'single',?,?,?)`).run(`e-${row.id}`,row.event_name,row.venue_name,row.venue_url,row.reminder_hours_before);
    raw.prepare(`INSERT INTO event_slots(id,event_id,starts_at,ends_at)VALUES(?,?,?,?)`)
      .run(`s-${row.id}`,`e-${row.id}`,row.starts_at,row.starts_at);
    raw.prepare(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at)
      VALUES(?,'a',?,?,'f','confirmed','2026-01-01')`).run(row.booking_id,`e-${row.id}`,`s-${row.id}`);
    raw.prepare(`INSERT INTO event_booking_reminders(id,booking_id,kind,scheduled_at,status,retry_count)
      VALUES(?,?,?,?,?,?)`).run(row.id,row.booking_id,row.kind,row.scheduled_at,row.status,row.retry_count);
    for(const field of ['status','retry_count','sent_at','last_error'])Object.defineProperty(row,field,{get:()=>
      (raw.prepare(`SELECT ${field} FROM event_booking_reminders WHERE id=?`).get(row.id) as Record<string,unknown>)[field]});
  }
  return item.db;
}

function dueRow(over: Partial<DueRow> = {}): DueRow {
  return {
    id: 'r1', booking_id: 'b1', kind: 'day_before', retry_count: 0,
    event_name: 'X', venue_name: null, venue_url: null,
    starts_at: '2099-06-01T10:00:00Z',
    channel_access_token: 'tok',
    line_user_id: 'U1',
    reminder_hours_before: null,
    status: 'pending',
    scheduled_at: '2026-05-09T00:00:00Z',
    sent_at: null,
    last_error: null,
    ...over,
  };
}

describe('processDueEventReminders', () => {
  test('sends due pending reminders', async () => {
    const state = { rows: [dueRow({ id: 'r1' })] };
    const db = dueDB(state);
    const sender = vi.fn(async () => undefined);
    const result = await processDueEventReminders(db, {
      now: new Date('2026-05-09T01:00:00Z'),
      sender,
    });
    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(state.rows[0].status).toBe('sent');
    expect(sender).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'reminder_day_before' }),
    );
  });

  test('skips future-scheduled reminders', async () => {
    const state = { rows: [dueRow({ id: 'r1', scheduled_at: '2099-06-01T00:00:00Z' })] };
    const db = dueDB(state);
    const sender = vi.fn(async () => undefined);
    const result = await processDueEventReminders(db, {
      now: new Date('2026-05-09T01:00:00Z'),
      sender,
    });
    expect(result).toEqual({ sent: 0, failed: 0 });
    expect(sender).not.toHaveBeenCalled();
  });

  test('marks failed_permanent after retry_count >= max', async () => {
    const state = {
      rows: [dueRow({ id: 'r1', retry_count: 2 })], // REMINDER_MAX_RETRY=3
    };
    const db = dueDB(state);
    const sender = vi.fn(async () => { throw new Error('boom'); });
    const result = await processDueEventReminders(db, {
      now: new Date('2026-05-09T01:00:00Z'),
      sender,
    });
    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(state.rows[0].status).toBe('failed_permanent');
    expect(state.rows[0].retry_count).toBe(3);
  });

  test('marks an uncertain first send failed_permanent without a replay', async () => {
    const state = { rows: [dueRow({ id: 'r1', retry_count: 0 })] };
    const db = dueDB(state);
    const sender = vi.fn(async () => { throw new Error('temp'); });
    await processDueEventReminders(db, {
      now: new Date('2026-05-09T01:00:00Z'),
      sender,
    });
    expect(state.rows[0].status).toBe('failed_permanent');
    expect(state.rows[0].retry_count).toBe(1);
    expect(state.rows[0].last_error).toBe('delivery_unknown');
  });

  test('hours_before kind passes hoursBefore from event setting', async () => {
    const state = { rows: [dueRow({ id: 'r1', kind: 'hours_before', reminder_hours_before: 2 })] };
    const db = dueDB(state);
    const sender = vi.fn(async () => undefined);
    await processDueEventReminders(db, {
      now: new Date('2026-05-09T01:00:00Z'),
      sender,
    });
    expect(sender).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'reminder_hours_before',
        ctx: expect.objectContaining({ hoursBefore: 2 }),
      }),
    );
  });
});

describe('W5 durable reminder delivery',()=>{
 test('外部受理後の通知済み保存が失敗したら不明で停止し、再送しない',async()=>{
  const state={rows:[dueRow()]},db=dueDB(state),item=opened.at(-1)!;
  item.raw.exec(`CREATE TRIGGER stop_result BEFORE UPDATE ON event_booking_reminders
    WHEN NEW.status='sent' BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  const now=new Date('2026-05-09T01:00:00Z'),sender=vi.fn(async()=>undefined);
  expect(await processDueEventReminders(db,{now,sender})).toEqual({sent:0,failed:1});
  expect(item.raw.prepare("SELECT status FROM workflow_steps WHERE process_kind='booking_line_delivery'").get())
    .toEqual({status:'unknown'});
  item.raw.exec('DROP TRIGGER stop_result');
  await processDueEventReminders(db,{now:new Date(now.getTime()+600000),sender});
  expect(sender).toHaveBeenCalledTimes(1);expect(state.rows[0].status).toBe('failed_permanent');
 });
 test('遮断中は外部要求0・試行数0のまま、再開後は同じ予定を送る',async()=>{
  const state={rows:[dueRow()]},db=dueDB(state),item=opened.at(-1)!;
  const base=Date.parse('2026-05-09T01:00:00Z'),circuit=new BookingExternalCircuits(db);
  const scope={accountId:'a',storeId:'a',destination:'line',connectionId:'a'};
  for(let n=0;n<5;n++){const admission=await circuit.acquire(scope,base);if(admission.allowed)await circuit.settle(admission.lease,'failure',base);}
  const sender=vi.fn(async()=>undefined);
  for(let n=0;n<4;n++)expect(await processDueEventReminders(db,{now:new Date(base+n*1000),sender})).toEqual({sent:0,failed:0});
  expect(sender).not.toHaveBeenCalled();
  expect(state.rows[0].status).toBe('pending');expect(state.rows[0].retry_count).toBe(0);
  expect(item.raw.prepare("SELECT status,attempt_count FROM workflow_steps WHERE process_kind='event_reminder'").get())
    .toEqual({status:'pending',attempt_count:0});
  expect(await processDueEventReminders(db,{now:new Date(base+31_000),sender})).toEqual({sent:1,failed:0});
  expect(sender).toHaveBeenCalledTimes(1);
 });
 test('holds the send lease across await and a concurrent cron cannot send',async()=>{
  const state={rows:[dueRow()]},db=dueDB(state);let started!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>started=resolve),wait=new Promise<void>(resolve=>release=resolve);
  const sender=vi.fn(async()=>{started();await wait});const now=new Date('2026-05-09T01:00:00Z');
  const first=processDueEventReminders(db,{now,sender});await entered;
  expect(await processDueEventReminders(db,{now,sender})).toEqual({sent:0,failed:0});
  release();await first;expect(sender).toHaveBeenCalledTimes(1);
 });
 test('lost acknowledgement keeps the original text and retry key, and never replays',async()=>{
  const state={rows:[dueRow()]},db=dueDB(state),item=opened.at(-1)!;
  const sender=vi.fn(async(_params:Parameters<import('./event-booking-notifier.js').EventBookingNotificationSender>[0])=>{throw new Error('secret provider body')});const base=Date.parse('2026-05-09T01:00:00Z');
  await processDueEventReminders(db,{now:new Date(base),sender});
  item.raw.prepare("UPDATE events SET name='changed'").run();
  await processDueEventReminders(db,{now:new Date(base+30_000),sender});expect(sender).toHaveBeenCalledTimes(1);
  for(let n=1;n<4;n++)await processDueEventReminders(db,{now:new Date(base+n*60_000),sender});
  expect(sender).toHaveBeenCalledTimes(1);
  expect(state.rows[0].status).toBe('failed_permanent');
  expect(sender.mock.calls[0]![0].ctx.eventName).toBe('X');
  expect(sender.mock.calls[0]![0].retryKey).toBeTruthy();
  expect(JSON.stringify(item.raw.prepare('SELECT input_json,error_code FROM workflow_steps').all())).not.toContain('secret provider body');
  expect(JSON.stringify(item.raw.prepare('SELECT input_json FROM workflow_steps').all())).not.toContain('tok');
 });
 test('compares mixed timezone offset starts_at by actual instant',async()=>{
  const state={rows:[
   dueRow({id:'past-offset',booking_id:'b-past',starts_at:'2026-05-09T09:30:00+09:00',scheduled_at:'2026-05-09T00:00:00Z'}),
   dueRow({id:'future-offset',booking_id:'b-future',starts_at:'2026-05-09T00:00:00-05:00',scheduled_at:'2026-05-09T00:00:00Z'}),
  ]};
  const db=dueDB(state);
  const sender=vi.fn(async()=>undefined);
  const result=await processDueEventReminders(db,{now:new Date('2026-05-09T01:00:00Z'),sender});
  expect(result).toEqual({sent:1,failed:0});
  expect(state.rows[0].status).toBe('pending');
  expect(state.rows[1].status).toBe('sent');
 });

 test('uses status and scheduled_at range index while accurately filtering mixed timezones up to +14:00', async () => {
  const state = {
   rows: [
    dueRow({ id: 'due-plus14', booking_id: 'b-p14', starts_at: '2026-05-12T10:00:00Z', scheduled_at: '2026-05-10T09:30:00+14:00' }),
    dueRow({ id: 'future-plus14', booking_id: 'b-fp14', starts_at: '2026-05-12T10:00:00Z', scheduled_at: '2026-05-10T10:30:00+14:00' }),
    dueRow({ id: 'due-minus12', booking_id: 'b-m12', starts_at: '2026-05-12T10:00:00Z', scheduled_at: '2026-05-09T07:00:00-12:00' }),
    dueRow({ id: 'future-minus12', booking_id: 'b-fm12', starts_at: '2026-05-12T10:00:00Z', scheduled_at: '2026-05-09T09:00:00-12:00' }),
    dueRow({ id: 'far-future-utc', booking_id: 'b-far', starts_at: '2026-06-01T10:00:00Z', scheduled_at: '2026-05-30T09:00:00Z' }),
   ],
  };
  const db = dueDB(state);
  const item = opened.at(-1)!;
  let capturedDueQuery: { sql: string; args: unknown[] } | null = null;
  const originalPrepare = db.prepare.bind(db);
  vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
   const statement = originalPrepare(sql);
   if (!sql.includes('SELECT r.id') || !sql.includes('FROM event_booking_reminders r')) {
    return statement;
   }
   const originalBind = statement.bind.bind(statement);
   statement.bind = (...args: unknown[]) => {
    capturedDueQuery = { sql, args };
    return originalBind(...args);
   };
   return statement;
  });

  const sender = vi.fn(async () => undefined);
  const result = await processDueEventReminders(db, {
   now: new Date('2026-05-09T20:00:00Z'),
   sender,
  });

  expect(result).toEqual({ sent: 2, failed: 0 });
  expect(state.rows.find(r => r.id === 'due-plus14')?.status).toBe('sent');
  expect(state.rows.find(r => r.id === 'due-minus12')?.status).toBe('sent');
  expect(state.rows.find(r => r.id === 'future-plus14')?.status).toBe('pending');
  expect(state.rows.find(r => r.id === 'future-minus12')?.status).toBe('pending');
  expect(state.rows.find(r => r.id === 'far-future-utc')?.status).toBe('pending');

  expect(capturedDueQuery).not.toBeNull();
  const plan = item.raw
   .prepare(`EXPLAIN QUERY PLAN ${capturedDueQuery!.sql}`)
   .all(...(capturedDueQuery!.args as Parameters<ReturnType<typeof item.raw.prepare>['all']>)) as Array<{ detail: string }>;
  expect(
   plan.some(
    step =>
     step.detail.includes('idx_event_booking_reminders_status_scheduled')
     && step.detail.includes('scheduled_at<?'),
   ),
  ).toBe(true);
 });

 test('falls back to lexical comparison without dropping +0900 values where julianday is null', async () => {
  const state = {
   rows: [
    dueRow({
     id: 'due-colonless',
     booking_id: 'b-due-cl',
     starts_at: '2026-05-10T10:00:00+0900',
     scheduled_at: '2026-05-09T00:30:00+0900',
    }),
    dueRow({
     id: 'later-lexical-colonless',
     booking_id: 'b-later-cl',
     starts_at: '2026-05-10T10:00:00+0900',
     scheduled_at: '2026-05-09T09:30:00+0900',
    }),
    dueRow({
     id: 'past-slot-colonless',
     booking_id: 'b-past-cl',
     starts_at: '2026-05-08T10:00:00+0900',
     scheduled_at: '2026-05-08T00:00:00+0900',
    }),
   ],
  };
  const db = dueDB(state);
  const sender = vi.fn(async () => undefined);
  const result = await processDueEventReminders(db, {
   now: new Date('2026-05-09T01:00:00Z'),
   sender,
  });

  expect(result).toEqual({ sent: 1, failed: 0 });
  expect(state.rows.find(r => r.id === 'due-colonless')?.status).toBe('sent');
  expect(state.rows.find(r => r.id === 'later-lexical-colonless')?.status).toBe('pending');
  expect(state.rows.find(r => r.id === 'past-slot-colonless')?.status).toBe('pending');
 });
});
