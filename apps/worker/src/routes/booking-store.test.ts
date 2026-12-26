import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiContractMiddleware } from '../middleware/api-contract.js';
import { authMiddleware } from '../middleware/auth.js';
import { featureEnforcementMiddleware, routeClassification } from '../middleware/feature-enforcement.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import booking from './booking.js';

describe('予約の所属店確認 API GET /api/booking/admin/bookings/:id/store', () => {
  let sqlite: SqliteD1;
  let app: Hono<Env>;

  beforeEach(() => {
    sqlite = createTestD1({ loginPolicy: 'off' });
    sqlite.raw.prepare("INSERT OR IGNORE INTO tenants(id,name) VALUES(?,'統括')").run(DEFAULT_TENANT_ID);
    sqlite.raw.prepare("INSERT INTO tenants(id,name) VALUES('other-tenant','別統括')").run();

    const insertAccount = sqlite.raw.prepare(
      "INSERT INTO line_accounts(id,channel_id,name,line_display_name,channel_access_token,channel_secret,tenant_id) VALUES(?,?,?,?,'token','secret',?)",
    );
    insertAccount.run('acc-a', 'ch-a', '登録名A', '見本 渋谷店', DEFAULT_TENANT_ID);
    insertAccount.run('acc-b', 'ch-b', '見本 本店', null, DEFAULT_TENANT_ID);
    insertAccount.run('acc-foreign', 'ch-f', '別統括の店', '別統括の店', 'other-tenant');

    const insertStaff = sqlite.raw.prepare(
      `INSERT INTO staff_members(id,name,role,access_level,api_key,permission_keys,view_permission_keys,account_scope,tenant_id)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    );
    insertStaff.run('hq-edit', '統括担当', 'staff', 'full', 'key-hq', '["/booking/bookings"]', '[]', 'all', DEFAULT_TENANT_ID);
    insertStaff.run('store-a-edit', '渋谷担当', 'staff', 'full', 'key-store-a', '["/booking/bookings"]', '[]', 'accounts', DEFAULT_TENANT_ID);
    insertStaff.run('store-a-view', '渋谷閲覧担当', 'staff', 'read_only', 'key-store-a-view', '[]', '["/booking/bookings"]', 'accounts', DEFAULT_TENANT_ID);
    insertStaff.run('store-a-no-perm', '友だちのみ担当', 'staff', 'full', 'key-no-booking-perm', '["/friends"]', '[]', 'accounts', DEFAULT_TENANT_ID);
    insertStaff.run('empty-scope', '割当なし担当', 'staff', 'full', 'key-empty', '["/booking/bookings"]', '[]', 'accounts', DEFAULT_TENANT_ID);

    sqlite.raw
      .prepare("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES(?,?,'2026-12-01')")
      .run('store-a-edit', 'acc-a');
    sqlite.raw
      .prepare("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES(?,?,'2026-12-01')")
      .run('store-a-view', 'acc-a');
    sqlite.raw
      .prepare("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES(?,?,'2026-12-01')")
      .run('store-a-no-perm', 'acc-a');

    const insertMenu = sqlite.raw.prepare(
      'INSERT INTO menus(id,line_account_id,name,duration_minutes,buffer_after_minutes,base_price,concurrent_capacity) VALUES(?,?,?,60,10,5000,1)',
    );
    insertMenu.run('menu-a', 'acc-a', '秘密メニューA');
    insertMenu.run('menu-b', 'acc-b', '秘密メニューB');
    insertMenu.run('menu-f', 'acc-foreign', '秘密メニューF');

    const insertStaffRow = sqlite.raw.prepare(
      'INSERT INTO staff(id,line_account_id,name,display_name) VALUES(?,?,?,?)',
    );
    insertStaffRow.run('bs-a', 'acc-a', '担当A', '担当A');
    insertStaffRow.run('bs-b', 'acc-b', '担当B', '担当B');
    insertStaffRow.run('bs-f', 'acc-foreign', '担当F', '担当F');

    const insertCustomer = sqlite.raw.prepare(
      'INSERT INTO booking_customers(id,line_account_id,display_name,phone_normalized_hash,phone_encrypted,phone_last4) VALUES(?,?,?,?,?,?)',
    );
    insertCustomer.run('cust-a', 'acc-a', '秘密客A', 'hash-a', 'cipher-a', '1111');
    insertCustomer.run('cust-b', 'acc-b', '秘密客B', 'hash-b', 'cipher-b', '2222');
    insertCustomer.run('cust-f', 'acc-foreign', '秘密客F', 'hash-f', 'cipher-f', '3333');

    const insertBooking = sqlite.raw.prepare(
      `INSERT INTO bookings(
        id,line_account_id,friend_id,booking_customer_id,staff_id,menu_id,
        starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at,
        lock_version,notification_policy_snapshot,source,customer_note,internal_note
      ) VALUES(?,?,NULL,?,?,?,?,?,?,'confirmed',5000,'2027-09-01T00:00:00Z',0,'{}','liff','秘密のお客さま要望','秘密の店内メモ')`,
    );
    insertBooking.run('bk-a', 'acc-a', 'cust-a', 'bs-a', 'menu-a', '2027-10-01T10:00:00Z', '2027-10-01T11:00:00Z', '2027-10-01T11:10:00Z');
    insertBooking.run('bk-b', 'acc-b', 'cust-b', 'bs-b', 'menu-b', '2027-10-01T10:00:00Z', '2027-10-01T11:00:00Z', '2027-10-01T11:10:00Z');
    insertBooking.run('bk-foreign', 'acc-foreign', 'cust-f', 'bs-f', 'menu-f', '2027-10-01T10:00:00Z', '2027-10-01T11:00:00Z', '2027-10-01T11:10:00Z');

    app = new Hono<Env>();
    app.use('*', apiContractMiddleware);
    app.use('*', authMiddleware);
    app.use('*', tenantScopeMiddleware);
    app.use('/api/*', featureEnforcementMiddleware);
    app.route('/', booking);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sqlite.raw.close();
  });

  const getStore = (id: string, apiKey?: string) =>
    app.request(
      `/api/booking/admin/bookings/${id}/store`,
      apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {},
      { DB: sqlite.db } as Env['Bindings'],
    );

  const normalizeNotFound = async (res: Response) => {
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; message: string; fieldErrors: unknown[] };
    };
    return {
      status: res.status,
      success: body.success,
      errorCode: body.error.code,
      message: body.error.message,
      fieldErrors: body.error.fieldErrors,
    };
  };

  it('予約や顧客の列を一切読まず、所属店のIDと表示名だけを返す', async () => {
    const prepare = vi.spyOn(sqlite.db, 'prepare');
    const res = await getStore('bk-a', 'key-hq');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const bookingReads = prepare.mock.calls.map(([sql]) => sql).filter((sql) => /\bFROM\s+bookings\b/i.test(sql));
    expect(bookingReads).toHaveLength(1);
    const projection = bookingReads[0]!.split(/\bFROM\b/i)[0]!;
    expect(projection).not.toMatch(/\*|\bb\s*\./i);
    expect(await res.json()).toEqual({
      success: true,
      data: { lineAccountId: 'acc-a', displayName: '見本 渋谷店' },
    });
  });

  it('LINE表示名が未設定の店は登録名を返し、閲覧権限のみの担当者でも自分の担当店を確認できる', async () => {
    const hqRes = await getStore('bk-b', 'key-hq');
    expect(hqRes.status).toBe(200);
    expect(await hqRes.json()).toEqual({
      success: true,
      data: { lineAccountId: 'acc-b', displayName: '見本 本店' },
    });

    const viewRes = await getStore('bk-a', 'key-store-a-view');
    expect(viewRes.status).toBe(200);
    expect(await viewRes.json()).toEqual({
      success: true,
      data: { lineAccountId: 'acc-a', displayName: '見本 渋谷店' },
    });
  });

  it('別の店の予約・別統括の予約・保管済みの店・割当なしは、存在しない予約と完全に同じ404を返す', async () => {
    expect((await getStore('bk-a', 'key-store-a')).status).toBe(200);

    const missingForStoreA = await normalizeNotFound(await getStore('bk-missing', 'key-store-a'));
    expect(missingForStoreA).toEqual({
      status: 404,
      success: false,
      errorCode: 'BOOKING_NOT_FOUND',
      message: '予約が見つかりません。一覧から開き直してください。',
      fieldErrors: [],
    });

    // 別の店の予約は不存在と区別できない同一応答を返す（予約の存在を漏らさない）。
    const otherStore = await normalizeNotFound(await getStore('bk-b', 'key-store-a'));
    expect(otherStore).toEqual(missingForStoreA);

    // 全店スコープの担当者でも別統括の予約は不存在と同じ404を返す。
    const missingForHq = await normalizeNotFound(await getStore('bk-missing', 'key-hq'));
    const otherTenant = await normalizeNotFound(await getStore('bk-foreign', 'key-hq'));
    expect(otherTenant).toEqual(missingForHq);

    // 割当店が0件の担当者も機能エラーにせず不存在と同じ404を返す。
    const missingForEmpty = await normalizeNotFound(await getStore('bk-missing', 'key-empty'));
    const emptyAssigned = await normalizeNotFound(await getStore('bk-a', 'key-empty'));
    expect(emptyAssigned).toEqual(missingForEmpty);

    // 保管済みの店の予約も不存在と同じ404を返す。
    sqlite.raw.prepare("UPDATE line_accounts SET archived_at = '2026-12-10' WHERE id = 'acc-b'").run();
    const archivedStore = await normalizeNotFound(await getStore('bk-b', 'key-hq'));
    expect(archivedStore).toEqual(missingForHq);
  });

  it('予約の閲覧権限が無い担当者は担当店の予約でも403、未認証は401で拒否する', async () => {
    const noPermRes = await getStore('bk-a', 'key-no-booking-perm');
    expect(noPermRes.status).toBe(403);

    const unauthRes = await getStore('bk-a');
    expect(unauthRes.status).toBe(401);
  });

  it('機能分類は店舗未選択で呼べる core として登録されている', () => {
    expect(routeClassification('/api/booking/admin/bookings/:id/store', 'GET')).toMatchObject({ kind: 'core' });
  });
});
