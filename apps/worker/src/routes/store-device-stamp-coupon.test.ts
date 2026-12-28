import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORE_DEVICE_CHECKOUT_CANCEL_POLICY,
  STORE_DEVICE_PERMISSION_KEY,
  canStoreDeviceCancelCheckoutOperation,
} from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { app } from '../index.js';
import { saveStampCard, grantStamps, reverseStampEntry } from '../services/visit-stamps.js';
import { saveGroupCard, saveStoreRules } from '../services/visit-stamp-group.js';
import { STAMP_MILESTONE_CONTRACT } from '../services/visit-stamp-api-contract.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_TENANT_ID = '00000000-0000-4000-8000-000000000002';
const NOW = new Date('2026-10-01T09:15:00.000Z');

const COUPON_ONCE = '11111111-1111-4111-8111-111111111111';
const COUPON_MULTI = '22222222-2222-4222-8222-222222222222';
const COUPON_EBISU = '33333333-3333-4333-8333-333333333333';

let fixture: SqliteD1;
let env: Env['Bindings'];
let shibuyaCardId: string;
let ebisuOnlyCardId: string;

function insertStaff(options: {
  id: string;
  name?: string;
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
      options.name ?? `見本 ${options.id}`,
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

async function seedCheckoutEnvironment(db: SqliteD1): Promise<void> {
  const columns = db.raw.prepare('PRAGMA table_info(rt_reservations)').all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === 'allergies_json')) {
    db.raw.exec(
      'ALTER TABLE rt_reservations ADD COLUMN allergies_json TEXT CHECK(allergies_json IS NULL OR json_valid(allergies_json));',
    );
  }
  db.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT_ID);
  db.raw
    .prepare(`INSERT OR IGNORE INTO tenants (id, name, status, feature_packs) VALUES (?, '別会社見本', 'active', '["restaurant"]')`)
    .run(OTHER_TENANT_ID);

  for (const [id, channel, name, liffId, tenant] of [
    ['account-shibuya', 'ch-shibuya', '見本 渋谷店', 'liff-shibuya', TENANT_ID],
    ['account-ebisu', 'ch-ebisu', '見本 恵比寿店', 'liff-ebisu', TENANT_ID],
    ['account-other', 'ch-other', '別会社 店舗', 'liff-other', OTHER_TENANT_ID],
  ] as const) {
    db.raw
      .prepare(
        `INSERT INTO line_accounts
         (id, channel_id, name, channel_access_token, channel_secret, liff_id, is_active, tenant_id)
         VALUES (?, ?, ?, 'sample-token', 'sample-secret', ?, 1, ?)`,
      )
      .run(id, channel, name, liffId, tenant);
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
    .prepare(
      `INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id, timezone)
       VALUES
       ('store-shibuya', 'org-sample', '見本 渋谷店', 'SHIBUYA', '東京', 24, 'active', 'account-shibuya', 'Asia/Tokyo'),
       ('store-ebisu', 'org-sample', '見本 恵比寿店', 'EBISU', '東京', 16, 'active', 'account-ebisu', 'Asia/Tokyo')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO rt_tables (id, store_id, code, label, seat_type, min_capacity, max_capacity, floor_x, floor_y, is_active)
       VALUES ('table-t4', 'store-shibuya', 'T4', 'T4 4人卓', 'table', 1, 4, 80, 80, 1)`,
    )
    .run();

  // 友だち（統合会員 user_id='unified-yamada' で渋谷店・恵比寿店の両方に存在）
  db.raw
    .prepare(
      `INSERT INTO friends (id, line_account_id, line_user_id, user_id, display_name, is_following)
       VALUES
       ('friend-yamada', 'account-shibuya', 'U_YAMADA', 'unified-yamada', '山田 見本', 1),
       ('friend-sato', 'account-shibuya', 'U_SATO', NULL, '佐藤 見本', 1),
       ('friend-yamada-ebisu', 'account-ebisu', 'U_YAMADA_E', 'unified-yamada', '山田 恵比寿', 1),
       ('friend-ebisu-only', 'account-ebisu', 'U_EBISU', NULL, '恵比寿 限定', 1)`,
    )
    .run();

  db.raw
    .prepare(
      `INSERT INTO rt_reservations
       (id, store_id, source, customer_name, customer_phone, line_uid, guest_count, starts_at, ends_at, table_id, status, customer_version)
       VALUES
       ('res-yamada', 'store-shibuya', 'line', '山田 見本', '09012345678', 'U_YAMADA', 4, '2026-10-01T10:00:00.000Z', '2026-10-01T12:00:00.000Z', 'table-t4', 'visited', 1),
       ('res-no-line', 'store-shibuya', 'phone', '電話 のみ', '09099990000', NULL, 2, '2026-10-01T10:30:00.000Z', '2026-10-01T12:30:00.000Z', NULL, 'confirmed', 1),
       ('res-ebisu', 'store-ebisu', 'line', '恵比寿 限定', '09011112222', 'U_EBISU', 2, '2026-10-01T10:00:00.000Z', '2026-10-01T12:00:00.000Z', NULL, 'visited', 1)`,
    )
    .run();

  // 来店スタンプカード（渋谷・恵比寿共通のマイルストーン方式カードと、恵比寿専用カード）
  const sharedCard = await saveStampCard(db.db, TENANT_ID, {
    name: '見本 来店スタンプ',
    accountIds: ['account-shibuya', 'account-ebisu'],
    active: true,
    expectedVersion: 0,
    rewardRule: 'milestone',
    settings: {
      mode: 'visit',
      amountUnit: 1000,
      maxPerVisit: 5,
      firstVisitBonus: 0,
      expiryMonths: 6,
      timezone: 'Asia/Tokyo',
      slotCount: 5,
      stackingOrder: 'bonus_then_multipliers',
      expiryBasis: 'last_visit',
      expiryReminder: 'none',
      completion: 'repeat',
      receiptBonus: 0,
      instructions: 'お会計時にスタッフへお声がけください',
      stampInterval: { mode: 'none' },
      multipliers: [],
      rankMultipliers: [],
      rewards: [{ id: 'reward-5', name: '季節のデザート1品', stamps: 5 }],
    },
  });
  shibuyaCardId = sharedCard.id;

  const ebisuCard = await saveStampCard(db.db, TENANT_ID, {
    name: '恵比寿限定スタンプ',
    accountIds: ['account-ebisu'],
    active: true,
    expectedVersion: 0,
    rewardRule: 'milestone',
    settings: {
      mode: 'visit',
      amountUnit: 1000,
      maxPerVisit: 5,
      firstVisitBonus: 0,
      expiryMonths: 6,
      timezone: 'Asia/Tokyo',
      slotCount: 5,
      stackingOrder: 'bonus_then_multipliers',
      expiryBasis: 'last_visit',
      expiryReminder: 'none',
      completion: 'repeat',
      receiptBonus: 0,
      instructions: '',
      stampInterval: { mode: 'none' },
      multipliers: [],
      rankMultipliers: [],
      rewards: [{ id: 'reward-e5', name: '恵比寿特典', stamps: 5 }],
    },
  });
  ebisuOnlyCardId = ebisuCard.id;

  // クーポン（渋谷1回限り・渋谷複数回・恵比寿専用）
  const basePayload = {
    description: 'お会計時に使えるクーポン',
    title: '乾杯ドリンク1杯サービス',
    couponType: 'present',
    startsAt: '2026-09-01T00:00',
    endsAt: '2026-12-31T23:59',
    oncePerFriend: true,
    instructions: 'お会計時にスタッフへご提示ください',
  };
  const multiPayload = {
    ...basePayload,
    title: 'ディナー会計 10%OFF',
    couponType: 'discount',
    discount: { mode: 'percent', percent: 10 },
    oncePerFriend: false,
    maxUsesPerFriend: 3,
  };
  for (const [id, accountId, name, payload] of [
    [COUPON_ONCE, 'account-shibuya', '乾杯ドリンク', basePayload],
    [COUPON_MULTI, 'account-shibuya', '10%OFF', multiPayload],
    [COUPON_EBISU, 'account-ebisu', '恵比寿クーポン', { ...basePayload, title: '恵比寿限定ドリンク' }],
  ] as const) {
    db.raw
      .prepare(
        `INSERT INTO broadcast_message_assets
         (id, line_account_id, kind, name, payload_json, published_version, created_at, updated_at)
         VALUES (?, ?, 'coupon', ?, ?, 1, '2026-09-01', '2026-09-01')`,
      )
      .run(id, accountId, name, JSON.stringify(payload));
  }
  db.raw
    .prepare(
      `INSERT INTO coupon_receipts
       (id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at)
       VALUES
       ('rcpt-once', 'account-shibuya', ?, 'friend-yamada', 'broadcast', '乾杯ドリンク', ?, '2026-09-15', '2026-09-15'),
       ('rcpt-multi', 'account-shibuya', ?, 'friend-yamada', 'broadcast', '10%OFF', ?, '2026-09-15', '2026-09-15'),
       ('rcpt-sato', 'account-shibuya', ?, 'friend-sato', 'broadcast', '乾杯ドリンク', ?, '2026-09-15', '2026-09-15'),
       ('rcpt-ebisu', 'account-ebisu', ?, 'friend-ebisu-only', 'broadcast', '恵比寿クーポン', ?, '2026-09-15', '2026-09-15')`,
    )
    .run(
      COUPON_ONCE,
      JSON.stringify(basePayload),
      COUPON_MULTI,
      JSON.stringify(multiPayload),
      COUPON_ONCE,
      JSON.stringify(basePayload),
      COUPON_EBISU,
      JSON.stringify({ ...basePayload, title: '恵比寿限定ドリンク' }),
    );
}

async function callApi(
  path: string,
  options: {
    method?: string;
    bearer?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<Response> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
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

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  fixture = createTestD1({ loginPolicy: 'off' });
  await seedCheckoutEnvironment(fixture);

  insertStaff({
    id: 'owner-sample',
    name: '店長 見本',
    token: 'lh_owner_sample',
    role: 'owner',
    accountScope: 'all',
    scopedAccountIds: [],
  });
  insertStaff({
    id: 'operator-takahashi',
    name: '高橋',
    token: 'lh_operator_takahashi',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations'],
    viewPermissionKeys: ['/restaurant-test/tables'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
  });
  insertStaff({
    id: 'operator-readonly',
    name: '閲覧 太郎',
    token: 'lh_operator_readonly',
    role: 'staff',
    accessLevel: 'read_only',
    permissionKeys: [],
    viewPermissionKeys: ['/restaurant-test/reservations', '/restaurant-test/tables'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
  });
  insertStaff({
    id: 'operator-ebisu',
    name: '恵比寿 担当',
    token: 'lh_operator_ebisu',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-ebisu'],
  });
  insertStaff({
    id: 'staff-store-device',
    name: '渋谷店 iPad',
    token: 'lh_store_device',
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    viewPermissionKeys: ['/restaurant-test/tables'],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
  });
  insertStaff({
    id: 'staff-store-device-readonly',
    name: '渋谷店 閲覧iPad',
    token: 'lh_store_device_readonly',
    role: 'staff',
    accessLevel: 'read_only',
    permissionKeys: [],
    viewPermissionKeys: ['/restaurant-test/reservations', '/restaurant-test/tables', STORE_DEVICE_PERMISSION_KEY],
    accountScope: 'accounts',
    scopedAccountIds: ['account-shibuya'],
  });

  env = {
    DB: fixture.db,
    API_KEY: 'lh_env_owner_key',
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    VISIT_STAMP_MILESTONE_ENABLED: 'true',
    ADMIN_PUBLIC_URL: 'https://admin.example.test',
  } as Env['Bindings'];
});

afterEach(() => {
  fixture.raw.close();
  vi.useRealTimers();
});

describe('店舗共用端末の来店スタンプ押印・クーポン消込API', () => {
  it('会計対象のお客さま取得は自店のLINE連携来店・名前・番号完全一致または下4桁だけを伏せ字で返し、他店や名簿一覧は返さない', async () => {
    const todayRes = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
      { bearer: 'lh_store_device' },
    );
    expect(todayRes.status).toBe(200);
    const todayText = await todayRes.text();
    expect(todayText).not.toContain('09012345678');
    expect(todayText).not.toContain('U_YAMADA');
    const todayBody = JSON.parse(todayText) as {
      data: Array<{ friendId: string; displayName: string; maskedPhone: string | null }>;
    };
    expect(todayBody.data).toHaveLength(1);
    expect(todayBody.data[0]).toMatchObject({
      friendId: 'friend-yamada',
      displayName: '山田 見本',
      maskedPhone: '090-****-5678',
    });

    // 末尾4桁検索はヒットし、中間3桁などの部分一致は空配列になる
    const last4Res = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&q=5678',
      { bearer: 'lh_store_device' },
    );
    expect(last4Res.status).toBe(200);
    const last4Json = (await last4Res.json()) as { data: Array<{ friendId: string }> };
    expect(last4Json.data.map((row) => row.friendId)).toEqual(['friend-yamada']);

    const partialRes = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&q=1234',
      { bearer: 'lh_store_device' },
    );
    expect(partialRes.status).toBe(200);
    expect(((await partialRes.json()) as { data: unknown[] }).data).toEqual([]);

    // 他店の店舗指定は 403/400 で遮断
    const otherStoreRes = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-ebisu&date=2026-10-01',
      { bearer: 'lh_store_device' },
    );
    expect([400, 403, 404]).toContain(otherStoreRes.status);
  });

  it('許可一覧を最小限に保ち、設定変更・全体履歴・友だち一覧・金額指定QR・取消（管理者限定設定中）はすべて403にする', async () => {
    expect(STORE_DEVICE_CHECKOUT_CANCEL_POLICY).toBe('manager_only');
    expect(canStoreDeviceCancelCheckoutOperation()).toBe(false);

    for (const [method, path, body] of [
      ['GET', '/api/friends?account_id=account-shibuya', undefined],
      ['GET', '/api/visit-stamps/entries?accountId=account-shibuya', undefined],
      ['POST', '/api/visit-stamps/cards', { name: '不正作成', accountIds: ['account-shibuya'] }],
      ['PUT', `/api/visit-stamps/cards/${shibuyaCardId}`, { name: '不正更新', accountIds: ['account-shibuya'] }],
      ['GET', `/api/visit-stamps/cards/${shibuyaCardId}/storefront-qr?accountId=account-shibuya`, undefined],
      ['POST', `/api/visit-stamps/cards/${shibuyaCardId}/storefront-qr`, { accountId: 'account-shibuya', requestId: 'r1' }],
      ['GET', '/api/visit-stamps/pins?accountId=account-shibuya', undefined],
      ['PUT', '/api/visit-stamps/pins/operator-takahashi', { accountId: 'account-shibuya', pin: '1234' }],
      ['GET', '/api/visit-stamps/paper-requests?accountId=account-shibuya', undefined],
      ['POST', `/api/visit-stamps/cards/${shibuyaCardId}/wallets/friend-yamada/revoke`, { accountId: 'account-shibuya', requestId: 'rev-1' }],
      ['POST', '/api/visit-stamps/entries/entry-1/reverse', { reason: '取消試行' }],
      ['POST', '/api/visit-stamps/visits/restaurant/res-yamada/checkout', { amount: 5000 }],
      ['GET', '/api/broadcast-message-assets?account_id=account-shibuya&kind=coupon', undefined],
      ['GET', `/api/coupons/stats?ids=${COUPON_ONCE}`, undefined],
      ['GET', `/api/coupons/${COUPON_ONCE}/redemptions`, undefined],
      ['POST', `/api/coupons/${COUPON_ONCE}/redemptions/red-1/revoke`, {}],
      ['POST', `/api/coupons/${COUPON_ONCE}/stop`, {}],
    ] as const) {
      const res = await callApi(path, {
        method,
        bearer: 'lh_store_device',
        headers: {
          'X-Store-Device-Operator-Id': 'operator-takahashi',
          'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT,
        },
        body,
      });
      expect(res.status, `${method} ${path}`).toBe(403);
      const errBody = (await res.json()) as { error?: string | { message?: string } };
      const errMsg = typeof errBody.error === 'string' ? errBody.error : errBody.error?.message;
      expect(errMsg, `${method} ${path}`).toBe('この端末ではこの機能を操作する権限がありません');
    }

    // 店員QRで会計金額（amount）を渡した場合は店舗端末では 403
    const amountQrRes = await callApi(`/api/visit-stamps/cards/${shibuyaCardId}/staff-qr`, {
      method: 'POST',
      bearer: 'lh_store_device',
      headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
      body: {
        accountId: 'account-shibuya',
        requestId: 'qr-amount-1',
        sessionId: 'sess-amount-1',
        amount: 3000,
      },
    });
    expect(amountQrRes.status).toBe(403);

    // 通常のスタッフ（store.device 印なし・/visit-stamps 権限なし）は /api/visit-stamps/cards を開けないまま維持
    const normalStaffStampRes = await callApi('/api/visit-stamps/cards', {
      bearer: 'lh_operator_takahashi',
      headers: { 'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT },
    });
    expect(normalStaffStampRes.status).toBe(403);
  });

  it('カード一覧と財布照会は自店・指定した本人の情報だけに絞り、統合会員でも他店の押印履歴や他店の友だちの財布は返さない', async () => {
    // 恵比寿店で1個押しておく
    await grantStamps(fixture.db, {
      cardId: shibuyaCardId,
      friendId: 'friend-yamada-ebisu',
      accountId: 'account-ebisu',
      count: 1,
      reason: '恵比寿来店',
      actorId: 'owner-sample',
      requestId: 'ebisu-grant-1',
      kind: 'manual',
    });

    const cardsRes = await callApi('/api/visit-stamps/cards?accountId=account-shibuya', {
      bearer: 'lh_store_device',
      headers: { 'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT },
    });
    expect(cardsRes.status).toBe(200);
    const cardsBody = (await cardsRes.json()) as {
      data: Array<{ id: string; accountIds: string[] }>;
    };
    expect(cardsBody.data.map((card) => card.id)).toEqual([shibuyaCardId]);
    expect(cardsBody.data[0]?.accountIds).toEqual(['account-shibuya']);
    expect(cardsBody.data.some((card) => card.id === ebisuOnlyCardId)).toBe(false);

    const walletRes = await callApi(
      `/api/visit-stamps/cards/${shibuyaCardId}/wallet?accountId=account-shibuya&friendId=friend-yamada`,
      {
        bearer: 'lh_store_device',
        headers: { 'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT },
      },
    );
    expect(walletRes.status).toBe(200);
    const walletBody = (await walletRes.json()) as {
      data: { entries: Array<{ accountId: string; reason: string }> };
    };
    expect(walletBody.data.entries.some((entry) => entry.accountId === 'account-ebisu')).toBe(false);

    // 他店の友だちIDを指定しても 403 で拒否される
    const crossFriendRes = await callApi(
      `/api/visit-stamps/cards/${shibuyaCardId}/wallet?accountId=account-shibuya&friendId=friend-ebisu-only`,
      {
        bearer: 'lh_store_device',
        headers: { 'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT },
      },
    );
    expect(crossFriendRes.status).toBe(403);
  });

  it('来店スタンプ押印は共通のgrantStampsを使い、空きのあるカードからの充填結果(grantedTo)・requestId冪等性・担当者必須・同一batch監査を守る', async () => {
    // 1枚目(5マス)を満杯にして2枚目へ進めた後、1枚目の1個分を管理者側で取り消して空きを作る
    await grantStamps(fixture.db, {
      cardId: shibuyaCardId,
      friendId: 'friend-yamada',
      accountId: 'account-shibuya',
      count: 4,
      reason: '初回分',
      actorId: 'owner-sample',
      requestId: 'seed-4',
      kind: 'manual',
    });
    await grantStamps(fixture.db, {
      cardId: shibuyaCardId,
      friendId: 'friend-yamada',
      accountId: 'account-shibuya',
      count: 2,
      reason: '2枚目突入分',
      actorId: 'owner-sample',
      requestId: 'seed-2',
      kind: 'manual',
    });
    const seedEntry = fixture.raw
      .prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key = 'seed-4' LIMIT 1")
      .get() as { id: string };
    await reverseStampEntry(fixture.db, seedEntry.id, TENANT_ID, 'owner-sample', '個数訂正');

    // 担当者未指定は 400
    const noOpRes = await callApi(`/api/visit-stamps/cards/${shibuyaCardId}/grants`, {
      method: 'POST',
      bearer: 'lh_store_device',
      headers: { 'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT },
      body: {
        accountId: 'account-shibuya',
        friendId: 'friend-yamada',
        count: 5,
        reason: '押し忘れ',
        requestId: 'ipad-grant-no-op',
        source: 'manual',
      },
    });
    expect(noOpRes.status).toBe(400);

    // 閲覧のみの担当者・他店の担当者は 403
    for (const badOperator of ['operator-readonly', 'operator-ebisu']) {
      const badOpRes = await callApi(`/api/visit-stamps/cards/${shibuyaCardId}/grants`, {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: {
          'X-Store-Device-Operator-Id': badOperator,
          'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT,
        },
        body: {
          accountId: 'account-shibuya',
          friendId: 'friend-yamada',
          count: 5,
          reason: '押し忘れ',
          requestId: `ipad-grant-bad-${badOperator}`,
          source: 'manual',
        },
      });
      expect(badOpRes.status).toBe(403);
    }

    // 監査テーブルへの書き込みが失敗した時はスタンプ押印自体も通さない（同一batch原子性）
    fixture.raw.exec(`
      CREATE TRIGGER abort_stamp_grant_audit
      BEFORE INSERT ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit_write_failed');
      END;
    `);
    try {
      const failedAuditRes = await callApi(`/api/visit-stamps/cards/${shibuyaCardId}/grants`, {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: {
          'X-Store-Device-Operator-Id': 'operator-takahashi',
          'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT,
        },
        body: {
          accountId: 'account-shibuya',
          friendId: 'friend-yamada',
          count: 5,
          reason: '押し忘れ',
          requestId: 'ipad-grant-atomic-fail',
          source: 'manual',
        },
      });
      expect(failedAuditRes.status).toBeGreaterThanOrEqual(500);
      const leaked = fixture.raw
        .prepare("SELECT COUNT(*) AS n FROM visit_stamp_entries WHERE idempotency_key = 'ipad-grant-atomic-fail'")
        .get() as { n: number };
      expect(leaked.n).toBe(0);
    } finally {
      fixture.raw.exec('DROP TRIGGER abort_stamp_grant_audit;');
    }

    // 同じ requestId で二度押し・再送しても1回だけ押され、1枚目の空き4個＋2枚目1個の grantedTo と担当者監査が記録される
    const [firstGrant, duplicateGrant] = await Promise.all([
      callApi(`/api/visit-stamps/cards/${shibuyaCardId}/grants`, {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: {
          'X-Store-Device-Operator-Id': 'operator-takahashi',
          'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT,
        },
        body: {
          accountId: 'account-shibuya',
          friendId: 'friend-yamada',
          count: 5,
          reason: '押し忘れ：お会計時',
          requestId: 'ipad-grant-idempotent-1',
          source: 'manual',
        },
      }),
      callApi(`/api/visit-stamps/cards/${shibuyaCardId}/grants`, {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: {
          'X-Store-Device-Operator-Id': 'operator-takahashi',
          'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT,
        },
        body: {
          accountId: 'account-shibuya',
          friendId: 'friend-yamada',
          count: 5,
          reason: '押し忘れ：お会計時',
          requestId: 'ipad-grant-idempotent-1',
          source: 'manual',
        },
      }),
    ]);
    expect([firstGrant.status, duplicateGrant.status]).toEqual([200, 200]);
    const grantBody = (await firstGrant.json()) as {
      data: {
        grantedTo?: Array<{ ordinal: number; count: number; current: boolean }>;
      };
    };
    expect(grantBody.data.grantedTo).toEqual([
      { ordinal: 1, count: 4, current: false, cardName: (fixture.raw.prepare('SELECT name FROM visit_stamp_cards WHERE id=?').get(shibuyaCardId) as {name:string}).name },
      { ordinal: 2, count: 1, current: true, cardName: (fixture.raw.prepare('SELECT name FROM visit_stamp_cards WHERE id=?').get(shibuyaCardId) as {name:string}).name },
    ]);

    const entryRows = fixture.raw
      .prepare("SELECT id, actor_id, delta FROM visit_stamp_entries WHERE idempotency_key = 'ipad-grant-idempotent-1'")
      .all() as Array<{ id: string; actor_id: string; delta: number }>;
    expect(entryRows).toEqual([{ id: expect.any(String), actor_id: 'operator-takahashi', delta: 5 }]);

    const auditRows = fixture.raw
      .prepare("SELECT actor_principal_id, after_json FROM audit_events WHERE target_id = ?")
      .all(entryRows[0]!.id) as Array<{ actor_principal_id: string; after_json: string }>;
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.actor_principal_id).toBe('staff-store-device');
    expect(JSON.parse(auditRows[0]!.after_json)).toMatchObject({
      storeDeviceAccountId: 'staff-store-device',
      operatorStaffId: 'operator-takahashi',
      operatorStaffName: '高橋',
    });
  });

  it('クーポン照会と消込は共通のlistFriendCoupons・redeemCouponを使い、自店・本人限定・requestId冪等性・担当者同一batch監査を守る', async () => {
    // 選んだ本人のクーポンだけが返り、他人のクーポンや他店のクーポンは返らない
    const listRes = await callApi(
      '/api/restaurant-test/reservations/customer-coupons?account_id=account-shibuya&storeId=store-shibuya&friendId=friend-yamada',
      { bearer: 'lh_store_device' },
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      data: { usable: Array<{ id: string; title: string }>; past: Array<{ id: string }> };
    };
    expect(listJson.data.usable.map((item) => item.id).sort()).toEqual([COUPON_ONCE, COUPON_MULTI].sort());

    // 他店の友だちを指定した場合は 404
    const crossCouponList = await callApi(
      '/api/restaurant-test/reservations/customer-coupons?account_id=account-shibuya&storeId=store-shibuya&friendId=friend-ebisu-only',
      { bearer: 'lh_store_device' },
    );
    expect(crossCouponList.status).toBe(404);

    // 担当者未指定は 400、閲覧のみ端末は 403
    const noOpUse = await callApi(
      `/api/restaurant-test/reservations/customer-coupons/${COUPON_MULTI}/use?account_id=account-shibuya`,
      {
        method: 'POST',
        bearer: 'lh_store_device',
        body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-no-op' },
      },
    );
    expect(noOpUse.status).toBe(400);

    const readOnlyDeviceUse = await callApi(
      `/api/restaurant-test/reservations/customer-coupons/${COUPON_MULTI}/use?account_id=account-shibuya`,
      {
        method: 'POST',
        bearer: 'lh_store_device_readonly',
        headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
        body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-ro' },
      },
    );
    expect(readOnlyDeviceUse.status).toBe(403);

    // 監査書き込み失敗時はクーポン消込自体もロールバックされる（同一batch原子性）
    fixture.raw.exec(`
      CREATE TRIGGER abort_coupon_use_audit
      BEFORE INSERT ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit_write_failed');
      END;
    `);
    try {
      const failedAuditUse = await callApi(
        `/api/restaurant-test/reservations/customer-coupons/${COUPON_MULTI}/use?account_id=account-shibuya`,
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
          body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-atomic-fail' },
        },
      );
      expect(failedAuditUse.status).toBeGreaterThanOrEqual(500);
      const countAfterFail = fixture.raw
        .prepare('SELECT COUNT(*) AS n FROM coupon_redemptions WHERE asset_id = ? AND friend_id = ?')
        .get(COUPON_MULTI, 'friend-yamada') as { n: number };
      expect(countAfterFail.n).toBe(0);
    } finally {
      fixture.raw.exec('DROP TRIGGER abort_coupon_use_audit;');
    }

    // 複数回使えるクーポンでも、同じ requestId の二度押し・再送は1回分しか消費しない
    const [firstUse, replayUse] = await Promise.all([
      callApi(
        `/api/restaurant-test/reservations/customer-coupons/${COUPON_MULTI}/use?account_id=account-shibuya`,
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
          body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-req-1' },
        },
      ),
      callApi(
        `/api/restaurant-test/reservations/customer-coupons/${COUPON_MULTI}/use?account_id=account-shibuya`,
        {
          method: 'POST',
          bearer: 'lh_store_device',
          headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
          body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-req-1' },
        },
      ),
    ]);
    expect([firstUse.status, replayUse.status]).toEqual([200, 200]);

    const redemptions = fixture.raw
      .prepare('SELECT id, use_number FROM coupon_redemptions WHERE asset_id = ? AND friend_id = ?')
      .all(COUPON_MULTI, 'friend-yamada') as Array<{ id: string; use_number: number }>;
    expect(redemptions).toEqual([{ id: expect.any(String), use_number: 1 }]);

    const couponAudits = fixture.raw
      .prepare('SELECT actor_principal_id, after_json FROM audit_events WHERE target_id = ?')
      .all(redemptions[0]!.id) as Array<{ actor_principal_id: string; after_json: string }>;
    expect(couponAudits).toHaveLength(1);
    expect(JSON.parse(couponAudits[0]!.after_json)).toMatchObject({
      storeDeviceAccountId: 'staff-store-device',
      operatorStaffId: 'operator-takahashi',
      operatorStaffName: '高橋',
    });

    // 1回限りのクーポンを使った後は、別の requestId で再度使うと 409 で拒否され、他人の同じクーポンは影響を受けない
    const onceUse = await callApi(
      `/api/restaurant-test/reservations/customer-coupons/${COUPON_ONCE}/use?account_id=account-shibuya`,
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
        body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-once-1' },
      },
    );
    expect(onceUse.status).toBe(200);
    expect(((await onceUse.json()) as { data: { message: string } }).data.message).toBe(
      'クーポンの使用を記録しました',
    );

    const onceAgain = await callApi(
      `/api/restaurant-test/reservations/customer-coupons/${COUPON_ONCE}/use?account_id=account-shibuya`,
      {
        method: 'POST',
        bearer: 'lh_store_device',
        headers: { 'X-Store-Device-Operator-Id': 'operator-takahashi' },
        body: { storeId: 'store-shibuya', friendId: 'friend-yamada', requestId: 'cpn-once-2' },
      },
    );
    expect(onceAgain.status).toBe(409);

    const satoCoupons = await callApi(
      '/api/restaurant-test/reservations/customer-coupons?account_id=account-shibuya&storeId=store-shibuya&friendId=friend-sato',
      { bearer: 'lh_store_device' },
    );
    expect(satoCoupons.status).toBe(200);
    expect(
      ((await satoCoupons.json()) as { data: { usable: Array<{ id: string }> } }).data.usable.map((c) => c.id),
    ).toEqual([COUPON_ONCE]);
  });

  it('会計対象のお客さま検索(10分60回)・日付一覧(10分120回)の回数制限と、発行カード履歴(/issues)の本人店舗確認(stampFriend)を強制する', async () => {
    // 1. 発行カード履歴 (/issues) は cursor 検査等の奥の処理に入る前に入口の stampFriend で即座に 403 拒否する
    for (const query of [
      'accountId=account-shibuya&friendId=friend-yamada-ebisu',
      'accountId=account-shibuya&friendId=friend-ebisu-only',
      'accountId=account-shibuya&friendId=friend-yamada-ebisu&cursor=invalid',
    ] as const) {
      const issuesRes = await callApi(`/api/visit-stamps/cards/${shibuyaCardId}/issues?${query}`, {
        bearer: 'lh_store_device',
        headers: { 'X-Visit-Stamp-Contract': STAMP_MILESTONE_CONTRACT },
      });
      expect(issuesRes.status, query).toBe(403);
      const errBody = (await issuesRes.json()) as { error?: string | { message?: string } };
      const errMsg = typeof errBody.error === 'string' ? errBody.error : errBody.error?.message;
      expect(errMsg, query).toBe('カードとお客さまの店舗が一致しません');
    }

    // 2. 会計対象の検索 (q=...) は10分60回まで許可し、61回目で 429 になり既存の customers/search と同じ鍵を共有する
    for (let i = 1; i <= 60; i++) {
      const res = await callApi(
        '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&q=山田',
        { bearer: 'lh_store_device' },
      );
      expect(res.status, `q search #${i}`).toBe(200);
    }
    const qBlocked = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&q=山田',
      { bearer: 'lh_store_device' },
    );
    expect(qBlocked.status).toBe(429);
    expect(Number(qBlocked.headers.get('Retry-After'))).toBeGreaterThan(0);
    const qBlockedBody = (await qBlocked.json()) as {
      code?: string;
      error?: string | { code?: string; message?: string };
    };
    const qBlockedCode =
      qBlockedBody.code ?? (typeof qBlockedBody.error === 'object' ? qBlockedBody.error?.code : undefined);
    const qBlockedMsg =
      typeof qBlockedBody.error === 'string' ? qBlockedBody.error : qBlockedBody.error?.message ?? '';
    expect(qBlockedCode).toBe('RATE_LIMITED');
    expect(qBlockedMsg).toContain('上限');

    const sharedCustomerSearchBlocked = await callApi(
      '/api/restaurant-test/customers/search?account_id=account-shibuya&storeId=store-shibuya&q=山田',
      { bearer: 'lh_store_device' },
    );
    expect(sharedCustomerSearchBlocked.status).toBe(429);

    // 3. 日付指定の一覧 (date=...) も同じ数え方（10分120回）で制限し、日付を次々変える吸い出しを 121 回目で 429 遮断する
    for (let i = 1; i <= 120; i++) {
      const day = String(((i - 1) % 28) + 1).padStart(2, '0');
      const res = await callApi(
        `/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-${day}`,
        { bearer: 'lh_store_device' },
      );
      expect(res.status, `date list #${i}`).toBe(200);
    }
    const dateBlocked = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&date=2026-11-01',
      { bearer: 'lh_store_device' },
    );
    expect(dateBlocked.status).toBe(429);
    expect(Number(dateBlocked.headers.get('Retry-After'))).toBeGreaterThan(0);
    const dateBlockedBody = (await dateBlocked.json()) as {
      code?: string;
      error?: string | { code?: string; message?: string };
    };
    const dateBlockedMsg =
      typeof dateBlockedBody.error === 'string' ? dateBlockedBody.error : dateBlockedBody.error?.message ?? '';
    expect(dateBlockedMsg).toContain('上限');

    // 10分経過後は検索・日付一覧ともに回復する
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 60_000 + 1_000));
    const dateRecovered = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&date=2026-10-01',
      { bearer: 'lh_store_device' },
    );
    expect(dateRecovered.status).toBe(200);
    const qRecovered = await callApi(
      '/api/restaurant-test/reservations/checkout-customers?account_id=account-shibuya&storeId=store-shibuya&q=山田',
      { bearer: 'lh_store_device' },
    );
    expect(qRecovered.status).toBe(200);
  });
});

it('共通カードでもiPadは自店のルールと特典だけを表示し、統括の口を使えない', async () => {
  const settings = JSON.parse((fixture.raw.prepare('SELECT settings_json FROM visit_stamp_cards WHERE id=?').get(shibuyaCardId) as {settings_json:string}).settings_json);
  settings.rewards = [{id:'goal',name:'共通ゴール',stamps:5},{id:'other',name:'他店限定',stamps:2,accountIds:['account-ebisu']}];
  fixture.raw.prepare('DELETE FROM visit_stamp_card_accounts WHERE card_id=? AND line_account_id=?').run(shibuyaCardId,'account-ebisu');
  const card = await saveGroupCard(fixture.db,TENANT_ID,{
    name:'共通カード',active:true,expectedVersion:0,settings,
    policy:{minAmountUnit:100,maxAmountUnit:2000,allowVisitMode:true,allowStoreRewards:true,maxStampsPerVisit:10},
    stores:[{accountId:'account-shibuya',transferMode:'zero'},{accountId:'account-ebisu',transferMode:'zero'}],
  });
  await saveStoreRules(fixture.db,TENANT_ID,'account-shibuya',{
    mode:'visit',amountUnit:500,maxPerVisit:3,firstVisitBonus:0,multipliers:[],rankMultipliers:[],
    rewards:[{id:'local',name:'自店特典',stamps:2}],
  },1);
  const response=await callApi('/api/visit-stamps/cards?accountId=account-shibuya',{bearer:'lh_store_device'});
  expect(response.status).toBe(200);
  const result=await response.json() as {data:Array<{id:string,accountIds:string[],settings:{maxPerVisit:number,rewards:Array<{name:string}>}}>}
  expect(result.data).toHaveLength(1);
  expect(result.data[0]).toMatchObject({id:card.id,accountIds:['account-shibuya'],settings:{maxPerVisit:3}});
  expect(result.data[0].settings.rewards.map(r=>r.name)).toEqual(['共通ゴール','自店特典']);
  const grantOptions = {
    method:'POST',bearer:'lh_store_device',
    headers:{'X-Visit-Stamp-Contract':STAMP_MILESTONE_CONTRACT,'X-Store-Device-Operator-Id':'operator-takahashi'},
    body:{accountId:'account-shibuya',friendId:'friend-yamada',count:2,reason:'来店',requestId:'group-ipad-grant',source:'manual'},
  };
  for(let attempt=0;attempt<2;attempt++){
    const granted=await callApi(`/api/visit-stamps/cards/${card.id}/grants`,grantOptions);
    expect(granted.status).toBe(200);
  }
  await grantStamps(fixture.db,{cardId:card.id,friendId:'friend-yamada-ebisu',accountId:'account-ebisu',count:1,reason:'他店の来店',actorId:'owner-sample',requestId:'group-other-grant',kind:'manual'});
  const walletResponse=await callApi(`/api/visit-stamps/cards/${card.id}/wallet?accountId=account-shibuya&friendId=friend-yamada`,{bearer:'lh_store_device',headers:{'X-Visit-Stamp-Contract':STAMP_MILESTONE_CONTRACT}});
  expect(walletResponse.status).toBe(200);
  const walletBody=await walletResponse.json() as {data:{wallet:{progress:number},entries:Array<{accountId:string}>}};
  expect(walletBody.data.wallet.progress).toBe(3);
  expect(walletBody.data.entries.length).toBeGreaterThan(0);
  expect(walletBody.data.entries.every(entry=>entry.accountId==='account-shibuya')).toBe(true);
  for(const [method,path] of [
    ['GET','/api/visit-stamps/group-card?accountId=account-shibuya'],
    ['PUT','/api/visit-stamps/group-card'],
    ['GET','/api/hq/visit-stamps/cards'],
    ['POST','/api/hq/visit-stamps/cards'],
  ]){
    const denied=await callApi(path,{method,bearer:'lh_store_device',...(method==='GET'?{}:{body:{accountId:'account-shibuya'}})});
    expect(denied.status).toBe(403);
  }
});
