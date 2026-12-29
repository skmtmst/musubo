import { responseValues } from '../test-utils/response-values.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORE_DEVICE_PERMISSION_KEY } from '@line-crm/shared';
import {
  createAdminSession,
  deleteExpiredAdminSessions,
  listAdminSessionsByStaff,
  revokeStaffAuthentication,
} from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { app } from '../index.js';
import { sha256Hex } from '../middleware/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-10-01T09:15:00.000Z');

let fixture: SqliteD1;
let env: Env['Bindings'];

function seedEnvironment(db: SqliteD1): void {
  const columns = db.raw.prepare('PRAGMA table_info(rt_reservations)').all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === 'allergies_json')) {
    db.raw.exec(
      'ALTER TABLE rt_reservations ADD COLUMN allergies_json TEXT CHECK(allergies_json IS NULL OR json_valid(allergies_json));',
    );
  }
  db.raw
    .prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`)
    .run(TENANT_ID);

  db.raw
    .prepare(
      `INSERT INTO line_accounts
       (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
       VALUES ('account-shibuya', 'ch-shibuya', '見本 渋谷店', 'sample-token', 'sample-secret', 1, ?)`,
    )
    .run(TENANT_ID);
  db.raw
    .prepare(
      `INSERT INTO account_styles (line_account_id, style, selection_mode, selected_at, updated_at)
       VALUES ('account-shibuya', 'restaurant', 'configured', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
    )
    .run();

  db.raw
    .prepare('INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, ?)')
    .run('org-sample', 'account-shibuya', TENANT_ID, '見本飲食グループ');
  db.raw
    .prepare(
      `INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id, timezone)
       VALUES ('store-shibuya', 'org-sample', '見本 渋谷店', 'SHIBUYA', '東京', 24, 'active', 'account-shibuya', 'Asia/Tokyo')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO rt_floors (id, store_id, name, kind, sort_order, width, height, version, outline_json, fixtures_json)
       VALUES ('floor-store-shibuya', 'store-shibuya', '1階', 'floor', 0, 800, 500, 1, '[{"x":0,"y":0},{"x":800,"y":0},{"x":800,"y":500},{"x":0,"y":500}]', '[]')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_tables (id, store_id, floor_id, code, label, seat_type, min_capacity, max_capacity, floor_x, floor_y, width, height, shape, is_active)
       VALUES
       ('table-t1', 'store-shibuya', 'floor-store-shibuya', 'T1', 'T1 4人卓', 'table', 1, 4, 80, 80, 100, 80, 'rectangle', 1),
       ('table-t2', 'store-shibuya', 'floor-store-shibuya', 'T2', 'T2 4人卓', 'table', 1, 4, 240, 80, 100, 80, 'rectangle', 1),
       ('table-t3', 'store-shibuya', 'floor-store-shibuya', 'T3', 'T3 4人卓', 'table', 1, 4, 400, 80, 100, 80, 'rectangle', 1)`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_opening_hours_settings (store_id, hours_json, updated_by)
       VALUES ('store-shibuya', ?, 'owner-sample')`,
    )
    .run(
      JSON.stringify(
        Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          periods: [{ opensAt: '11:00', closesAt: '23:30' }],
        })),
      ),
    );
  db.raw
    .prepare(
      `INSERT INTO rt_menu_items (id, store_id, kind, name, price, tax_mode, duration_minutes, allergens_json, service_periods_json, status)
       VALUES ('course-deer', 'store-shibuya', 'course', '見本 季節コース', 8800, 'tax_included', 120, '["えび"]', '["dinner"]', 'active')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO friends (id, line_account_id, line_user_id, display_name, is_following)
       VALUES ('friend-sato', 'account-shibuya', 'U_SATO_LINE', '見本 佐藤', 1)`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_reservations
       (id, store_id, source, external_id, customer_name, customer_phone, line_uid, guest_count, starts_at, ends_at, table_id, course_id, status, customer_version)
       VALUES
       ('res-visited-past', 'store-shibuya', 'phone', 'ext-past', '見本 佐藤', '09087654321', 'U_SATO_LINE', 2, '2026-09-20T09:00:00.000Z', '2026-09-20T11:00:00.000Z', 'table-t1', 'course-deer', 'visited', 1),
       ('res-active', 'store-shibuya', 'phone', 'ext-active', '見本 佐藤', '09087654321', 'U_SATO_LINE', 2, '2026-10-01T10:00:00.000Z', '2026-10-01T12:00:00.000Z', 'table-t1', 'course-deer', 'confirmed', 2)`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_approval_requests (id, organization_id, store_id, kind, title, status, payload_json, requested_by)
       VALUES ('approval-post', 'org-sample', 'store-shibuya', 'gbp_post', '見本 投稿申請', 'pending', '{"postId":"post-1"}', 'owner-sample')`,
    )
    .run();
}

function insertStaff(options: {
  id: string;
  token: string;
  role?: 'owner' | 'admin' | 'staff';
  accessLevel?: 'full' | 'read_only';
  permissionKeys?: string[];
  viewPermissionKeys?: string[];
  accountScope?: 'all' | 'accounts';
  scopedAccountIds?: string[];
}): void {
  const accountScope = options.accountScope ?? 'accounts';
  const scopedIds = options.scopedAccountIds ?? ['account-shibuya'];
  fixture.raw
    .prepare(
      `INSERT INTO staff_members
       (id, name, email, role, access_level, api_key, is_active, permission_keys, view_permission_keys, account_scope, assigned_line_account_id, tenant_id, invite_status)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, 'active')`,
    )
    .run(
      options.id,
      `見本 ${options.id}`,
      `${options.id}@example.test`,
      options.role ?? 'staff',
      options.accessLevel ?? 'full',
      options.token,
      JSON.stringify(options.permissionKeys ?? []),
      JSON.stringify(options.viewPermissionKeys ?? []),
      accountScope,
      accountScope === 'accounts' ? (scopedIds[0] ?? null) : null,
      TENANT_ID,
    );
  if (accountScope === 'accounts') {
    for (const accountId of scopedIds) {
      fixture.raw
        .prepare('INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES (?, ?, ?)')
        .run(options.id, accountId, NOW.toISOString());
    }
  }
}

function callApi(
  path: string,
  options: { method?: string; bearer?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    'CF-Connecting-IP': '203.0.113.10',
    ...(options.bearer ? { Authorization: `Bearer ${options.bearer}` } : {}),
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers ?? {}),
  };
  return app.request(
    path,
    {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
    env,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  fixture = createTestD1({ loginPolicy: 'off' });
  seedEnvironment(fixture);

  insertStaff({
    id: 'owner-sample',
    token: 'lh_owner_sample',
    role: 'owner',
    accountScope: 'all',
    scopedAccountIds: [],
  });
  insertStaff({
    id: 'staff-editor',
    token: 'lh_staff_editor',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations'],
    viewPermissionKeys: ['/restaurant-test/tables'],
  });
  insertStaff({
    id: 'staff-viewer',
    token: 'lh_staff_viewer',
    role: 'staff',
    accessLevel: 'read_only',
    permissionKeys: ['/restaurant-test/reservations'],
    viewPermissionKeys: ['/restaurant-test/reservations'],
  });
  insertStaff({
    id: 'staff-inbox-only',
    token: 'lh_staff_inbox',
    role: 'staff',
    permissionKeys: ['/chats'],
    viewPermissionKeys: [],
  });
  insertStaff({
    id: 'staff-res-view-only',
    token: 'lh_staff_res_view',
    role: 'staff',
    permissionKeys: [],
    viewPermissionKeys: ['/restaurant-test/reservations'],
  });
  insertStaff({
    id: 'staff-store-device',
    token: 'lh_store_device',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    viewPermissionKeys: ['/restaurant-test/tables'],
  });

  env = {
    DB: fixture.db,
    API_KEY: 'lh_env_owner_key',
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    ADMIN_PUBLIC_URL: 'https://admin.example.test',
    XSERVER_RELAY_URL: 'https://relay.example.test/send',
    XSERVER_RELAY_SECRET: 'sample-relay-secret',
  } as Env['Bindings'];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fixture.raw.close();
});

describe('店舗共用端末のサーバー側安全検査', () => {
  it('自動の読み直し通信は操作時刻に含めず、最後の人間操作から30分で店舗端末セッションを失効させる（通常スタッフは対象外）', async () => {
    const deviceHash = await sha256Hex('tok-idle-device');
    const normalHash = await sha256Hex('tok-idle-normal');
    const expiresAt = new Date(NOW.getTime() + 8 * 3600_000).toISOString();
    await createAdminSession(fixture.db, deviceHash, 'staff-store-device', expiresAt);
    await createAdminSession(fixture.db, normalHash, 'staff-editor', expiresAt);

    // 10分後・20分後に自動ポーリング（reservations/day と reservations/ledger と auth/session）だけが走る
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 60_000));
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
          { bearer: 'lh_session:tok-idle-device' },
        )
      ).status,
    ).toBe(200);

    vi.setSystemTime(new Date(NOW.getTime() + 20 * 60_000));
    expect(
      (
        await callApi(
          '/api/auth/session',
          { bearer: 'lh_session:tok-idle-device' },
        )
      ).status,
    ).toBe(200);

    // 30分経過時点：自動ポーリングは操作に数えないため店舗端末セッションは 401 で失効する
    vi.setSystemTime(new Date(NOW.getTime() + 30 * 60_000));
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
          { bearer: 'lh_session:tok-idle-device' },
        )
      ).status,
    ).toBe(401);
    // 通常スタッフのセッションは30分無操作でも失効しない
    expect(
      (
        await callApi('/api/staff/me', { bearer: 'lh_session:tok-idle-normal' })
      ).status,
    ).toBe(200);

    // 人間操作（予約詳細のタップ取得）があった場合は、その操作から30分まで延長される
    vi.setSystemTime(NOW);
    const activeHash = await sha256Hex('tok-active-device');
    await createAdminSession(fixture.db, activeHash, 'staff-store-device', expiresAt);
    vi.setSystemTime(new Date(NOW.getTime() + 20 * 60_000));
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
          { bearer: 'lh_session:tok-active-device' },
        )
      ).status,
    ).toBe(200);
    vi.setSystemTime(new Date(NOW.getTime() + 45 * 60_000));
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
          { bearer: 'lh_session:tok-active-device' },
        )
      ).status,
    ).toBe(200);
    vi.setSystemTime(new Date(NOW.getTime() + 50 * 60_000));
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
          { bearer: 'lh_session:tok-active-device' },
        )
      ).status,
    ).toBe(401);
  });

  it('担当者の候補一覧と検証を同じ関数でそろえ、閲覧のみや予約編集権限のないスタッフを拒否する', async () => {
    const listRes = await callApi('/api/staff?lineAccountId=account-shibuya', {
      bearer: 'lh_store_device',
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      success: boolean;
      data: Array<{ id: string; name: string; isActive: boolean; isStoreDevice: boolean }>;
    };
    const listedIds = listBody.data.map((item) => item.id).sort();
    expect(listedIds).toEqual(['owner-sample', 'staff-editor']);

    for (const ineligibleId of ['staff-viewer', 'staff-inbox-only', 'staff-res-view-only']) {
      const verifyRes = await callApi(
        `/api/restaurant-test/reservations/operator-verify?account_id=account-shibuya&storeId=store-shibuya&operatorStaffId=${ineligibleId}`,
        { bearer: 'lh_store_device' },
      );
      expect(verifyRes.status, `verify:${ineligibleId}`).toBe(403);

      const patchRes = await callApi(
        '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
        {
          method: 'PATCH',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': ineligibleId },
          body: { expectedVersion: 2, staffMemo: '権限なし担当での更新試行' },
        },
      );
      expect(patchRes.status, `patch:${ineligibleId}`).toBe(403);
    }
  });

  it('電話番号10秒表示は10分に20回で制限して理由と待ち時間を日本語で返し、検索は完全一致か末尾4桁のみ、来店履歴は予約番号のみを許可する', async () => {
    for (let i = 1; i <= 20; i += 1) {
      const ok = await callApi(
        '/api/restaurant-test/reservations/res-active/reveal-phone?account_id=account-shibuya',
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
          body: {},
        },
      );
      expect(ok.status, `attempt-${i}`).toBe(200);
    }

    const throttled = await callApi(
      '/api/restaurant-test/reservations/res-active/reveal-phone?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
        body: {},
      },
    );
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('Retry-After'))).toBeGreaterThan(0);
    const throttledText = await throttled.text();
    expect(throttledText).not.toContain('09087654321');
    const throttledBody = JSON.parse(throttledText) as {
      error: string | { code?: string; message?: string };
    };
    const throttledMessage =
      typeof throttledBody.error === 'string'
        ? throttledBody.error
        : throttledBody.error?.message ?? '';
    expect(throttledMessage).toMatch(/上限/);
    expect(throttledMessage).toMatch(/分|秒/);

    // 店舗端末での電話番号検索：先頭・途中・桁不足・全角途中桁（090・0908・0908765・8765・321・０９０８７６５）ではヒットさせず、末尾4桁と完全一致だけ返す
    for (const partial of ['090', '0908', '0908765', '8765', '321', '090-8765', '０９０８７６５']) {
      const partialRes = await callApi(
        `/api/restaurant-test/customers/search?account_id=account-shibuya&storeId=store-shibuya&q=${encodeURIComponent(partial)}`,
        { bearer: 'lh_store_device' },
      );
      expect(partialRes.status, partial).toBe(200);
      const partialJson = (await partialRes.json()) as { data: unknown[] };
      expect(partialJson.data, partial).toEqual([]);
    }

    for (const allowedQuery of ['4321', '４３２１', '09087654321', '090-8765-4321', '０９０-８７６５-４３２１']) {
      const okSearch = await callApi(
        `/api/restaurant-test/customers/search?account_id=account-shibuya&storeId=store-shibuya&q=${encodeURIComponent(allowedQuery)}`,
        { bearer: 'lh_store_device' },
      );
      expect(okSearch.status, allowedQuery).toBe(200);
      const okJson = (await okSearch.json()) as {
        data: Array<{ name: string; phone: string | null; visitCount?: number }>;
      };
      expect(okJson.data.length, allowedQuery).toBe(1);
      expect(okJson.data[0]?.phone).toBe('090-****-4321');
      expect(okJson.data[0]?.visitCount).toBe(1);
    }

    // 店舗端末での来店履歴：生の番号や lineUid 指定は拒否し、reservationId だけ通す
    const historyByPhone = await callApi(
      '/api/restaurant-test/customers/history?account_id=account-shibuya&storeId=store-shibuya&phone=09087654321',
      { bearer: 'lh_store_device' },
    );
    expect(historyByPhone.status).toBe(400);

    const historyByLineUid = await callApi(
      '/api/restaurant-test/customers/history?account_id=account-shibuya&storeId=store-shibuya&lineUid=U_SATO_LINE',
      { bearer: 'lh_store_device' },
    );
    expect(historyByLineUid.status).toBe(400);

    const historyByReservation = await callApi(
      '/api/restaurant-test/customers/history?account_id=account-shibuya&storeId=store-shibuya&reservationId=res-active&excludeReservationId=res-active',
      { bearer: 'lh_store_device' },
    );
    expect(historyByReservation.status).toBe(200);
    expect(((await historyByReservation.json()) as { data: { visitCount: number } }).data.visitCount).toBe(1);

    // 印のない通常スタッフの検索と来店履歴は変わらない
    const normalPartial = await callApi(
      '/api/restaurant-test/customers/search?account_id=account-shibuya&storeId=store-shibuya&q=0908765',
      { bearer: 'lh_staff_editor' },
    );
    expect(normalPartial.status).toBe(200);
    expect(((await normalPartial.json()) as { data: unknown[] }).data.length).toBe(1);
  });

  it('店舗端末からの書き込みは担当の監査記録を同じ書き込みに含め、記録に失敗したら予約の変更も通さない', async () => {
    fixture.raw.exec(
      `CREATE TRIGGER fail_all_store_device_audit
       BEFORE INSERT ON audit_events
       BEGIN
         SELECT RAISE(ABORT, 'audit_write_failed');
       END;`,
    );

    try {
      // 1. 予約の本更新
      const patchFull = await callApi(
        '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
        {
          method: 'PATCH',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
          body: { expectedVersion: 2, guestCount: 4 },
        },
      );
      expect(patchFull.status).toBeGreaterThanOrEqual(500);

      // 2. 店内メモのみの更新
      const patchMemo = await callApi(
        '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
        {
          method: 'PATCH',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
          body: { expectedVersion: 2, staffMemo: '監査失敗時のメモ' },
        },
      );
      expect(patchMemo.status).toBeGreaterThanOrEqual(500);

      // 3. 来店・着席の記録
      const attend = await callApi(
        '/api/restaurant-test/reservations/res-active/attendance?account_id=account-shibuya',
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
          body: { action: 'visited', expectedVersion: 2, requestId: 'req-audit-fail-1' },
        },
      );
      expect(attend.status).toBeGreaterThanOrEqual(500);

      // 4. 電話予約の新規登録
      const manual = await callApi(
        '/api/restaurant-test/reservations/manual?account_id=account-shibuya',
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
          body: {
            storeId: 'store-shibuya',
            source: 'phone',
            customerName: '見本 監査失敗',
            customerPhone: '09022223333',
            guestCount: 2,
            startsAt: '2026-10-01T13:00:00.000Z',
            endsAt: '2026-10-01T15:00:00.000Z',
            tableId: 'table-t2',
          },
        },
      );
      expect(manual.status).toBeGreaterThanOrEqual(500);

      // 5. 予約なしの来店登録
      const walkIn = await callApi(
        '/api/restaurant-test/reservations/walk-in?account_id=account-shibuya',
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
          body: {
            storeId: 'store-shibuya',
            tableId: 'table-t3',
            guestCount: 2,
            customerName: '見本 飛び込み失敗',
          },
        },
      );
      expect(walkIn.status).toBeGreaterThanOrEqual(500);

      // どの操作も DB に一切書き込まれていないことを検証
      const unchanged = fixture.raw
        .prepare('SELECT guest_count, staff_memo, status, customer_version FROM rt_reservations WHERE id = ?')
        .get('res-active') as {
        guest_count: number;
        staff_memo: string | null;
        status: string;
        customer_version: number;
      };
      expect(unchanged).toEqual({
        guest_count: 2,
        staff_memo: null,
        status: 'confirmed',
        customer_version: 2,
      });
      const totalReservations = fixture.raw
        .prepare('SELECT COUNT(*) AS n FROM rt_reservations')
        .get() as { n: number };
      expect(totalReservations.n).toBe(2);
    } finally {
      fixture.raw.exec('DROP TRIGGER fail_all_store_device_audit;');
    }
  });

  it('許可一覧をiPad画面が使う口だけに絞り、予約台帳用の狭い取得口では余分な表を返さず、すべての業務更新に担当者を必須とする', async () => {
    // 店舗端末に誤って広い権限が付いていても、iPad画面が使わない口はすべて 403 で遮断する
    insertStaff({
      id: 'staff-overgranted-device',
      token: 'lh_overgranted_device',
      role: 'owner',
      permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
      accountScope: 'all',
      scopedAccountIds: [],
    });

    for (const [method, path] of [
      ['GET', '/api/restaurant-test/snapshot?account_id=account-shibuya'],
      ['GET', '/api/visit-stamps/entries?accountId=account-shibuya'],
      ['POST', '/api/visit-stamps/cards'],
      ['POST', '/api/visit-stamps/entries/e-1/reverse?account_id=account-shibuya'],
      ['GET', '/api/coupons/stats?account_id=account-shibuya'],
      ['POST', '/api/coupons/c-1/redemptions/r-1/revoke?account_id=account-shibuya'],
      ['POST', '/api/dashboard/style/new-bookings/acknowledgements?account_id=account-shibuya'],
      ['GET', '/api/line-accounts/account-shibuya/follower-import'],
      ['GET', '/api/settings/company'],
      ['GET', '/api/restaurant-test/seat-waitlist?account_id=account-shibuya&storeId=store-shibuya'],
      ['POST', '/api/restaurant-test/seat-waitlist?account_id=account-shibuya'],
      ['POST', '/api/restaurant-test/reservations/holds?account_id=account-shibuya'],
      ['GET', '/api/restaurant-test/reservations/res-active/confirmations?account_id=account-shibuya'],
      ['POST', '/api/restaurant-test/reservations/res-active/visit?account_id=account-shibuya'],
      ['DELETE', '/api/restaurant-test/reservations/res-active/visit?account_id=account-shibuya'],
    ] as const) {
      const res = await callApi(path, {
        method,
        bearer: 'lh_overgranted_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-editor' },
        ...(method !== 'GET' && method !== 'DELETE' ? { body: {} } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(403);
    }

    // 予約台帳の狭い取得口は店舗・卓・価格なしコース・伏せ字予約のみを返し、申請・所属・口コミ等は空配列にする
    const ledgerRes = await callApi(
      '/api/restaurant-test/reservations/ledger?account_id=account-shibuya',
      { bearer: 'lh_store_device' },
    );
    expect(ledgerRes.status).toBe(200);
    const ledgerText = await ledgerRes.text();
    expect(ledgerText).not.toContain('09087654321');
    expect(responseValues(ledgerText)).not.toContain('8800');
    const ledgerJson = JSON.parse(ledgerText) as {
      data: {
        stores: unknown[];
        tables: unknown[];
        menuItems: Array<Record<string, unknown>>;
        reservations: unknown[];
        memberships: unknown[];
        approvals: unknown[];
        inventory: unknown[];
        connectors: unknown[];
        reviews: unknown[];
        posts: unknown[];
        lineFlows: unknown[];
      };
    };
    expect(ledgerJson.data.stores.length).toBe(1);
    expect(ledgerJson.data.tables.length).toBe(3);
    expect(ledgerJson.data.menuItems.length).toBe(1);
    expect(ledgerJson.data.menuItems[0]?.price).toBeUndefined();
    expect(ledgerJson.data.reservations.length).toBe(2);
    expect(ledgerJson.data.memberships).toEqual([]);
    expect(ledgerJson.data.approvals).toEqual([]);
    expect(ledgerJson.data.inventory).toEqual([]);
    expect(ledgerJson.data.connectors).toEqual([]);
    expect(ledgerJson.data.reviews).toEqual([]);
    expect(ledgerJson.data.posts).toEqual([]);
    expect(ledgerJson.data.lineFlows).toEqual([]);
  });

  it('createAdminSession の created_at 書式を既存の日本時間SQLite形式（時差文字なし）にそろえ、一覧の並び順が狂わないようにする', async () => {
    fixture.raw
      .prepare(
        `INSERT INTO admin_sessions (token_hash, staff_id, created_at, expires_at)
         VALUES ('hash-earlier', 'staff-editor', '2026-10-01T18:10:00.000', '2026-10-02T00:00:00.000Z')`,
      )
      .run();

    // 基準時刻（UTC 09:15）は日本時間の 18:15 として保存される
    await createAdminSession(
      fixture.db,
      'hash-later',
      'staff-editor',
      '2026-10-02T00:00:00.000Z',
    );

    const saved = fixture.raw
      .prepare('SELECT created_at FROM admin_sessions WHERE token_hash = ?')
      .get('hash-later') as { created_at: string };
    expect(saved.created_at).toBe('2026-10-01T18:15:00.000');

    const sessions = await listAdminSessionsByStaff(
      fixture.db,
      'staff-editor',
      '2026-10-01T09:15:00.000Z',
    );
    expect(sessions.map((item) => item.token_hash)).toEqual(['hash-later', 'hash-earlier']);
  });

  it('遅れた操作通知は受信時刻へ延ばさず、不正な経過時間を拒否する', async () => {
    const hash = await sha256Hex('tok-elapsed');
    await createAdminSession(fixture.db, hash, 'staff-store-device', new Date(NOW.getTime()+12*3600_000).toISOString());
    vi.setSystemTime(new Date(NOW.getTime()+25*60_000));
    for (const elapsed of ['-1','NaN','1800001','']) {
      expect((await callApi('/api/auth/session?touch=1&elapsedMs='+elapsed, {bearer:'lh_session:tok-elapsed'})).status).toBe(400);
    }
    expect((await callApi('/api/auth/session?touch=1&elapsedMs=1200000', {bearer:'lh_session:tok-elapsed'})).status).toBe(200);
    expect(fixture.raw.prepare('SELECT value FROM platform_settings WHERE key=?').get('auth.store_device.last_action:'+hash)).toEqual({value:String(NOW.getTime()+5*60_000)});
    vi.setSystemTime(new Date(NOW.getTime()+35*60_000));
    expect((await callApi('/api/auth/session', {bearer:'lh_session:tok-elapsed'})).status).toBe(401);
  });

  it('人が画面を触った時の GET /api/auth/session?touch=1 だけで30分無操作タイマーを延ばし、朝4時の上限や担当者必須の書き込み境界は緩めない', async () => {
    const touchHash = await sha256Hex('tok-touch-device');
    const plainHash = await sha256Hex('tok-plain-session-poll');
    const expiresAt = new Date(NOW.getTime() + 12 * 3600_000).toISOString();
    await createAdminSession(fixture.db, touchHash, 'staff-store-device', expiresAt);
    await createAdminSession(fixture.db, plainHash, 'staff-store-device', expiresAt);

    // 20分後：touch=1 付きは操作時刻を更新するが、通常の /api/auth/session や touch=0 は更新しない
    vi.setSystemTime(new Date(NOW.getTime() + 20 * 60_000));
    expect(
      (await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-touch-device' })).status,
    ).toBe(200);
    expect(
      (await callApi('/api/auth/session', { bearer: 'lh_session:tok-plain-session-poll' })).status,
    ).toBe(200);
    expect(
      (await callApi('/api/auth/session?touch=0', { bearer: 'lh_session:tok-plain-session-poll' })).status,
    ).toBe(200);

    // 35分後：touch=1 無しは30分超過で失効し、touch=1 ありは日付切替・閲覧を継続できる
    vi.setSystemTime(new Date(NOW.getTime() + 35 * 60_000));
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-02',
          { bearer: 'lh_session:tok-plain-session-poll' },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-02',
          { bearer: 'lh_session:tok-touch-device' },
        )
      ).status,
    ).toBe(200);

    // touch=1 を送った直後でも、担当者未選択の書き込みは抜け道にならず 400 で遮断される
    const writeWithoutOperator = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_session:tok-touch-device',
        body: { expectedVersion: 2, staffMemo: '担当者なし書き込み試行' },
      },
    );
    expect(writeWithoutOperator.status).toBe(400);

    // 最後の touch=1（20分時点）から30分経過した50分時点では失効する
    vi.setSystemTime(new Date(NOW.getTime() + 50 * 60_000));
    expect(
      (await callApi('/api/auth/session', { bearer: 'lh_session:tok-touch-device' })).status,
    ).toBe(401);

    // 朝4時（日本時間＝UTC 19:00）の上限は、直前に touch=1 を送っていても必ず切れる
    const preDawnUtc = new Date('2026-10-01T18:50:00.000Z');
    vi.setSystemTime(preDawnUtc);
    const dawnHash = await sha256Hex('tok-dawn-device');
    await createAdminSession(
      fixture.db,
      dawnHash,
      'staff-store-device',
      new Date(preDawnUtc.getTime() + 8 * 3600_000).toISOString(),
    );
    vi.setSystemTime(new Date('2026-10-01T18:58:00.000Z'));
    expect(
      (await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-dawn-device' })).status,
    ).toBe(200);
    vi.setSystemTime(new Date('2026-10-01T19:00:01.000Z'));
    expect(
      (await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-dawn-device' })).status,
    ).toBe(401);
  });

  it('ログアウト・30分失効・期限切れ掃除・認証剥奪のすべてで platform_settings の最終操作時刻の印を消去する', async () => {
    const countLastActionRows = (hash?: string): number => {
      if (hash) {
        const row = fixture.raw
          .prepare('SELECT COUNT(*) AS n FROM platform_settings WHERE key = ?')
          .get(`auth.store_device.last_action:${hash}`) as { n: number };
        return row.n;
      }
      const row = fixture.raw
        .prepare("SELECT COUNT(*) AS n FROM platform_settings WHERE key LIKE 'auth.store_device.last_action:%'")
        .get() as { n: number };
      return row.n;
    };

    const expiresAt = new Date(NOW.getTime() + 8 * 3600_000).toISOString();

    // 1. 明示ログアウト（POST /api/auth/logout）で印が消えること
    const logoutHash = await sha256Hex('tok-logout-clean');
    await createAdminSession(fixture.db, logoutHash, 'staff-store-device', expiresAt);
    expect(
      (await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-logout-clean' })).status,
    ).toBe(200);
    expect(countLastActionRows(logoutHash)).toBe(1);

    const logoutRes = await callApi('/api/auth/logout', {
      method: 'POST',
      bearer: 'lh_session:tok-logout-clean',
      body: {},
    });
    expect(logoutRes.status).toBe(200);
    expect(countLastActionRows(logoutHash)).toBe(0);

    // 2. 30分無操作による自動失効でも印が消えること
    const idleHash = await sha256Hex('tok-idle-clean');
    await createAdminSession(fixture.db, idleHash, 'staff-store-device', expiresAt);
    expect(
      (await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-idle-clean' })).status,
    ).toBe(200);
    expect(countLastActionRows(idleHash)).toBe(1);
    vi.setSystemTime(new Date(NOW.getTime() + 31 * 60_000));
    expect(
      (await callApi('/api/auth/session', { bearer: 'lh_session:tok-idle-clean' })).status,
    ).toBe(401);
    expect(countLastActionRows(idleHash)).toBe(0);

    // 3. 期限切れ一括掃除（deleteExpiredAdminSessions）とスタッフ認証剥奪（revokeStaffAuthentication）でも印が消えること
    vi.setSystemTime(NOW);
    const expiredHash = await sha256Hex('tok-expired-clean');
    const revokeHash = await sha256Hex('tok-revoke-clean');
    await createAdminSession(
      fixture.db,
      expiredHash,
      'staff-store-device',
      new Date(NOW.getTime() + 10 * 60_000).toISOString(),
    );
    await createAdminSession(fixture.db, revokeHash, 'staff-store-device', expiresAt);
    await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-expired-clean' });
    await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-revoke-clean' });
    expect(countLastActionRows(expiredHash)).toBe(1);
    expect(countLastActionRows(revokeHash)).toBe(1);

    await deleteExpiredAdminSessions(fixture.db, new Date(NOW.getTime() + 15 * 60_000).toISOString());
    expect(countLastActionRows(expiredHash)).toBe(0);
    expect(countLastActionRows(revokeHash)).toBe(1);

    await revokeStaffAuthentication(fixture.db, 'staff-store-device');
    expect(countLastActionRows()).toBe(0);
  });
});

it('認証済みtouchの後処理より先にログアウトした場合、操作の印を復活させない', async () => {
  const hash = await sha256Hex('tok-touch-race');
  await createAdminSession(fixture.db, hash, 'staff-store-device', new Date(NOW.getTime()+3600000).toISOString());
  const original = fixture.db.prepare.bind(fixture.db);
  let interrupted = false;
  const spy = vi.spyOn(fixture.db, 'prepare').mockImplementation((sql: string) => {
    if (!interrupted && /INSERT INTO platform_settings/i.test(sql)) {
      interrupted = true;
      // 認証後・印の書込前に、別要求のログアウトの削除が完了した順序を再現。
      fixture.raw.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(hash);
      fixture.raw.prepare('DELETE FROM platform_settings WHERE key=?').run(`auth.store_device.last_action:${hash}`);
    }
    return original(sql);
  });
  try {
    expect((await callApi('/api/auth/session?touch=1', { bearer: 'lh_session:tok-touch-race' })).status).toBe(200);
    expect(interrupted).toBe(true);
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM platform_settings WHERE key=?').get(`auth.store_device.last_action:${hash}`)).toEqual({n:0});
  } finally { spy.mockRestore(); }
});
