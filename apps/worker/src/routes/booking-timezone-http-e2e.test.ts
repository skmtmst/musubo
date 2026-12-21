// 直接E2E: 実 SQLite に対する予約作成 HTTP（LIFF / 管理）を、
// 非JST店舗（America/New_York）で通す。
//
// 空き枠計算（availability）は置き換えない。route → getAvailability → SQL →
// 実DB まで通した上で、確定直前の照合が「要求 instant と、いま計算し直した
// 候補の startUtc の完全一致」であることを確かめる。
//
// 夏時間と店舗タイムゾーンの境界で検証する条件:
//   - NY の壁時刻 10:00 を +09:00 で読んだ instant を送ると、営業時間外・
//     休業例外・既存予約を迂回して予約が入る（偽装 instant）。
//   - 夏時間の終わる日は壁時刻 01:30 が2回ある。壁時刻で照合すると、
//     候補に出ていない方の 01:30 が通る。
//   - UTC より遅れた店舗の夜（現地 21:00 = 翌 02:00Z）の予約が、既存予約の
//     取得範囲から落ちて空き枠に見える。
//   - 担当の Google カレンダーの予定（busy）が枠計算へ届かず、外の予定と
//     重なる時間に予約が入る。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { replaceBookingMenuResources } from '@line-crm/db';

import type { Env } from '../worker-env.js';

// 送る側（LINE 通知・自動化）は、この試験の対象ではない。
vi.mock('../features/booking/booking-notifier.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../features/booking/booking-notifier.js')>()),
  sendBookingNotification: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../services/account-access.js', () => ({
  canAccessAllLineAccounts: vi.fn(async () => true),
}));

const { default: booking } = await import('./booking.js');

/**
 * better-sqlite3 を D1 の口に合わせる。
 *
 * D1 は `?` と `?1` を同じ順番の値の並びで受ける。better-sqlite3 は
 * `?1` を「名前付き」と数えるため、並びで渡すと "Too many parameter
 * values" になる。並びで通らなかったときだけ 1 始まりの名前へ組み替える。
 */
function asD1(sqlite: Database.Database, beforeRun?: (sql: string) => Promise<void>): D1Database {
  function call<T>(run: (...args: unknown[]) => T, params: unknown[]): T {
    try {
      return run(...params);
    } catch (error) {
      if (!/parameter/i.test(String((error as Error)?.message))) throw error;
      return run(Object.fromEntries(params.map((value, index) => [String(index + 1), value])));
    }
  }
  const db = {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      const bound = (params: unknown[]): D1PreparedStatement => ({
        bind: (...next: unknown[]) => bound(next),
        all: async <T>() => {
          if (beforeRun) await beforeRun(sql);
          return {
            success: true,
            results: call((...a) => statement.all(...a), params) as T[],
            meta: {},
          };
        },
        first: async <T>() => {
          if (beforeRun) await beforeRun(sql);
          return (call((...a) => statement.get(...a), params) as T | undefined) ?? null;
        },
        run: async <T>() => {
          if (beforeRun) await beforeRun(sql);
          const changes = statement.reader
            ? (call((...a) => statement.all(...a), params) as unknown[]).length
            : call((...a) => statement.run(...a), params).changes;
          return { success: true, results: [], meta: { changes } } as T;
        },
        raw: async () => [],
        runSyncForBatch: <T>() => {
          const changes = statement.reader
            ? (call((...a) => statement.all(...a), params) as unknown[]).length
            : call((...a) => statement.run(...a), params).changes;
          return { success: true, results: [], meta: { changes } } as T;
        },
        beforeRunForBatch: beforeRun ? () => beforeRun(sql) : undefined,
      } as unknown as D1PreparedStatement);
      return bound([]);
    },
    async batch(statements: D1PreparedStatement[]) {
      for (const statement of statements) {
        const hook = (statement as unknown as { beforeRunForBatch?: () => Promise<void> })
          .beforeRunForBatch;
        if (hook) await hook();
      }
      return sqlite.transaction(() => statements.map((statement) => {
        const runSync = (statement as unknown as { runSyncForBatch: () => unknown }).runSyncForBatch;
        return runSync();
      }))();
    },
  };
  return db as unknown as D1Database;
}

const pending: Promise<unknown>[] = [];
const execCtx = {
  waitUntil: (promise: Promise<unknown>) => { pending.push(promise); },
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

const NY = 'America/New_York';
/** NY 2026-11-02（EST, UTC-5）の 10:00。 */
const NY_NOV2_1000 = '2026-11-02T15:00:00.000Z';
/** 同じ壁時刻を +09:00 の店舗として読んだ instant（偽装）。 */
const FAKE_JST_NOV2_1000 = '2026-11-02T01:00:00.000Z';
/** NY 2026-11-02（EST）の 14:00。Google の予定と重なる時間。 */
const NY_NOV2_1400 = '2026-11-02T19:00:00.000Z';

describe('非JST店舗の予約作成 HTTP E2E（実DB・America/New_York）', () => {
  let sqlite: Database.Database;
  let db: D1Database;
  let app: Hono<Env>;
  let env: { DB: D1Database };

  beforeEach(() => {
    // 夏時間の日付を固定で書くため、時計も固定する。固定しないと
    // 「過去日時」で 422 になる時限式の試験になる。
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));

    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(readFileSync(join(process.cwd(), '../../packages/db/bootstrap.sql'), 'utf8'));
    sqlite.exec(`
      INSERT INTO line_accounts
        (id, channel_id, name, channel_access_token, channel_secret, liff_id, timezone)
      VALUES ('account-ny', 'channel-ny', 'NY店', 'token-ny', 'secret-ny', 'liff-ny-1', '${NY}');
      -- 店舗・担当・資源の定員を試すので、本人の同時予約上限は十分に取る。
      INSERT INTO booking_settings (id, line_account_id, timezone, approval_mode, max_active_bookings_per_friend)
      VALUES ('settings-ny', 'account-ny', '${NY}', 'manual', 10);
      INSERT INTO menus (id, line_account_id, name, duration_minutes, buffer_after_minutes, base_price)
      VALUES
        ('menu-ny', 'account-ny', '相談', 60, 0, 8000),
        ('menu-other', 'account-ny', '別施術', 60, 0, 5000);
      INSERT INTO staff (id, line_account_id, name, display_name)
      VALUES ('staff-ny', 'account-ny', '担当NY', '担当NY');
      INSERT INTO staff_menus (staff_id, menu_id, is_offered)
      VALUES ('staff-ny', 'menu-ny', 1), ('staff-ny', 'menu-other', 1);
      INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
      VALUES ('friend-ny', 'U-ny-1', '予約者NY', 'account-ny', 1);
      INSERT INTO staff_shifts (id, staff_id, work_date, start_time, end_time)
      VALUES
        ('shift-nov2', 'staff-ny', '2026-11-02', '09:00', '23:00'),
        ('shift-nov1', 'staff-ny', '2026-11-01', '01:00', '03:00');
    `);
    db = asD1(sqlite);

    app = new Hono<Env>();
    app.use('*', async (c, next) => {
      // bookings.created_by_staff_id は staff(id) を参照する。実在の担当を使う。
      c.set('staff', { id: 'staff-ny', name: '担当NY', role: 'owner', readOnly: false });
      return next();
    });
    app.route('/', booking);
    env = { DB: db };
  });

  afterEach(async () => {
    while (pending.length) await Promise.all(pending.splice(0));
    sqlite.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function adminCreate(startsAt: string, key: string, extra: Record<string, unknown> = {}) {
    return app.request(
      '/api/booking/admin/bookings?account_id=account-ny',
      {
        method: 'POST',
        body: JSON.stringify({
          friend_id: 'friend-ny',
          menu_id: 'menu-ny',
          staff_id: 'staff-ny',
          starts_at: startsAt,
          send_line_confirmation: false,
          ...extra,
        }),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      },
      env,
      execCtx,
    );
  }

  /**
   * 外の窓口だけを固定する。DB もルートも本物のまま。
   *
   * - LINE の id_token 検証（LIFF の認証）
   * - Google Calendar の freeBusy（担当の外の予定）
   * - Google Calendar の events 作成（確定後の書き出し）
   *
   * 想定外の外部呼び出しは落とす。実際の Google/LINE を叩かない。
   */
  function stubExternal(busy: Array<{ start: string; end: string }> = []) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.line.me/oauth2/v2.1/verify')) {
        return new Response(JSON.stringify({ sub: 'U-ny-1' }), { status: 200 });
      }
      if (url.includes('googleapis.com/calendar/v3/freeBusy')) {
        return new Response(JSON.stringify({ calendars: { 'cal-ny': { busy } } }), { status: 200 });
      }
      if (url.includes('googleapis.com/calendar/v3/calendars/')) {
        return new Response(JSON.stringify(url.includes('/events?')?{items:busy.map((b,i)=>({id:`busy-${i}`,start:{dateTime:b.start},end:{dateTime:b.end}}))}:{id:'gcal-event-1'}),{status:200});
      }
      throw new Error(`想定外の外部呼び出し: ${url}`);
    }));
  }

  /**
   * 担当の Google カレンダー接続を実 DB へ作る。
   *
   * `getStaffGoogleBusy` はこの行が無いと null を返して外の予定を見ない。
   * 行があってはじめて freeBusy を引きに行くので、Google busy の回帰は
   * この行を実 DB に入れたうえでルートを通す必要がある。
   * auth_type = 'oauth' なら access_token をそのまま使う（署名の窓口を挟まない）。
   */
  function insertGoogleConnection() {
    sqlite.exec(`
      INSERT INTO google_calendar_connections
        (id, calendar_id, line_account_id, staff_id, access_token, auth_type, is_active)
      VALUES ('gcal-ny', 'cal-ny', 'account-ny', 'staff-ny', 'token-gcal', 'oauth', 1);
      INSERT INTO booking_calendar_switches(line_account_id,scope_id,read_enabled,updated_by,updated_at) VALUES('account-ny','',1,'test',datetime('now')),('account-ny','staff-ny',1,'test',datetime('now'));
    `);
  }

  function liffCreate(startsAt: string, key: string, extra: Record<string, unknown> = {}) {
    return app.request(
      '/api/liff/booking/requests?liffId=liff-ny-1',
      {
        method: 'POST',
        body: JSON.stringify({
          menu_id: 'menu-ny',
          staff_id: 'staff-ny',
          starts_at: startsAt,
          ...extra,
        }),
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
          Authorization: 'Bearer dummy-id-token',
        },
      },
      env,
      execCtx,
    );
  }

  function bookingRows() {
    return sqlite.prepare(`SELECT id, starts_at, status FROM bookings ORDER BY starts_at`).all() as
      Array<{ id: string; starts_at: string; status: string }>;
  }

  function adminTransition(bookingId: string, action: 'approve' | 'reject' | 'cancel') {
    return app.request(
      `/api/booking/admin/requests/${bookingId}?account_id=account-ny`,
      {
        method: 'PATCH',
        body: JSON.stringify({ action }),
        headers: { 'Content-Type': 'application/json' },
      },
      env,
      execCtx,
    );
  }

  test.each(['requested', 'confirmed'])('管理画面から予約時刻を変更できる（%s）', async (status) => {
    const created = await adminCreate(NY_NOV2_1000, 'admin-change-1209');
    expect(created.status).toBe(201);
    const row = sqlite.prepare('SELECT id,lock_version FROM bookings').get() as { id: string; lock_version: number };
    sqlite.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, row.id);
    const changed = await app.request(`/api/booking/admin/bookings/${row.id}?account_id=account-ny`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lock_version: row.lock_version, starts_at: NY_NOV2_1400, send_change_notification: false }),
    }, env, execCtx);
    expect(await changed.clone().text()).not.toContain('Internal Server Error');
    expect(changed.status).toBe(200);
    expect(sqlite.prepare('SELECT starts_at FROM bookings WHERE id=?').get(row.id)).toEqual({ starts_at: NY_NOV2_1400 });
    expect(sqlite.prepare('SELECT created_by_staff_id,updated_by_staff_id FROM bookings WHERE id=?').get(row.id))
      .toEqual({ created_by_staff_id: 'staff-ny', updated_by_staff_id: 'staff-ny' });
  });

  function loginOwnerApp() {
    sqlite.prepare("INSERT INTO staff_members(id,name,role,api_key) VALUES('login-owner','QA管理者','owner','qa-key')").run();
    const memberApp = new Hono<Env>();
    memberApp.use('*', async (c, next) => {
      c.set('staff', { id: 'login-owner', name: 'QA管理者', role: 'owner', readOnly: false });
      await next();
    });
    memberApp.route('/', booking);
    return memberApp;
  }

  test('管理ログインのIDが予約担当と異なっていても予約時刻を変更できる', async () => {
    const created = await adminCreate(NY_NOV2_1000, 'admin-member-change-1209');
    expect(created.status).toBe(201);
    const row = sqlite.prepare('SELECT id,lock_version FROM bookings').get() as { id: string; lock_version: number };
    const memberApp = loginOwnerApp();
    const response = await memberApp.request(`/api/booking/admin/bookings/${row.id}?account_id=account-ny`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lock_version: row.lock_version, starts_at: NY_NOV2_1400, send_change_notification: false }),
    }, env, execCtx);
    expect(response.status).toBe(200);
    expect(sqlite.prepare('SELECT starts_at,updated_by_staff_id FROM bookings WHERE id=?').get(row.id))
      .toEqual({ starts_at: NY_NOV2_1400, updated_by_staff_id: null });
    expect(sqlite.prepare("SELECT actor_id FROM booking_audit_logs WHERE booking_id=? AND action='updated'").get(row.id))
      .toEqual({ actor_id: 'login-owner' });
  });

  test('管理ログインのIDが予約担当と異なっていても予約を作成して作成者を監査に残す', async () => {
    const memberApp = loginOwnerApp();
    const response = await memberApp.request('/api/booking/admin/bookings?account_id=account-ny', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'admin-member-create-1209' },
      body: JSON.stringify({ friend_id: 'friend-ny', menu_id: 'menu-ny', staff_id: 'staff-ny', starts_at: NY_NOV2_1000, send_line_confirmation: false }),
    }, env, execCtx);
    expect(response.status).toBe(201);
    const row = sqlite.prepare('SELECT id,created_by_staff_id FROM bookings').get() as { id: string; created_by_staff_id: string | null };
    expect(row.created_by_staff_id).toBeNull();
    expect(sqlite.prepare("SELECT actor_id FROM booking_audit_logs WHERE booking_id=? AND action='created'").get(row.id))
      .toEqual({ actor_id: 'login-owner' });
  });

  function resourceSnapshot(bookingId: string) {
    return sqlite.prepare(`SELECT booking_id,resource_id,quantity,snapshot_source
      FROM booking_resource_consumptions WHERE booking_id=? ORDER BY resource_id`).all(bookingId);
  }

  function activeResourceUsage(resourceId: string) {
    return sqlite.prepare(`SELECT COALESCE(SUM(brc.quantity),0) AS quantity
      FROM booking_resource_consumptions brc
      INNER JOIN bookings b ON b.id=brc.booking_id
      WHERE brc.resource_id=? AND b.status IN ('requested','confirmed')`).get(resourceId);
  }

  function storeCapacity(capacity: number, start = '09:00', end = '23:00') {
    sqlite.prepare(`INSERT INTO booking_business_hours (id,booking_settings_id,weekday,start_time,end_time,capacity)
      VALUES (?,'settings-ny',1,?,?,?)`).run(`hours-${start}`, start, end, capacity);
    sqlite.exec(`UPDATE menus SET concurrent_capacity=5;
      UPDATE booking_settings SET business_hours_configured=1 WHERE id='settings-ny';
      INSERT OR IGNORE INTO staff (id,line_account_id,name,display_name) VALUES ('staff-other','account-ny','別担当','別担当');
      INSERT OR IGNORE INTO staff_menus (staff_id,menu_id,is_offered) VALUES ('staff-other','menu-ny',1);
      INSERT OR IGNORE INTO staff_shifts (id,staff_id,work_date,start_time,end_time)
        VALUES ('shift-other','staff-other','2026-11-02','00:00','23:00');`);
  }

  function otherBooking(id: string, start: string, end: string) {
    sqlite.prepare(`INSERT INTO bookings
      (id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
      VALUES (?,'account-ny','friend-ny','staff-other','menu-ny',?,?,?,'confirmed',1000,'2026-10-01')`)
      .run(id,start,end,end);
  }

  function resourceCapacity(capacity: number, quantity = 1) {
    storeCapacity(10);
    sqlite.prepare(`INSERT INTO booking_resources
      (id,line_account_id,name,resource_type,capacity,is_active)
      VALUES ('room-shared','account-ny','共用室','room',?,1)`).run(capacity);
    sqlite.prepare(`INSERT INTO booking_menu_resources (menu_id,resource_id,quantity)
      VALUES ('menu-ny','room-shared',?)`).run(quantity);
  }

  test('#763 helperの割当が空き枠と管理者予約へ即時反映し、snapshotを作る', async () => {
    storeCapacity(10);
    sqlite.prepare(`INSERT INTO booking_resources
      (id,line_account_id,name,resource_type,capacity,is_active)
      VALUES ('room-shared','account-ny','共用室','room',1,1)`).run();
    await expect(replaceBookingMenuResources(db, {
      menuId: 'menu-ny', lineAccountId: 'account-ny', expectedVersion: 1,
      resources: [{ resourceId: 'room-shared', quantity: 1 }],
    })).resolves.toMatchObject({ status: 'updated', version: 2 });

    const before = await app.request(
      '/api/booking/admin/availability?account_id=account-ny&menu_id=menu-ny'
        + '&staff_id=staff-ny&from=2026-11-02&to=2026-11-02',
      {}, env, execCtx,
    );
    const beforeBody = await before.json() as { by_staff: Array<{ slots: Array<{ startUtc: string; remaining: number }> }> };
    expect(beforeBody.by_staff[0].slots.some((slot) => (
      new Date(slot.startUtc).toISOString() === NY_NOV2_1000 && slot.remaining === 1
    ))).toBe(true);

    stubExternal();
    expect((await adminCreate(NY_NOV2_1000, 'n406-helper-booking')).status).toBe(201);
    expect(resourceSnapshot((sqlite.prepare('SELECT id FROM bookings').get() as { id: string }).id)).toEqual([
      { booking_id: expect.any(String), resource_id: 'room-shared', quantity: 1, snapshot_source: 'booking' },
    ]);
    expect((await adminCreate(NY_NOV2_1000, 'n406-helper-over-capacity', {
      staff_id: 'staff-other',
    })).status).toBe(409);
  });

  test.each(['liff', 'admin', 'mixed'])('店舗定員1・メニュー5の同時予約を担当横断で原子的に守る (%s)', async (mode) => {
    storeCapacity(1);
    stubExternal();
    let release!: () => void;
    const bothReady = new Promise<void>(resolve => { release = resolve; });
    let arrived = 0;
    db = asD1(sqlite, async sql => {
      if (!sql.includes('INSERT INTO bookings')) return;
      arrived++;
      if (arrived === 2) release();
      await bothReady;
    });
    env = { DB: db };
    const first = mode === 'admin' ? adminCreate : liffCreate;
    const second = mode === 'liff' ? liffCreate : adminCreate;
    const responses = await Promise.all([
      first(NY_NOV2_1000,'capacity-first'),
      second(NY_NOV2_1000,'capacity-second',{staff_id:'staff-other'}),
    ]);
    expect(arrived).toBe(2);
    expect(responses.map(r => r.status).sort()).toEqual([201,409]);
    expect(bookingRows()).toHaveLength(1);
  });

  test.each(['liff', 'admin', 'mixed'])('共用資源1の同時予約を担当横断で原子的に守りsnapshotを1件だけ残す (%s)', async (mode) => {
    resourceCapacity(1);
    stubExternal();
    let release!: () => void;
    const bothReady = new Promise<void>(resolve => { release = resolve; });
    let arrived = 0;
    db = asD1(sqlite, async sql => {
      if (!sql.includes('INSERT INTO bookings')) return;
      arrived++;
      if (arrived === 2) release();
      await bothReady;
    });
    env = { DB: db };
    const first = mode === 'admin' ? adminCreate : liffCreate;
    const second = mode === 'liff' ? liffCreate : adminCreate;
    const responses = await Promise.all([
      first(NY_NOV2_1000, 'resource-first'),
      second(NY_NOV2_1000, 'resource-second', { staff_id: 'staff-other' }),
    ]);
    expect(arrived).toBe(2);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    expect(bookingRows()).toHaveLength(1);
    expect(sqlite.prepare(`SELECT resource_id,quantity,snapshot_source
      FROM booking_resource_consumptions`).all()).toEqual([
      { resource_id: 'room-shared', quantity: 1, snapshot_source: 'booking' },
    ]);
  });

  test.each(['liff', 'admin'])('空き再検証後に資源を停止しても予約INSERTをfail-closedにする (%s)', async (mode) => {
    resourceCapacity(1);
    stubExternal();
    let changed = false;
    db = asD1(sqlite, async sql => {
      if (changed || !sql.includes('INSERT INTO bookings')) return;
      changed = true;
      sqlite.exec(`UPDATE booking_resources SET is_active=0 WHERE id='room-shared'`);
    });
    env = { DB: db };
    const create = mode === 'liff' ? liffCreate : adminCreate;
    const response = await create(NY_NOV2_1000, `resource-stop-${mode}`);
    expect(changed).toBe(true);
    expect(response.status).toBe(409);
    expect(bookingRows()).toEqual([]);
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM booking_resource_consumptions`).get())
      .toEqual({ count: 0 });
  });

  test('管理: snapshot保存失敗は予約をrollbackし、自分の202冪等予約を解放する', async () => {
    resourceCapacity(1);
    stubExternal();
    sqlite.exec(`CREATE TRIGGER test_route_snapshot_failure
      BEFORE INSERT ON booking_resource_consumptions
      BEGIN SELECT RAISE(ABORT, 'forced_route_snapshot_failure'); END;`);
    const response = await adminCreate(NY_NOV2_1000, 'resource-batch-failure');
    expect(response.status).toBe(500);
    expect(bookingRows()).toEqual([]);
    expect(sqlite.prepare(`SELECT key FROM booking_idempotency_keys
      WHERE key='resource-batch-failure'`).get()).toBeUndefined();
  });

  test.each(['liff', 'admin'])('取消は資源を解放し、予約時snapshotは割当変更後も残る (%s)', async (mode) => {
    resourceCapacity(1);
    stubExternal();
    const create = mode === 'liff' ? liffCreate : adminCreate;
    expect((await create(NY_NOV2_1000, `resource-book-${mode}`)).status).toBe(201);
    const first = sqlite.prepare(`SELECT id FROM bookings`).get() as { id: string };
    sqlite.prepare(`UPDATE bookings SET status='cancelled' WHERE id=?`).run(first.id);
    sqlite.exec(`DELETE FROM booking_menu_resources WHERE menu_id='menu-ny'`);
    expect(sqlite.prepare(`SELECT resource_id,quantity FROM booking_resource_consumptions
      WHERE booking_id=?`).get(first.id)).toEqual({ resource_id: 'room-shared', quantity: 1 });
    sqlite.exec(`INSERT INTO booking_menu_resources (menu_id,resource_id,quantity)
      VALUES ('menu-ny','room-shared',1)`);
    expect((await create(NY_NOV2_1000, `resource-rebook-${mode}`, {
      staff_id: 'staff-other',
    })).status).toBe(201);
    expect(bookingRows()).toHaveLength(2);
  });

  test('管理HTTPの取消・二重取消はsnapshotを変えず、資源だけ再利用可能にする', async () => {
    resourceCapacity(1);
    stubExternal();
    expect((await adminCreate(NY_NOV2_1000, 'resource-http-cancel')).status).toBe(201);
    const bookingId = bookingRows()[0].id;
    const before = resourceSnapshot(bookingId);
    expect(before).toEqual([{
      booking_id: bookingId,
      resource_id: 'room-shared',
      quantity: 1,
      snapshot_source: 'booking',
    }]);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 1 });

    const cancelled = await adminTransition(bookingId, 'cancel');
    expect(cancelled.status).toBe(200);
    await expect(cancelled.json()).resolves.toEqual({ status: 'cancelled' });
    expect(resourceSnapshot(bookingId)).toEqual(before);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 0 });

    const retried = await adminTransition(bookingId, 'cancel');
    expect(retried.status).toBe(200);
    await expect(retried.json()).resolves.toEqual({ status: 'cancelled' });
    expect(resourceSnapshot(bookingId)).toEqual(before);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 0 });

    expect((await adminCreate(NY_NOV2_1000, 'resource-http-after-cancel', {
      staff_id: 'staff-other',
    })).status).toBe(201);
  });

  test('管理HTTPの却下はsnapshotを変えず、資源だけ再利用可能にする', async () => {
    resourceCapacity(1);
    stubExternal();
    expect((await liffCreate(NY_NOV2_1000, 'resource-http-reject')).status).toBe(201);
    const bookingId = bookingRows()[0].id;
    const before = resourceSnapshot(bookingId);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 1 });

    const rejected = await adminTransition(bookingId, 'reject');
    expect(rejected.status).toBe(200);
    await expect(rejected.json()).resolves.toEqual({ status: 'rejected' });
    expect(resourceSnapshot(bookingId)).toEqual(before);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 0 });

    expect((await adminCreate(NY_NOV2_1000, 'resource-http-after-reject', {
      staff_id: 'staff-other',
    })).status).toBe(201);
  });

  test('管理HTTPの承認はsnapshotを増減せず、同じ資源の二重予約を防ぐ', async () => {
    resourceCapacity(1);
    stubExternal();
    expect((await liffCreate(NY_NOV2_1000, 'resource-http-approve')).status).toBe(201);
    const bookingId = bookingRows()[0].id;
    const before = resourceSnapshot(bookingId);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 1 });

    const approved = await adminTransition(bookingId, 'approve');
    expect(approved.status).toBe(200);
    await expect(approved.json()).resolves.toEqual({ status: 'confirmed' });
    expect(resourceSnapshot(bookingId)).toEqual(before);
    expect(activeResourceUsage('room-shared')).toEqual({ quantity: 1 });

    expect((await adminCreate(NY_NOV2_1000, 'resource-http-after-approve', {
      staff_id: 'staff-other',
    })).status).toBe(409);
    expect(resourceSnapshot(bookingId)).toEqual(before);
  });

  test.each(['liff', 'admin'])('営業時間snapshot後に閉店しても旧条件で予約を作らない (%s)', async (mode) => {
    storeCapacity(1);
    stubExternal();
    let changed = false;
    db = asD1(sqlite, async sql => {
      if (changed || !sql.includes('INSERT INTO bookings')) return;
      changed = true;
      sqlite.exec(`DELETE FROM booking_business_hours WHERE booking_settings_id='settings-ny';
        UPDATE booking_settings SET version=version+1 WHERE id='settings-ny';`);
    });
    env = { DB: db };
    const create = mode === 'liff' ? liffCreate : adminCreate;
    const response = await create(NY_NOV2_1000, `hours-close-${mode}`);
    expect(changed).toBe(true);
    expect(response.status).toBe(409);
    expect(bookingRows()).toEqual([]);
  });

  test.each(['liff', 'admin'])('空き枠計算後・容量snapshot直前に閉店しても予約を作らない (%s)', async (mode) => {
    storeCapacity(1);
    stubExternal();
    let changed = false;
    db = asD1(sqlite, async sql => {
      if (changed || !sql.includes('booking_store_capacity_snapshot')) return;
      changed = true;
      sqlite.exec(`DELETE FROM booking_business_hours WHERE booking_settings_id='settings-ny';
        UPDATE booking_settings SET version=version+1 WHERE id='settings-ny';`);
    });
    env = { DB: db };
    const create = mode === 'liff' ? liffCreate : adminCreate;
    const response = await create(NY_NOV2_1000, `hours-close-before-snapshot-${mode}`);
    expect(changed).toBe(true);
    expect(response.status).toBe(mode === 'liff' ? 422 : 409);
    expect(bookingRows()).toEqual([]);
  });

  test.each(['liff', 'admin'])('営業時間snapshot後に定員2から1へ減らしても旧定員で予約を作らない (%s)', async (mode) => {
    storeCapacity(2);
    otherBooking('already-full-at-one', '2026-11-02T15:00:00Z', '2026-11-02T16:00:00Z');
    stubExternal();
    let changed = false;
    db = asD1(sqlite, async sql => {
      if (changed || !sql.includes('INSERT INTO bookings')) return;
      changed = true;
      sqlite.exec(`UPDATE booking_business_hours SET capacity=1 WHERE booking_settings_id='settings-ny';
        UPDATE booking_settings SET version=version+1 WHERE id='settings-ny';`);
    });
    env = { DB: db };
    const create = mode === 'liff' ? liffCreate : adminCreate;
    const response = await create(NY_NOV2_1000, `capacity-reduce-${mode}`);
    expect(changed).toBe(true);
    expect(response.status).toBe(409);
    expect(bookingRows().map((row) => row.id)).toEqual(['already-full-at-one']);
  });

  test.each(['liff', 'admin'])('店舗の空きは隣接した予約を過剰合算せずピーク使用数で数える (%s)', async (mode) => {
    storeCapacity(2);
    sqlite.exec(`UPDATE menus SET duration_minutes=120 WHERE id='menu-ny'`);
    otherBooking('first','2026-11-02T15:00:00Z','2026-11-02T16:00:00Z');
    otherBooking('second','2026-11-02T16:00:00Z','2026-11-02T17:00:00Z');
    stubExternal();
    const create = mode === 'liff' ? liffCreate : adminCreate;
    expect((await create(NY_NOV2_1000,'peak')).status).toBe(201);
    expect(bookingRows()).toHaveLength(3);
  });

  test.each(['liff', 'admin'])('確定直前に後片付け区間の店舗定員が埋まっても原子的に断る (%s)', async (mode) => {
    storeCapacity(3,'09:00','13:00');
    storeCapacity(1,'13:00','23:00');
    sqlite.exec(`UPDATE menus SET buffer_after_minutes=30 WHERE id='menu-ny'`);
    stubExternal();
    let inserted = false;
    db = asD1(sqlite, async sql => {
      if (inserted || !sql.includes('INSERT INTO bookings')) return;
      inserted = true;
      otherBooking('buffer-racer','2026-11-02T18:00:00Z','2026-11-02T19:00:00Z');
    });
    env = { DB: db };
    const create = mode === 'liff' ? liffCreate : adminCreate;
    // NY12:00開始、13:00終了、13:30まで後片付け。別担当の13:00予約が競合。
    const response = await create('2026-11-02T17:00:00Z','buffer-race');
    expect(inserted).toBe(true);
    expect(response.status).toBe(409);
    expect(bookingRows()).toHaveLength(1);
    expect(bookingRows()[0].id).toBe('buffer-racer');
  });

  test.each(['liff', 'admin'])('NYの前日開始予約が翌日枠の店舗定員を消費する (%s)', async (mode) => {
    storeCapacity(1,'00:00','03:00');
    sqlite.exec(`UPDATE staff_shifts SET start_time='00:00',end_time='03:00' WHERE id='shift-nov2'`);
    otherBooking('overnight','2026-11-01T23:00:00-05:00','2026-11-02T00:30:00-05:00');
    stubExternal();
    const create = mode === 'liff' ? liffCreate : adminCreate;
    expect((await create('2026-11-02T05:00:00Z','midnight')).status).toBe(mode === 'liff' ? 422 : 409);
    // 半開区間。前の予約が終わった00:30からは確保できる。
    expect((await create('2026-11-02T05:30:00Z','after-midnight')).status).toBe(201);
    expect(bookingRows()).toHaveLength(2);
  });

  test.each(['liff', 'admin'])('単人数APIはparty_size=1だけ互換許可し他の人数を黙って受けない (%s)', async (mode) => {
    storeCapacity(5);
    stubExternal();
    const create = mode === 'liff' ? liffCreate : adminCreate;
    for (const party_size of [0,2,1.5,-1,'1',null]) {
      const response = await create(NY_NOV2_1000,`party-${String(party_size)}`,{party_size});
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({code:'unsupported_party_size', fields: expect.any(Object), error: expect.any(String) });
    }
    expect(bookingRows()).toHaveLength(0);
    expect((await create(NY_NOV2_1000,'party-one',{party_size:1})).status).toBe(201);
  });

  test('管理: NY 10:00 の正規 instant で予約が入る', async () => {
    const res = await adminCreate(NY_NOV2_1000, 'ny-ok-1');
    expect(res.status).toBe(201);
    expect(bookingRows()).toEqual([
      expect.objectContaining({ starts_at: NY_NOV2_1000, status: 'confirmed' }),
    ]);
  });

  test('管理: 壁時刻を +09:00 で読んだ偽装 instant は営業時間外として断る', async () => {
    // 2026-11-02T01:00Z は NY では 11/01 20:00。この日の勤務は 01:00-03:00 で、
    // 20:00 の枠は無い。壁時刻 10:00 の照合ではここが素通りしていた。
    const res = await adminCreate(FAKE_JST_NOV2_1000, 'ny-fake-1');
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: 'slot_not_available' });
    expect(bookingRows()).toEqual([]);
  });

  test('管理: fold 日は候補に出ていない方の 01:30 を断る', async () => {
    // 11/01 の NY は 01:30 が2回ある。候補になるのは EDT の 01:30
    //（05:30Z）だけ。EST の 01:30（06:30Z）は壁時刻が同じでも別の瞬間。
    const available = await app.request(
      '/api/booking/admin/availability?account_id=account-ny&menu_id=menu-ny'
        + '&staff_id=staff-ny&from=2026-11-01&to=2026-11-01',
      {},
      env,
      execCtx,
    );
    const body = await available.json() as {
      by_staff: Array<{ slots: Array<{ start: string; startUtc: string }> }>;
    };
    const offered = body.by_staff[0].slots.filter((slot) => slot.start === '01:30');
    expect(offered).toHaveLength(1);
    expect(new Date(offered[0].startUtc).toISOString()).toBe('2026-11-01T05:30:00.000Z');

    const res = await adminCreate('2026-11-01T06:30:00.000Z', 'ny-fold-1');
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: 'slot_not_available' });
    expect(bookingRows()).toEqual([]);
  });

  test('管理: 店舗休業の例外日は正規 instant でも断る', async () => {
    sqlite.exec(`
      INSERT INTO booking_availability_exceptions
        (id, line_account_id, scope_kind, date_from, date_to, kind, hours_json, reason)
      VALUES ('exc-ny-1', 'account-ny', 'store', '2026-11-02', '2026-11-02', 'closed', '[]', '棚卸');
    `);
    const res = await adminCreate(NY_NOV2_1000, 'ny-closed-1');
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: 'slot_not_available' });
    expect(bookingRows()).toEqual([]);
  });

  test('管理: 現地の夜（翌日 02:00Z）に入っている予約の枠は、空きにも出ず確定もしない', async () => {
    // NY 11/02 21:00 は 11/03 02:00Z。暦日を UTC で切ると既存予約の取得範囲
    // から落ちて、空き枠として出ていた（ の夜間二重予約）。
    sqlite.exec(`
      INSERT INTO bookings
        (id, line_account_id, friend_id, staff_id, menu_id, starts_at, ends_at,
         block_ends_at, status, price_at_booking, requested_at)
      VALUES ('booking-night', 'account-ny', 'friend-ny', 'staff-ny', 'menu-other',
              '2026-11-03T02:00:00.000Z', '2026-11-03T03:00:00.000Z',
              '2026-11-03T03:00:00.000Z', 'confirmed', 5000, '2026-10-01T00:00:00.000Z');
    `);
    const available = await app.request(
      '/api/booking/admin/availability?account_id=account-ny&menu_id=menu-ny'
        + '&staff_id=staff-ny&from=2026-11-02&to=2026-11-02',
      {},
      env,
      execCtx,
    );
    const body = await available.json() as {
      by_staff: Array<{ slots: Array<{ start: string }> }>;
    };
    expect(body.by_staff[0].slots.map((slot) => slot.start)).not.toContain('21:00');

    const res = await adminCreate('2026-11-03T02:00:00.000Z', 'ny-night-1');
    expect(res.status).toBe(409);
    expect(bookingRows().filter((row) => row.id !== 'booking-night')).toEqual([]);
  });

  test('管理: 担当の Google の予定と重なる枠は、空きにも出ず確定もしない', async () => {
    // 接続は実 DB へ作る。行が無いと getStaffGoogleBusy は null を返し、
    // 外の予定を一切見ない（＝この回帰が空振りになる）。
    insertGoogleConnection();
    // NY 11/02 14:00-15:00（EST）に外の予定。19:00Z-20:00Z。
    stubExternal([{ start: '2026-11-02T19:00:00.000Z', end: '2026-11-02T20:00:00.000Z' }]);

    const available = await app.request(
      '/api/booking/admin/availability?account_id=account-ny&menu_id=menu-ny'
        + '&staff_id=staff-ny&from=2026-11-02&to=2026-11-02',
      {},
      env,
      execCtx,
    );
    const body = await available.json() as {
      by_staff: Array<{ slots: Array<{ start: string }> }>;
    };
    const starts = body.by_staff[0].slots.map((slot) => slot.start);
    // 60 分の枠が 14:00-15:00 と重なるのは 13:30 / 14:00 / 14:30。
    expect(starts).not.toContain('13:30');
    expect(starts).not.toContain('14:00');
    expect(starts).not.toContain('14:30');
    // 外の予定と重ならない時間は残る（全部塞いだのではない）。
    expect(starts).toContain('10:00');
    expect(starts).toContain('13:00');

    const blocked = await adminCreate(NY_NOV2_1400, 'ny-gcal-blocked-1');
    expect(blocked.status).toBe(409);
    await expect(blocked.json()).resolves.toMatchObject({ error: 'slot_not_available' });
    expect(bookingRows()).toEqual([]);

    // 同じ日の空いている時間は通る。
    const ok = await adminCreate(NY_NOV2_1000, 'ny-gcal-ok-1');
    expect(ok.status).toBe(201);
    expect(bookingRows()).toEqual([
      expect.objectContaining({ starts_at: NY_NOV2_1000, status: 'confirmed' }),
    ]);
  });

  test('LIFF: 担当の Google の予定と重なる instant を断る', async () => {
    insertGoogleConnection();
    stubExternal([{ start: '2026-11-02T19:00:00.000Z', end: '2026-11-02T20:00:00.000Z' }]);

    const blocked = await liffCreate(NY_NOV2_1400, 'ny-liff-gcal-1');
    expect(blocked.status).toBe(422);
    await expect(blocked.json()).resolves.toMatchObject({ code: 'slot_not_available' , fields: expect.any(Object), error: expect.any(String) });
    expect(bookingRows()).toEqual([]);

    const ok = await liffCreate(NY_NOV2_1000, 'ny-liff-gcal-ok-1');
    expect(ok.status).toBe(201);
    expect(bookingRows()).toEqual([
      expect.objectContaining({ starts_at: NY_NOV2_1000, status: 'requested' }),
    ]);
  });

  test('LIFF: NY 10:00 の正規 instant で申込みが入り、偽装 instant は断る', async () => {
    stubExternal();
    const ok = await liffCreate(NY_NOV2_1000, 'ny-liff-ok-1');
    expect(ok.status).toBe(201);
    expect(bookingRows()).toEqual([
      expect.objectContaining({ starts_at: NY_NOV2_1000, status: 'requested' }),
    ]);

    const fake = await liffCreate(FAKE_JST_NOV2_1000, 'ny-liff-fake-1');
    expect(fake.status).toBe(422);
    await expect(fake.json()).resolves.toMatchObject({ code: 'slot_not_available' , fields: expect.any(Object), error: expect.any(String) });
    expect(bookingRows()).toHaveLength(1);
  });
});
