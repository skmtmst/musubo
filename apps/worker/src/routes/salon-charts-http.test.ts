import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { SALON_VISIT_CHART_CREATE_ACTION, rollbackHandover } from '@line-crm/db';
import {
  purgeExpiredSalonChartReceipts,
  purgeSalonChartPhotos,
} from '../features/salon-charts/index.js';
import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { authMiddleware } from '../middleware/auth.js';
import { businessAuditMiddleware } from '../middleware/business-audit.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { outputAuditMiddleware } from '../middleware/output-audit.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { moveHandoverFriend } from '../services/account-handover-move.js';
import type { Env } from '../worker-env.js';
import { fileScan } from './file-scan.js';
import { friendMigrations } from './friend-migrations.js';
import { friends } from './friends.js';
import { images } from './images.js';
import { salonChartPhotos } from './salon-chart-photos.js';
import { salonCharts } from './salon-charts.js';

const VALID_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54,
  0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00,
  0x18, 0xdd, 0x8d, 0xb0,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

let mf: Miniflare;
let nativeDb: D1Database;
let nativeR2: R2Bucket;
let seq = 0;

type PutHook = (key: string, value: unknown, options?: R2PutOptions) => Promise<R2Object | null>;
type DeleteHook = (keys: string | string[]) => Promise<void>;

let putHook: PutHook | null = null;
let deleteHook: DeleteHook | null = null;
let beforeBatchHook: (() => Promise<void>) | null = null;
let deleteCalls = 0;

function createProxiedDb(): D1Database {
  return new Proxy(nativeDb, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          if (beforeBatchHook) {
            const hook = beforeBatchHook;
            beforeBatchHook = null;
            await hook();
          }
          return target.batch(stmts);
        };
      }
      if (prop === 'prepare') {
        return (sql: string) => {
          if (sql.includes('INTO audit_events')) {
            // サロンカルテ経路の監査書込みはすべて salonChartAuditStatement（WITH scope AS）を通ることを実行時に強制する。
            expect(sql.trimStart().startsWith('WITH scope AS')).toBe(true);
          }
          const stmt = target.prepare(sql);
          const wrapStmt = (boundStmt: D1PreparedStatement): D1PreparedStatement =>
            new Proxy(boundStmt, {
              get(inner, member) {
                if (member === 'bind') {
                  return (...values: unknown[]) => {
                    expect(values.length).toBeLessThan(100);
                    return wrapStmt(inner.bind(...values));
                  };
                }
                const val = Reflect.get(inner, member);
                return typeof val === 'function' ? val.bind(inner) : val;
              },
            });
          return wrapStmt(stmt);
        };
      }
      const val = Reflect.get(target, prop);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  }) as unknown as D1Database;
}

function createProxiedR2(): R2Bucket {
  return new Proxy(nativeR2, {
    get(target, prop) {
      if (prop === 'put') {
        return async (key: string, value: unknown, options?: R2PutOptions) => {
          if (putHook) return putHook(key, value, options);
          return target.put(key, value as Parameters<R2Bucket['put']>[1], options);
        };
      }
      if (prop === 'delete') {
        return async (keys: string | string[]) => {
          deleteCalls += 1;
          if (deleteHook) return deleteHook(keys);
          return target.delete(keys);
        };
      }
      const val = Reflect.get(target, prop);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  }) as unknown as R2Bucket;
}

function buildApp() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.use('/api/*', outputAuditMiddleware);
  instance.use('*', tenantScopeMiddleware);
  instance.use('/api/*', businessAuditMiddleware);
  instance.use('/api/*', featureEnforcementMiddleware);
  instance.route('/', friendMigrations);
  instance.route('/', salonChartPhotos);
  instance.route('/', salonCharts);
  instance.route('/', friends);
  instance.route('/', fileScan);
  instance.route('/', images);
  instance.onError(unhandledWorkerError);
  return instance;
}

function bindings(extra: Partial<Env['Bindings']> = {}): Env['Bindings'] {
  return {
    DB: createProxiedDb(),
    IMAGES: createProxiedR2(),
    API_KEY: 'test-env-owner-api-key',
    WORKER_URL: 'https://api.example.test',
    WORKER_PUBLIC_URL: 'https://api.example.test',
    LIFF_URL: 'https://liff.line.me/1234567890-AbcdEfgh',
    LINE_CHANNEL_ID: 'channel-main',
    LINE_CHANNEL_SECRET: 'secret-main',
    LINE_CHANNEL_ACCESS_TOKEN: 'token-main',
    LINE_LOGIN_CHANNEL_ID: 'login-channel',
    LINE_LOGIN_CHANNEL_SECRET: 'login-secret',
    ...extra,
  } as Env['Bindings'];
}

async function clearBucketPrefix(prefix = 'private/') {
  let cursor: string | undefined;
  while (true) {
    const listed = await nativeR2.list(cursor ? { prefix, cursor } : { prefix });
    if (listed.objects.length > 0) {
      await nativeR2.delete(listed.objects.map((o) => o.key));
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
}

async function listBucketKeys(prefix = 'private/salon-charts/'): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  while (true) {
    const listed = await nativeR2.list(cursor ? { prefix, cursor } : { prefix });
    for (const obj of listed.objects) keys.push(obj.key);
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  return keys.sort();
}

describe('サロンカルテ本体・毎回の注意API・写真所有境界・2段階保管・冪等・店舗引き継ぎ（Miniflare D1/R2）', () => {
  let storeA: string;
  let storeB: string;
  let storeC: string;
  let friendId: string;
  let otherFriendId: string;
  let ownerMemberId: string;
  let ownerKey: string;
  let adminMemberId: string;
  let adminKey: string;
  let assignedStaffMemberId: string;
  let assignedStaffKey: string;
  let assignedReadOnlyMemberId: string;
  let assignedReadOnlyKey: string;
  let otherStaffMemberId: string;
  let otherStaffKey: string;
  let storeBStaffKey: string;
  let storeBOwnerKey: string;
  let storeCStaffKey: string;
  let hqOperatorKey: string;
  let hqViewerKey: string;
  let bookingStaffId: string;
  let bookingOtherStaffId: string;
  let menuId: string;

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: ['DB'],
      r2Buckets: ['IMAGES'],
    });
    nativeDb = (await mf.getD1Database('DB')) as unknown as D1Database;
    nativeR2 = (await mf.getR2Bucket('IMAGES')) as unknown as R2Bucket;

    const sql = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8');
    const statements = sql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .reduce<string[]>((acc, line) => {
        acc[acc.length - 1] += `\n${line}`;
        if (line.trimEnd().endsWith(';')) acc.push('');
        return acc;
      }, [''])
      .map((s) => s.trim())
      .filter(Boolean);
    for (let offset = 0; offset < statements.length; offset += 50) {
      await nativeDb.batch(statements.slice(offset, offset + 50).map((s) => nativeDb.prepare(s)));
    }
    await nativeDb.batch([
      nativeDb.prepare("INSERT OR IGNORE INTO tenants(id, name, status) VALUES (?1, '主テナント', 'active')").bind(DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES (?1, 'false')").bind(`auth.mfa.required:${DEFAULT_TENANT_ID}`),
    ]);
  }, 120_000);

  afterAll(async () => {
    await mf?.dispose();
  });

  beforeEach(async () => {
    seq += 1;
    putHook = null;
    deleteHook = null;
    beforeBatchHook = null;
    deleteCalls = 0;
    await clearBucketPrefix('private/');

    storeA = `sc-store-a-${seq}`;
    storeB = `sc-store-b-${seq}`;
    storeC = `sc-store-c-${seq}`;
    friendId = `sc-friend-${seq}`;
    otherFriendId = `sc-friend-other-${seq}`;

    ownerMemberId = `sc-owner-${seq}`;
    ownerKey = `sc-key-owner-${seq}`;
    adminMemberId = `sc-admin-${seq}`;
    adminKey = `sc-key-admin-${seq}`;
    assignedStaffMemberId = `sc-member-assigned-${seq}`;
    assignedStaffKey = `sc-key-assigned-${seq}`;
    assignedReadOnlyMemberId = `sc-member-ro-${seq}`;
    assignedReadOnlyKey = `sc-key-ro-${seq}`;
    otherStaffMemberId = `sc-member-other-${seq}`;
    otherStaffKey = `sc-key-other-${seq}`;
    storeBStaffKey = `sc-key-b-staff-${seq}`;
    storeBOwnerKey = `sc-key-b-owner-${seq}`;
    storeCStaffKey = `sc-key-c-staff-${seq}`;
    hqOperatorKey = `sc-key-hq-op-${seq}`;
    hqViewerKey = `sc-key-hq-view-${seq}`;
    bookingStaffId = `sc-bstaff-a-${seq}`;
    bookingOtherStaffId = `sc-bstaff-b-${seq}`;
    menuId = `sc-menu-${seq}`;

    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '店舗A', ?1, 'tok', 'sec', ?2, 1)",
      ).bind(storeA, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '店舗B', ?1, 'tok', 'sec', ?2, 1)",
      ).bind(storeB, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '店舗C', ?1, 'tok', 'sec', ?2, 1)",
      ).bind(storeC, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, 'サロン顧客')",
      ).bind(friendId, `U-${friendId}`, storeA),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, '別顧客')",
      ).bind(otherFriendId, `U-${otherFriendId}`, storeA),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, 'オーナーA', 'owner', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(ownerMemberId, ownerKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(ownerMemberId, storeA),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '管理者AB', 'admin', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(adminMemberId, adminKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z'), (?1, ?3, '2026-12-30T00:00:00Z')",
      ).bind(adminMemberId, storeA, storeB),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '担当A', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(assignedStaffMemberId, assignedStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(assignedStaffMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '閲覧担当A', 'staff', ?2, 1, ?3, 'accounts', '[]', '["/friends"]', 'read_only')`,
      ).bind(assignedReadOnlyMemberId, assignedReadOnlyKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(assignedReadOnlyMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '別担当A', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(otherStaffMemberId, otherStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(otherStaffMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '店舗B担当', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(`sc-b-staff-${seq}`, storeBStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`sc-b-staff-${seq}`, storeB),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, 'オーナーB', 'owner', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(`sc-b-owner-${seq}`, storeBOwnerKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`sc-b-owner-${seq}`, storeB),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '店舗C担当', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(`sc-c-staff-${seq}`, storeCStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`sc-c-staff-${seq}`, storeC),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括運用', 'staff', 'hq_operator', ?2, 1, ?3, 'all', '[]', '[]', 'full')",
      ).bind(`sc-hq-op-${seq}`, hqOperatorKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括閲覧', 'staff', 'hq_viewer', ?2, 1, ?3, 'all', '[]', '[]', 'read_only')",
      ).bind(`sc-hq-view-${seq}`, hqViewerKey, DEFAULT_TENANT_ID),

      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active, sort_order) VALUES (?1, ?2, '美容師A', '美容師A', ?3, 1, 1)",
      ).bind(bookingStaffId, storeA, assignedStaffMemberId),
      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active, sort_order) VALUES (?1, ?2, '美容師B', '美容師B', ?3, 1, 2)",
      ).bind(bookingOtherStaffId, storeA, otherStaffMemberId),
      nativeDb.prepare(
        "INSERT INTO menus(id, line_account_id, name, duration_minutes, base_price, is_active) VALUES (?1, ?2, 'カット＋カラー', 90, 12000, 1)",
      ).bind(menuId, storeA),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function requestJson(
    path: string,
    options: {
      method?: string;
      apiKey?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) {
    const app = buildApp();
    const method = options.method ?? 'GET';
    const headers: Record<string, string> = {
      ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    };
    const response = await app.request(
      `https://api.example.test${path}`,
      {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      },
      bindings(),
    );
    const json = (await response.json()) as Record<string, any>;
    return { response, json };
  }

  async function uploadPhoto(targetFriendId: string, apiKey: string, filename = 'photo.png') {
    const app = buildApp();
    const response = await app.request(
      `https://api.example.test/api/friends/${encodeURIComponent(targetFriendId)}/salon-chart-photos?filename=${encodeURIComponent(filename)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'image/png',
        },
        body: VALID_PNG as unknown as BodyInit,
      },
      bindings(),
    );
    const json = (await response.json()) as Record<string, any>;
    return { response, json };
  }

  async function fetchPhoto(photoId: string, apiKey: string) {
    const app = buildApp();
    return app.request(
      `https://api.example.test/api/salon-chart-photos/${encodeURIComponent(photoId)}/content`,
      { headers: { Authorization: `Bearer ${apiKey}` } },
      bindings(),
    );
  }

  async function handover(fromAccount: string, toAccount: string) {
    const handoverId = `ho-${friendId}-${fromAccount}-${toAccount}-${Math.random().toString(36).slice(2, 7)}`;
    await nativeDb.prepare(
      "INSERT INTO account_handovers(id, from_account_id, to_account_id, code, code_expires_at, status, created_at) VALUES (?1, ?2, ?3, ?1, '2999-01-01', 'executing', '2026-12-30')",
    ).bind(handoverId, fromAccount, toAccount).run();
    expect(
      await moveHandoverFriend(createProxiedDb(), {
        handoverId,
        friendId,
        fromAccountId: fromAccount,
        toAccountId: toAccount,
        targetFriendId: null,
      }),
    ).toBe(true);
    return handoverId;
  }

  it('初期0件・毎回の注意の版付き保存・入力上限検査・予約からの初期下書き解決・機能境界（core）を満たす', async () => {
    // 任意機能フラグを無効化しても友だち基本境界（core）のサロンカルテAPIは動作する
    await nativeDb.prepare(
      `INSERT INTO account_settings(line_account_id, key, value, updated_at)
       VALUES (?1, 'feature.settings_bundle_v1', '{"features":{"booking":false,"analytics":false,"broadcasts":false}}', '2026-12-30T00:00:00Z')`,
    ).bind(storeA).run();

    const initial = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      apiKey: assignedStaffKey,
    });
    expect(initial.response.status).toBe(200);
    expect(initial.response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(initial.json.data).toMatchObject({
      friendId,
      lineAccountId: storeA,
      hasAnyContent: false,
      note: null,
      previousNotes: [],
      items: [],
      selectedChart: null,
      selection: { status: 'empty', chartId: null, bookingId: null },
      permissions: {
        readOnly: false,
        canCreate: true,
        canEditNote: true,
        canArchive: false,
        myStaffIds: [bookingStaffId],
      },
    });
    expect(initial.json.data.staffOptions).toEqual([
      { id: bookingStaffId, displayName: '美容師A', isSelf: true },
      { id: bookingOtherStaffId, displayName: '美容師B', isSelf: false },
    ]);

    // 毎回の注意（固定）：初回 expectedVersion=0 で作成、競合は 409 version_conflict、2,001文字は 422
    const overLimitNote = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'あ'.repeat(2001), isAttention: true, expectedVersion: 0 },
    });
    expect(overLimitNote.response.status).toBe(422);
    expect(overLimitNote.json.fields?.cautionNote).toBeTruthy();

    const savedNote1 = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'ジアミン系カラー剤は避ける', isAttention: true, expectedVersion: 0 },
    });
    expect(savedNote1.response.status).toBe(200);
    expect(savedNote1.json.data.note).toMatchObject({
      cautionNote: 'ジアミン系カラー剤は避ける',
      isAttention: true,
      lockVersion: 1,
      isFromPreviousStore: false,
      canEdit: true,
    });

    const staleNote = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: otherStaffKey,
      body: { cautionNote: '古い画面からの上書き', isAttention: false, expectedVersion: 0 },
    });
    expect(staleNote.response.status).toBe(409);
    expect(staleNote.json.code).toBe('version_conflict');
    expect(staleNote.json.data?.currentNote?.lockVersion).toBe(1);

    const savedNote2 = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: otherStaffKey,
      body: { cautionNote: 'パッチテスト結果を確認済み', isAttention: false, expectedVersion: 1 },
    });
    expect(savedNote2.response.status).toBe(200);
    expect(savedNote2.json.data.note.lockVersion).toBe(2);

    // 予約（bookingId）指定で未作成のときは booking_draft と日本時間の来店日・時刻・担当・メニュー初期値を返す
    const bookingId = `sc-booking-${seq}`;
    await nativeDb.prepare(
      `INSERT INTO bookings(
         id, line_account_id, friend_id, menu_id, staff_id,
         starts_at, ends_at, block_ends_at, status, price_at_booking, menu_snapshot_json, requested_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-30T05:30:00.000Z', '2026-12-30T07:00:00.000Z', '2026-12-30T07:00:00.000Z', 'confirmed', 12000, '{"name":"オーガニックカラー"}', '2026-12-29T00:00:00.000Z')`,
    ).bind(bookingId, storeA, friendId, menuId, bookingStaffId).run();

    const draftForBooking = await requestJson(
      `/api/friends/${friendId}/salon-charts?bookingId=${encodeURIComponent(bookingId)}`,
      { apiKey: assignedStaffKey },
    );
    expect(draftForBooking.response.status).toBe(200);
    expect(draftForBooking.json.data.selection.status).toBe('booking_draft');
    expect(draftForBooking.json.data.requestedBooking).toMatchObject({
      id: bookingId,
      visitDate: '2026-12-30',
      visitTimeLabel: '14:30〜16:00',
      staffId: bookingStaffId,
      menuName: 'オーガニックカラー',
      canCreateChart: true,
    });

    const draftForReadOnly = await requestJson(
      `/api/friends/${friendId}/salon-charts?bookingId=${encodeURIComponent(bookingId)}`,
      { apiKey: assignedReadOnlyKey },
    );
    expect(draftForReadOnly.json.data.requestedBooking.canCreateChart).toBe(false);

    // 実在しない暦日・必須未入力・文字数上限・別友だち予約・同一予約の二重作成を検査する
    const badDate = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: { visitDate: '2027-02-29', treatmentSummary: 'カット' },
    });
    expect(badDate.response.status).toBe(422);
    expect(badDate.json.fields?.visitDate).toBeTruthy();

    const emptyBody = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: { visitDate: '2026-12-30', treatmentSummary: '   ' },
    });
    expect(emptyBody.response.status).toBe(422);
    expect(emptyBody.json.fields?.treatmentSummary).toBeTruthy();

    const otherFriendBookingId = `sc-other-bk-${seq}`;
    await nativeDb.prepare(
      `INSERT INTO bookings(id, line_account_id, friend_id, menu_id, staff_id, starts_at, ends_at, block_ends_at, status, price_at_booking, requested_at)
       VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-30T01:00:00.000Z', '2026-12-30T02:00:00.000Z', '2026-12-30T02:00:00.000Z', 'confirmed', 12000, '2026-12-29T00:00:00.000Z')`,
    ).bind(otherFriendBookingId, storeA, otherFriendId, menuId, bookingStaffId).run();

    const wrongBooking = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        bookingId: otherFriendBookingId,
        visitDate: '2026-12-30',
        treatmentSummary: '別友だち予約の誤指定',
      },
    });
    expect(wrongBooking.response.status).toBe(422);
    expect(wrongBooking.json.code).toBe('invalid_booking');

    const createdForBooking = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        visitTimeLabel: '14:30〜16:00',
        menuSummary: 'オーガニックカラー',
        treatmentSummary: '根元リタッチ6NB',
      },
    });
    expect(createdForBooking.response.status).toBe(201);

    const dupBookingChart = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        bookingId,
        visitDate: '2026-12-30',
        treatmentSummary: '同じ予約への別カルテ作成',
      },
    });
    expect(dupBookingChart.response.status).toBe(409);
    expect(dupBookingChart.json.code).toBe('booking_chart_already_exists');
  }, 60_000);

  it('【S1】別限定カルテの写真・他担当者の未添付下書き・予約中uploading・未検査/隔離・重複/7枚の添付を全ロールバックで拒否し、競合中の限定化で409から本文と写真を漏らさない', async () => {
    // 1. 担当Aが限定カルテと添付写真1枚を作成する
    const upRestricted = await uploadPhoto(friendId, assignedStaffKey, 'secret-a.png');
    expect(upRestricted.response.status).toBe(201);
    const restrictedPhotoId = upRestricted.json.data.photo.id as string;

    const restrictedChartRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-28',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: '限定カルテ施術秘密テキスト',
        photos: [{ id: restrictedPhotoId, caption: '限定控え' }],
      },
    });
    expect(restrictedChartRes.response.status).toBe(201);

    // 2. 担当Aが上げた未添付下書き写真（管理者・別担当からは添付不可）
    const upDraftA = await uploadPhoto(friendId, assignedStaffKey, 'draft-a.png');
    const draftAPhotoId = upDraftA.json.data.photo.id as string;

    // 3. uploading 状態の写真、pending スキャンの写真、quarantined の写真、deleting の写真を用意する
    let releaseSlowPut!: () => void;
    const slowPutGate = new Promise<void>((resolve) => {
      releaseSlowPut = resolve;
    });
    let markPutEntered!: () => void;
    const putEntered = new Promise<void>((resolve) => {
      markPutEntered = resolve;
    });
    putHook = async (key, value, opts) => {
      markPutEntered();
      await slowPutGate;
      return nativeR2.put(key, value as Parameters<R2Bucket['put']>[1], opts);
    };
    const inflightUpload = uploadPhoto(friendId, otherStaffKey, 'inflight.png');
    await putEntered;
    const uploadingPhotoRow = await nativeDb.prepare(
      "SELECT id FROM salon_visit_chart_photos WHERE friend_id = ?1 AND purge_status = 'uploading' LIMIT 1",
    ).bind(friendId).first<{ id: string }>();
    expect(uploadingPhotoRow?.id).toBeTruthy();
    const uploadingPhotoId = uploadingPhotoRow!.id;

    // uploading 中の写真を本人（otherStaffKey）が添付しようとしても 409 photo_uploading で全ロールバックする
    const attachUploading = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '予約中写真の添付試行',
        photos: [{ id: uploadingPhotoId }],
      },
    });
    expect(attachUploading.response.status).toBe(409);
    expect(attachUploading.json.code).toBe('photo_uploading');

    releaseSlowPut();
    await inflightUpload;
    putHook = null;

    const upPending = await uploadPhoto(friendId, otherStaffKey, 'pending.png');
    const pendingPhotoId = upPending.json.data.photo.id as string;
    await nativeDb.prepare(
      "UPDATE media_file_scans SET status = 'pending' WHERE id = (SELECT scan_id FROM salon_visit_chart_photos WHERE id = ?1)",
    ).bind(pendingPhotoId).run();

    const upQuarantined = await uploadPhoto(friendId, otherStaffKey, 'quarantined.png');
    const quarantinedPhotoId = upQuarantined.json.data.photo.id as string;
    await nativeDb.prepare(
      "UPDATE media_file_scans SET status = 'quarantined' WHERE id = (SELECT scan_id FROM salon_visit_chart_photos WHERE id = ?1)",
    ).bind(quarantinedPhotoId).run();

    const upDeleting = await uploadPhoto(friendId, otherStaffKey, 'deleting.png');
    const deletingPhotoId = upDeleting.json.data.photo.id as string;
    await nativeDb.prepare(
      "UPDATE salon_visit_chart_photos SET purge_status = 'deleting', deletion_reason = 'removed' WHERE id = ?1",
    ).bind(deletingPhotoId).run();

    const chartsBefore = (await nativeDb.prepare(
      'SELECT COUNT(*) AS n FROM salon_visit_charts WHERE friend_id = ?1',
    ).bind(friendId).first<{ n: number }>())!.n;

    // ①別限定カルテに添付済みの写真 → 409
    const stealRestricted = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '別カルテ写真の横取り試行',
        photos: [{ id: restrictedPhotoId }],
      },
    });
    expect(stealRestricted.response.status).toBe(409);
    expect(stealRestricted.json.code).toBe('photo_attach_conflict');

    // ②他スタッフの未添付下書き（オーナー権限であっても本人以外は不可） → 409
    const stealDraftByOwner = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: ownerKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '他担当下書きの添付試行',
        photos: [{ id: draftAPhotoId }],
      },
    });
    expect(stealDraftByOwner.response.status).toBe(409);
    expect(stealDraftByOwner.json.code).toBe('photo_attach_conflict');

    // ③切り離し済み（deleting）の写真 → 409
    const attachRemoved = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '除去済み写真の添付試行',
        photos: [{ id: deletingPhotoId }],
      },
    });
    expect(attachRemoved.response.status).toBe(409);

    // ④pending / quarantined の写真 → 409 / 422
    const attachPending = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '未検査写真の添付試行',
        photos: [{ id: pendingPhotoId }],
      },
    });
    expect(attachPending.response.status).toBe(409);
    expect(attachPending.json.code).toBe('file_scan_pending');

    const attachQuarantined = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '隔離写真の添付試行',
        photos: [{ id: quarantinedPhotoId }],
      },
    });
    expect(attachQuarantined.response.status).toBe(422);
    expect(attachQuarantined.json.code).toBe('file_scan_blocked');

    // ⑤重複 photoId と 7枚指定 → 422
    const ownSeven: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const up = await uploadPhoto(friendId, otherStaffKey, `seven-${i}.png`);
      ownSeven.push(up.json.data.photo.id as string);
    }

    const attachDup = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '重複写真ID',
        photos: [{ id: ownSeven[0]! }, { id: ownSeven[0]! }],
      },
    });
    expect(attachDup.response.status).toBe(422);
    expect(attachDup.json.code).toBe('duplicate_photo_id');

    const attachSeven = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: otherStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-29',
        treatmentSummary: '7枚添付試行',
        photos: ownSeven.map((id) => ({ id })),
      },
    });
    expect(attachSeven.response.status).toBe(422);
    expect(attachSeven.json.code).toBe('too_many_photos');

    // どの失敗でも D1.batch が完全にロールバックされ、新規カルテも受領台帳も1件も増えていない
    const chartsAfter = (await nativeDb.prepare(
      'SELECT COUNT(*) AS n FROM salon_visit_charts WHERE friend_id = ?1',
    ).bind(friendId).first<{ n: number }>())!.n;
    expect(chartsAfter).toBe(chartsBefore);

    // 未添付下書き写真は一覧・詳細のどちらにも一切混入しない
    const listCheck = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      apiKey: otherStaffKey,
    });
    expect(listCheck.response.status).toBe(200);
    expect(listCheck.json.data.items).toHaveLength(1);
    // 限定記録が見えない人には中身・メニュー・写真枚数・時刻を一切返さない
    expect(listCheck.json.data.items[0]).toMatchObject({
      restricted: true,
      menuSummary: null,
      treatmentPreview: null,
      photoCount: null,
      visitTimeLabel: null,
      hasCautionNote: null,
      lockVersion: null,
    });
    expect(JSON.stringify(listCheck.json)).not.toContain('限定カルテ施術秘密テキスト');
    expect(JSON.stringify(listCheck.json)).not.toContain(draftAPhotoId);

    // ⑥PUT 競合中に限定カルテ（他担当）へ変更されていた場合：currentChart を返さず 403 chart_restricted＋拒否監査とする
    const sharedCreate = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'all_staff',
        treatmentSummary: '初期の全体公開メモ',
      },
    });
    expect(sharedCreate.response.status).toBe(201);
    const sharedChartId = sharedCreate.json.data.chart.id as string;

    // ⑥PUT が事前認可を通過した直後・D1.batch 実行直前に競合相手（担当A）が限定カルテ（他担当）へ切り替えた場合：
    // CAS 敗北後の respondUpdateConflict 再認可で currentChart を一切載せず 403 chart_restricted＋拒否監査を返す
    beforeBatchHook = async () => {
      const lockDown = await requestJson(`/api/friends/${friendId}/salon-charts/${sharedChartId}`, {
        method: 'PUT',
        apiKey: assignedStaffKey,
        body: {
          expectedVersion: 1,
          staffId: bookingStaffId,
          visitDate: '2026-12-30',
          visibilityScope: 'assigned_and_managers',
          treatmentSummary: '競合中に限定化した機密メモ7788',
          formulaNote: '非公開レシピ9900',
          photos: [{ id: draftAPhotoId, caption: '限定添付' }],
        },
      });
      expect(lockDown.response.status).toBe(200);
      expect(lockDown.json.data.chart.lockVersion).toBe(2);
    };

    const loserRestricted = await requestJson(`/api/friends/${friendId}/salon-charts/${sharedChartId}`, {
      method: 'PUT',
      apiKey: otherStaffKey,
      body: {
        expectedVersion: 1,
        staffId: bookingOtherStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'all_staff',
        treatmentSummary: '別担当からの同時保存',
      },
    });
    expect(loserRestricted.response.status).toBe(403);
    expect(loserRestricted.json.code).toBe('chart_restricted');
    expect(loserRestricted.json.currentChart).toBeUndefined();
    expect(loserRestricted.json.data).toBeUndefined();
    const rawLoser = JSON.stringify(loserRestricted.json);
    expect(rawLoser).not.toContain('競合中に限定化した機密メモ7788');
    expect(rawLoser).not.toContain('非公開レシピ9900');
    expect(rawLoser).not.toContain(draftAPhotoId);

    const deniedAudit = await nativeDb.prepare(
      "SELECT result, risk_level FROM audit_events WHERE action = 'salon_chart.update' AND target_id = ?1 AND actor_principal_id = ?2 ORDER BY rowid DESC LIMIT 1",
    ).bind(sharedChartId, otherStaffMemberId).first<{ result: string; risk_level: string }>();
    expect(deniedAudit).toEqual({ result: 'denied', risk_level: 'suspicious' });

    // 一方、閲覧権限を持つ管理者（ownerKey）が古い expectedVersion: 1 で PUT したときは 409 version_conflict で確定写真のみを含む currentChart が返る
    const ownerConflict = await requestJson(`/api/friends/${friendId}/salon-charts/${sharedChartId}`, {
      method: 'PUT',
      apiKey: ownerKey,
      body: {
        expectedVersion: 1,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: 'オーナーの遅れた保存',
      },
    });
    expect(ownerConflict.response.status).toBe(409);
    expect(ownerConflict.json.code).toBe('version_conflict');
    expect(ownerConflict.json.data?.currentChart?.lockVersion).toBe(2);
    expect(ownerConflict.json.data?.currentChart?.photos.map((p: any) => p.id)).toEqual([draftAPhotoId]);
  }, 60_000);

  it('【S2】DELETE/PUT の R2 先行削除競合を直列化し、R2 一時障害後の cron 再開でも元の管理者主体で一度だけ監査を記録し、保管後に同一予約で再作成できる', async () => {
    const bookingId = `sc-s2-bk-${seq}`;
    await nativeDb.prepare(
      `INSERT INTO bookings(id, line_account_id, friend_id, menu_id, staff_id, starts_at, ends_at, block_ends_at, status, price_at_booking, requested_at)
       VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-30T03:00:00.000Z', '2026-12-30T04:30:00.000Z', '2026-12-30T04:30:00.000Z', 'confirmed', 12000, '2026-12-29T00:00:00.000Z')`,
    ).bind(bookingId, storeA, friendId, menuId, bookingStaffId).run();

    const up1 = await uploadPhoto(friendId, assignedStaffKey, 'keep-or-remove-1.png');
    const up2 = await uploadPhoto(friendId, assignedStaffKey, 'keep-or-remove-2.png');
    const photo1 = up1.json.data.photo.id as string;
    const photo2 = up2.json.data.photo.id as string;

    const created = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        treatmentSummary: '初版カラー施術',
        photos: [{ id: photo1, caption: '前' }, { id: photo2, caption: '後' }],
      },
    });
    expect(created.response.status).toBe(201);
    const chartId = created.json.data.chart.id as string;

    // 担当者が更新して lockVersion を 2 に進める（写真は2枚維持）
    const updatedV2 = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: {
        expectedVersion: 1,
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        treatmentSummary: '第2版カラー施術',
        photos: [{ id: photo1, caption: '前' }, { id: photo2, caption: '後' }],
      },
    });
    expect(updatedV2.response.status).toBe(200);
    expect(updatedV2.json.data.chart.lockVersion).toBe(2);

    // ④写真を切り離す PUT が古い expectedVersion=1 で負けた場合、IMAGES.delete は 0回で現役写真2枚とも無傷
    deleteCalls = 0;
    const staleDetachPut = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: otherStaffKey,
      body: {
        expectedVersion: 1,
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        treatmentSummary: '古い版からの写真切り離し試行',
        photos: [],
      },
    });
    expect(staleDetachPut.response.status).toBe(409);
    expect(deleteCalls).toBe(0);
    expect((await listBucketKeys()).length).toBe(2);

    // 勝つ PUT（expectedVersion=2）で photo2 だけを切り離すと、photo2 の R2 実体だけが消え lockVersion=3 になる
    const winDetachPut = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: {
        expectedVersion: 2,
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        treatmentSummary: '写真1枚に切り離し確定',
        photos: [{ id: photo1, caption: '残す1枚' }],
      },
    });
    expect(winDetachPut.response.status).toBe(200);
    expect(winDetachPut.json.data.chart.lockVersion).toBe(3);
    expect(winDetachPut.json.data.chart.photos).toHaveLength(1);
    expect(deleteCalls).toBe(1);
    expect((await listBucketKeys()).length).toBe(1);
    expect((await fetchPhoto(photo2, assignedStaffKey)).status).toBe(410);

    // 一般スタッフの DELETE は 403 で拒否される
    const staffArchive = await requestJson(
      `/api/friends/${friendId}/salon-charts/${chartId}?expectedVersion=3`,
      { method: 'DELETE', apiKey: assignedStaffKey },
    );
    expect(staffArchive.response.status).toBe(403);

    // ①古い expectedVersion=2 で管理者が DELETE を呼ぶと IMAGES.delete は 0回のまま 409 になり、残りの R2 実体も無傷
    deleteCalls = 0;
    const staleArchive = await requestJson(
      `/api/friends/${friendId}/salon-charts/${chartId}?expectedVersion=2`,
      { method: 'DELETE', apiKey: adminKey },
    );
    expect(staleArchive.response.status).toBe(409);
    expect(staleArchive.json.code).toBe('version_conflict');
    expect(deleteCalls).toBe(0);
    expect((await listBucketKeys()).length).toBe(1);
    expect((await fetchPhoto(photo1, assignedStaffKey)).status).toBe(200);

    // ②第2段階の R2 delete が一時障害を起こした場合は 503 を返し、archiving + archived_by_staff_id=adminMemberId + 写真 deleting が残る
    deleteHook = async () => {
      throw new Error('simulated_r2_delete_outage');
    };
    const interruptedArchive = await requestJson(
      `/api/friends/${friendId}/salon-charts/${chartId}?expectedVersion=3`,
      { method: 'DELETE', apiKey: adminKey },
    );
    expect(interruptedArchive.response.status).toBe(503);
    expect(interruptedArchive.json.code).toBe('photo_storage_unavailable');

    const chartDuringArchiving = await nativeDb.prepare(
      'SELECT lifecycle_status, archived_by_staff_id FROM salon_visit_charts WHERE id = ?1',
    ).bind(chartId).first<{ lifecycle_status: string; archived_by_staff_id: string | null }>();
    expect(chartDuringArchiving).toEqual({
      lifecycle_status: 'archiving',
      archived_by_staff_id: adminMemberId,
    });

    // archiving 中は GET 詳細も写真配信も同時 PUT もすべて 410 で止まり、一覧からも外れる
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: adminKey })).response.status).toBe(410);
    expect((await fetchPhoto(photo1, adminKey)).status).toBe(410);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: adminKey,
      body: {
        expectedVersion: 3,
        visitDate: '2026-12-30',
        treatmentSummary: '保管進行中の同時更新試行',
      },
    })).response.status).toBe(410);

    // R2 復旧後に cron（要求主体なし）と手動 DELETE 再実行が同時に走っても、R2 残存 0 で一度だけ archived 確定し、
    // 監査の actor_principal_id には第1段階で保存した adminMemberId が記録される
    deleteHook = null;
    const [cronResult, manualRetry] = await Promise.all([
      purgeSalonChartPhotos(createProxiedDb(), createProxiedR2(), new Date()),
      requestJson(`/api/friends/${friendId}/salon-charts/${chartId}?expectedVersion=3`, {
        method: 'DELETE',
        apiKey: ownerKey,
      }),
    ]);
    expect(cronResult.finalizedCharts + (manualRetry.json.data?.replayed === false ? 1 : 0)).toBe(1);
    expect(manualRetry.response.status).toBe(200);
    expect(await listBucketKeys()).toEqual([]);

    const archiveAudits = await nativeDb.prepare(
      "SELECT actor_principal_id, after_json FROM audit_events WHERE action = 'salon_chart.archive' AND target_id = ?1 AND result = 'success'",
    ).bind(chartId).all<{ actor_principal_id: string | null; after_json: string }>();
    expect(archiveAudits.results).toHaveLength(1);
    expect(archiveAudits.results[0]!.actor_principal_id).toBe(adminMemberId);

    // 単独で cron が完了させる経路でも actor_principal_id = adminMemberId かつ executedBy = 'system:cron' になることを検証する
    const upCron = await uploadPhoto(friendId, assignedStaffKey, 'cron-finalize.png');
    const createdCron = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-31',
        treatmentSummary: '定期確定テスト用カルテ',
        photos: [{ id: upCron.json.data.photo.id }],
      },
    });
    const cronChartId = createdCron.json.data.chart.id as string;
    deleteHook = async () => {
      throw new Error('simulated_r2_delete_outage_2');
    };
    expect((await requestJson(
      `/api/friends/${friendId}/salon-charts/${cronChartId}?expectedVersion=1`,
      { method: 'DELETE', apiKey: adminKey },
    )).response.status).toBe(503);
    deleteHook = null;

    const cronOnly = await purgeSalonChartPhotos(createProxiedDb(), createProxiedR2(), new Date());
    expect(cronOnly.finalizedCharts).toBe(1);
    const cronAudit = await nativeDb.prepare(
      "SELECT actor_principal_id, actor_role, after_json FROM audit_events WHERE action = 'salon_chart.archive' AND target_id = ?1",
    ).bind(cronChartId).first<{ actor_principal_id: string; actor_role: string; after_json: string }>();
    expect(cronAudit?.actor_principal_id).toBe(adminMemberId);
    expect(cronAudit?.actor_role).toBe('system');
    expect(JSON.parse(cronAudit!.after_json)).toMatchObject({
      chartId: cronChartId,
      lifecycleStatus: 'archived',
      executedBy: 'system:cron',
    });

    // ③archived 確定後に同じ bookingId で新しいカルテを再作成できる
    const recreated = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        treatmentSummary: '誤記保管後の正しいカルテ',
      },
    });
    expect(recreated.response.status).toBe(201);
  }, 60_000);

  it('【S3】予約なし作成の二重送信（同時到着を含む）を operation_request_receipts で1件に束ね、異本文/異友だち流用を409で拒否し、平文0文字保存と上限200件掃除を満たす', async () => {
    const missingKey = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      body: { visitDate: '2026-12-30', treatmentSummary: 'キー欠落' },
    });
    expect(missingKey.response.status).toBe(400);
    expect(missingKey.json.code).toBe('missing_idempotency_key');

    const walkInPayload = {
      bookingId: null,
      staffId: bookingStaffId,
      visitDate: '2026-12-30',
      visitTimeLabel: '飛び込み17:00',
      menuSummary: '前髪カット＋ヘッドスパ',
      treatmentSummary: '飛び込み施術シークレット文字列8811',
      formulaNote: '配合シークレット文字列8822',
      cautionNote: '当日注意シークレット文字列8833',
    };
    const invalidKey = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': 'not-a-valid-uuid' },
      body: { visitDate: '2026-12-30', treatmentSummary: '形式不正キー' },
    });
    expect(invalidKey.response.status).toBe(400);
    expect(invalidKey.json.code).toBe('missing_idempotency_key');

    const idemKey = crypto.randomUUID();

    // 同時2本の二重送信でもカルテ1件・監査1件だけが作られる
    const [r1, r2] = await Promise.all([
      requestJson(`/api/friends/${friendId}/salon-charts`, {
        method: 'POST',
        apiKey: assignedStaffKey,
        headers: { 'Idempotency-Key': idemKey },
        body: walkInPayload,
      }),
      requestJson(`/api/friends/${friendId}/salon-charts`, {
        method: 'POST',
        apiKey: assignedStaffKey,
        headers: { 'Idempotency-Key': idemKey },
        body: walkInPayload,
      }),
    ]);
    const statuses = [r1.response.status, r2.response.status].sort();
    expect(statuses).toEqual([200, 201]);
    expect(r1.json.data.chart.id).toBe(r2.json.data.chart.id);
    const createdChartId = r1.json.data.chart.id as string;

    // 3回目の逐次再送も 200 replayed: true で同じ chartId を返す
    const r3 = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': idemKey },
      body: walkInPayload,
    });
    expect(r3.response.status).toBe(200);
    expect(r3.json.data.replayed).toBe(true);
    expect(r3.json.data.chart.id).toBe(createdChartId);

    const chartCount = (await nativeDb.prepare(
      'SELECT COUNT(*) AS n FROM salon_visit_charts WHERE friend_id = ?1',
    ).bind(friendId).first<{ n: number }>())!.n;
    expect(chartCount).toBe(1);

    const createAuditCount = (await nativeDb.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'salon_chart.create' AND target_id = ?1",
    ).bind(createdChartId).first<{ n: number }>())!.n;
    expect(createAuditCount).toBe(1);

    // 同じキーで本文を1文字でも変える、または別の友だちに流用すると 409 idempotency_conflict
    const changedBody = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': idemKey },
      body: { ...walkInPayload, treatmentSummary: '異なる施術内容' },
    });
    expect(changedBody.response.status).toBe(409);
    expect(changedBody.json.code).toBe('idempotency_conflict');

    const differentFriend = await requestJson(`/api/friends/${otherFriendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': idemKey },
      body: walkInPayload,
    });
    expect(differentFriend.response.status).toBe(409);
    expect(differentFriend.json.code).toBe('idempotency_conflict');

    // 受領台帳には固定 action と SHA-256 16進ダイジェストだけが入り、施術本文や友だちIDは1文字も入らない
    const receiptRow = await nativeDb.prepare(
      'SELECT action, actor_id, idempotency_key, request_hash, resource_id FROM operation_request_receipts WHERE idempotency_key = ?1',
    ).bind(idemKey).first<Record<string, string>>();
    expect(receiptRow?.action).toBe(SALON_VISIT_CHART_CREATE_ACTION);
    expect(receiptRow?.request_hash).toMatch(/^[0-9a-f]{64}$/);
    const rawReceipt = JSON.stringify(receiptRow);
    expect(rawReceipt).not.toContain('8811');
    expect(rawReceipt).not.toContain('8822');
    expect(rawReceipt).not.toContain('8833');
    expect(receiptRow?.action).not.toContain(friendId);
    expect(receiptRow?.action).not.toContain(storeA);

    // 副問い合わせ LIMIT 200 の受領行掃除：250件の期限切れ行と 5件の24時間以内行を投入すると、1回で200件だけ消え新鮮な5件は残る
    const expiredTs = '2026-12-20T00:00:00.000+09:00';
    const freshTs = new Date().toISOString();
    const seedStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 250; i += 1) {
      seedStmts.push(
        nativeDb.prepare(
          'INSERT INTO operation_request_receipts(action, actor_id, idempotency_key, request_hash, resource_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
        ).bind(SALON_VISIT_CHART_CREATE_ACTION, assignedStaffMemberId, `exp-${seq}-${i}`, '0'.repeat(64), `res-${i}`, expiredTs),
      );
    }
    for (let i = 0; i < 5; i += 1) {
      seedStmts.push(
        nativeDb.prepare(
          'INSERT INTO operation_request_receipts(action, actor_id, idempotency_key, request_hash, resource_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
        ).bind(SALON_VISIT_CHART_CREATE_ACTION, assignedStaffMemberId, `fresh-${seq}-${i}`, 'f'.repeat(64), `fres-${i}`, freshTs),
      );
    }
    for (let offset = 0; offset < seedStmts.length; offset += 50) {
      await nativeDb.batch(seedStmts.slice(offset, offset + 50));
    }

    const purged1 = await purgeExpiredSalonChartReceipts(createProxiedDb(), new Date(), 200);
    expect(purged1).toBe(200);
    const purged2 = await purgeExpiredSalonChartReceipts(createProxiedDb(), new Date(), 200);
    expect(purged2).toBe(50);

    const remainingFresh = (await nativeDb.prepare(
      'SELECT COUNT(*) AS n FROM operation_request_receipts WHERE action = ?1 AND actor_id = ?2',
    ).bind(SALON_VISIT_CHART_CREATE_ACTION, assignedStaffMemberId).first<{ n: number }>())!.n;
    // walkIn で作った 1件 + 新鮮な 5件 = 6件がすべて無傷で残る
    expect(remainingFresh).toBe(6);
  }, 60_000);

  it('【店舗引き継ぎ】A→B・切り戻しB→A・3店A→B→Cで、現在の店に注意が無くても前の店の注意と全体カルテを読み取り専用で返し、編集は409、前の店からは404、限定記録は管理者のみ、監査は現在の店で記録する', async () => {
    // 店舗Aで ①毎回の注意、②全体公開カルテ（写真つき）、③担当限定カルテを作成する
    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: '店舗A記録：過酸化水素3%以下で施術', isAttention: true, expectedVersion: 0 },
    })).response.status).toBe(200);

    const upA = await uploadPhoto(friendId, assignedStaffKey, 'store-a-after.png');
    const photoAId = upA.json.data.photo.id as string;

    const allChartRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-20',
        visibilityScope: 'all_staff',
        menuSummary: '店舗Aカラー',
        treatmentSummary: '店舗Aの全体公開カルテ本文',
        photos: [{ id: photoAId, caption: '店舗A仕上がり' }],
      },
    });
    expect(allChartRes.response.status).toBe(201);
    const allChartId = allChartRes.json.data.chart.id as string;

    const limChartRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-22',
        visibilityScope: 'assigned_and_managers',
        menuSummary: '店舗A限定メニュー',
        treatmentSummary: '店舗Aの担当限定相談メモ',
      },
    });
    expect(limChartRes.response.status).toBe(201);
    const limChartId = limChartRes.json.data.chart.id as string;

    const mistakeInAId = `sc-mistake-a-${seq}`;
    await nativeDb.prepare(
      `INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, visibility_scope, treatment_summary)
       VALUES (?1, ?2, ?3, '2026-12-19', 'all_staff', '前の店の誤記カルテ')`,
    ).bind(mistakeInAId, storeA, friendId).run();

    // 同一ログイン担当者 assignedStaffMemberId に店舗Bの一般 staff 権限も付与し、引き継ぎ後に前の店の担当資格が持ち越されないことも検証する
    await nativeDb.prepare(
      "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
    ).bind(assignedStaffMemberId, storeB).run();

    // 1. A → B へ店舗引き継ぎ（店舗Bの毎回の注意はまだ 0件＝note: null）
    const handoverAB = await handover(storeA, storeB);

    // 前の店（店舗A専任オーナー・別スタッフ）からは一覧・詳細・作成・更新・注意更新・保管のすべてが 404
    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: ownerKey })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts?accountId=${storeA}`, { apiKey: ownerKey })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${allChartId}`, { apiKey: otherStaffKey })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: ownerKey,
      body: { cautionNote: '前の店からの書込', isAttention: false, expectedVersion: 1 },
    })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${allChartId}?expectedVersion=1`, {
      method: 'DELETE',
      apiKey: ownerKey,
    })).response.status).toBe(404);

    // 今の店（店舗B）の一般スタッフが一覧を開くと、今の店の注意が null でも previousNotes に店舗Aの注意が必ず返り、「前の店：店舗A」が付く
    const viewInB = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      apiKey: storeBStaffKey,
    });
    expect(viewInB.response.status).toBe(200);
    expect(viewInB.json.data.lineAccountId).toBe(storeB);
    expect(viewInB.json.data.note).toBeNull();
    expect(viewInB.json.data.previousNotes).toHaveLength(1);
    expect(viewInB.json.data.previousNotes[0]).toMatchObject({
      lineAccountId: storeA,
      cautionNote: '店舗A記録：過酸化水素3%以下で施術',
      isAttention: true,
      isFromPreviousStore: true,
      previousStoreName: '店舗A',
      previousStoreLabel: '前の店：店舗A',
      canEdit: false,
    });

    // 履歴一覧には3件（全体公開2件＋限定1件）並び、新しい限定カルテはマスクされ、自動選択（selectedChart）は閲覧可能な最新の全体公開カルテになる
    expect(viewInB.json.data.items).toHaveLength(3);
    const limInB = viewInB.json.data.items.find((i: any) => i.id === limChartId);
    const allInB = viewInB.json.data.items.find((i: any) => i.id === allChartId);
    expect(limInB).toMatchObject({
      restricted: true,
      isFromPreviousStore: true,
      previousStoreLabel: '前の店：店舗A',
      menuSummary: null,
      treatmentPreview: null,
      photoCount: null,
    });
    expect(allInB).toMatchObject({
      restricted: false,
      isFromPreviousStore: true,
      previousStoreLabel: '前の店：店舗A',
      canEdit: false,
      treatmentPreview: '店舗Aの全体公開カルテ本文',
      photoCount: 1,
    });
    expect(viewInB.json.data.selectedChart?.id).toBe(allChartId);
    expect(viewInB.json.data.selectedChart?.canEdit).toBe(false);
    expect((await fetchPhoto(photoAId, storeBStaffKey)).status).toBe(200);

    // 閲覧監査（注意・カルテとも）は現在の店（storeB）で記録される
    const noteAuditInB = await nativeDb.prepare(
      "SELECT line_account_id FROM audit_events WHERE action = 'salon_chart_note.view' AND target_id = ?1 ORDER BY rowid DESC LIMIT 1",
    ).bind(friendId).first<{ line_account_id: string }>();
    expect(noteAuditInB).toEqual({ line_account_id: storeB });
    const chartAuditInB = await nativeDb.prepare(
      "SELECT line_account_id FROM audit_events WHERE action = 'salon_chart.view' AND target_id = ?1 ORDER BY rowid DESC LIMIT 1",
    ).bind(allChartId).first<{ line_account_id: string }>();
    expect(chartAuditInB).toEqual({ line_account_id: storeB });

    // 前の店の限定カルテは、今の店の一般スタッフ（前の店で担当だった assignedStaffKey を含む）からは 403、今の店のオーナーからは 200
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${limChartId}`, { apiKey: storeBStaffKey })).response.status).toBe(403);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${limChartId}`, { apiKey: assignedStaffKey })).response.status).toBe(403);
    const ownerReadLimInB = await requestJson(`/api/friends/${friendId}/salon-charts/${limChartId}`, {
      apiKey: storeBOwnerKey,
    });
    expect(ownerReadLimInB.response.status).toBe(200);
    expect(ownerReadLimInB.json.data.chart.previousStoreLabel).toBe('前の店：店舗A');
    expect(ownerReadLimInB.json.data.chart.canEdit).toBe(false);

    // 前の店のカルテや注意を直そうとすると（スタッフでもオーナーでも統括でも）409 chart_from_previous_store で断る
    for (const editorKey of [storeBStaffKey, storeBOwnerKey, hqOperatorKey]) {
      const editPrevChart = await requestJson(`/api/friends/${friendId}/salon-charts/${allChartId}`, {
        method: 'PUT',
        apiKey: editorKey,
        body: {
          expectedVersion: 1,
          visitDate: '2026-12-20',
          treatmentSummary: '前の店のカルテ書き換え試行',
        },
      });
      expect(editPrevChart.response.status).toBe(409);
      expect(editPrevChart.json.code).toBe('chart_from_previous_store');
    }

    const editPrevNote = await requestJson(`/api/friends/${friendId}/salon-chart-note?accountId=${storeA}`, {
      method: 'PUT',
      apiKey: hqOperatorKey,
      body: { cautionNote: '前の店の注意書き換え試行', isAttention: false, expectedVersion: 1 },
    });
    expect(editPrevNote.response.status).toBe(409);
    expect(editPrevNote.json.code).toBe('chart_from_previous_store');

    const createOnPrevStore = await requestJson(`/api/friends/${friendId}/salon-charts?accountId=${storeA}`, {
      method: 'POST',
      apiKey: hqOperatorKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: { visitDate: '2026-12-30', treatmentSummary: '前の店への追加試行' },
    });
    expect(createOnPrevStore.response.status).toBe(409);
    expect(createOnPrevStore.json.code).toBe('chart_from_previous_store');

    // 今の店（店舗B）で毎回の注意を新規保存すると、店舗Aの注意を上書きせず店ごとに1枚ずつ共存する
    const saveNoteB = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: storeBStaffKey,
      body: { cautionNote: '店舗B記録：シャンプー台はフラット希望', isAttention: false, expectedVersion: 0 },
    });
    expect(saveNoteB.response.status).toBe(200);

    const bothNotesInB = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      apiKey: storeBStaffKey,
    });
    expect(bothNotesInB.json.data.note?.cautionNote).toBe('店舗B記録：シャンプー台はフラット希望');
    expect(bothNotesInB.json.data.previousNotes.map((n: any) => n.cautionNote)).toEqual([
      '店舗A記録：過酸化水素3%以下で施術',
    ]);

    // 店舗Bでも1件カルテを追加し、さらに誤って書いた前の店のカルテを今の店のオーナーが保管（DELETE）できることを確認する
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${mistakeInAId}?expectedVersion=1`, {
      method: 'DELETE',
      apiKey: storeBStaffKey,
    })).response.status).toBe(403);

    const ownerArchivedPrev = await requestJson(
      `/api/friends/${friendId}/salon-charts/${mistakeInAId}?expectedVersion=1`,
      { method: 'DELETE', apiKey: storeBOwnerKey },
    );
    expect(ownerArchivedPrev.response.status).toBe(200);

    const chartBRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: storeBStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-25',
        visibilityScope: 'all_staff',
        treatmentSummary: '店舗Bでの来店カルテ',
      },
    });
    expect(chartBRes.response.status).toBe(201);

    // 2. 切り戻し（B → A）：店舗Aスタッフ・元担当本人が再び見られ、店舗B専任からは 404 になり、店舗Bの注意は previousNotes に移る
    await nativeDb.prepare("UPDATE account_handovers SET status = 'completed', completed_at = ?1 WHERE id = ?2")
      .bind(new Date().toISOString(), handoverAB).run();
    expect(await rollbackHandover(createProxiedDb(), handoverAB, {})).toMatchObject({ ok: true, restoredCount: 1 });

    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: storeBStaffKey })).response.status).toBe(404);
    const backInA = await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: otherStaffKey });
    expect(backInA.response.status).toBe(200);
    expect(backInA.json.data.note?.cautionNote).toBe('店舗A記録：過酸化水素3%以下で施術');
    expect(backInA.json.data.previousNotes[0]).toMatchObject({
      lineAccountId: storeB,
      previousStoreLabel: '前の店：店舗B',
      canEdit: false,
    });
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${limChartId}`, { apiKey: assignedStaffKey })).response.status).toBe(200);

    // 3. 3店（A → B → C）を回った場合：店舗Cの注意が無くても A・B 両方の注意と全体カルテが見え、A・Bのみ担当の adminKey からは 404
    await handover(storeA, storeB);
    await handover(storeB, storeC);

    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: ownerKey })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: storeBStaffKey })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: adminKey })).response.status).toBe(404);

    const viewInC = await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: storeCStaffKey });
    expect(viewInC.response.status).toBe(200);
    expect(viewInC.json.data.note).toBeNull();
    expect(viewInC.json.data.previousNotes.map((n: any) => n.previousStoreLabel).sort()).toEqual([
      '前の店：店舗A',
      '前の店：店舗B',
    ]);
    const readableLabelsInC = viewInC.json.data.items
      .filter((i: any) => !i.restricted)
      .map((i: any) => i.previousStoreLabel)
      .sort();
    expect(readableLabelsInC).toEqual(['前の店：店舗A', '前の店：店舗B']);

    const auditInC = await nativeDb.prepare(
      "SELECT line_account_id FROM audit_events WHERE action = 'salon_chart_note.view' AND target_id = ?1 ORDER BY rowid DESC LIMIT 1",
    ).bind(friendId).first<{ line_account_id: string }>();
    expect(auditInC).toEqual({ line_account_id: storeC });
  }, 60_000);
});
