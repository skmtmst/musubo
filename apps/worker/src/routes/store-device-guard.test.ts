import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORE_DEVICE_PERMISSION_KEY,
  isStoreDeviceAccess,
} from '@line-crm/shared';
import { createAdminSession, createStepUpGrant } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { app } from '../index.js';
import { sha256Hex } from '../middleware/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_TENANT_ID = '00000000-0000-4000-8000-000000000002';
const NOW = new Date('2026-10-01T09:15:00.000Z');

let fixture: SqliteD1;
let env: Env['Bindings'];
let externalFetch: ReturnType<typeof vi.fn>;

function seedStoreEnvironment(db: SqliteD1): void {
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
      `INSERT OR IGNORE INTO tenants (id, name, status, feature_packs)
       VALUES (?, '別会社見本', 'active', '["restaurant"]')`,
    )
    .run(OTHER_TENANT_ID);

  for (const [id, channel, name, tenant] of [
    ['account-shibuya', 'ch-shibuya', '見本 渋谷店', TENANT_ID],
    ['account-ebisu', 'ch-ebisu', '見本 恵比寿店', TENANT_ID],
    ['account-other-tenant', 'ch-other', '別会社 店舗', OTHER_TENANT_ID],
  ] as const) {
    db.raw
      .prepare(
        `INSERT INTO line_accounts
         (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
         VALUES (?, ?, ?, 'sample-token', 'sample-secret', 1, ?)`,
      )
      .run(id, channel, name, tenant);
    db.raw
      .prepare(
        `INSERT INTO account_styles (line_account_id, style, selection_mode, selected_at, updated_at)
         VALUES (?, 'restaurant', 'configured', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
      )
      .run(id);
  }

  db.raw
    .prepare('INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, ?)')
    .run('org-sample', 'account-shibuya', TENANT_ID, '見本飲食グループ');
  db.raw
    .prepare('INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, ?)')
    .run('org-other', 'account-other-tenant', OTHER_TENANT_ID, '別会社グループ');

  db.raw
    .prepare(
      `INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id, timezone)
       VALUES ('store-shibuya', 'org-sample', '見本 渋谷店', 'SHIBUYA', '東京', 24, 'active', 'account-shibuya', 'Asia/Tokyo')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id, timezone)
       VALUES ('store-ebisu', 'org-sample', '見本 恵比寿店', 'EBISU', '東京', 16, 'active', 'account-ebisu', 'Asia/Tokyo')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id, timezone)
       VALUES ('store-other', 'org-other', '別会社 店舗', 'OTHER', '大阪', 12, 'active', 'account-other-tenant', 'Asia/Tokyo')`,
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
       ('table-t3', 'store-shibuya', 'floor-store-shibuya', 'T3', 'T3 4人卓', 'table', 1, 4, 400, 80, 100, 80, 'rectangle', 1),
       ('table-t4', 'store-shibuya', 'floor-store-shibuya', 'T4', 'T4 4人卓', 'table', 1, 4, 560, 80, 100, 80, 'rectangle', 1),
       ('table-ebisu', 'store-ebisu', NULL, 'E1', '恵比寿卓', 'table', 1, 4, 80, 80, 100, 80, 'rectangle', 1)`,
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
       VALUES ('course-deer', 'store-shibuya', 'course', '見本 季節コース', 8800, 'tax_included', 120, '["えび","乳"]', '["dinner"]', 'active')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_approval_requests (id, organization_id, store_id, kind, title, status, payload_json, requested_by)
       VALUES
       ('approval-price', 'org-sample', 'store-shibuya', 'menu_change', '見本 季節コースの価格変更', 'pending', '{"menuId":"course-deer","beforePrice":8800,"afterPrice":9900}', 'owner-sample'),
       ('approval-post', 'org-sample', 'store-shibuya', 'gbp_post', '見本 投稿申請', 'pending', '{"postId":"post-1"}', 'owner-sample')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_menu_change_requests (id, approval_id, menu_id, store_id, before_price, after_price, requested_by, status)
       VALUES ('change-price', 'approval-price', 'course-deer', 'store-shibuya', 8800, 9900, 'owner-sample', 'pending')`,
    )
    .run();

  const snapshotJson = JSON.stringify({
    allergy: 'えび',
    courseId: 'course-deer',
    courseAllergens: ['えび', '乳'],
    price: 8800,
    unitPrice: 8800,
    capturedAt: '2026-10-01T01:00:00.000Z',
    original: { allergy: 'えび', price: 8800 },
  });
  db.raw
    .prepare(
      `INSERT INTO rt_reservations
       (id, store_id, source, external_id, customer_name, customer_phone, guest_count, starts_at, ends_at, table_id, course_id, status, allergy_note, allergies_json, note, staff_memo, dining_snapshot_json, departed_at, customer_version)
       VALUES
       ('res-departed', 'store-shibuya', 'phone', 'ext-departed', '見本 山田', '09012345678', 2, '2026-10-01T08:30:00.000Z', '2026-10-01T10:30:00.000Z', 'table-t1', 'course-deer', 'visited', 'えび', '[{"kind":"option","value":"えび"}]', '窓際希望', 'コート預かり', ?, '2026-10-01T09:10:00.000Z', 3),
       ('res-active', 'store-shibuya', 'phone', 'ext-active', '見本 佐藤', '09087654321', 2, '2026-10-01T09:00:00.000Z', '2026-10-01T11:00:00.000Z', 'table-t2', 'course-deer', 'visited', NULL, NULL, NULL, NULL, ?, NULL, 2),
       ('res-ebisu', 'store-ebisu', 'phone', 'ext-ebisu', '見本 鈴木', '09011112222', 2, '2026-10-01T09:00:00.000Z', '2026-10-01T11:00:00.000Z', 'table-ebisu', NULL, 'confirmed', NULL, NULL, NULL, NULL, NULL, NULL, 1)`,
    )
    .run(snapshotJson, snapshotJson);
  db.raw
    .prepare(
      `INSERT INTO rt_seat_visit_marks (id, reservation_id, store_id, kind, marked_by_staff_id, marked_by_name, marked_at, request_id, result_version)
       VALUES
       ('mark-departed', 'res-departed', 'store-shibuya', 'visited', 'staff-normal', '見本 担当', '2026-10-01T08:31:00.000Z', 'req-v1', 2),
       ('mark-active', 'res-active', 'store-shibuya', 'visited', 'staff-normal', '見本 担当', '2026-10-01T09:01:00.000Z', 'req-v2', 2)`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_reservation_departures (id, reservation_id, store_id, request_id, occurred_at, actor_id, result_version, checkout_amount)
       VALUES ('dep-1', 'res-departed', 'store-shibuya', 'req-dep-1', '2026-10-01T09:10:00.000Z', 'staff-normal', 3, 17600)`,
    )
    .run();

  const receivedSec = Math.floor(NOW.getTime() / 1000) - 300;
  db.raw
    .prepare(
      `INSERT INTO rt_delivery_orders
       (id, account_id, store_id, service, external_order_id, order_number, status, total_amount, currency, item_count, pickup_method, wanted_at, urgency, received_at, version, created_at, updated_at)
       VALUES ('deliv-order-1', 'account-shibuya', 'store-shibuya', 'demaecan', 'ext-d1', '#101', 'new', 3200, 'JPY', 1, '配達', ?, 'normal', ?, 1, ?, ?)`,
    )
    .run(receivedSec + 1800, receivedSec, receivedSec, receivedSec);
  db.raw
    .prepare(
      `INSERT INTO rt_delivery_menu_items (id, account_id, store_id, name, category, price, sold_out, sort_order, version, created_at, updated_at)
       VALUES ('deliv-item-1', 'account-shibuya', 'store-shibuya', '見本 弁当', '主菜', 1800, 0, 1, 1, ?, ?)`,
    )
    .run(receivedSec, receivedSec);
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
  tenantId?: string;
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
      options.tenantId ?? TENANT_ID,
    );
  if (accountScope === 'accounts') {
    for (const accountId of scopedIds) {
      fixture.raw
        .prepare('INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES (?, ?, ?)')
        .run(options.id, accountId, NOW.toISOString());
    }
  }
}

async function issueSessionBearer(staffId: string, rawToken: string): Promise<string> {
  const hash = await sha256Hex(rawToken);
  const expiresAt = new Date(NOW.getTime() + 60 * 60 * 1000).toISOString();
  await createAdminSession(fixture.db, hash, staffId, expiresAt);
  return `lh_session:${rawToken}`;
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
  seedStoreEnvironment(fixture);

  insertStaff({
    id: 'owner-sample',
    token: 'lh_owner_sample',
    role: 'owner',
    accountScope: 'all',
    scopedAccountIds: [],
  });
  insertStaff({
    id: 'staff-normal',
    token: 'lh_staff_normal',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations'],
    viewPermissionKeys: ['/restaurant-test/tables'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
  });
  insertStaff({
    id: 'staff-viewer',
    token: 'lh_staff_viewer',
    role: 'staff',
    accessLevel: 'read_only',
    permissionKeys: [],
    viewPermissionKeys: ['/restaurant-test/reservations', '/restaurant-test/tables'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
  });
  insertStaff({
    id: 'staff-store-device',
    token: 'lh_store_device',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    viewPermissionKeys: ['/restaurant-test/tables'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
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
  externalFetch = vi.fn(async () => new Response(JSON.stringify({ success: true, messageId: 'mail-1' }), { status: 200 }));
  vi.stubGlobal('fetch', externalFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fixture.raw.close();
});

describe('店舗端末アカウントの権限JSON識別（DB変更なし）', () => {
  it('permissionKeys または viewPermissionKeys に印があるときだけ店舗端末と判定する', () => {
    expect(STORE_DEVICE_PERMISSION_KEY).toBe('store.device');
    expect(isStoreDeviceAccess(null)).toBe(false);
    expect(isStoreDeviceAccess({ permissionKeys: ['/restaurant-test/reservations'], viewPermissionKeys: ['/restaurant-test/tables'] })).toBe(false);
    expect(isStoreDeviceAccess({ permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY] })).toBe(true);
    expect(isStoreDeviceAccess({ permissionKeys: [], viewPermissionKeys: [STORE_DEVICE_PERMISSION_KEY] })).toBe(true);
  });

  it('既存のスタッフ招待と権限範囲の更新で DB 変更なしに印を保存・保持できる', async () => {
    const ownerSession = await issueSessionBearer('owner-sample', 'owner-session-1');
    const sessionHash = await sha256Hex('owner-session-1');
    await createStepUpGrant(fixture.db, {
      tokenHash: await sha256Hex('step-up-staff-create'),
      staffId: 'owner-sample',
      purpose: 'staff.permissions.change',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
      sessionTokenHash: sessionHash,
    });
    const created = await callApi('/api/staff', {
      method: 'POST',
      bearer: ownerSession,
      headers: { 'X-Step-Up-Token': 'step-up-staff-create' },
      body: {
        name: '見本 店舗端末',
        email: 'ipad-shibuya@example.test',
        role: 'staff',
        permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
        assignedLineAccountId: 'account-shibuya',
        accountScope: 'accounts',
        scopedLineAccountIds: ['account-shibuya'],
      },
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { data: { id: string; permissionKeys: string[]; policyVersion: number } };
    expect(createdBody.data.permissionKeys).toContain(STORE_DEVICE_PERMISSION_KEY);

    const stepUpHash = await sha256Hex('step-up-staff-policy');
    await createStepUpGrant(fixture.db, {
      tokenHash: stepUpHash,
      staffId: 'owner-sample',
      purpose: 'staff.permissions.change',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
      sessionTokenHash: sessionHash,
    });
    const patched = await callApi(`/api/staff/${createdBody.data.id}`, {
      method: 'PATCH',
      bearer: ownerSession,
      headers: { 'X-Step-Up-Token': 'step-up-staff-policy' },
      body: {
        permissionScope: {
          restaurant_reservations: 'edit',
          restaurant_tables: 'view',
        },
        expectedPolicyVersion: createdBody.data.policyVersion,
      },
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as { data: { permissionKeys: string[]; permissionViewKeys: string[] } };
    expect(patchedBody.data.permissionKeys).toEqual(
      expect.arrayContaining(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
    );
    expect(patchedBody.data.permissionViewKeys).toEqual(['/restaurant-test/tables']);
  });
});

describe('店舗端末アカウントの会計額・価格の除去と退店金額の入力拒否', () => {
  it('snapshot・reservations/day・board・詳細から checkout_amount と価格情報をすべて落とす', async () => {
    const snapshotRes = await callApi('/api/restaurant-test/snapshot?account_id=account-shibuya', {
      bearer: 'lh_store_device',
    });
    expect(snapshotRes.status).toBe(200);
    const snapshotText = await snapshotRes.text();
    expect(snapshotText).not.toContain('checkout_amount');
    expect(snapshotText).not.toContain('checkoutAmount');
    expect(snapshotText).not.toContain('17600');
    expect(snapshotText).not.toContain('8800');
    expect(snapshotText).not.toContain('9900');
    expect(snapshotText).not.toContain('pendingPrice');
    const snapshotBody = JSON.parse(snapshotText) as {
      data: {
        reservations: Array<Record<string, unknown>>;
        items: Array<Record<string, unknown>>;
        menuItems: Array<Record<string, unknown>>;
        approvals: Array<Record<string, unknown>>;
      };
    };
    expect(snapshotBody.data.reservations).toHaveLength(2);
    for (const row of [...snapshotBody.data.reservations, ...snapshotBody.data.items]) {
      expect('checkout_amount' in row).toBe(false);
      expect('checkoutAmount' in row).toBe(false);
    }
    expect(snapshotBody.data.menuItems).toHaveLength(1);
    expect(snapshotBody.data.menuItems[0]).toMatchObject({
      id: 'course-deer',
      name: '見本 季節コース',
      kind: 'course',
      duration_minutes: 120,
    });
    expect('price' in snapshotBody.data.menuItems[0]!).toBe(false);
    expect('tax_mode' in snapshotBody.data.menuItems[0]!).toBe(false);
    expect('pendingPrice' in snapshotBody.data.menuItems[0]!).toBe(false);
    expect('pendingEffectiveAt' in snapshotBody.data.menuItems[0]!).toBe(false);
    expect('priceChangeStatus' in snapshotBody.data.menuItems[0]!).toBe(false);
    expect(snapshotBody.data.approvals.map((item) => item.id)).toEqual(['approval-post']);

    const dayRes = await callApi(
      '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
      { bearer: 'lh_store_device' },
    );
    expect(dayRes.status).toBe(200);
    const dayText = await dayRes.text();
    expect(dayText).not.toContain('checkout_amount');
    expect(dayText).not.toContain('17600');
    expect(dayText).not.toContain('8800');
    const dayBody = JSON.parse(dayText) as { data: { reservations: Array<Record<string, unknown>> } };
    expect(dayBody.data.reservations).toHaveLength(2);
    for (const row of dayBody.data.reservations) {
      expect('checkout_amount' in row).toBe(false);
    }

    const boardRes = await callApi(
      '/api/restaurant-test/board?account_id=account-shibuya&storeId=store-shibuya&from=2026-10-01T00:00:00.000Z&to=2026-10-01T23:59:59.000Z',
      { bearer: 'lh_store_device' },
    );
    expect(boardRes.status).toBe(200);
    const boardText = await boardRes.text();
    expect(boardText).not.toContain('checkout_amount');
    expect(boardText).not.toContain('17600');
    expect(boardText).not.toContain('8800');

    const detailRes = await callApi(
      '/api/restaurant-test/reservations/res-departed?account_id=account-shibuya',
      { bearer: 'lh_store_device' },
    );
    expect(detailRes.status).toBe(200);
    const detailText = await detailRes.text();
    expect(detailText).not.toContain('checkout_amount');
    expect(detailText).not.toContain('17600');
    expect(detailText).not.toContain('8800');
    expect(detailText).not.toContain('unitPrice');
    const detailBody = JSON.parse(detailText) as {
      data: { reservation: { id: string; customerName: string; dining: Record<string, unknown> | null } };
    };
    expect(detailBody.data.reservation.customerName).toBe('見本 山田');
    expect('price' in (detailBody.data.reservation.dining ?? {})).toBe(false);
    expect('unitPrice' in (detailBody.data.reservation.dining ?? {})).toBe(false);
  });

  it('新規受付・飛び込み・変更・来店退店の応答に金額を出さず、checkoutAmount 付き退店を 403 で拒否する', async () => {
    const operatorHeaders = { 'X-Store-Device-Operator-Id': 'staff-normal' };
    const manualRes = await callApi('/api/restaurant-test/reservations/manual?account_id=account-shibuya', {
      method: 'POST',
      bearer: 'lh_store_device',
      headers: operatorHeaders,
      body: {
        storeId: 'store-shibuya',
        source: 'phone',
        customerName: '見本 高橋',
        customerPhone: '09033334444',
        guestCount: 2,
        startsAt: '2026-10-01T12:00:00.000Z',
        endsAt: '2026-10-01T14:00:00.000Z',
        tableId: 'table-t3',
        courseId: 'course-deer',
      },
    });
    expect(manualRes.status).toBe(201);
    const manualText = await manualRes.text();
    expect(manualText).not.toContain('checkout_amount');
    expect(manualText).not.toContain('8800');

    const walkInRes = await callApi('/api/restaurant-test/reservations/walk-in?account_id=account-shibuya', {
      method: 'POST',
      bearer: 'lh_store_device',
      headers: operatorHeaders,
      body: {
        storeId: 'store-shibuya',
        customerName: '見本 飛び込み',
        guestCount: 2,
        tableId: 'table-t4',
        courseId: 'course-deer',
      },
    });
    expect(walkInRes.status).toBe(201);
    const walkInText = await walkInRes.text();
    expect(walkInText).not.toContain('checkout_amount');
    expect(walkInText).not.toContain('8800');

    const memoPatchRes = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_store_device',
        headers: operatorHeaders,
        body: { expectedVersion: 2, staffMemo: 'アレルギー確認済み' },
      },
    );
    expect(memoPatchRes.status).toBe(200);
    const memoPatchText = await memoPatchRes.text();
    expect(memoPatchText).not.toContain('8800');
    expect(memoPatchText).not.toContain('unitPrice');

    const fullPatchRes = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_store_device',
        headers: operatorHeaders,
        body: { expectedVersion: 2, guestCount: 3 },
      },
    );
    expect(fullPatchRes.status).toBe(200);
    const fullPatchText = await fullPatchRes.text();
    expect(fullPatchText).not.toContain('8800');
    expect(fullPatchText).not.toContain('unitPrice');

    const departWithAmount = await callApi(
      '/api/restaurant-test/reservations/res-active/attendance?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: operatorHeaders,
        body: { action: 'depart', expectedVersion: 3, requestId: 'req-forbidden-amount', checkoutAmount: 9000 },
      },
    );
    expect(departWithAmount.status).toBe(403);
    expect(
      fixture.raw
        .prepare('SELECT COUNT(*) AS count FROM rt_reservation_departures WHERE reservation_id = ?')
        .get('res-active'),
    ).toEqual({ count: 0 });

    const departClean = await callApi(
      '/api/restaurant-test/reservations/res-active/attendance?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: operatorHeaders,
        body: { action: 'depart', expectedVersion: 3, requestId: 'req-clean-depart' },
      },
    );
    expect(departClean.status).toBe(200);
    const departCleanText = await departClean.text();
    expect(departCleanText).not.toContain('checkout_amount');
    expect(departCleanText).not.toContain('checkoutAmount');

    const undoDepart = await callApi(
      '/api/restaurant-test/reservations/res-active/attendance?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: operatorHeaders,
        body: { action: 'undo_departure', expectedVersion: 4, requestId: 'req-undo-depart' },
      },
    );
    expect(undoDepart.status).toBe(200);
  });
});

describe('店舗端末アカウントの 403 遮断（デリバリー・API鍵・設定・配信・名簿・売上）', () => {
  it('delivery の orders / orders/:id / history / history.csv / menu-items をすべて 403 にする', async () => {
    const deviceSession = await issueSessionBearer('staff-store-device', 'device-delivery-session');
    await createStepUpGrant(fixture.db, {
      tokenHash: await sha256Hex('device-export-grant'),
      staffId: 'staff-store-device',
      purpose: 'data.export',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
      sessionTokenHash: await sha256Hex('device-delivery-session'),
    });
    for (const path of [
      '/api/restaurant-test/delivery/orders?account_id=account-shibuya',
      '/api/restaurant-test/delivery/orders/deliv-order-1?account_id=account-shibuya',
      '/api/restaurant-test/delivery/history?account_id=account-shibuya',
      '/api/restaurant-test/delivery/history.csv?account_id=account-shibuya',
      '/api/restaurant-test/delivery/menu-items?account_id=account-shibuya',
    ]) {
      const response = await callApi(path, {
        bearer: deviceSession,
        headers: { 'X-Step-Up-Token': 'device-export-grant' },
      });
      expect(response.status, path).toBe(403);
    }
  });

  it('実セッション＋step-up grant があっても API 鍵の参照・発行・失効をすべて 403 にする', async () => {
    const deviceSession = await issueSessionBearer('staff-store-device', 'device-session-key');
    const sessionHash = await sha256Hex('device-session-key');
    await createStepUpGrant(fixture.db, {
      tokenHash: await sha256Hex('device-step-up'),
      staffId: 'staff-store-device',
      purpose: 'auth.api_key',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
      sessionTokenHash: sessionHash,
    });

    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const response = await callApi('/api/auth/api-key', {
        method,
        bearer: deviceSession,
        headers: { 'X-Step-Up-Token': 'device-step-up' },
      });
      expect(response.status, `${method} /api/auth/api-key`).toBe(403);
    }
    expect(
      fixture.raw.prepare('SELECT api_key FROM staff_members WHERE id = ?').get('staff-store-device'),
    ).toEqual({ api_key: 'lh_store_device' });
  });

  it('追加の機能権限キーが誤って付いていても設定・配信・名簿・売上・卓更新・CSV書き出しを 403 で止める', async () => {
    insertStaff({
      id: 'staff-overgranted-device',
      token: 'lh_overgranted_device',
      role: 'admin',
      permissionKeys: [
        STORE_DEVICE_PERMISSION_KEY,
        '/restaurant-test/reservations',
        '/restaurant-test/tables',
        '/restaurant-test/menu',
        '/restaurant-test/inventory',
        '/broadcasts',
        'broadcast.definition.edit',
        '/scenarios',
        '/templates',
        '/forms',
        '/friends',
        '/tags',
        '/chats',
        '/',
        '/analytics',
        '/conversions',
        '/webhooks',
        'access.user.view',
        'access.audit.view',
        '/visit-stamps',
      ],
      accountScope: 'accounts',
      scopedAccountIds: ['account-shibuya'],
    });

    const forbiddenTargets: ReadonlyArray<readonly [method: string, path: string, body?: unknown]> = [
      // 設定・卓マスター更新・メニュー管理
      ['GET', '/api/settings/features?account_id=account-shibuya'],
      ['PUT', '/api/settings/features?account_id=account-shibuya', { features: {} }],
      ['GET', '/api/account-settings/allergy-options?accountId=account-shibuya'],
      ['GET', '/api/access/users?lineAccountId=account-shibuya'],
      ['GET', '/api/audit/events?lineAccountId=account-shibuya'],
      ['GET', '/api/webhooks?account_id=account-shibuya'],
      ['PATCH', '/api/staff/staff-overgranted-device', { name: '書き換え試行' }],
      ['POST', '/api/restaurant-test/tables?account_id=account-shibuya', { storeId: 'store-shibuya' }],
      ['PATCH', '/api/restaurant-test/tables/table-t1?account_id=account-shibuya', { label: '変更' }],
      ['GET', '/api/restaurant-test/menus?account_id=account-shibuya'],
      ['POST', '/api/restaurant-test/menu?account_id=account-shibuya', { storeId: 'store-shibuya' }],
      ['GET', '/api/restaurant-test/inventory/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01'],
      // 配信
      ['GET', '/api/broadcasts?account_id=account-shibuya'],
      ['POST', '/api/broadcasts?account_id=account-shibuya', {}],
      ['GET', '/api/broadcast-message-assets?account_id=account-shibuya'],
      ['GET', '/api/scenarios?account_id=account-shibuya'],
      ['GET', '/api/templates?account_id=account-shibuya'],
      ['GET', '/api/forms?account_id=account-shibuya'],
      ['POST', '/api/coupons/sample-coupon/stop', {}],
      // 名簿・チャット
      ['GET', '/api/friends?account_id=account-shibuya'],
      ['GET', '/api/friends/export?account_id=account-shibuya'],
      ['GET', '/api/tags?account_id=account-shibuya'],
      ['GET', '/api/chats?account_id=account-shibuya'],
      ['GET', '/api/users'],
      // 売上・分析・決済・スタンプ設定と会計記録
      ['GET', '/api/dashboard/overview?account_id=account-shibuya'],
      ['GET', '/api/analytics?account_id=account-shibuya'],
      ['GET', '/api/conversions?account_id=account-shibuya'],
      ['GET', '/api/restaurant-test/rotation?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01'],
      ['GET', '/api/restaurant-test/payments/reservations/res-active/quote?account_id=account-shibuya'],
      ['GET', '/api/restaurant-test/menus/course-deer/payment?account_id=account-shibuya'],
      ['POST', '/api/visit-stamps/cards', {}],
      ['POST', '/api/visit-stamps/visits/restaurant/res-active/checkout', { amount: 5000 }],
      ['GET', '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01&format=csv'],
    ];

    for (const [method, path, body] of forbiddenTargets) {
      const response = await callApi(path, { method, bearer: 'lh_overgranted_device', body });
      expect(response.status, `${method} ${path}`).toBe(403);
    }

    // 座席表の読み取りだけは許可される
    const floorsRes = await callApi(
      '/api/restaurant-test/floors?account_id=account-shibuya&storeId=store-shibuya',
      { bearer: 'lh_store_device' },
    );
    expect(floorsRes.status).toBe(200);
  });

  it('既定拒否・店舗スコープ・他店 403/404・未ログイン 401 を一切緩めない', async () => {
    insertStaff({
      id: 'staff-empty-device',
      token: 'lh_empty_device',
      role: 'staff',
      permissionKeys: [STORE_DEVICE_PERMISSION_KEY],
      viewPermissionKeys: [],
      accountScope: 'accounts',
      scopedAccountIds: ['account-shibuya'],
    });

    expect(
      (await callApi('/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01')).status,
    ).toBe(401);
    expect(
      (
        await callApi('/api/restaurant-test/floors?account_id=account-shibuya&storeId=store-shibuya', {
          bearer: 'lh_empty_device',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await callApi('/api/restaurant-test/reservations/manual?account_id=account-shibuya', {
          method: 'POST',
          bearer: 'lh_empty_device',
          body: { storeId: 'store-shibuya' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/day?account_id=account-ebisu&storeId=store-ebisu&date=2026-10-01',
          { bearer: 'lh_store_device' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await callApi('/api/restaurant-test/reservations/res-ebisu?account_id=account-shibuya', {
          bearer: 'lh_store_device',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await callApi(
          `/api/restaurant-test/snapshot?account_id=account-shibuya&tenant_id=${OTHER_TENANT_ID}`,
          { bearer: 'lh_store_device' },
        )
      ).status,
    ).toBe(403);
  });
});

describe('印のない既存スタッフの応答完全一致（1文字も変えない）', () => {
  it('印のない予約担当スタッフ・閲覧のみスタッフの応答文字列と各APIの挙動を1文字も変えない', async () => {
    const snapshotNormal = await callApi('/api/restaurant-test/snapshot?account_id=account-shibuya', {
      bearer: 'lh_staff_normal',
    });
    expect(snapshotNormal.status).toBe(200);
    const snapshotNormalText = await snapshotNormal.text();
    const snapshotNormalJson = JSON.parse(snapshotNormalText) as {
      data: {
        reservations: Array<Record<string, unknown>>;
        menuItems: Array<Record<string, unknown>>;
        approvals: Array<Record<string, unknown>>;
      };
    };
    const departedNormal = snapshotNormalJson.data.reservations.find((r) => r.id === 'res-departed')!;
    expect(departedNormal.checkout_amount).toBe(17600);
    expect(snapshotNormalJson.data.menuItems[0]).toMatchObject({
      id: 'course-deer',
      price: 8800,
      tax_mode: 'tax_included',
      pendingPrice: 9900,
      priceChangeStatus: 'pending',
    });
    expect(snapshotNormalJson.data.approvals.map((a) => a.id)).toEqual(['approval-price', 'approval-post']);
    // JSON.stringify の再直列化と1文字単位で完全一致し、余分な変換や欠落が無いこと
    expect(snapshotNormalText).toBe(JSON.stringify(snapshotNormalJson));

    // 閲覧のみスタッフは従来どおり checkout_amount がキーごと残って null に伏せられる（省略されない）
    const dayViewer = await callApi(
      '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
      { bearer: 'lh_staff_viewer' },
    );
    expect(dayViewer.status).toBe(200);
    const dayViewerText = await dayViewer.text();
    const dayViewerJson = JSON.parse(dayViewerText) as {
      data: { reservations: Array<Record<string, unknown>> };
    };
    const departedViewer = dayViewerJson.data.reservations.find((r) => r.id === 'res-departed')!;
    expect('checkout_amount' in departedViewer).toBe(true);
    expect(departedViewer.checkout_amount).toBeNull();
    expect(dayViewerText).toBe(JSON.stringify(dayViewerJson));

    // 印のないスタッフは退店時の checkoutAmount 入力、delivery 閲覧、API 鍵発行を従来どおり利用できる
    const normalDepart = await callApi(
      '/api/restaurant-test/reservations/res-active/attendance?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_staff_normal',
        body: { action: 'depart', expectedVersion: 2, requestId: 'req-normal-depart', checkoutAmount: 13200 },
      },
    );
    expect(normalDepart.status).toBe(200);

    const normalSession = await issueSessionBearer('staff-normal', 'normal-session-key');
    await createStepUpGrant(fixture.db, {
      tokenHash: await sha256Hex('normal-export-grant'),
      staffId: 'staff-normal',
      purpose: 'data.export',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
      sessionTokenHash: await sha256Hex('normal-session-key'),
    });

    for (const path of [
      '/api/restaurant-test/delivery/orders?account_id=account-shibuya',
      '/api/restaurant-test/delivery/orders/deliv-order-1?account_id=account-shibuya',
      '/api/restaurant-test/delivery/history?account_id=account-shibuya',
      '/api/restaurant-test/delivery/menu-items?account_id=account-shibuya',
    ]) {
      const res = await callApi(path, { bearer: 'lh_staff_normal' });
      expect(res.status, path).toBe(200);
    }
    const csvRes = await callApi('/api/restaurant-test/delivery/history.csv?account_id=account-shibuya', {
      bearer: normalSession,
      headers: { 'X-Step-Up-Token': 'normal-export-grant' },
    });
    expect(csvRes.status).toBe(200);

    const getKeyRes = await callApi('/api/auth/api-key', { bearer: normalSession });
    expect(getKeyRes.status).toBe(200);

    // 同じ条件のスタッフから store.device 印だけを付け外しした前後比較で、印なし側は1文字も変わらないこと
    insertStaff({
      id: 'staff-before-after',
      token: 'lh_before_after',
      role: 'staff',
      permissionKeys: ['/restaurant-test/reservations'],
      viewPermissionKeys: ['/restaurant-test/tables'],
      accountScope: 'accounts',
      scopedAccountIds: ['account-shibuya'],
    });
    const beforeSnapshot = await (
      await callApi('/api/restaurant-test/snapshot?account_id=account-shibuya', { bearer: 'lh_before_after' })
    ).text();
    const beforeDay = await (
      await callApi(
        '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
        { bearer: 'lh_before_after' },
      )
    ).text();
    const beforeDetail = await (
      await callApi('/api/restaurant-test/reservations/res-departed?account_id=account-shibuya', {
        bearer: 'lh_before_after',
      })
    ).text();

    // 同じスタッフに store.device を付けた時だけ金額・価格が消え、外すと1文字単位で元の応答へ完全一致する
    fixture.raw
      .prepare('UPDATE staff_members SET permission_keys = ? WHERE id = ?')
      .run(JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]), 'staff-before-after');
    const markedSnapshot = await (
      await callApi('/api/restaurant-test/snapshot?account_id=account-shibuya', { bearer: 'lh_before_after' })
    ).text();
    expect(markedSnapshot).not.toBe(beforeSnapshot);
    expect(markedSnapshot).not.toContain('17600');
    expect(markedSnapshot).not.toContain('8800');

    fixture.raw
      .prepare('UPDATE staff_members SET permission_keys = ? WHERE id = ?')
      .run(JSON.stringify(['/restaurant-test/reservations']), 'staff-before-after');
    const afterSnapshot = await (
      await callApi('/api/restaurant-test/snapshot?account_id=account-shibuya', { bearer: 'lh_before_after' })
    ).text();
    const afterDay = await (
      await callApi(
        '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
        { bearer: 'lh_before_after' },
      )
    ).text();
    const afterDetail = await (
      await callApi('/api/restaurant-test/reservations/res-departed?account_id=account-shibuya', {
        bearer: 'lh_before_after',
      })
    ).text();

    expect(afterSnapshot).toBe(beforeSnapshot);
    expect(afterDay).toBe(beforeDay);
    expect(afterDetail).toBe(beforeDetail);

    const beforeStaffList = await (
      await callApi('/api/staff?lineAccountId=account-shibuya', { bearer: 'lh_before_after' })
    ).text();
    fixture.raw
      .prepare('UPDATE staff_members SET permission_keys = ? WHERE id = ?')
      .run(JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]), 'staff-before-after');
    fixture.raw
      .prepare('UPDATE staff_members SET permission_keys = ? WHERE id = ?')
      .run(JSON.stringify(['/restaurant-test/reservations']), 'staff-before-after');
    const afterStaffList = await (
      await callApi('/api/staff?lineAccountId=account-shibuya', { bearer: 'lh_before_after' })
    ).text();
    expect(afterStaffList).toBe(beforeStaffList);
  });
});

describe('店舗端末アカウントのスタッフ一覧最小化とログアウト疎通', () => {
  it('GET /api/staff は店舗端末のときだけ名前・表示用の印・有効可否のみを返しメールや権限情報を一切含めない', async () => {
    const deviceStaffRes = await callApi('/api/staff?lineAccountId=account-shibuya', {
      bearer: 'lh_store_device',
    });
    expect(deviceStaffRes.status).toBe(200);
    const deviceStaffText = await deviceStaffRes.text();
    expect(deviceStaffText).not.toContain('@example.test');
    expect(deviceStaffText).not.toContain('email');
    expect(deviceStaffText).not.toContain('permissionKeys');
    expect(deviceStaffText).not.toContain('permissionViewKeys');
    expect(deviceStaffText).not.toContain('permissionScope');
    expect(deviceStaffText).not.toContain('roleBundle');
    expect(deviceStaffText).not.toContain('notificationPreferences');
    expect(deviceStaffText).not.toContain('twoFactorEnabled');

    const deviceStaffJson = JSON.parse(deviceStaffText) as {
      success: boolean;
      data: Array<Record<string, unknown>>;
    };
    expect(deviceStaffJson.success).toBe(true);
    expect(deviceStaffJson.data.length).toBeGreaterThanOrEqual(3);
    for (const row of deviceStaffJson.data) {
      expect(Object.keys(row).sort()).toEqual(['id', 'isActive', 'isStoreDevice', 'name']);
    }
    const selfRow = deviceStaffJson.data.find((row) => row.id === 'staff-store-device');
    const normalRow = deviceStaffJson.data.find((row) => row.id === 'staff-normal');
    expect(selfRow).toEqual({
      id: 'staff-store-device',
      name: '見本 staff-store-device',
      isActive: true,
      isStoreDevice: true,
    });
    expect(normalRow).toEqual({
      id: 'staff-normal',
      name: '見本 staff-normal',
      isActive: true,
      isStoreDevice: false,
    });

    // lineAccountId 未指定や担当外の店舗指定は店舗端末では通さない
    insertStaff({
      id: 'staff-allscope-device',
      token: 'lh_allscope_device',
      role: 'admin',
      permissionKeys: [STORE_DEVICE_PERMISSION_KEY],
      accountScope: 'all',
      scopedAccountIds: [],
    });
    expect((await callApi('/api/staff', { bearer: 'lh_allscope_device' })).status).toBe(403);
    expect(
      (await callApi('/api/staff?lineAccountId=account-ebisu', { bearer: 'lh_store_device' })).status,
    ).toBe(403);

    // 印のないスタッフは従来どおりメールアドレス（本人実値・他人伏せ字）や権限項目を含む応答を受け取る
    const normalStaffRes = await callApi('/api/staff?lineAccountId=account-shibuya', {
      bearer: 'lh_staff_normal',
    });
    expect(normalStaffRes.status).toBe(200);
    const normalStaffJson = (await normalStaffRes.json()) as {
      data: Array<Record<string, unknown>>;
    };
    const normalSelf = normalStaffJson.data.find((row) => row.id === 'staff-normal')!;
    expect(normalSelf.email).toBe('staff-normal@example.test');
    expect(Array.isArray(normalSelf.permissionKeys)).toBe(true);
  });

  it('POST /api/auth/logout が店舗端末のBearerセッションでもCookieセッションでも必ず通りセッションを失効させる', async () => {
    const bearerSession = await issueSessionBearer('staff-store-device', 'device-logout-bearer');
    const beforeMe = await callApi('/api/staff/me', { bearer: bearerSession });
    expect(beforeMe.status).toBe(200);

    const bearerLogout = await callApi('/api/auth/logout', {
      method: 'POST',
      bearer: bearerSession,
    });
    expect(bearerLogout.status).toBe(200);
    expect(await bearerLogout.json()).toEqual({ success: true, data: null });
    expect((await callApi('/api/staff/me', { bearer: bearerSession })).status).toBe(401);

    // Cookie + CSRF セッションでのログアウトも確実に通る
    await issueSessionBearer('staff-store-device', 'device-logout-cookie');
    const cookieHeader = 'lh_admin_session=device-logout-cookie; lh_csrf=sample-csrf-token';
    const cookieMeBefore = await app.request(
      'https://admin.example.test/api/staff/me',
      { headers: { Cookie: cookieHeader, 'CF-Connecting-IP': '203.0.113.10' } },
      env,
    );
    expect(cookieMeBefore.status).toBe(200);

    const cookieLogout = await app.request(
      'https://admin.example.test/api/auth/logout',
      {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          'X-CSRF-Token': 'sample-csrf-token',
          Origin: 'https://admin.example.test',
          'CF-Connecting-IP': '203.0.113.10',
        },
      },
      env,
    );
    expect(cookieLogout.status).toBe(200);
    expect(await cookieLogout.json()).toEqual({ success: true, data: null });

    const cookieMeAfter = await app.request(
      'https://admin.example.test/api/staff/me',
      { headers: { Cookie: cookieHeader, 'CF-Connecting-IP': '203.0.113.10' } },
      env,
    );
    expect(cookieMeAfter.status).toBe(401);
  });

  it('GET /api/restaurant-test/customers/search は店舗端末に友だち情報アレルギー4状態＋読取不能を返し、印のないスタッフ応答は一切変えない', async () => {
    const allergyField = fixture.raw
      .prepare("SELECT field_id FROM friend_fixed_fields WHERE fixed_key = 'allergy'")
      .get() as { field_id: string } | undefined;
    const allergyFieldId = allergyField?.field_id ?? 'fixed-allergy';
    if (!allergyField) {
      fixture.raw
        .prepare("INSERT INTO friend_fields (id, name, field_type, sort_order) VALUES (?, 'アレルギー', 'text', 0)")
        .run(allergyFieldId);
      fixture.raw
        .prepare("INSERT INTO friend_fixed_fields (fixed_key, field_id) VALUES ('allergy', ?)")
        .run(allergyFieldId);
    }

    // 1. 内容あり（えび・そば） 2. なし 3. 未回答（友だち登録あり・値なし） 4. 登録なし（予約にline_uidだけありfriends行なし）
    fixture.raw
      .prepare(
        `INSERT INTO friends (id, line_account_id, line_user_id, display_name, is_following)
         VALUES
         ('friend-present', 'account-shibuya', 'U-allergy-present', '見本 海老原', 1),
         ('friend-none', 'account-shibuya', 'U-allergy-none', '見本 木村', 1),
         ('friend-unanswered', 'account-shibuya', 'U-allergy-empty', '見本 斎藤', 1)`,
      )
      .run();
    fixture.raw
      .prepare(
        `INSERT INTO friend_field_values (friend_id, field_id, value)
         VALUES
         ('friend-present', ?, '["えび","そば"]'),
         ('friend-none', ?, 'なし')`,
      )
      .run(allergyFieldId, allergyFieldId);
    fixture.raw
      .prepare(
        `INSERT INTO rt_reservations
         (id, store_id, source, customer_name, customer_phone, line_uid, guest_count, starts_at, ends_at, status)
         VALUES
         ('res-c-present', 'store-shibuya', 'phone', '見本 海老原', '09011119012', 'U-allergy-present', 2, '2026-10-02T09:00:00.000Z', '2026-10-02T11:00:00.000Z', 'confirmed'),
         ('res-c-none', 'store-shibuya', 'phone', '見本 木村', '09022229012', 'U-allergy-none', 2, '2026-10-02T09:00:00.000Z', '2026-10-02T11:00:00.000Z', 'confirmed'),
         ('res-c-empty', 'store-shibuya', 'phone', '見本 斎藤', '09033339012', 'U-allergy-empty', 2, '2026-10-02T09:00:00.000Z', '2026-10-02T11:00:00.000Z', 'confirmed'),
         ('res-c-unreg', 'store-shibuya', 'phone', '見本 未登録', '09044449012', 'U-not-in-friends', 2, '2026-10-02T09:00:00.000Z', '2026-10-02T11:00:00.000Z', 'confirmed')`,
      )
      .run();

    // 店舗端末での検索：友だちアレルギー状態が正確に分類され、電話番号は伏せ字になる
    const deviceRes = await callApi(
      '/api/restaurant-test/customers/search?account_id=account-shibuya&storeId=store-shibuya&q=9012',
      { bearer: 'lh_store_device' },
    );
    expect(deviceRes.status).toBe(200);
    const deviceJson = (await deviceRes.json()) as {
      success: boolean;
      data: Array<{
        name: string;
        phone: string | null;
        lineUid: string | null;
        friendAllergyState?: string;
        friendAllergyValues?: string[];
      }>;
    };
    expect(deviceJson.success).toBe(true);
    const byUid = new Map(deviceJson.data.map((item) => [item.lineUid, item]));
    expect(byUid.get('U-allergy-present')).toMatchObject({
      friendAllergyState: 'present',
      friendAllergyValues: ['えび', 'そば'],
      phone: '090-****-9012',
    });
    expect(byUid.get('U-allergy-none')).toMatchObject({
      friendAllergyState: 'none',
      friendAllergyValues: [],
      phone: '090-****-9012',
    });
    expect(byUid.get('U-allergy-empty')).toMatchObject({
      friendAllergyState: 'unanswered',
      friendAllergyValues: [],
      phone: '090-****-9012',
    });
    expect(byUid.get('U-not-in-friends')).toMatchObject({
      friendAllergyState: 'not_registered',
      friendAllergyValues: [],
      phone: '090-****-9012',
    });

    // 印のない通常スタッフの応答には friendAllergyState / friendAllergyValues を一切足さない
    const normalRes = await callApi(
      '/api/restaurant-test/customers/search?account_id=account-shibuya&storeId=store-shibuya&q=9012',
      { bearer: 'lh_staff_normal' },
    );
    expect(normalRes.status).toBe(200);
    const normalJson = (await normalRes.json()) as {
      data: Array<Record<string, unknown>>;
    };
    for (const row of normalJson.data) {
      expect(Object.keys(row).sort()).toEqual(['lineUid', 'name', 'phone']);
    }

    // 結合卓（join_group）も POST /api/restaurant-test/reservations/manual が受け付けることを確かめる
    fixture.raw
      .prepare("UPDATE rt_tables SET max_capacity = 2, join_group = 'A' WHERE id = 'table-t2'")
      .run();
    fixture.raw
      .prepare("UPDATE rt_tables SET max_capacity = 4, join_group = 'A' WHERE id = 'table-t3'")
      .run();
    const joinedCreate = await callApi(
      '/api/restaurant-test/reservations/manual?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: {
          storeId: 'store-shibuya',
          source: 'phone',
          customerName: '見本 結合予約',
          customerPhone: '09055556666',
          guestCount: 6,
          startsAt: '2026-10-03T09:00:00.000Z',
          endsAt: '2026-10-03T11:00:00.000Z',
          tableId: 'table-t2',
        },
      },
    );
    expect(joinedCreate.status).toBe(201);
    const joinedConflict = await callApi(
      '/api/restaurant-test/reservations/manual?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: {
          storeId: 'store-shibuya',
          source: 'phone',
          customerName: '見本 競合予約',
          customerPhone: '09077778888',
          guestCount: 6,
          startsAt: '2026-10-03T09:00:00.000Z',
          endsAt: '2026-10-03T11:00:00.000Z',
          tableId: 'table-t2',
        },
      },
    );
    expect(joinedConflict.status).toBe(409);
  });
});

describe('段3：担当切替検証・16時間/翌朝4時JST期限・電話番号伏せ字化と監査付き10秒表示', () => {
  it('担当の切替と予約更新は毎回サーバーで店舗の有効な人間スタッフかを検証し、権限を増やさず、端末アカウントと担当の両方を監査に残す', async () => {
    insertStaff({
      id: 'staff-ebisu-only',
      token: 'lh_ebisu_only',
      role: 'staff',
      permissionKeys: ['/restaurant-test/reservations'],
      accountScope: 'accounts',
      scopedAccountIds: ['account-ebisu'],
    });
    insertStaff({
      id: 'staff-inactive',
      token: 'lh_inactive',
      role: 'staff',
      permissionKeys: ['/restaurant-test/reservations'],
      accountScope: 'accounts',
      scopedAccountIds: ['account-shibuya'],
    });
    fixture.raw.prepare('UPDATE staff_members SET is_active = 0 WHERE id = ?').run('staff-inactive');

    // 1. 担当切替検証口：有効な自店スタッフは通り、監査に記録される
    const okVerify = await callApi(
      '/api/restaurant-test/reservations/operator-verify?account_id=account-shibuya&storeId=store-shibuya&operatorStaffId=staff-normal',
      { bearer: 'lh_store_device' },
    );
    expect(okVerify.status).toBe(200);
    expect(await okVerify.json()).toEqual({
      success: true,
      data: {
        operator: {
          id: 'staff-normal',
          name: '見本 staff-normal',
          storeId: 'store-shibuya',
        },
      },
    });

    // 無効スタッフ・他店スタッフ・端末アカウント自身・空はすべて拒否
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/operator-verify?account_id=account-shibuya&storeId=store-shibuya&operatorStaffId=',
          { bearer: 'lh_store_device' },
        )
      ).status,
    ).toBe(400);
    for (const badId of ['staff-inactive', 'staff-ebisu-only', 'staff-store-device', 'unknown-staff']) {
      const badRes = await callApi(
        `/api/restaurant-test/reservations/operator-verify?account_id=account-shibuya&storeId=store-shibuya&operatorStaffId=${badId}`,
        { bearer: 'lh_store_device' },
      );
      expect(badRes.status, badId).toBe(403);
    }

    // 2. 担当未選択での予約更新は 400 で止める
    const noOpMutation = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_store_device',
        body: { expectedVersion: 2, staffMemo: '担当なしメモ' },
      },
    );
    expect(noOpMutation.status).toBe(400);
    const noOpBody = (await noOpMutation.json()) as {
      success: boolean;
      code?: string;
      error?: string | { code?: string; message?: string };
    };
    const noOpCode =
      typeof noOpBody.error === 'object' && noOpBody.error !== null
        ? noOpBody.error.code
        : noOpBody.code;
    expect(noOpCode).toBe('STORE_DEVICE_OPERATOR_REQUIRED');

    // 3. owner を担当に選んでも権限は一切増えない（delivery・設定は403のまま、閲覧のみ端末も更新403のまま）
    const ownerAsOpDelivery = await callApi(
      '/api/restaurant-test/delivery/orders?account_id=account-shibuya',
      {
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'owner-sample' },
      },
    );
    expect(ownerAsOpDelivery.status).toBe(403);

    insertStaff({
      id: 'staff-readonly-device',
      token: 'lh_readonly_device',
      role: 'staff',
      accessLevel: 'read_only',
      permissionKeys: [],
      viewPermissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
      accountScope: 'accounts',
      scopedAccountIds: ['account-shibuya'],
    });
    const readOnlyWithOwnerOp = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_readonly_device',
        headers: { 'X-Store-Device-Operator-Id': 'owner-sample' },
        body: { expectedVersion: 2, staffMemo: '権限昇格テスト' },
      },
    );
    expect(readOnlyWithOwnerOp.status).toBe(403);

    // 4. 有効な担当を選んで更新すると通り、途中で無効化された瞬間に次の更新が 403 で止まる
    const validPatch = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: { expectedVersion: 2, guestCount: 3 },
      },
    );
    expect(validPatch.status).toBe(200);

    // audit_events に端末アカウント（actor_principal_id）と担当（after_json）の両方が残っていることを検証
    const auditRow = fixture.raw
      .prepare(
        `SELECT actor_principal_id, action, after_json
         FROM audit_events
         WHERE actor_principal_id = 'staff-store-device'
           AND action LIKE 'api.patch.%'
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get() as { actor_principal_id: string; action: string; after_json: string } | undefined;
    expect(auditRow).toBeTruthy();
    expect(auditRow!.actor_principal_id).toBe('staff-store-device');
    expect(JSON.parse(auditRow!.after_json)).toEqual({
      storeDeviceAccountId: 'staff-store-device',
      operatorStaffId: 'staff-normal',
      operatorStaffName: '見本 staff-normal',
    });

    // 途中で担当者を無効化すると次の操作が即座に 403 になる
    fixture.raw.prepare('UPDATE staff_members SET is_active = 0 WHERE id = ?').run('staff-normal');
    const afterDeactivated = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: { expectedVersion: 3, guestCount: 4 },
      },
    );
    expect(afterDeactivated.status).toBe(403);
  });

  it('生の電話番号は一覧・日別・詳細・更新応答に一切出さず、PATCHで未指定なら既存番号を保ち、10秒表示口は監査確定後だけ生番号を返す', async () => {
    // snapshot・day・board・詳細すべてで生番号 09012345678 / 09087654321 が一切返らない
    for (const path of [
      '/api/restaurant-test/snapshot?account_id=account-shibuya',
      '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
      '/api/restaurant-test/board?account_id=account-shibuya&storeId=store-shibuya&from=2026-10-01T00:00:00.000Z&to=2026-10-02T00:00:00.000Z',
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
    ]) {
      const res = await callApi(path, { bearer: 'lh_store_device' });
      expect(res.status, path).toBe(200);
      const bodyText = await res.text();
      expect(bodyText, path).not.toContain('09012345678');
      expect(bodyText, path).not.toContain('090-1234-5678');
      expect(bodyText, path).not.toContain('09087654321');
      expect(bodyText, path).not.toContain('090-8765-4321');
      expect(bodyText, path).toContain('090-****-4321');
    }

    // PATCH（内容を直す）で customerPhone を送らなければ既存の生電話番号が消えずに保持される
    const patchWithoutPhone = await callApi(
      '/api/restaurant-test/reservations/res-active?account_id=account-shibuya',
      {
        method: 'PATCH',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: { expectedVersion: 2, customerName: '見本 佐藤（更新）' },
      },
    );
    expect(patchWithoutPhone.status).toBe(200);
    const patchText = await patchWithoutPhone.text();
    expect(patchText).not.toContain('09087654321');
    expect(
      fixture.raw
        .prepare('SELECT customer_phone FROM rt_reservations WHERE id = ?')
        .get('res-active'),
    ).toEqual({ customer_phone: '09087654321' });

    // 10秒表示口：担当未選択は 400、他店は 403/404
    expect(
      (
        await callApi(
          '/api/restaurant-test/reservations/res-active/reveal-phone?account_id=account-shibuya',
          { method: 'POST', bearer: 'lh_store_device', body: {} },
        )
      ).status,
    ).toBe(400);
    expect(
      [403, 404].includes(
        (
          await callApi(
            '/api/restaurant-test/reservations/res-ebisu/reveal-phone?account_id=account-shibuya',
            {
              method: 'POST',
              bearer: 'lh_store_device',
              headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
              body: {},
            },
          )
        ).status,
      ),
    ).toBe(true);

    // 正しい店舗＋有効な担当者で押した時だけ生番号＋10秒を返し、audit_events に端末＋担当の両方が残る
    const revealRes = await callApi(
      '/api/restaurant-test/reservations/res-active/reveal-phone?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: {},
      },
    );
    expect(revealRes.status).toBe(200);
    expect(await revealRes.json()).toEqual({
      success: true,
      data: { customerPhone: '09087654321', expiresInSeconds: 10 },
    });

    const revealAudit = fixture.raw
      .prepare(
        `SELECT actor_principal_id, action, target_id, after_json
         FROM audit_events
         WHERE action = 'restaurant_reservation.phone_reveal'
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get() as { actor_principal_id: string; action: string; target_id: string; after_json: string } | undefined;
    expect(revealAudit).toBeTruthy();
    expect(revealAudit!.actor_principal_id).toBe('staff-store-device');
    expect(revealAudit!.target_id).toBe('res-active');
    expect(JSON.parse(revealAudit!.after_json)).toMatchObject({
      storeId: 'store-shibuya',
      reservationId: 'res-active',
      expiresInSeconds: 10,
      storeDeviceAccountId: 'staff-store-device',
      operatorStaffId: 'staff-normal',
      operatorStaffName: '見本 staff-normal',
    });

    // 監査テーブルへの書き込みが失敗した時は fail-closed（503）で生番号を決して返さない
    fixture.raw.exec(
      `CREATE TRIGGER fail_phone_reveal_audit BEFORE INSERT ON audit_events
       WHEN NEW.action = 'restaurant_reservation.phone_reveal'
       BEGIN SELECT RAISE(ABORT, 'audit_unavailable'); END;`,
    );
    const failedReveal = await callApi(
      '/api/restaurant-test/reservations/res-active/reveal-phone?account_id=account-shibuya',
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'staff-normal' },
        body: {},
      },
    );
    expect(failedReveal.status).toBe(503);
    expect(await failedReveal.text()).not.toContain('09087654321');
    fixture.raw.exec('DROP TRIGGER fail_phone_reveal_audit;');
  });

  it('店舗端末の16時間期限と翌朝4時（JST）失効をサーバー時計で強制し（4時直前・日付またぎ・PC時計ずれ）、印のない8時間・7日間は変えない', async () => {
    // ケース1：朝4時直前（2026-10-01 03:55:00 JST = 2026-09-30T18:55:00.000Z）にログイン
    const pre4amLogin = new Date('2026-10-01T03:55:00+09:00');
    vi.setSystemTime(pre4amLogin);
    const pre4amHash = await sha256Hex('tok-pre-4am');
    await createAdminSession(
      fixture.db,
      pre4amHash,
      'staff-store-device',
      new Date(pre4amLogin.getTime() + 7 * 24 * 3600_000).toISOString(),
    );
    // 03:59:59 JST は有効
    vi.setSystemTime(new Date('2026-10-01T03:59:59+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-pre-4am' })).status).toBe(200);
    // 04:00:00 JST ちょうどで失効（クライアントの Date ヘッダが過去の 03:56 JST にずれていてもサーバー時計で 401）
    vi.setSystemTime(new Date('2026-10-01T04:00:00+09:00'));
    const skewedClientRes = await callApi('/api/staff/me', {
      bearer: 'lh_session:tok-pre-4am',
      headers: { Date: new Date('2026-10-01T03:56:00+09:00').toUTCString() },
    });
    expect(skewedClientRes.status).toBe(401);

    // ケース2：夜（2026-10-01 21:00:00 JST）にログインし日付をまたぐ -> 00:30・03:59 JST は有効、翌朝 04:00 JST で失効
    const nightLogin = new Date('2026-10-01T21:00:00+09:00');
    vi.setSystemTime(nightLogin);
    await createAdminSession(
      fixture.db,
      await sha256Hex('tok-cross-midnight'),
      'staff-store-device',
      new Date(nightLogin.getTime() + 16 * 3600_000).toISOString(),
    );
    vi.setSystemTime(new Date('2026-10-02T00:30:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-cross-midnight' })).status).toBe(200);
    vi.setSystemTime(new Date('2026-10-02T03:59:59+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-cross-midnight' })).status).toBe(200);
    vi.setSystemTime(new Date('2026-10-02T04:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-cross-midnight' })).status).toBe(401);

    // ケース3：朝（2026-10-02 08:00:00 JST）にログイン -> 翌朝4時より早い16時間後（24:00 = 翌00:00 JST）で失効
    const morningLogin = new Date('2026-10-02T08:00:00+09:00');
    vi.setSystemTime(morningLogin);
    await createAdminSession(
      fixture.db,
      await sha256Hex('tok-16h-cap'),
      'staff-store-device',
      new Date(morningLogin.getTime() + 24 * 3600_000).toISOString(),
    );
    vi.setSystemTime(new Date('2026-10-02T23:59:59+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-16h-cap' })).status).toBe(200);
    vi.setSystemTime(new Date('2026-10-03T00:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-16h-cap' })).status).toBe(401);

    // ケース4：印のない通常スタッフの 8時間 / 7日間セッションは朝4時JSTをまたいでも16時間を超えても一切失効しない
    const normalLogin = new Date('2026-10-03T01:00:00+09:00');
    vi.setSystemTime(normalLogin);
    await createAdminSession(
      fixture.db,
      await sha256Hex('tok-normal-8h'),
      'staff-normal',
      new Date(normalLogin.getTime() + 8 * 3600_000).toISOString(),
    );
    await createAdminSession(
      fixture.db,
      await sha256Hex('tok-normal-7d'),
      'staff-normal',
      new Date(normalLogin.getTime() + 7 * 24 * 3600_000).toISOString(),
    );
    // 朝4時JSTを過ぎた 06:00 JST でも 8h・7d ともに有効
    vi.setSystemTime(new Date('2026-10-03T06:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-8h' })).status).toBe(200);
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-7d' })).status).toBe(200);
    // 3日後（72時間後）でも 7d セッションは有効、8h セッションは通常どおり 8h で失効
    vi.setSystemTime(new Date('2026-10-06T01:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-8h' })).status).toBe(401);
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-7d' })).status).toBe(200);
  });
});
