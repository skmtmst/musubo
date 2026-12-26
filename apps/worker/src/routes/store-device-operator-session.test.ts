import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORE_DEVICE_PERMISSION_KEY } from '@line-crm/shared';
import { createAdminSession } from '@line-crm/db';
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
       ('table-ebisu', 'store-ebisu', NULL, 'E1', '恵比寿卓', 'table', 1, 4, 80, 80, 100, 80, 'rectangle', 1)`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_menu_items (id, store_id, kind, name, price, tax_mode, duration_minutes, allergens_json, service_periods_json, status)
       VALUES ('course-deer', 'store-shibuya', 'course', '見本 季節コース', 8800, 'tax_included', 120, '["えび","乳"]', '["dinner"]', 'active')`,
    )
    .run();

  const snapshotJson = JSON.stringify({
    allergy: 'えび',
    courseId: 'course-deer',
    courseAllergens: ['えび', '乳'],
    price: 8800,
    unitPrice: 8800,
    capturedAt: '2026-10-01T01:00:00.000Z',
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
  externalFetch = vi.fn(
    async () => new Response(JSON.stringify({ success: true, messageId: 'mail-1' }), { status: 200 }),
  );
  vi.stubGlobal('fetch', externalFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fixture.raw.close();
});

describe('店舗端末の担当切替検証・16時間および翌朝4時JST期限・電話番号伏せ字化と監査付き10秒表示', () => {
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
    for (const path of [
      '/api/restaurant-test/reservations/ledger?account_id=account-shibuya',
      '/api/restaurant-test/reservations/day?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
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
    // 朝4時直前（03:55 JST）のログインは 04:00 JST ちょうどで失効する
    const pre4amLogin = new Date('2026-10-01T03:55:00+09:00');
    vi.setSystemTime(pre4amLogin);
    const pre4amHash = await sha256Hex('tok-pre-4am');
    await createAdminSession(
      fixture.db,
      pre4amHash,
      'staff-store-device',
      new Date(pre4amLogin.getTime() + 7 * 24 * 3600_000).toISOString(),
    );
    vi.setSystemTime(new Date('2026-10-01T03:59:59+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-pre-4am' })).status).toBe(200);
    // クライアント側の Date ヘッダが過去の 03:56 JST にずれていてもサーバー時計で 401
    vi.setSystemTime(new Date('2026-10-01T04:00:00+09:00'));
    const skewedClientRes = await callApi('/api/staff/me', {
      bearer: 'lh_session:tok-pre-4am',
      headers: { Date: new Date('2026-10-01T03:56:00+09:00').toUTCString() },
    });
    expect(skewedClientRes.status).toBe(401);

    // 夜のログインで操作を続けて日付をまたいでも 00:30・03:59 JST は有効、翌朝 04:00 JST で必ず失効する
    const nightLogin = new Date('2026-10-01T21:00:00+09:00');
    vi.setSystemTime(nightLogin);
    await createAdminSession(
      fixture.db,
      await sha256Hex('tok-cross-midnight'),
      'staff-store-device',
      new Date(nightLogin.getTime() + 16 * 3600_000).toISOString(),
    );
    for (let elapsedMin = 25; elapsedMin <= 210; elapsedMin += 25) {
      vi.setSystemTime(new Date(nightLogin.getTime() + elapsedMin * 60_000));
      expect(
        (
          await callApi('/api/restaurant-test/reservations/res-active?account_id=account-shibuya', {
            bearer: 'lh_session:tok-cross-midnight',
          })
        ).status,
      ).toBe(200);
    }
    vi.setSystemTime(new Date('2026-10-02T00:30:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-cross-midnight' })).status).toBe(200);
    for (let t = Date.parse('2026-10-02T00:45:00+09:00'); t < Date.parse('2026-10-02T03:59:59+09:00'); t += 25 * 60_000) {
      vi.setSystemTime(new Date(t));
      expect(
        (
          await callApi('/api/restaurant-test/reservations/res-active?account_id=account-shibuya', {
            bearer: 'lh_session:tok-cross-midnight',
          })
        ).status,
      ).toBe(200);
    }
    vi.setSystemTime(new Date('2026-10-02T03:59:59+09:00'));
    expect(
      (
        await callApi('/api/restaurant-test/reservations/res-active?account_id=account-shibuya', {
          bearer: 'lh_session:tok-cross-midnight',
        })
      ).status,
    ).toBe(200);
    vi.setSystemTime(new Date('2026-10-02T04:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-cross-midnight' })).status).toBe(401);

    // 朝8時のログインは操作を続けても翌朝4時より先に到達する16時間後（深夜0時 JST）で失効する
    const morningLogin = new Date('2026-10-02T08:00:00+09:00');
    vi.setSystemTime(morningLogin);
    await createAdminSession(
      fixture.db,
      await sha256Hex('tok-16h-cap'),
      'staff-store-device',
      new Date(morningLogin.getTime() + 24 * 3600_000).toISOString(),
    );
    for (let elapsedMin = 25; elapsedMin < 16 * 60; elapsedMin += 25) {
      vi.setSystemTime(new Date(morningLogin.getTime() + elapsedMin * 60_000));
      expect(
        (
          await callApi('/api/restaurant-test/reservations/res-active?account_id=account-shibuya', {
            bearer: 'lh_session:tok-16h-cap',
          })
        ).status,
      ).toBe(200);
    }
    vi.setSystemTime(new Date('2026-10-02T23:59:59+09:00'));
    expect(
      (
        await callApi('/api/restaurant-test/reservations/res-active?account_id=account-shibuya', {
          bearer: 'lh_session:tok-16h-cap',
        })
      ).status,
    ).toBe(200);
    vi.setSystemTime(new Date('2026-10-03T00:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-16h-cap' })).status).toBe(401);

    // 印のない通常スタッフの 8時間 / 7日間セッションは朝4時JSTをまたいでも16時間を超えても維持される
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
    vi.setSystemTime(new Date('2026-10-03T06:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-8h' })).status).toBe(200);
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-7d' })).status).toBe(200);
    vi.setSystemTime(new Date('2026-10-06T01:00:00+09:00'));
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-8h' })).status).toBe(401);
    expect((await callApi('/api/staff/me', { bearer: 'lh_session:tok-normal-7d' })).status).toBe(200);
  });
});
