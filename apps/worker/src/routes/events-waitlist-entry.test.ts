/*
 * 満席の申込がキャンセル待ちへ入ること。
 *
 * 満席には**2つの負け方**がある。
 *  1. 申し込む前から埋まっていた (申込前の空き確認で分かる)
 *  2. 申し込んでから、同時に来た別の人に負けた (INSERT 後の再検査で分かる)
 *
 * **2 だけが待ち行列へ入らず `slot_full` で終わっていた。**利用者から見れば
 * どちらも「満席だった」で、区別がつかない。画面が満席の枠を押せるように
 * なった以上、この道は日常的に通る。
 *
 * 実 SQLite(bootstrap.sql)に本物の events ルートを載せて、実際に
 * event_waitlist の行が増えるところまで見る。
 */
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';

const accountAccessMocks = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(async () => true),
  getVisibleLineAccountScope: vi.fn(async () => ({
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: true,
  })),
}));
vi.mock('../services/account-access.js', () => accountAccessMocks);

const liffAuthMocks = vi.hoisted(() => ({
  verifyCallerLineUserId: vi.fn(async () => 'U-friend-1'),
  verifyCallerLineIdentity: vi.fn(async () => ({
    lineUserId: 'U-friend-1',
    lineAccountId: 'account-1',
  })),
}));
vi.mock('../services/liff-auth.js', () => liffAuthMocks);

// LINE へは出さない。待ちへ入ったかどうかだけを見る。
const notifierMocks = vi.hoisted(() => ({
  sendEventBookingNotification: vi.fn(async () => {}),
  renderEventNotificationText: vi.fn(() => ''),
}));
vi.mock('../services/event-booking-notifier.js', () => notifierMocks);

const { default: events } = await import('./events.js');

const FUTURE = '2099-06-01T10:00:00.000Z';

type Raw = import('better-sqlite3').Database;

function seed(raw: Raw, opts: { capacity: number | null; waitlist: 0 | 1 }): void {
  raw.prepare(
    `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, liff_id)
     VALUES ('account-1', 'channel-1', '本店', 'token', 'secret', 'L1')`,
  ).run();
  for (const [id, user] of [['friend-1', 'U-friend-1'], ['friend-2', 'U-friend-2']]) {
    raw.prepare(
      `INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
       VALUES (?, ?, ?, 'account-1', 1)`,
    ).run(id, user, id);
  }
  raw.prepare(
    `INSERT INTO events
       (id, line_account_id, name, target_type, is_published, requires_approval,
        max_bookings_per_friend, waitlist_enabled)
     VALUES ('ev-1', 'account-1', '体験会', 'single', 1, 0, 3, ?)`,
  ).run(opts.waitlist);
  // m26g: 本番では移行 492 が is_published=1 を lifecycle published へ
  // 埋め直す。直 INSERT の DEFAULT(draft)のままでは公開中の想定が崩れる
  // ため、試験の前提（公開中の体験会）どおりに状態も公開にする。
  raw.prepare(`UPDATE events SET lifecycle_status = 'published' WHERE id = 'ev-1'`).run();
  raw.prepare(
    `INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active)
     VALUES ('slot-1', 'ev-1', ?, ?, ?, 1)`,
  ).run(FUTURE, FUTURE, opts.capacity);
}

function makeApp(db: D1Database) {
  const app = new Hono<Env>();
  app.route('/', events);
  return {
    app,
    env: { DB: db, LINE_CHANNEL_ACCESS_TOKEN: 'tok', WORKER_URL: 'https://w.test' },
  };
}

async function book(app: Hono<Env>, env: unknown, key: string, liffId = 'L1', slotId = 'slot-1', partySize = 1) {
  const res = await app.request(
    `/api/liff/events/ev-1/bookings?liffId=${liffId}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': key,
        Authorization: `Bearer ${liffId}`,
      },
      body: JSON.stringify({ slot_id: slotId, party_size: partySize }),
    },
    env as Record<string, unknown>,
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function waitlistRows(raw: Raw): Array<{ friend_id: string; status: string }> {
  return raw
    .prepare(`SELECT friend_id, status FROM event_waitlist ORDER BY friend_id`)
    .all() as Array<{ friend_id: string; status: string }>;
}

function bookingRows(raw: Raw): Array<{ friend_id: string; status: string }> {
  return raw
    .prepare(`SELECT friend_id, status FROM event_bookings ORDER BY friend_id`)
    .all() as Array<{ friend_id: string; status: string }>;
}

/** 2人ぶんの要求を同時に投げる。呼ばれた順に別の人として通す。 */
function racingCallers(): void {
  let turn = 0;
  liffAuthMocks.verifyCallerLineUserId.mockImplementation(async () => {
    turn += 1;
    return turn === 1 ? 'U-friend-1' : 'U-friend-2';
  });
}

/** SQLの結果は変えず、指定した書き込み直前で要求の順番だけを固定する。 */
function pauseBefore(db: D1Database, matches: (sql: string) => boolean, method: 'run' | 'first' = 'run') {
  let reached!: () => void;
  let resume!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  let intercepted = false;
  const prepare = db.prepare.bind(db);
  const originals=new WeakMap<D1PreparedStatement,D1PreparedStatement>();
  const targets=new WeakSet<D1PreparedStatement>();
  const pause=async()=>{if(!intercepted){intercepted=true;reached();await released;}};
  const wrapped = {
    ...db,
    async batch(statements:D1PreparedStatement[]) {
      // 実D1の取引途中では別の取引を割り込ませられない。
      // 先頭の書込みの直前、取引を開く前に順番を固定する。
      if(method==='run'&&statements.some(statement=>targets.has(statement)))await pause();
      return db.batch(statements.map(statement=>originals.get(statement)??statement));
    },
    prepare(sql: string) {
      const statement = prepare(sql);
      if (!matches(sql)) return statement;
      const bind = statement.bind.bind(statement);
      return {
        ...statement,
        bind(...args: unknown[]) {
          const bound = bind(...args);
          const proxy = Object.assign(Object.create(bound) as D1PreparedStatement, {
            async [method]() {
              await pause();
              return bound[method]();
            },
          });
          originals.set(proxy,bound);targets.add(proxy);
          return proxy;
        },
      };
    },
  } as D1Database;
  return { db: wrapped, ready, resume };
}

describe('待ち登録が先に確定する競合', () => {
  it.each(['offered', 'accepted'])('別枠で席を保留済み（%s）なら後発予約も本人上限を守る', async (status) => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = 1').run();
    raw.prepare(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active)
      VALUES ('slot-other', 'ev-1', ?, ?, 1, 1)`).run(FUTURE, FUTURE);
    raw.prepare(`INSERT INTO event_waitlist
      (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, created_at, updated_at)
      VALUES ('held', 'account-1', 'ev-1', 'slot-1', 'friend-1', 'solo:friend-1', ?, ?, ?)`).run(status, FUTURE, FUTURE);
    const { app, env } = makeApp(db);
    expect((await book(app, env, 'after-offer', 'L1', 'slot-other')).status).toBe(409);
    expect(bookingRows(raw)).toEqual([]);
    expect(waitlistRows(raw)).toEqual([{ friend_id: 'friend-1', status }]);
    expect(notifierMocks.sendEventBookingNotification).not.toHaveBeenCalled();
    raw.close();
  });

  it('同じ枠で人数の違う別キー申込が並走しても待ちの順番と人数を保つ', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = 1').run();
    const gate = pauseBefore(db, sql => /INSERT INTO event_bookings/.test(sql));
    const { app, env } = makeApp(gate.db);
    const booking = book(app, env, 'race-small');
    await gate.ready;
    const waiting = await book(app, env, 'race-large', 'L1', 'slot-1', 2);
    const before = raw.prepare('SELECT * FROM event_waitlist').all();
    gate.resume();
    const booked = await booking;
    expect(waiting).toMatchObject({ status: 200, body: { waitlisted: true } });
    expect(booked).toMatchObject({ status: 409, body: { error: 'duplicate_friend_booking' } });
    expect(bookingRows(raw)).toEqual([]);
    expect(raw.prepare('SELECT * FROM event_waitlist').all()).toEqual(before);
    expect(before).toMatchObject([{ party_size: 2, status: 'waiting' }]);
    expect(notifierMocks.sendEventBookingNotification).not.toHaveBeenCalled();
    raw.close();
  });

  it('別枠のwaitingは即時予約を妨げず、本人上限1に達したら繰上げで席を取らない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = 1').run();
    raw.prepare(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active)
      VALUES ('slot-other', 'ev-1', ?, ?, 1, 1)`).run(FUTURE, FUTURE);
    const gate = pauseBefore(db, sql => /INSERT INTO event_bookings/.test(sql));
    const { app, env } = makeApp(gate.db);
    const booking = book(app, env, 'race-other', 'L1', 'slot-other');
    await gate.ready;
    const waiting = await book(app, env, 'race-full');
    const before = raw.prepare('SELECT * FROM event_waitlist').all();
    gate.resume();
    const booked = await booking;
    expect(waiting).toMatchObject({ status: 200, body: { waitlisted: true } });
    expect(booked.status).toBe(201);
    raw.prepare(`UPDATE event_slots SET capacity = 1 WHERE id = 'slot-1'`).run();
    const { promoteEventWaitlist } = await import('../services/event-waitlist.js');
    const sender = vi.fn(async () => {});
    expect(await promoteEventWaitlist(db, {
      occurrenceId: 'slot-1', lineAccountId: 'account-1', sender,
    })).toMatchObject({ kind: 'noop', reason: 'applicant_ineligible' });
    expect(sender).not.toHaveBeenCalled();
    expect(raw.prepare('SELECT * FROM event_waitlist').all()).toEqual(before);
    expect(bookingRows(raw)).toEqual([{ friend_id: 'friend-1', status: 'confirmed' }]);
    raw.close();
  });

  it('満席確認と待ち登録の間に取消・同枠再申込が走っても先着の待ちを残す', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = 1').run();
    raw.prepare(`INSERT INTO event_bookings
      (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, requested_at)
      VALUES ('occupant', 'account-1', 'ev-1', 'slot-1', 'friend-2', 'solo:friend-2', 'confirmed', ?)`).run(FUTURE);
    const waitGate = pauseBefore(db, sql => /INSERT OR IGNORE INTO event_waitlist/.test(sql));
    const bookingGate = pauseBefore(waitGate.db, sql => /INSERT INTO event_bookings/.test(sql));
    const { app, env } = makeApp(bookingGate.db);
    const waitingRequest = book(app, env, 'before-cancel');
    await waitGate.ready;
    raw.prepare(`UPDATE event_bookings SET status = 'cancelled' WHERE id = 'occupant'`).run();
    const bookingRequest = book(app, env, 'after-cancel');
    await bookingGate.ready;
    waitGate.resume();
    expect((await waitingRequest).status).toBe(200);
    const before = raw.prepare('SELECT * FROM event_waitlist').all();
    bookingGate.resume();
    expect(await bookingRequest).toMatchObject({ status: 409, body: { error: 'duplicate_friend_booking' } });
    expect(bookingRows(raw)).toEqual([{ friend_id: 'friend-2', status: 'cancelled' }]);
    expect(raw.prepare('SELECT * FROM event_waitlist').all()).toEqual(before);
    expect(notifierMocks.sendEventBookingNotification).not.toHaveBeenCalled();
    raw.close();
  });
});

describe('繰上げと即時予約の席確保は原子的', () => {
  it.each([
    { capacity: 1, waitingParty: 1, bookingParty: 1, approval: 0, promoted: false },
    { capacity: 3, waitingParty: 2, bookingParty: 2, approval: 0, promoted: false },
    { capacity: 3, waitingParty: 2, bookingParty: 2, approval: 1, promoted: false },
    { capacity: 3, waitingParty: 2, bookingParty: 1, approval: 0, promoted: true },
  ])('空席SELECT後に別人が予約しても人数で定員を守る: %j', async ({ capacity, waitingParty, bookingParty, approval, promoted }) => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    raw.prepare('UPDATE events SET requires_approval = ?').run(approval);
    const { app, env } = makeApp(db);
    expect((await book(app, env, 'wait-first', 'L1', 'slot-1', waitingParty)).status).toBe(200);
    const before = raw.prepare('SELECT * FROM event_waitlist').all();
    raw.prepare("UPDATE event_slots SET capacity = ? WHERE id = 'slot-1'").run(capacity);
    const gate = pauseBefore(db, sql => /SET status = 'offered'/.test(sql));
    const { promoteEventWaitlist, getEventOccurrenceUsedSeats } = await import('../services/event-waitlist.js');
    const sender = vi.fn(async () => {});
    const promotion = promoteEventWaitlist(gate.db, { occurrenceId: 'slot-1', lineAccountId: 'account-1', sender });
    await gate.ready;
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-friend-2');
    expect((await book(app, env, 'other-person', 'L1', 'slot-1', bookingParty)).status).toBe(201);
    gate.resume();
    expect((await promotion).kind).toBe(promoted ? 'promoted' : 'noop');
    expect(await getEventOccurrenceUsedSeats(db, 'slot-1')).toBe(bookingParty + (promoted ? waitingParty : 0));
    expect(await getEventOccurrenceUsedSeats(db, 'slot-1')).toBeLessThanOrEqual(capacity);
    expect(sender).toHaveBeenCalledTimes(promoted ? 1 : 0);
    if (!promoted) {
      // 競合負けでは版、順番、回答、通知情報を含めて何も書き換えない。
      expect(raw.prepare('SELECT * FROM event_waitlist').all()).toEqual(before);
      raw.prepare("UPDATE event_bookings SET status = 'cancelled'").run();
      expect((await promoteEventWaitlist(db, { occurrenceId: 'slot-1', lineAccountId: 'account-1', sender })).kind).toBe('promoted');
      expect(sender).toHaveBeenCalledTimes(1);
      expect(await getEventOccurrenceUsedSeats(db, 'slot-1')).toBe(waitingParty);
    }
    const offer = raw.prepare('SELECT offered_at, offer_expires_at FROM event_waitlist').get() as { offered_at: string; offer_expires_at: string };
    expect(Date.parse(offer.offer_expires_at) - Date.parse(offer.offered_at)).toBe(24 * 3600_000);
    raw.close();
  });

  it('繰上げが先に席を保留したら、後発予約は席を返して待ちの最後へ入る', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    const normal = makeApp(db);
    expect((await book(normal.app, normal.env, 'first-wait')).status).toBe(200);
    raw.prepare("UPDATE event_slots SET capacity = 2 WHERE id = 'slot-1'").run();
    raw.prepare("UPDATE event_waitlist SET created_at = '2026-01-01T00:00:00.000Z', party_size = 2").run();
    const gate = pauseBefore(db, sql => /INSERT INTO event_bookings/.test(sql));
    const { app, env } = makeApp(gate.db);
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-friend-2');
    const booking = book(app, env, 'later-booking');
    await gate.ready;
    const { promoteEventWaitlist, getEventOccurrenceUsedSeats } = await import('../services/event-waitlist.js');
    const sender = vi.fn(async () => {});
    expect((await promoteEventWaitlist(db, { occurrenceId: 'slot-1', lineAccountId: 'account-1', sender })).kind).toBe('promoted');
    gate.resume();
    expect(await booking).toMatchObject({ status: 200, body: { waitlisted: true } });
    expect(bookingRows(raw)).toEqual([]);
    expect(waitlistRows(raw)).toEqual([{ friend_id: 'friend-1', status: 'offered' }, { friend_id: 'friend-2', status: 'waiting' }]);
    expect(await getEventOccurrenceUsedSeats(db, 'slot-1')).toBe(2);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(notifierMocks.sendEventBookingNotification).not.toHaveBeenCalled();
    raw.close();
  });

  it('同時繰上げが古い案内なし判定を持っていても、先着を飛ばさず1組だけ案内する', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    const { app, env } = makeApp(db);
    expect((await book(app, env, 'first')).status).toBe(200);
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-friend-2');
    expect((await book(app, env, 'second')).status).toBe(200);
    raw.prepare("UPDATE event_waitlist SET created_at = CASE friend_id WHEN 'friend-1' THEN '2026-01-01' ELSE '2026-01-02' END").run();
    raw.prepare("UPDATE event_slots SET capacity = 2 WHERE id = 'slot-1'").run();
    const secondBefore = raw.prepare("SELECT * FROM event_waitlist WHERE friend_id = 'friend-2'").get();
    const candidateGate = pauseBefore(db, sql => /SELECT id, line_account_id, friend_id, party_size, version, created_at/.test(sql), 'first');
    // 原子的な確保の途中へ別の書込みを差し込まない。確保を確定した後、
    // 送信の直前で止めて、古い案内なし判定を持ったもう一人を再開する。
    const deliveryGate = pauseBefore(db, sql => /UPDATE notification_deliveries/.test(sql) && /attempts/.test(sql));
    const { promoteEventWaitlist } = await import('../services/event-waitlist.js');
    const sender = vi.fn(async () => {});
    const staleReader = promoteEventWaitlist(candidateGate.db, { occurrenceId: 'slot-1', lineAccountId: 'account-1', sender });
    await candidateGate.ready;
    const first = promoteEventWaitlist(deliveryGate.db, { occurrenceId: 'slot-1', lineAccountId: 'account-1', sender });
    await deliveryGate.ready;
    candidateGate.resume();
    expect(await staleReader).toMatchObject({ kind: 'noop', reason: 'offer_pending' });
    deliveryGate.resume();
    expect(await first).toMatchObject({ kind: 'promoted', promoted: { friendId: 'friend-1' } });
    expect(sender).toHaveBeenCalledTimes(1);
    expect(raw.prepare("SELECT version FROM event_slots WHERE id='slot-1'").get()).toEqual({version:2});
    expect(raw.prepare("SELECT COUNT(*) n FROM notification_deliveries").get()).toEqual({n:1});
    expect(raw.prepare("SELECT * FROM event_waitlist WHERE friend_id = 'friend-2'").get()).toEqual(secondBefore);
    raw.close();
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-friend-1');
});

describe('前から満席だった申込', () => {
  it('待ち登録済みの本人が別キーで再送しても同じ待ち1件を返す', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    const { app, env } = makeApp(db);
    expect(await book(app, env, 'waiting-first')).toMatchObject({ status: 200, body: { waitlisted: true } });
    expect(await book(app, env, 'waiting-repeat')).toMatchObject({ status: 200, body: { waitlisted: true } });
    expect(waitlistRows(raw)).toEqual([{ friend_id: 'friend-1', status: 'waiting' }]);
    raw.close();
  });

  it('待ちが有効なら待ち行列へ入り、200 で待ちと分かる形を返す', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare(
      `INSERT INTO event_bookings
         (id, line_account_id, event_id, slot_id, friend_id, status, requested_at, party_size)
       VALUES ('eb-1', 'account-1', 'ev-1', 'slot-1', 'friend-1', 'confirmed',
               '2026-01-01T00:00:00.000Z', 1)`,
    ).run();
    const { app, env } = makeApp(db);
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-friend-2');

    const res = await book(app, env, 'k-wait');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ waitlisted: true, slot_id: 'slot-1' });
    expect(waitlistRows(raw)).toEqual([{ friend_id: 'friend-2', status: 'waiting' }]);
  });

  it('待ちが無効なら 409 で断り、待ち行列も増やさない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 0 });
    raw.prepare(
      `INSERT INTO event_bookings
         (id, line_account_id, event_id, slot_id, friend_id, status, requested_at, party_size)
       VALUES ('eb-1', 'account-1', 'ev-1', 'slot-1', 'friend-1', 'confirmed',
               '2026-01-01T00:00:00.000Z', 1)`,
    ).run();
    const { app, env } = makeApp(db);
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-friend-2');

    const res = await book(app, env, 'k-nowait');

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'slot_full' });
    expect(waitlistRows(raw)).toEqual([]);
  });
});

describe('同時申込で負けた申込', () => {
  it('本人上限なしなら、同じ人が別の回へ同時に申し込んでも両方を残す', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = NULL').run();
    raw.prepare(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active)
      VALUES ('slot-2', 'ev-1', '2099-06-02T10:00:00.000Z', '2099-06-02T11:00:00.000Z', 1, 1)`).run();
    const { app, env } = makeApp(db);

    const results = await Promise.all([
      book(app, env, 'unlimited-a', 'L1', 'slot-1'),
      book(app, env, 'unlimited-b', 'L1', 'slot-2'),
    ]);

    expect(results.map(result => result.status)).toEqual([201, 201]);
    expect(bookingRows(raw)).toEqual([
      { friend_id: 'friend-1', status: 'confirmed' },
      { friend_id: 'friend-1', status: 'confirmed' },
    ]);
    expect(waitlistRows(raw)).toEqual([]);
    raw.close();
  });

  it.each([1, 3, null])('同じ本人が別キーで同時申込しても、予約と待ちに二重所属しない（本人上限 %s）', async (max) => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = ?').run(max);
    const { app, env } = makeApp(db);
    const results = await Promise.all([book(app, env, 'same-a'), book(app, env, 'same-b')]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(results.find(result => result.status === 409)?.body).toMatchObject({ error: 'duplicate_friend_booking' });
    expect(bookingRows(raw)).toEqual([{ friend_id: 'friend-1', status: 'confirmed' }]);
    expect(waitlistRows(raw)).toEqual([]);
    raw.close();
  });

  it('満席の回を別キーで送り直しても、成立済みの本人を待ちへ入れない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    const { app, env } = makeApp(db);
    expect((await book(app, env, 'first')).status).toBe(201);
    const repeat = await book(app, env, 'second');
    expect(repeat.status).toBe(409);
    expect(repeat.body).toMatchObject({ error: 'duplicate_friend_booking' });
    expect(bookingRows(raw)).toHaveLength(1);
    expect(waitlistRows(raw)).toEqual([]);
    raw.close();
  });

  it('別の回ですでに本人上限に達している場合も待ちへ入れない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    raw.prepare('UPDATE events SET max_bookings_per_friend = 2').run();
    raw.prepare(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active)
                 VALUES ('slot-other', 'ev-1', ?, ?, 5, 1)`).run(FUTURE, FUTURE);
    for (const id of ['existing-a', 'existing-b']) {
      raw.prepare(`INSERT INTO event_bookings
        (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, requested_at)
        VALUES (?, 'account-1', 'ev-1', 'slot-other', 'friend-1', 'solo:friend-1', 'confirmed', ?)`).run(id, FUTURE);
    }
    const { app, env } = makeApp(db);
    const result = await book(app, env, 'over-limit');
    expect(result).toMatchObject({ status: 409, body: { error: 'over_friend_limit' } });
    expect(waitlistRows(raw)).toEqual([]);
    raw.close();
  });

  it('共有イベントなら別アカウントの同一identityの同時申込も二重所属しない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, liff_id)
      VALUES ('account-2', 'channel-2', '支店', 'token', 'secret', 'L2')`).run();
    raw.prepare(`UPDATE friends SET user_id = 'shared-user' WHERE id = 'friend-1'`).run();
    raw.prepare(`INSERT INTO friends (id, line_user_id, line_account_id, is_following, user_id)
      VALUES ('friend-shared', 'U-shared', 'account-2', 1, 'shared-user')`).run();
    liffAuthMocks.verifyCallerLineUserId.mockImplementation(async (auth?: string | null) =>
      auth === 'Bearer L2' ? 'U-shared' : 'U-friend-1');
    raw.prepare(`UPDATE events SET target_type = 'multi-account-dedup', account_ids = '["account-1","account-2"]'`).run();
    const { app, env } = makeApp(db);
    const results = await Promise.all([book(app, env, 'account-a'), book(app, env, 'account-b', 'L2')]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(results.find(result => result.status === 409)?.body).toMatchObject({ error: 'duplicate_friend_booking' });
    expect(bookingRows(raw)).toHaveLength(1);
    expect(waitlistRows(raw)).toEqual([]);
    raw.close();
  });

  it('公開対象外のアカウントから満席イベントの待ちに入れない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, liff_id)
      VALUES ('account-2', 'channel-2', '支店', 'token', 'secret', 'L2')`).run();
    raw.prepare(`INSERT INTO friends (id, line_user_id, line_account_id, is_following)
      VALUES ('friend-other', 'U-other', 'account-2', 1)`).run();
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-other');
    const { app, env } = makeApp(db);
    expect(await book(app, env, 'foreign-account', 'L2')).toMatchObject({
      status: 409, body: { error: 'event_unpublished' },
    });
    expect(waitlistRows(raw)).toEqual([]);
    expect(bookingRows(raw)).toEqual([]);
    raw.close();
  });

  it('別アカウントの別イベントの予約は本人上限へ混ぜない', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 0, waitlist: 1 });
    raw.prepare(`UPDATE events SET max_bookings_per_friend = 1`).run();
    raw.prepare(`UPDATE friends SET user_id = 'shared-user' WHERE id = 'friend-1'`).run();
    raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
      VALUES ('account-2', 'channel-2', '支店', 'token', 'secret')`).run();
    raw.prepare(`INSERT INTO friends (id, line_user_id, line_account_id, is_following, user_id)
      VALUES ('friend-other', 'U-other', 'account-2', 1, 'shared-user')`).run();
    raw.prepare(`INSERT INTO events (id, line_account_id, name, target_type, is_published)
      VALUES ('ev-other', 'account-2', '別の催し', 'single', 1)`).run();
    raw.prepare(`UPDATE events SET lifecycle_status = 'published' WHERE id = 'ev-other'`).run();
    raw.prepare(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active)
      VALUES ('slot-other', 'ev-other', ?, ?, 1, 1)`).run(FUTURE, FUTURE);
    raw.prepare(`INSERT INTO event_bookings
      (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, requested_at)
      VALUES ('other-booking', 'account-2', 'ev-other', 'slot-other', 'friend-other',
              'uid:shared-user', 'confirmed', ?)`).run(FUTURE);
    const { app, env } = makeApp(db);
    expect(await book(app, env, 'separate-event')).toMatchObject({ status: 200, body: { waitlisted: true } });
    expect(waitlistRows(raw)).toEqual([{ friend_id: 'friend-1', status: 'waiting' }]);
    raw.close();
  });

  it('待ちが有効なら、負けた側も待ち行列へ入る', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    const { app, env } = makeApp(db);
    racingCallers();

    const [a, b] = await Promise.all([
      book(app, env, 'race-a'),
      book(app, env, 'race-b'),
    ]);

    // 片方だけが席を取る。
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 201]);
    expect(bookingRows(raw)).toHaveLength(1);

    // 負けた側は 200 で「待ちに入った」と返る。409 で終わらせない。
    const loser = a.status === 200 ? a : b;
    expect(loser.body).toMatchObject({ waitlisted: true, slot_id: 'slot-1' });

    // 実際に待ち行列の行が増えている。勝った人は入らない。
    const waiting = waitlistRows(raw);
    expect(waiting).toHaveLength(1);
    expect(waiting[0].status).toBe('waiting');
    expect(waiting[0].friend_id).not.toBe(bookingRows(raw)[0].friend_id);
  });

  it('待ちが無効なら、負けた側はこれまでどおり 409 で断る', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 0 });
    const { app, env } = makeApp(db);
    racingCallers();

    const [a, b] = await Promise.all([
      book(app, env, 'race-a'),
      book(app, env, 'race-b'),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body).toMatchObject({ error: 'slot_full' });
    expect(waitlistRows(raw)).toEqual([]);
    expect(bookingRows(raw)).toHaveLength(1);
  });

  it('負けた側の予約行は残さない(席を二重に押さえない)', async () => {
    const { db, raw } = createTestD1();
    seed(raw, { capacity: 1, waitlist: 1 });
    const { app, env } = makeApp(db);
    racingCallers();

    await Promise.all([book(app, env, 'race-a'), book(app, env, 'race-b')]);

    const active = raw
      .prepare(
        `SELECT COALESCE(SUM(party_size), 0) AS seats FROM event_bookings
          WHERE slot_id = 'slot-1' AND status IN ('requested','confirmed')`,
      )
      .get() as { seats: number };
    expect(active.seats).toBe(1);
  });
});

describe('開催回の削除と申込の交差', () => {
  async function remove(db: D1Database) {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => { c.set('staff', { id: 'owner', role: 'owner' } as never); await next(); });
    app.route('/', events);
    return app.request('/api/events/admin/events/ev-1/slots/slot-1?account_id=account-1', { method: 'DELETE' }, { DB: db });
  }
  it('申込の読み取り後に削除された回へ予約を入れない', async () => {
    const { db, raw } = createTestD1();
    try {
      seed(raw, { capacity: 5, waitlist: 0 });
      const paused = pauseBefore(db, sql => sql.includes('INSERT INTO event_bookings'));
      const { app, env } = makeApp(paused.db);
      const pending = book(app, env, 'delete-before-booking');
      await paused.ready;
      const deleted = await remove(db);
      paused.resume();
      expect(deleted.status).toBe(204);
      const result = await pending;
      expect(result.status).toBe(409);
      expect(result.body).toMatchObject({ error: 'slot_inactive' });
      expect(bookingRows(raw)).toEqual([]);
      expect(raw.prepare('SELECT COUNT(*) AS count FROM workflow_steps').get()).toEqual({ count: 0 });
      expect(raw.prepare('SELECT COUNT(*) AS count FROM event_booking_reminders').get()).toEqual({ count: 0 });
    } finally { raw.close(); }
  });
  it('削除の空席確認後に成立した予約を守る', async () => {
    const { db, raw } = createTestD1();
    try {
      seed(raw, { capacity: 5, waitlist: 0 });
      const paused = pauseBefore(db, sql => sql.includes('UPDATE event_slots SET version'));
      const pending = remove(paused.db);
      await paused.ready;
      const { app, env } = makeApp(db);
      const result = await book(app, env, 'booking-before-delete');
      paused.resume();
      expect(result.status).toBe(201);
      expect((await pending).status).toBe(409);
      expect(raw.prepare('SELECT deleted_at FROM event_slots').get()).toMatchObject({ deleted_at: null });
      expect(bookingRows(raw)).toHaveLength(1);
    } finally { raw.close(); }
  });
  it('同時削除に負けた要求は予約ありではなく削除済みを返す', async () => {
    const { db, raw } = createTestD1();
    try {
      seed(raw, { capacity: 5, waitlist: 0 });
      const paused = pauseBefore(db, sql => sql.includes('UPDATE event_slots SET version'));
      const pending = remove(paused.db);
      await paused.ready;
      expect((await remove(db)).status).toBe(204);
      paused.resume();
      const result = await pending;
      expect(result.status).toBe(404);
    } finally { raw.close(); }
  });
});

describe('削除に隣接する申込経路', () => {
  it('満席確認後に消えた回へキャンセル待ちを残さない', async () => {
    const { db, raw } = createTestD1();
    try {
      seed(raw, { capacity: 0, waitlist: 1 });
      const paused = pauseBefore(db, sql => sql.includes('INSERT OR IGNORE INTO event_waitlist'));
      const { app, env } = makeApp(paused.db);
      const pending = book(app, env, 'waitlist-after-delete');
      await paused.ready;
      raw.prepare("UPDATE event_slots SET deleted_at='2026-12-11' WHERE id='slot-1'").run();
      paused.resume();
      expect((await pending).body).toMatchObject({ error: 'slot_inactive' });
      expect(waitlistRows(raw)).toEqual([]);
    } finally { raw.close(); }
  });
  it('変更先が消えた場合は元の申込を維持する', async () => {
    const { db, raw } = createTestD1();
    try {
      seed(raw, { capacity: 5, waitlist: 0 });
      raw.prepare("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('target','ev-1',?,?,5,1)").run(FUTURE,FUTURE);
      raw.prepare('UPDATE events SET cancel_deadline_hours_before=0').run();
      const initial = makeApp(db);
      await book(initial.app, initial.env, 'initial-before-move');
      const current = raw.prepare('SELECT id FROM event_bookings').get() as { id: string };
      const beforeRuns = raw.prepare('SELECT * FROM event_booking_transition_runs').all();
      const paused = pauseBefore(db, sql => sql.includes('INSERT INTO event_bookings'));
      const { app, env } = makeApp(paused.db);
      const pending = app.request(`/api/events/liff/bookings/${current.id}/change?liffId=L1`, { method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer L1','Idempotency-Key':'change-after-delete'}, body: JSON.stringify({to_slot_id:'target'}) }, env);
      await paused.ready;
      raw.prepare("UPDATE event_slots SET deleted_at='2026-12-11' WHERE id='target'").run();
      paused.resume();
      const result = await pending;
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({error:'slot_inactive'});
      expect(raw.prepare('SELECT id,status,slot_id FROM event_bookings').all()).toEqual([{id:current.id,status:'confirmed',slot_id:'slot-1'}]);
      expect(raw.prepare('SELECT * FROM event_booking_transition_runs').all()).toEqual(beforeRuns);
    } finally { raw.close(); }
  });
});

it.each([[true,true],[true,false],[false,true],[false,false]])('店の満席表示=%s・待ち=%sをイベント照会と新規申込へ適用する',async(showFullSlots,waitlistEnabled)=>{
 const {db,raw}=createTestD1();
 try{
  seed(raw,{capacity:0,waitlist:1});
  raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-1','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots,waitlistEnabled}}));
  const {app,env}=makeApp(db);
  const detail=await(await app.request('/api/liff/events/ev-1?liffId=L1',{headers:{Authorization:'Bearer L1'}},env)).json() as {waitlist_enabled:number};
  expect(detail.waitlist_enabled).toBe(showFullSlots&&waitlistEnabled?1:0);
  const slots=await(await app.request('/api/liff/events/ev-1/slots?liffId=L1',{},env)).json() as {items:unknown[]};
  expect(slots.items).toHaveLength(showFullSlots?1:0);
  const result=await book(app,env,'store-look');expect(result.status).toBe(showFullSlots&&waitlistEnabled?200:403);
  expect(waitlistRows(raw)).toHaveLength(showFullSlots&&waitlistEnabled?1:0);
 }finally{raw.close()}
});
it('別店の設定オフはこのイベントの既定表示・受付に影響せず、イベント固有の受付オフも維持する',async()=>{
 const {db,raw}=createTestD1();
 try{
  seed(raw,{capacity:0,waitlist:1});
  raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('other-account','other-channel','別店','token','secret','other-liff')");
  raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('other-look','other-account','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false,waitlistEnabled:false}}));
  const {app,env}=makeApp(db);
  const slots=await(await app.request('/api/liff/events/ev-1/slots?liffId=L1',{},env)).json() as {items:unknown[]};expect(slots.items).toHaveLength(1);
  expect((await book(app,env,'default-look')).body).toMatchObject({waitlisted:true});
  raw.exec('DELETE FROM event_waitlist;UPDATE events SET waitlist_enabled=0');
  const detail=await(await app.request('/api/liff/events/ev-1?liffId=L1',{},env)).json() as {waitlist_enabled:number};expect(detail.waitlist_enabled).toBe(0);
  expect((await book(app,env,'event-off')).body).toMatchObject({error:'slot_full'});expect(waitlistRows(raw)).toHaveLength(0);
 }finally{raw.close()}
});
