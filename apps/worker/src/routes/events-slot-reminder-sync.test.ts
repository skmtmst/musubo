import { runEventBookingExpirer } from '../services/event-booking-expirer.js';
/**
 *  回帰テスト (5件目): イベント枠の日程変更は、枠更新より先に を移す。
 *
 * 枠を先に更新すると、の初回 batch 失敗後の同一リクエスト再送で
 * 旧起点が分からなくなり (old === new で reschedule を飛ばす)、
 * 移行前の行が旧日の active のまま残る。先行なら失敗時は枠が untouched
 * のまま 500 になるため、再送がそのまま回復になる。
 *
 * 本物の SQLite (createTestD1) に Hono ルートを載せて確かめる。
 * 外部 LINE・Calendar へは送らない。
 */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';

const accountAccessMocks = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(async () => true),
}));
vi.mock('../services/account-access.js', () => accountAccessMocks);

// 通知の外部送信は抑える (連動の検証が目的)。
const notifierMocks = vi.hoisted(() => ({ sendEventBookingNotification: vi.fn(async () => {}) }));
vi.mock('../services/event-booking-notifier.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../services/event-booking-notifier.js')>(), ...notifierMocks }));

const { default: events } = await import('./events.js');

const OLD_STARTS_AT = '2026-09-20T01:00:00.000Z';
const OLD_ENDS_AT = '2026-09-20T02:00:00.000Z';
const NEW_STARTS_AT = '2026-09-20T03:00:00.000Z';
const NEW_ENDS_AT = '2026-09-20T04:00:00.000Z';

function seed(raw: import('better-sqlite3').Database): void {
  raw.prepare(
    `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
     VALUES ('account-1', 'channel-1', '本店', 'token', 'secret')`,
  ).run();
  raw.prepare(
    `INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
     VALUES ('friend-1', 'U-friend-1', '田中さくら', 'account-1', 1)`,
  ).run();
  raw.prepare(
    `INSERT INTO events (id, line_account_id, name, target_type)
     VALUES ('ev-1', 'account-1', '体験会', 'single')`,
  ).run();
  raw.prepare(
    `INSERT INTO event_slots (id, event_id, starts_at, ends_at)
     VALUES ('slot-1', 'ev-1', ?, ?)`,
  ).run(OLD_STARTS_AT, OLD_ENDS_AT);
  raw.prepare(
    `INSERT INTO event_bookings
       (id, line_account_id, event_id, slot_id, friend_id, status, requested_at)
     VALUES ('eb-1', 'account-1', 'ev-1', 'slot-1', 'friend-1', 'confirmed', '2026-09-01T00:00:00.000Z')`,
  ).run();
  raw.prepare(
    `INSERT INTO reminders
       (id, name, line_account_id, is_active, trigger_type, delivery_mode, lifecycle_status)
     VALUES ('rule-event-1', 'rule', 'account-1', 1, 'event', 'countdown', 'published')`,
  ).run();
  raw.prepare(
    `INSERT INTO reminder_steps
       (id, reminder_id, offset_minutes, message_type, message_content)
     VALUES ('step-rule-event-1', 'rule-event-1', -60, 'text', 'お待ちしています')`,
  ).run();
  // 移行前の行 (source 未記録)。旧起点のまま残ると旧日程で送られる。
  raw.prepare(
    `INSERT INTO friend_reminders (id, friend_id, reminder_id, target_date, status)
     VALUES ('legacy-1', 'friend-1', 'rule-event-1', ?, 'active')`,
  ).run(OLD_STARTS_AT);
}

function seedTwoBookings(raw: import('better-sqlite3').Database): void {
  seed(raw);
  raw.prepare(
    `INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
     VALUES ('friend-2', 'U-friend-2', '佐藤たろう', 'account-1', 1)`,
  ).run();
  raw.prepare(
    `INSERT INTO event_bookings
       (id, line_account_id, event_id, slot_id, friend_id, status, requested_at)
     VALUES ('eb-2', 'account-1', 'ev-1', 'slot-1', 'friend-2', 'confirmed', '2026-09-01T00:00:00.000Z')`,
  ).run();
  raw.prepare(
    `INSERT INTO friend_reminders (id, friend_id, reminder_id, target_date, status)
     VALUES ('legacy-2', 'friend-2', 'rule-event-1', ?, 'active')`,
  ).run(OLD_STARTS_AT);
}

function makeApp(db: D1Database) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'staff-1', name: '担当者', role: 'owner', readOnly: false });
    return next();
  });
  app.route('/', events);
  return { app, env: { DB: db } };
}

async function putSlot(app: Hono<Env>, env: { DB: D1Database }) {
  return app.request('/api/events/admin/events/ev-1/slots/slot-1?account_id=account-1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ starts_at: NEW_STARTS_AT, ends_at: NEW_ENDS_AT, expected_version: 1 }),
  }, env);
}

describe('イベント枠の日程変更の再送可能性', () => {
  it('イベント予約の承認・取消・編集では確認版がそれぞれ1進む', async () => {
    const { db, raw } = createTestD1(); seed(raw); const { app, env } = makeApp(db);
    raw.prepare("UPDATE event_bookings SET status='requested', requested_at=?, approval_expires_at=? WHERE id='eb-1'").run(new Date().toISOString(),new Date(Date.now()+86400000).toISOString());
    raw.prepare('UPDATE event_slots SET starts_at=?,ends_at=?').run(new Date(Date.now()+7*86400000).toISOString(),new Date(Date.now()+7*86400000+3600000).toISOString());
    const url='/api/events/admin/events/ev-1/bookings/eb-1';
    const revision=()=>(raw.prepare("SELECT confirmation_revision FROM event_bookings WHERE id='eb-1'").get() as {confirmation_revision:number}).confirmation_revision;
    const before=revision();
    expect((await app.request(url+'/decide?account_id=account-1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'confirm'})},env)).status).toBe(200);
    expect(revision()).toBe(before+1);
    expect((await app.request(url+'?account_id=account-1',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({internal_note:'変更'})},env)).status).toBe(200);
    expect(revision()).toBe(before+2);
    expect((await app.request(url+'/cancel?account_id=account-1',{method:'POST'},env)).status).toBe(200);
    expect(revision()).toBe(before+3);
  });

  it('初回失敗では枠を変えず、同一リクエスト再送でlegacy行も新日時へ直る', async () => {
    const { db, raw } = createTestD1();
    seed(raw);
    const { app, env } = makeApp(db);

    // の書き込みだけ落とす失敗注入 (枠更新は通る状態)。
    raw.exec(
      `CREATE TRIGGER v6_update_fail BEFORE UPDATE ON friend_reminders
       BEGIN SELECT RAISE(ABORT, 'injected-v6-failure'); END;`,
    );
    const failed = await putSlot(app, env);
    expect(failed.status).toBe(500);

    // 枠は untouched のまま (再送で旧起点が分かる)。
    expect(
      raw.prepare(`SELECT starts_at FROM event_slots WHERE id = 'slot-1'`).get(),
    ).toEqual({ starts_at: OLD_STARTS_AT });
    expect(
      raw.prepare(`SELECT target_date, status FROM friend_reminders WHERE id = 'legacy-1'`).get(),
    ).toEqual({ target_date: OLD_STARTS_AT, status: 'active' });

    // 同じリクエストの再送で回復する。
    raw.exec(`DROP TRIGGER v6_update_fail`);
    const retried = await putSlot(app, env);
    expect(retried.status).toBe(200);
    expect(
      raw.prepare(`SELECT starts_at FROM event_slots WHERE id = 'slot-1'`).get(),
    ).toEqual({ starts_at: NEW_STARTS_AT });
    expect(
      raw.prepare(`SELECT target_date, status FROM friend_reminders WHERE id = 'legacy-1'`).get(),
    ).toEqual({ target_date: NEW_STARTS_AT, status: 'active' });
  });

  it('落選ずみへの却下の再送は修復を受け付けて200 (N-065)', async () => {
    const { db, raw } = createTestD1();
    seed(raw);
    const { app, env } = makeApp(db);

    // 状態だけ先に落選ずみで、が旧起点に残った壊れ方 (初回の 失敗相当)。
    raw.prepare(`UPDATE event_bookings SET status = 'rejected', decided_at = ? WHERE id = 'eb-1'`)
      .run('2026-09-01T00:00:00.000Z');

    // 却下の再送は修復を受け付ける (従来は decided ずみで 409 のまま)。
    const repaired = await app.request(
      '/api/events/admin/events/ev-1/bookings/eb-1/decide?account_id=account-1',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reject' }),
      },
      env,
    );
    expect(repaired.status).toBe(200);
    // 未送信予定だけ止まり、日付は動かさない。
    expect(
      raw.prepare(`SELECT target_date, status FROM friend_reminders WHERE id = 'legacy-1'`).get(),
    ).toEqual({ target_date: OLD_STARTS_AT, status: 'cancelled' });

    // 落選ずみへの承認は競合敗北として 409 (200 で成功に見せない)。
    const conflicted = await app.request(
      '/api/events/admin/events/ev-1/bookings/eb-1/decide?account_id=account-1',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm' }),
      },
      env,
    );
    expect(conflicted.status).toBe(409);
  });

  it('却下の送信権貸出中は状態を巻き戻して409にし、再試行で落選できる', async () => {
    const { db, raw } = createTestD1();
    seed(raw);
    raw.prepare(`UPDATE event_bookings SET status = 'requested' WHERE id = 'eb-1'`).run();
    // 送信権の貸出中 (この予約の通知の送信が動いている)。
    raw.prepare(
      `INSERT INTO friend_reminders
         (id, friend_id, reminder_id, target_date, status, source_kind, source_id, source_event_id)
       VALUES ('src-1', 'friend-1', 'rule-event-1', ?, 'active', 'event', 'eb-1', 'eb-1')`,
    ).run(OLD_STARTS_AT);
    raw.prepare(
      `INSERT INTO reminder_delivery_runs (
         id, line_account_id, reminder_id, friend_reminder_id, friend_id,
         reminder_step_id, scheduled_at, idempotency_key, line_retry_key,
         status, lease_expires_at, created_at, updated_at
       ) VALUES (
         'RUN-ev-1','account-1','rule-event-1','src-1','friend-1',
         'step-rule-event-1',?,'idem-ev-1','retry-ev-1',
         'claimed','2099-01-01T00:00:00.000Z','2026-09-01T00:00:00.000Z','2026-09-01T00:00:00.000Z'
       )`,
    ).run(OLD_STARTS_AT);
    const { app, env } = makeApp(db);
    const decide = () => app.request(
      '/api/events/admin/events/ev-1/bookings/eb-1/decide?account_id=account-1',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reject' }),
      },
      env,
    );
    // 貸出中は落選を確定させず 409。状態も巻き戻る (取消確定後の送信を起こさない)。
    const conflicted = await decide();
    expect(conflicted.status).toBe(409);
    expect(raw.prepare(`SELECT status FROM event_bookings WHERE id = 'eb-1'`).get()).toEqual({
      status: 'requested',
    });
    expect(raw.prepare(`SELECT status FROM friend_reminders WHERE id = 'src-1'`).get()).toEqual({
      status: 'active',
    });
    // 送信が終われば再試行で落選し、未送信予定が止まる。
    raw.prepare(
      `UPDATE reminder_delivery_runs SET status = 'succeeded', lease_expires_at = NULL WHERE id = 'RUN-ev-1'`,
    ).run();
    const retried = await decide();
    expect(retried.status).toBe(200);
    expect(raw.prepare(`SELECT status FROM event_bookings WHERE id = 'eb-1'`).get()).toEqual({
      status: 'rejected',
    });
    expect(raw.prepare(`SELECT status FROM friend_reminders WHERE id = 'src-1'`).get()).toEqual({
      status: 'cancelled',
    });
  });

  it('取消の送信権貸出中は状態を巻き戻して409にし、再試行で取消せる', async () => {
    const { db, raw } = createTestD1();
    seed(raw);
    raw.prepare(
      `INSERT INTO friend_reminders
         (id, friend_id, reminder_id, target_date, status, source_kind, source_id, source_event_id)
       VALUES ('src-1', 'friend-1', 'rule-event-1', ?, 'active', 'event', 'eb-1', 'eb-1')`,
    ).run(OLD_STARTS_AT);
    raw.prepare(
      `INSERT INTO reminder_delivery_runs (
         id, line_account_id, reminder_id, friend_reminder_id, friend_id,
         reminder_step_id, scheduled_at, idempotency_key, line_retry_key,
         status, lease_expires_at, created_at, updated_at
       ) VALUES (
         'RUN-ev-1','account-1','rule-event-1','src-1','friend-1',
         'step-rule-event-1',?,'idem-ev-1','retry-ev-1',
         'claimed','2099-01-01T00:00:00.000Z','2026-09-01T00:00:00.000Z','2026-09-01T00:00:00.000Z'
       )`,
    ).run(OLD_STARTS_AT);
    const { app, env } = makeApp(db);
    const cancel = () => app.request(
      '/api/events/admin/events/ev-1/bookings/eb-1/cancel?account_id=account-1',
      { method: 'POST' },
      env,
    );
    const conflicted = await cancel();
    expect(conflicted.status).toBe(409);
    expect(raw.prepare(`SELECT status FROM event_bookings WHERE id = 'eb-1'`).get()).toEqual({
      status: 'confirmed',
    });
    expect(raw.prepare(`SELECT status FROM friend_reminders WHERE id = 'src-1'`).get()).toEqual({
      status: 'active',
    });
    raw.prepare(
      `UPDATE reminder_delivery_runs SET status = 'succeeded', lease_expires_at = NULL WHERE id = 'RUN-ev-1'`,
    ).run();
    const retried = await cancel();
    expect(retried.status).toBe(200);
    expect(raw.prepare(`SELECT status FROM event_bookings WHERE id = 'eb-1'`).get()).toEqual({
      status: 'cancelled',
    });
    expect(raw.prepare(`SELECT status FROM friend_reminders WHERE id = 'src-1'`).get()).toEqual({
      status: 'cancelled',
    });
  });

  it('2件目の失敗では1件目を旧起点へ戻し、枠は変えず再送で全件直る', async () => {
    const { db, raw } = createTestD1();
    seedTwoBookings(raw);
    const { app, env } = makeApp(db);

    // 2件目の行だけ落とす失敗注入 (1件目は通る)。
    raw.exec(
      `CREATE TRIGGER v6_second_fail BEFORE UPDATE ON friend_reminders
       WHEN OLD.id = 'legacy-2'
       BEGIN SELECT RAISE(ABORT, 'injected-second-failure'); END;`,
    );
    const failed = await putSlot(app, env);
    expect(failed.status).toBe(500);

    // 枠は untouched、1件目は補償で旧起点へ戻り、2件目も旧日のまま。
    expect(
      raw.prepare(`SELECT starts_at FROM event_slots WHERE id = 'slot-1'`).get(),
    ).toEqual({ starts_at: OLD_STARTS_AT });
    expect(
      raw.prepare(`SELECT target_date, status FROM friend_reminders WHERE id = 'legacy-1'`).get(),
    ).toEqual({ target_date: OLD_STARTS_AT, status: 'active' });
    expect(
      raw.prepare(`SELECT target_date, status FROM friend_reminders WHERE id = 'legacy-2'`).get(),
    ).toEqual({ target_date: OLD_STARTS_AT, status: 'active' });

    // 同じリクエストの再送で両件とも新日時へ直る。
    raw.exec(`DROP TRIGGER v6_second_fail`);
    const retried = await putSlot(app, env);
    expect(retried.status).toBe(200);
    expect(
      raw.prepare(`SELECT starts_at FROM event_slots WHERE id = 'slot-1'`).get(),
    ).toEqual({ starts_at: NEW_STARTS_AT });
    expect(
      raw.prepare(`SELECT target_date FROM friend_reminders WHERE id IN ('legacy-1', 'legacy-2') ORDER BY id`).all(),
    ).toEqual([
      { target_date: NEW_STARTS_AT },
      { target_date: NEW_STARTS_AT },
    ]);
  });
});

describe('イベントの承認期限',()=>{
  it.each(['saved','setting','start'] as const)('%s: 設定時間を保ち期限の境界から承認を拒否する',async kind=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-09-02T00:00:00Z'));
    const {db,raw}=createTestD1();seed(raw);const {app,env}=makeApp(db);
    try {
      raw.exec("UPDATE events SET approval_deadline_hours=72; UPDATE event_bookings SET status='requested',requested_at='2026-09-01T00:00:00Z',approval_expires_at=NULL");
      if(kind==='saved') raw.exec("UPDATE event_bookings SET approval_expires_at='2026-09-04T00:00:00Z'");
      if(kind==='start') raw.exec("UPDATE event_slots SET starts_at='2026-09-02T00:00:00Z',ends_at='2026-09-02T01:00:00Z'");
      const url='/api/events/admin/events/ev-1/bookings/eb-1/decide?account_id=account-1';
      const decide=(action:string)=>app.request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})},env);
      if(kind!=='start'){
        expect((await decide('confirm')).status).toBe(200);
        // 別の申込を同じ設定で作り、保存済み期限の瞬間を確かめる。
        raw.exec("UPDATE event_bookings SET status='requested',decided_at=NULL");
        vi.setSystemTime(new Date('2026-09-04T00:00:00Z'));
      }
      expect((await decide('confirm')).status).toBe(409);
      expect((await decide('reject')).status).toBe(200);
    } finally {raw.close();vi.useRealTimers();}
  });
  it('枠の開始が読めなくても、時間の期限までは承認でき、過ぎたら失効する',async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-09-02T00:00:00Z'));
    const {db,raw}=createTestD1();seed(raw);
    try {
      raw.exec("UPDATE events SET approval_deadline_hours=72; UPDATE event_bookings SET status='requested',requested_at='2026-09-01T00:00:00Z',approval_expires_at=NULL; UPDATE event_slots SET starts_at='2026/09/20 10:00:00Z'");
      expect((await runEventBookingExpirer(db,{now:new Date('2026-09-03T23:59:59Z')})).expired).toBe(0);
      expect((await runEventBookingExpirer(db,{now:new Date('2026-09-04T00:00:00Z')})).expired).toBe(1);
    } finally {raw.close();vi.useRealTimers();}
  });
  it.each(['','2027/10/20 10:00:00Z','2027-10-20T10:00:00'])('時差の無い・読めない開始「%s」の枠は作らず、変えもしない',async starts_at=>{
    const {db,raw}=createTestD1();seed(raw);const {app,env}=makeApp(db);
    try {
      const before=raw.prepare('SELECT * FROM event_slots ORDER BY id').all();
      const send=(method:string,path:string,body:unknown)=>app.request(`/api/events/admin/events/ev-1/slots${path}?account_id=account-1`,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},env);
      const id=(before[0] as {id:string}).id;
      expect((await send('POST','',{slots:[{starts_at,ends_at:'2027-10-20T12:00:00Z'}]})).status).toBe(422);
      expect((await send('PUT',`/${id}`,{starts_at,ends_at:'2027-10-20T12:00:00Z'})).status).toBe(422);
      expect(raw.prepare('SELECT * FROM event_slots ORDER BY id').all()).toEqual(before);
    } finally {raw.close();}
  });
  it.each([
    '2027-02-30T10:00:00Z',
    '2027-02-29T10:00:00Z',
    '2027-02-29T01:00:00+09:00',
    '2027-04-31T10:00:00Z',
    '2027-10-20T24:00:00Z',
  ])('存在しない暦日や時刻「%s」は繰り上げずに拒み、うるう日は受け付ける',async starts_at=>{
    const {db,raw}=createTestD1();seed(raw);const {app,env}=makeApp(db);
    try {
      const before=raw.prepare('SELECT * FROM event_slots ORDER BY id').all();
      const send=(method:string,path:string,body:unknown)=>app.request(`/api/events/admin/events/ev-1${path}?account_id=account-1`,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},env);
      const id=(before[0] as {id:string}).id;
      expect((await send('POST','/slots',{slots:[{starts_at,ends_at:'2028-03-10T12:00:00Z'}]})).status).toBe(422);
      expect((await send('PUT',`/slots/${id}`,{expected_version:1,starts_at,ends_at:'2028-03-10T12:00:00Z'})).status).toBe(422);
      expect((await send('POST','/change-review/apply',{expected_version:1,change_reason:'日程調整',idempotency_key:`cal-${starts_at}`,slot_changes:[{slot_id:id,starts_at,ends_at:'2028-03-10T12:00:00Z'}]})).status).toBe(422);
      expect(raw.prepare('SELECT * FROM event_slots ORDER BY id').all()).toEqual(before);

      const leap=await send('POST','/slots',{slots:[{starts_at:'2028-02-29T10:00:00Z',ends_at:'2028-02-29T12:00:00Z'}]});
      expect(leap.status).toBe(201);
    } finally {raw.close();}
  });
  it('Z と時差表記が混ざっても実時刻で前後判定・並び順・最近接枠・承認期限をそろえる',async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-10-19T00:00:00Z'));
    const {db,raw}=createTestD1({now:()=>new Date('2027-10-19T00:00:00Z')});seed(raw);const {app,env}=makeApp(db);
    try {
      raw.exec("DELETE FROM event_bookings; DELETE FROM event_slots; UPDATE events SET is_published=1,lifecycle_status='published',approval_deadline_hours=72");
      const send=(method:string,path:string,body?:unknown)=>app.request(`/api/events/admin/events/ev-1${path}?account_id=account-1`,{method,headers:body?{'Content-Type':'application/json'}:undefined,body:body===undefined?undefined:JSON.stringify(body)},env);

      // 逆転（10:00Z 開始 > 18:00+09:00 = 09:00Z 終了）および同時刻（01:00Z == 10:00+09:00）は拒む
      expect((await send('POST','/slots',{slots:[{starts_at:'2027-10-20T10:00:00Z',ends_at:'2027-10-20T18:00:00+09:00'}]})).status).toBe(422);
      expect((await send('POST','/slots',{slots:[{starts_at:'2027-10-20T01:00:00Z',ends_at:'2027-10-20T10:00:00+09:00'}]})).status).toBe(422);

      // 正常な前後（18:00+09:00 = 09:00Z 開始 < 11:00Z 終了）と、それより遅い Z 枠（10:00Z 開始）を作成する
      const laterRes=await send('POST','/slots',{slots:[{starts_at:'2027-10-20T10:00:00Z',ends_at:'2027-10-20T12:00:00Z',capacity:4}]});
      expect(laterRes.status).toBe(201);
      const laterId=((await laterRes.json()) as {items:Array<{id:string}>}).items[0]!.id;

      const earlierRes=await send('POST','/slots',{slots:[{starts_at:'2027-10-20T18:00:00+09:00',ends_at:'2027-10-20T11:00:00Z',capacity:4}]});
      expect(earlierRes.status).toBe(201);
      const earlierId=((await earlierRes.json()) as {items:Array<{id:string}>}).items[0]!.id;

      // 部分更新 PUT でも保存済み Z と送られた +09:00 を実時刻で比べる
      expect((await send('PUT',`/slots/${laterId}`,{expected_version:1,ends_at:'2027-10-20T18:00:00+09:00'})).status).toBe(422);
      expect((await send('PUT',`/slots/${laterId}`,{expected_version:1,ends_at:'2027-10-20T20:00:00+09:00'})).status).toBe(200);

      // 枠一覧・開催回選択・管理一覧の最近接枠が実時刻順（09:00Z = 18:00+09:00 が先）になる
      const listed=(await (await send('GET','/slots')).json()) as {items:Array<{id:string}>};
      expect(listed.items.map(item=>item.id)).toEqual([earlierId,laterId]);
      const selector=(await (await send('GET','/occurrence-selector')).json()) as {items:Array<{id:string}>};
      expect(selector.items.map(item=>item.id)).toEqual([earlierId,laterId]);
      const adminList=(await (await app.request('/api/events/admin/events?account_id=account-1',{},env)).json()) as {summary:{nearest_upcoming_starts_at:string|null}};
      expect(adminList.summary.nearest_upcoming_starts_at).toBe('2027-10-20T18:00:00+09:00');

      // 同じ実時刻の別表記（10:00Z === 19:00+09:00）では日時移動の通知対象にしない
      raw.prepare("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key,party_size) VALUES('eb-z','account-1','ev-1',?,'friend-1','confirmed','2027-10-19T00:00:00Z','solo:friend-1',1)").run(laterId);
      const previewSame=await (await send('POST','/change-review',{slot_changes:[{slot_id:laterId,starts_at:'2027-10-20T19:00:00+09:00'}]})).json() as {blocked:boolean;impacts:Array<{notices:string[]}>};
      expect(previewSame.blocked).toBe(false);
      expect(previewSame.impacts[0]?.notices).not.toContain('datetime_moved_with_bookings');

      // +09:00 枠に対する承認期限も実時刻（18:00+09:00 = 09:00Z）を境に判定する
      raw.prepare("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key,party_size) VALUES('eb-tz','account-1','ev-1',?,'friend-1','requested','2027-10-19T00:00:00Z','solo:tz',1)").run(earlierId);
      vi.setSystemTime(new Date('2027-10-20T08:59:59Z'));
      expect((await runEventBookingExpirer(db,{now:new Date('2027-10-20T08:59:59Z')})).expired).toBe(0);
      vi.setSystemTime(new Date('2027-10-20T09:00:00Z'));
      expect((await send('POST','/bookings/eb-tz/decide',{action:'confirm'})).status).toBe(409);
      expect((await runEventBookingExpirer(db,{now:new Date('2027-10-20T09:00:00Z')})).expired).toBe(1);
    } finally {raw.close();vi.useRealTimers();}
  });

  it('管理一覧の受付中絞り込み・次回枠・直近終了枠・開催順並べ替え・予約通知順も実時刻と元の文字列を保つ',async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-10-20T02:00:00Z'));
    const {db,raw}=createTestD1({now:()=>new Date('2027-10-20T02:00:00Z')});seed(raw);const {app,env}=makeApp(db);
    try {
      raw.exec(`
        DELETE FROM event_bookings;
        DELETE FROM event_slots;
        DELETE FROM events;
        INSERT INTO events (id, line_account_id, name, target_type, is_published, lifecycle_status) VALUES
          ('ev-past-jst', 'account-1', '終了済みJST', 'single', 1, 'published'),
          ('ev-mixed', 'account-1', '混在枠イベント', 'single', 1, 'published'),
          ('ev-utc', 'account-1', 'UTC枠イベント', 'single', 1, 'published');
        INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active) VALUES
          ('s-past-only', 'ev-past-jst', '2027-10-20T10:00:00+09:00', '2027-10-20T11:00:00+09:00', 5, 1),
          ('s-past-jst', 'ev-mixed', '2027-10-19T23:00:00+09:00', '2027-10-20T00:00:00+09:00', 5, 1),
          ('s-past-utc', 'ev-mixed', '2027-10-19T16:00:00Z', '2027-10-19T17:00:00Z', 5, 1),
          ('s-future-jst', 'ev-mixed', '2027-10-20T15:00:00+09:00', '2027-10-20T16:00:00+09:00', 10, 1),
          ('s-future-utc', 'ev-mixed', '2027-10-20T08:00:00Z', '2027-10-20T09:00:00Z', 10, 1),
          ('s-mid-utc', 'ev-utc', '2027-10-20T07:00:00Z', '2027-10-20T08:00:00Z', 10, 1);
      `);

      const openList = await (await app.request('/api/events/admin/events?account_id=account-1&filter=open&sort=soon', {}, env)).json() as {
        items: Array<{ id: string; next_slot_starts_at: string | null; latest_past_slot_starts_at: string | null }>;
        summary: { upcoming_slots: number; nearest_upcoming_starts_at: string | null };
      };
      expect(openList.items.map(item => item.id)).toEqual(['ev-mixed', 'ev-utc']);
      expect(openList.items[0]?.next_slot_starts_at).toBe('2027-10-20T15:00:00+09:00');
      expect(openList.items[0]?.latest_past_slot_starts_at).toBe('2027-10-19T16:00:00Z');
      expect(openList.summary.upcoming_slots).toBe(3);
      expect(openList.summary.nearest_upcoming_starts_at).toBe('2027-10-20T15:00:00+09:00');

      const allList = await (await app.request('/api/events/admin/events?account_id=account-1&filter=all&sort=soon', {}, env)).json() as {
        items: Array<{ id: string; next_slot_starts_at: string | null; latest_past_slot_starts_at: string | null }>;
      };
      expect(allList.items.map(item => item.id)).toEqual(['ev-mixed', 'ev-utc', 'ev-past-jst']);
      expect(allList.items[2]?.next_slot_starts_at).toBeNull();
      expect(allList.items[2]?.latest_past_slot_starts_at).toBe('2027-10-20T10:00:00+09:00');

      raw.exec(`
        INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, status, requested_at)
        VALUES ('eb-rem', 'account-1', 'ev-mixed', 's-future-jst', 'friend-1', 'confirmed', '2027-10-19T00:00:00Z');
        INSERT INTO event_booking_reminders (id, booking_id, kind, scheduled_at, status, retry_count) VALUES
          ('rem-utc', 'eb-rem', 'hours_before', '2027-10-20T05:30:00Z', 'pending', 0),
          ('rem-jst', 'eb-rem', 'day_before', '2027-10-20T14:00:00+09:00', 'pending', 0);
      `);
      const bookingsList = await (await app.request('/api/events/admin/events/ev-mixed/bookings?account_id=account-1', {}, env)).json() as {
        items: Array<{ reminders: Array<{ scheduled_at: string }> }>;
      };
      expect(bookingsList.items[0]?.reminders.map(r => r.scheduled_at)).toEqual([
        '2027-10-20T14:00:00+09:00',
        '2027-10-20T05:30:00Z',
      ]);
    } finally {raw.close();vi.useRealTimers();}
  });

  it('julianday が NULL になる +0900 保存枠でも管理一覧と集計から落とさず文字列比較へ戻す',async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-10-20T02:00:00Z'));
    const {db,raw}=createTestD1({now:()=>new Date('2027-10-20T02:00:00Z')});seed(raw);const {app,env}=makeApp(db);
    try {
      raw.exec(`
        DELETE FROM event_bookings;
        DELETE FROM event_slots;
        DELETE FROM events;
        INSERT INTO events (id, line_account_id, name, target_type, is_published, lifecycle_status) VALUES
          ('ev-colonless', 'account-1', 'コロンなし保存イベント', 'single', 1, 'published');
        INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active) VALUES
          ('s-cl-past', 'ev-colonless', '2027-10-19T10:00:00+0900', '2027-10-19T11:00:00+0900', 5, 1),
          ('s-cl-future', 'ev-colonless', '2027-10-21T10:00:00+0900', '2027-10-21T11:00:00+0900', 8, 1);
      `);
      const openList = await (await app.request('/api/events/admin/events?account_id=account-1&filter=open&sort=soon', {}, env)).json() as {
        items: Array<{ id: string; next_slot_starts_at: string | null; latest_past_slot_starts_at: string | null }>;
        summary: { upcoming_slots: number; nearest_upcoming_starts_at: string | null };
      };
      expect(openList.items.map(item => item.id)).toEqual(['ev-colonless']);
      expect(openList.items[0]?.next_slot_starts_at).toBe('2027-10-21T10:00:00+0900');
      expect(openList.items[0]?.latest_past_slot_starts_at).toBe('2027-10-19T10:00:00+0900');
      expect(openList.summary.upcoming_slots).toBe(1);
      expect(openList.summary.nearest_upcoming_starts_at).toBe('2027-10-21T10:00:00+0900');
    } finally {raw.close();vi.useRealTimers();}
  });
});
