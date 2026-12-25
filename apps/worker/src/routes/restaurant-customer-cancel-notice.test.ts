import { Hono } from 'hono';
import { LineClient } from '@line-crm/line-sdk';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authMiddleware } from '../middleware/auth.js';
import { processRestaurantCustomerNotices } from '../services/restaurant-customer-booking.js';
import { processRestaurantEvents } from '../services/restaurant-events.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { restaurantCustomerBooking } from './restaurant-customer-booking.js';
import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';
import { restaurantTest } from './restaurant-test.js';

const mocks = vi.hoisted(() => ({
  send: vi.fn(async (_env: unknown, _input: { text: string; to: string; retryKey: string }) => true),
  automationPush: vi.fn(async () => ({})),
}));

vi.mock('../features/booking/booking-automatic-line.js', () => ({
  sendAutomaticBookingLine: mocks.send,
}));
vi.mock('../services/waitlist-tick.js', () => ({
  processBookingWaitlists: vi.fn(),
}));
vi.mock('@line-crm/db', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  isAccountFeatureEnabled: vi.fn(async () => true),
}));

describe('飲食店の予約取消時のLINE通知文面', () => {
  let db: SqliteD1;

  function buildApp() {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.env = { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'];
      await next();
    });
    app.use('/api/restaurant-test/*', authMiddleware);
    app.route('/', restaurantCustomerBooking);
    app.route('/', restaurantTest);
    return app;
  }

  const liffRequest = (path: string, body?: unknown, token = 'one') =>
    buildApp().request(`${path}${path.includes('?') ? '&' : '?'}liffId=liff1`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const adminPatchReservation = (id: string, body: Record<string, unknown>) =>
    buildApp().request(`/api/restaurant-test/reservations/${id}?account_id=a1`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer staff-key',
        'X-Line-Account-Id': 'a1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  async function readBooking(res: Response): Promise<RestaurantCustomerBooking> {
    const payload = (await res.json()) as { data: RestaurantCustomerBooking };
    return payload.data;
  }

  function setOpeningHours(periods: Array<{ opensAt: string; closesAt: string }>) {
    db.raw
      .prepare("UPDATE rt_opening_hours_settings SET hours_json=?, version=version+1 WHERE store_id='store'")
      .run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods }))));
  }

  async function holdAndConfirm(startsAt: string, guestCount: number, requestId: string): Promise<RestaurantCustomerBooking> {
    const heldRes = await liffRequest('/api/liff/restaurant/holds', {
      storeId: 'store',
      startsAt,
      guestCount,
      requestId,
    });
    expect(heldRes.status).toBe(201);
    const held = await readBooking(heldRes);
    const confirmRes = await liffRequest(`/api/liff/restaurant/reservations/${held.id}/confirm`, {
      expectedVersion: held.version,
    });
    expect(confirmRes.status).toBe(200);
    return readBooking(confirmRes);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetVerifiedTokensForTest();
    db = createTestD1({ loginPolicy: 'off' });
    db.raw.exec(`
      INSERT INTO tenants(id,name,feature_packs) VALUES('t1','見本統括','["restaurant"]');
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id)
        VALUES('a1','ch1','見本アカウント','test-only-token','secret','login1','liff1','t1');
      INSERT INTO staff_members(id,name,role,access_level,api_key,permission_keys,account_scope,tenant_id)
        VALUES('staff1','見本担当','owner','full','staff-key','[]','all','t1');
      INSERT INTO friends(id,line_user_id,line_account_id,display_name)
        VALUES('f1','Uone','a1','見本客');
      INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES('org','a1','t1','見本食堂');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone)
        VALUES('store','org','見本食堂','s1','a1','Asia/Tokyo');
      INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity)
        VALUES('table1','store','1','卓1','table',6),('table2','store','2','卓2','table',6);
      INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before)
        VALUES('bs','a1',365,0,0);
    `);
    db.raw
      .prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'staff1')")
      .run(
        JSON.stringify(
          Array.from({ length: 7 }, (_, weekday) => ({
            weekday,
            periods: [{ opensAt: '12:00', closesAt: '23:00' }],
          })),
        ),
      );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const params = new URLSearchParams(String(init?.body));
        return new Response(
          JSON.stringify({
            sub: `U${params.get('id_token')}`,
            aud: params.get('client_id'),
            exp: Date.now() / 1000 + 3600,
          }),
          { status: 200 },
        );
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    db.raw.close();
  });

  it('取消のLINE通知に店名・日本時間の曜日つき日時・人数を確定通知と同じ書き方で入れ、再送要求で増やさない', async () => {
    const confirmed = await holdAndConfirm('2027-10-01T09:00:00.000Z', 3, 'req_standard');
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const confirmText = mocks.send.mock.calls[0]![1].text;
    expect(confirmText).toContain('ご予約を承りました。\n見本食堂／10月1日(金) 18:00〜・3名\n');

    const cancelled = await liffRequest(`/api/liff/restaurant/reservations/${confirmed.id}/cancel`, {
      expectedVersion: confirmed.version,
    });
    expect(cancelled.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.send.mock.calls[1]![1].text).toBe('ご予約を取り消しました。\n見本食堂／10月1日(金) 18:00〜・3名');

    const duplicate = await liffRequest(`/api/liff/restaurant/reservations/${confirmed.id}/cancel`, {
      expectedVersion: confirmed.version,
    });
    expect(duplicate.status).toBe(200);
    await processRestaurantCustomerNotices({ DB: db.db } as Env['Bindings']);
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it('深夜営業で日をまたぐ予約とUTC日付境界をまたぐ予約の取消で、日本時間の日付と曜日を出す', async () => {
    setOpeningHours([{ opensAt: '17:00', closesAt: '03:00' }]);
    const lateNight = await holdAndConfirm('2027-10-01T14:30:00.000Z', 2, 'req_overnight_start');
    mocks.send.mockClear();

    const lateNightCancel = await liffRequest(`/api/liff/restaurant/reservations/${lateNight.id}/cancel`, {
      expectedVersion: lateNight.version,
    });
    expect(lateNightCancel.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]![1].text).toBe('ご予約を取り消しました。\n見本食堂／10月1日(金) 23:30〜・2名');

    // UTC では 10月1日 15:30 だが日本時間では翌日 10月2日(土) 00:30。深夜営業の翌日枠および SQLite の空白区切り UTC 表記でも翌日の曜日で出す。
    const afterMidnight = await holdAndConfirm('2027-10-01T15:30:00.000Z', 4, 'req_after_midnight');
    db.raw
      .prepare("UPDATE rt_reservations SET starts_at='2027-10-01 15:30:00', ends_at='2027-10-01 17:30:00', customer_version=customer_version+1 WHERE id=?")
      .run(afterMidnight.id);
    mocks.send.mockClear();

    const afterMidnightCancel = await liffRequest(`/api/liff/restaurant/reservations/${afterMidnight.id}/cancel`, {
      expectedVersion: afterMidnight.version + 1,
    });
    expect(afterMidnightCancel.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]![1].text).toBe('ご予約を取り消しました。\n見本食堂／10月2日(土) 00:30〜・4名');
  });

  it('本人または店側で予約を更新した後の取消では、更新後の日時と人数を1通だけ知らせる', async () => {
    const confirmed = await holdAndConfirm('2027-10-01T09:00:00.000Z', 2, 'req_reschedule_cancel');
    mocks.send.mockClear();

    // 未送信の更新通知が残っている間に続けて取り消しても、取消通知1通だけを送る。
    mocks.send.mockResolvedValueOnce(false);
    const rescheduledRes = await liffRequest(`/api/liff/restaurant/reservations/${confirmed.id}/reschedule`, {
      expectedVersion: confirmed.version,
      startsAt: '2027-10-03T10:30:00.000Z',
      guestCount: 4,
    });
    expect(rescheduledRes.status).toBe(200);
    const rescheduled = await readBooking(rescheduledRes);
    mocks.send.mockClear();

    const cancelled = await liffRequest(`/api/liff/restaurant/reservations/${confirmed.id}/cancel`, {
      expectedVersion: rescheduled.version,
    });
    expect(cancelled.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]![1].text).toBe('ご予約を取り消しました。\n見本食堂／10月3日(日) 19:30〜・4名');

    // 店側で日時・人数を更新した後の本人による取消でも、更新後の日時・人数を出す。
    const second = await holdAndConfirm('2027-10-01T09:00:00.000Z', 2, 'req_store_edit_cancel');
    const storeEdited = await adminPatchReservation(second.id, {
      expectedVersion: second.version,
      startsAt: '2027-10-04T09:30:00.000Z',
      endsAt: '2027-10-04T11:30:00.000Z',
      guestCount: 5,
    });
    expect(storeEdited.status).toBe(200);
    const editedPayload = (await storeEdited.json()) as { data: { version: number } };
    mocks.send.mockClear();

    const cancelledAfterStoreEdit = await liffRequest(`/api/liff/restaurant/reservations/${second.id}/cancel`, {
      expectedVersion: editedPayload.data.version,
    });
    expect(cancelledAfterStoreEdit.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]![1].text).toBe('ご予約を取り消しました。\n見本食堂／10月4日(月) 18:30〜・5名');
  });

  it('前日確認の返事による取消でも、予約の日時・曜日・人数・店名を入れて1通だけ送る', async () => {
    const confirmed = await holdAndConfirm('2027-10-01T09:00:00.000Z', 2, 'req_confirm_reply');
    const storeEdited = await adminPatchReservation(confirmed.id, {
      expectedVersion: confirmed.version,
      startsAt: '2027-10-02T10:00:00.000Z',
      endsAt: '2027-10-02T12:00:00.000Z',
      guestCount: 3,
    });
    expect(storeEdited.status).toBe(200);
    const editedVersion = ((await storeEdited.json()) as { data: { version: number } }).data.version;
    const requestId = crypto.randomUUID();
    db.raw
      .prepare(
        `INSERT INTO rt_reservation_confirmations(request_id,reservation_id,reservation_version,friend_id,requested_at,expires_at)
         VALUES(?,?,?,?,?,?)`,
      )
      .run(requestId, confirmed.id, editedVersion, 'f1', '2027-10-01T00:00:00.000Z', '2027-10-02T09:00:00.000Z');
    mocks.send.mockClear();

    const responded = await liffRequest(`/api/liff/restaurant/confirmations/${requestId}/respond`, {
      expectedVersion: editedVersion,
      response: 'cancel',
    });
    expect(responded.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]![1].text).toBe('ご予約を取り消しました。\n見本食堂／10月2日(土) 19:00〜・3名');

    const retry = await liffRequest(`/api/liff/restaurant/confirmations/${requestId}/respond`, {
      expectedVersion: editedVersion,
      response: 'cancel',
    });
    expect(retry.status).toBe(200);
    await processRestaurantCustomerNotices({ DB: db.db } as Env['Bindings']);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('お店側からの取消は送る条件と回数を保ち、標準通知を増やさずに取消イベントだけを発火する', async () => {
    const first = await holdAndConfirm('2027-10-01T09:00:00.000Z', 2, 'req_store_cancel_no_auto');
    mocks.send.mockClear();

    const storeCancel = await adminPatchReservation(first.id, {
      expectedVersion: first.version,
      status: 'cancelled',
      cancellationReason: '店舗都合',
    });
    expect(storeCancel.status).toBe(200);
    await processRestaurantCustomerNotices({ DB: db.db } as Env['Bindings']);
    await processRestaurantEvents({ DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'], 'store');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_customer_notice_outbox WHERE reservation_id=?').get(first.id)).toEqual({ n: 0 });

    // 取消オートメーションを有効にしている店舗では1回だけ送る。
    vi.spyOn(LineClient.prototype, 'pushMessage').mockImplementation(mocks.automationPush as never);
    db.raw.exec("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('cancel-auto','a1','取消連絡','active')");
    db.raw
      .prepare(
        `INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config)
         VALUES('cancel-v1','cancel-auto',1,'published','restaurant.reservation.cancelled',?)`,
      )
      .run(JSON.stringify([{ id: 's1', type: 'send_message', params: { content: '{{var.store_name}} {{var.reservation_datetime}} {{var.guest_count}}名 取消' }, onFailure: 'stop' }]));
    db.raw.exec("UPDATE automation_definitions SET current_published_version_id='cancel-v1' WHERE id='cancel-auto'");

    const second = await holdAndConfirm('2027-10-01T09:00:00.000Z', 4, 'req_store_cancel_with_auto');
    mocks.send.mockClear();
    const secondCancel = await adminPatchReservation(second.id, {
      expectedVersion: second.version,
      status: 'cancelled',
      cancellationReason: 'お電話での取消',
    });
    expect(secondCancel.status).toBe(200);
    await processRestaurantCustomerNotices({ DB: db.db } as Env['Bindings']);
    await processRestaurantEvents({ DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'], 'store');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.automationPush).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.automationPush.mock.calls[0])).toContain('見本食堂 2027-10-01 18:00 4名 取消');
  });

  it('時差の印が無いUTC日時でも、お客さま向け応答にZを付けて返し、変更と取消の締め切りをUTC基準で判定する', async () => {
    db.raw.exec("UPDATE booking_settings SET cancel_deadline_minutes_before=60 WHERE line_account_id='a1'");
    const first = await holdAndConfirm('2027-10-01T10:00:00.000Z', 2, 'req_tzless_before_deadline');
    const second = await holdAndConfirm('2027-10-02T10:00:00.000Z', 2, 'req_tzless_after_deadline');
    db.raw
      .prepare("UPDATE rt_reservations SET starts_at='2027-10-01 10:00:00', ends_at='2027-10-01 12:00:00', customer_version=customer_version+1 WHERE id=?")
      .run(first.id);
    db.raw
      .prepare("UPDATE rt_reservations SET starts_at='2027-10-02T10:00:00', ends_at='2027-10-02T12:00:00', customer_version=customer_version+1 WHERE id=?")
      .run(second.id);

    const listRes = await liffRequest('/api/liff/restaurant/reservations?storeId=store');
    expect(listRes.status).toBe(200);
    const listed = ((await listRes.json()) as { data: RestaurantCustomerBooking[] }).data;
    const listedFirst = listed.find((item) => item.id === first.id);
    const listedSecond = listed.find((item) => item.id === second.id);
    expect(listedFirst?.startsAt).toBe('2027-10-01T10:00:00Z');
    expect(listedFirst?.endsAt).toBe('2027-10-01T12:00:00Z');
    expect(listedSecond?.startsAt).toBe('2027-10-02T10:00:00Z');

    vi.useFakeTimers();
    try {
      // 10:00Z（日本時間19:00）の60分前＝09:00Zが締め切り。日本時間の10:00（01:00Z）と誤読すると08:59Zで締め切り超過になる。
      vi.setSystemTime(new Date('2027-10-01T08:59:59.000Z'));
      const allowedCancel = await liffRequest(`/api/liff/restaurant/reservations/${first.id}/cancel`, {
        expectedVersion: first.version + 1,
      });
      expect(allowedCancel.status).toBe(200);

      // 締め切り時刻ちょうど（09:00Z）以降は self_deadline_passed（403）で断る。
      vi.setSystemTime(new Date('2027-10-02T09:00:00.000Z'));
      const blockedReschedule = await liffRequest(`/api/liff/restaurant/reservations/${second.id}/reschedule`, {
        expectedVersion: second.version + 1,
        startsAt: '2027-10-03T10:00:00.000Z',
        guestCount: 3,
      });
      expect(blockedReschedule.status).toBe(403);
      expect(await blockedReschedule.json()).toMatchObject({ success: false, error: 'self_deadline_passed' });

      const blockedCancel = await liffRequest(`/api/liff/restaurant/reservations/${second.id}/cancel`, {
        expectedVersion: second.version + 1,
      });
      expect(blockedCancel.status).toBe(403);
      expect(await blockedCancel.json()).toMatchObject({ success: false, error: 'self_deadline_passed' });
    } finally {
      vi.useRealTimers();
    }
  });
});
