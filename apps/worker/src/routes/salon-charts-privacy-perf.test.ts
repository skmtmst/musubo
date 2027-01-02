import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { authMiddleware } from '../middleware/auth.js';
import { businessAuditMiddleware } from '../middleware/business-audit.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { outputAuditMiddleware } from '../middleware/output-audit.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { makeAiDraft } from '../services/ai-drafts.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';
import { fireEvent } from '../services/event-bus.js';
import { expandVariables } from '../services/message-interpolation.js';
import { processPersonalDataRetention, RETENTION_POLICY_KEY } from '../services/personal-data-retention.js';
import { processTenantDataPurge } from '../services/tenant-data-purge.js';
import type { Env } from '../worker-env.js';
import booking from './booking.js';
import { broadcasts } from './broadcasts.js';
import { customerDownloads } from './customer-downloads.js';
import { fileScan } from './file-scan.js';
import { friendMigrations } from './friend-migrations.js';
import { friends } from './friends.js';
import { images } from './images.js';
import interpolation from './interpolation.js';
import { liffRoutes } from './liff.js';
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

type AuditBeforeRunHook = (sql: string) => Promise<void>;
let auditBeforeRunHook: AuditBeforeRunHook | null = null;
let enforceSalonAuditOnly = true;
let measuredRowsRead = 0;
let measuredQueryCount = 0;

function createProxiedDb(): D1Database {
  return new Proxy(nativeDb, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (enforceSalonAuditOnly && sql.includes('INTO audit_events')) {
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
                if (member === 'all') {
                  return async () => {
                    const res = await inner.all();
                    measuredQueryCount += 1;
                    measuredRowsRead += Number((res as any)?.meta?.rows_read ?? 0);
                    return res;
                  };
                }
                if (member === 'first') {
                  return async (colName?: string) => {
                    const raw = await inner.all();
                    measuredQueryCount += 1;
                    measuredRowsRead += Number((raw as any)?.meta?.rows_read ?? 0);
                    const firstRow = (raw.results?.[0] as Record<string, unknown> | undefined) ?? null;
                    if (!firstRow) return null;
                    return colName ? (firstRow[colName] ?? null) : firstRow;
                  };
                }
                if (member === 'run') {
                  return async () => {
                    if (auditBeforeRunHook && (sql.trimStart().startsWith('WITH scope AS') || sql.includes('INTO audit_events'))) {
                      const hook = auditBeforeRunHook;
                      if (hook) await hook(sql);
                    }
                    const res = await inner.run();
                    measuredQueryCount += 1;
                    measuredRowsRead += Number((res as any)?.meta?.rows_read ?? 0);
                    return res;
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

function buildApp() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.use('/api/*', outputAuditMiddleware);
  instance.use('*', tenantScopeMiddleware);
  instance.use('/api/*', businessAuditMiddleware);
  instance.use('/api/*', featureEnforcementMiddleware);
  instance.route('/', customerDownloads);
  instance.route('/', friendMigrations);
  instance.route('/', salonChartPhotos);
  instance.route('/', salonCharts);
  instance.route('/', friends);
  instance.route('/', booking);
  instance.route('/', broadcasts);
  instance.route('/', interpolation);
  instance.route('/', liffRoutes);
  instance.route('/', fileScan);
  instance.route('/', images);
  instance.onError(unhandledWorkerError);
  return instance;
}

function bindings(extra: Partial<Env['Bindings']> = {}): Env['Bindings'] {
  return {
    DB: createProxiedDb(),
    IMAGES: nativeR2,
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

describe('サロンカルテ権限マトリクス・遅延監査フェンス・外部6面非流出・2,000件ページング実測（Miniflare D1/R2）', () => {
  let storeA: string;
  let storeOtherTenant: string;
  let friendId: string;
  let foreignFriendId: string;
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
  let noFriendsPermKey: string;
  let hqOperatorKey: string;
  let hqViewerKey: string;
  let bookingStaffId: string;
  let bookingReadOnlyStaffId: string;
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
      nativeDb.prepare("INSERT OR IGNORE INTO tenants(id, name, status) VALUES ('tenant-foreign', '別テナント', 'active')"),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES (?1, 'false')").bind(`auth.mfa.required:${DEFAULT_TENANT_ID}`),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES ('auth.mfa.required:tenant-foreign', 'false')"),
    ]);
  }, 120_000);

  afterAll(async () => {
    await mf?.dispose();
  });

  beforeEach(async () => {
    seq += 1;
    auditBeforeRunHook = null;
    enforceSalonAuditOnly = true;
    measuredRowsRead = 0;
    measuredQueryCount = 0;

    storeA = `sp-store-a-${seq}`;
    storeOtherTenant = `sp-store-foreign-${seq}`;
    friendId = `sp-friend-${seq}`;
    foreignFriendId = `sp-friend-foreign-${seq}`;

    ownerMemberId = `sp-owner-${seq}`;
    ownerKey = `sp-key-owner-${seq}`;
    adminMemberId = `sp-admin-${seq}`;
    adminKey = `sp-key-admin-${seq}`;
    assignedStaffMemberId = `sp-member-assigned-${seq}`;
    assignedStaffKey = `sp-key-assigned-${seq}`;
    assignedReadOnlyMemberId = `sp-member-ro-${seq}`;
    assignedReadOnlyKey = `sp-key-ro-${seq}`;
    otherStaffMemberId = `sp-member-other-${seq}`;
    otherStaffKey = `sp-key-other-${seq}`;
    noFriendsPermKey = `sp-key-nofriends-${seq}`;
    hqOperatorKey = `sp-key-hq-op-${seq}`;
    hqViewerKey = `sp-key-hq-view-${seq}`;
    bookingStaffId = `sp-bstaff-a-${seq}`;
    bookingReadOnlyStaffId = `sp-bstaff-ro-${seq}`;
    bookingOtherStaffId = `sp-bstaff-other-${seq}`;
    menuId = `sp-menu-${seq}`;

    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, liff_id, is_active) VALUES (?1, 'サロン本店', ?1, 'tok', 'sec', ?2, ?3, 1)",
      ).bind(storeA, DEFAULT_TENANT_ID, `liff-${seq}`),
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '他社サロン', ?1, 'tok', 'sec', 'tenant-foreign', 1)",
      ).bind(storeOtherTenant),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name, is_following) VALUES (?1, ?2, ?3, '山田花子シークレット名', 1)",
      ).bind(friendId, `U-${friendId}`, storeA),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name, is_following) VALUES (?1, ?2, ?3, '他社顧客名', 1)",
      ).bind(foreignFriendId, `U-${foreignFriendId}`, storeOtherTenant),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, 'オーナー', 'owner', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(ownerMemberId, ownerKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(ownerMemberId, storeA),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '管理者', 'admin', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(adminMemberId, adminKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(adminMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '担当編集可', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(assignedStaffMemberId, assignedStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(assignedStaffMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '担当閲覧のみ', 'staff', ?2, 1, ?3, 'accounts', '[]', '["/friends"]', 'read_only')`,
      ).bind(assignedReadOnlyMemberId, assignedReadOnlyKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(assignedReadOnlyMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '別担当', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(otherStaffMemberId, otherStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(otherStaffMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '権限なし担当', 'staff', ?2, 1, ?3, 'accounts', '["/tags"]', '[]', 'full')`,
      ).bind(`sp-nofriends-${seq}`, noFriendsPermKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(`sp-nofriends-${seq}`, storeA),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括運用', 'staff', 'hq_operator', ?2, 1, ?3, 'all', '[]', '[]', 'full')",
      ).bind(`sp-hq-op-${seq}`, hqOperatorKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括閲覧', 'staff', 'hq_viewer', ?2, 1, ?3, 'all', '[]', '[]', 'read_only')",
      ).bind(`sp-hq-view-${seq}`, hqViewerKey, DEFAULT_TENANT_ID),

      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active) VALUES (?1, ?2, 'スタイリストA', 'スタイリストA', ?3, 1)",
      ).bind(bookingStaffId, storeA, assignedStaffMemberId),
      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active) VALUES (?1, ?2, 'スタイリストRO', 'スタイリストRO', ?3, 1)",
      ).bind(bookingReadOnlyStaffId, storeA, assignedReadOnlyMemberId),
      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active) VALUES (?1, ?2, 'スタイリスト別', 'スタイリスト別', ?3, 1)",
      ).bind(bookingOtherStaffId, storeA, otherStaffMemberId),
      nativeDb.prepare(
        "INSERT INTO menus(id, line_account_id, name, duration_minutes, base_price, is_active) VALUES (?1, ?2, '似合わせカット', 60, 6600, 1)",
      ).bind(menuId, storeA),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function requestApp(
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
    return app.request(
      `https://api.example.test${path}`,
      {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      },
      bindings(),
    );
  }

  async function requestJson(
    path: string,
    options: {
      method?: string;
      apiKey?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) {
    const response = await requestApp(path, options);
    const json = (await response.json()) as Record<string, any>;
    return { response, json };
  }

  async function uploadPhoto(targetFriendId: string, apiKey: string, filename = 'secret-shot.png') {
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

  it('【S4・R2】権限マトリクス（閲覧のみ担当本人・自己締め出し拒否・統括・退職後非拡大・担当付替え監査）と1時間集約監査・ログ非出力・3削除経路の遅延監査フェンスを満たす', async () => {
    const logLines: string[] = [];
    for (const level of ['info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logLines.push(JSON.stringify(args));
      });
    }

    // 友だち権限を持たないスタッフは 403
    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: noFriendsPermKey })).response.status).toBe(403);

    // 一般スタッフが他担当または担当未選択で assigned_and_managers にする自己締め出しは 422 で拒否
    const selfLockoutOther = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingReadOnlyStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: '他担当での限定作成試行',
      },
    });
    expect(selfLockoutOther.response.status).toBe(422);
    expect(selfLockoutOther.json.code).toBe('self_lockout_forbidden');

    const selfLockoutNull = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: null,
        visitDate: '2026-12-30',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: '担当未指定での限定作成試行',
      },
    });
    expect(selfLockoutNull.response.status).toBe(422);

    // 管理者が「閲覧のみ担当スタッフ（bookingReadOnlyStaffId）」を担当にした限定カルテと毎回の注意を登録する
    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: adminKey,
      body: { cautionNote: '監査非記録チェック注意文5511', isAttention: true, expectedVersion: 0 },
    })).response.status).toBe(200);

    const upPhoto = await uploadPhoto(friendId, adminKey, 'audit-secret-filename-5522.png');
    const photoId = upPhoto.json.data.photo.id as string;

    const roChartCreate = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: adminKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingReadOnlyStaffId,
        visitDate: '2026-12-30',
        menuSummary: '監査非記録メニュー5533',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: '監査非記録トリートメント5544',
        formulaNote: '監査非記録レシピ5555',
        nextProposal: '監査非記録提案5566',
        cautionNote: '監査非記録当日注意5577',
        photos: [{ id: photoId, caption: '監査非記録キャプション5588' }],
      },
    });
    expect(roChartCreate.response.status).toBe(201);
    const chartId = roChartCreate.json.data.chart.id as string;

    // ①担当本人かつ閲覧のみ（assignedReadOnlyKey）は GET 一覧・GET 詳細・写真取得のすべてが 200 で読め、PUT/POST/DELETE は 403
    const roList1 = await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: assignedReadOnlyKey });
    expect(roList1.response.status).toBe(200);
    expect(roList1.json.data.permissions.readOnly).toBe(true);
    expect(roList1.json.data.items[0].restricted).toBe(false);
    expect(roList1.json.data.selectedChart?.treatmentSummary).toBe('監査非記録トリートメント5544');

    const roDetail1 = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: assignedReadOnlyKey });
    expect(roDetail1.response.status).toBe(200);
    expect((await requestApp(`/api/salon-chart-photos/${photoId}/content`, { apiKey: assignedReadOnlyKey })).status).toBe(200);

    // 同じ1時間枠内で再度「注意」「カルテ本文」「写真」を閲覧しても、それぞれ独立した1行ずつのまま増えない
    expect((await requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: assignedReadOnlyKey })).response.status).toBe(200);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: assignedReadOnlyKey })).response.status).toBe(200);
    expect((await requestApp(`/api/salon-chart-photos/${photoId}/content`, { apiKey: assignedReadOnlyKey })).status).toBe(200);

    const viewAudits = await nativeDb.prepare(
      "SELECT action, source_id FROM audit_events WHERE actor_principal_id = ?1 AND result = 'success' ORDER BY action ASC",
    ).bind(assignedReadOnlyMemberId).all<{ action: string; source_id: string }>();
    expect(viewAudits.results.map((r) => r.action)).toEqual([
      'salon_chart.view',
      'salon_chart_note.view',
      'salon_chart_photo.view',
    ]);

    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: assignedReadOnlyKey,
      body: { expectedVersion: 1, visitDate: '2026-12-30', treatmentSummary: '閲覧のみ更新試行' },
    })).response.status).toBe(403);
    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedReadOnlyKey,
      body: { cautionNote: '閲覧のみ注意更新', isAttention: false, expectedVersion: 1 },
    })).response.status).toBe(403);

    // ②統括 operator（読み書き可）と統括 viewer（GETのみ可）は自テナントで通り、他テナント店舗では 404
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: hqViewerKey })).response.status).toBe(200);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: hqViewerKey,
      body: { expectedVersion: 1, visitDate: '2026-12-30', treatmentSummary: '統括閲覧の更新試行' },
    })).response.status).toBe(403);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: hqOperatorKey })).response.status).toBe(200);
    expect((await requestJson(`/api/friends/${foreignFriendId}/salon-charts`, { apiKey: hqOperatorKey })).response.status).toBe(404);
    expect((await requestJson(`/api/friends/${foreignFriendId}/salon-charts`, { apiKey: hqViewerKey })).response.status).toBe(404);

    // ③担当スタッフが退職（deleted_at 設定）しても限定カルテの公開範囲は広がらず、一般スタッフ全員から 403 のままになる
    await nativeDb.prepare("UPDATE staff SET deleted_at = '2026-12-30T10:00:00Z' WHERE id = ?1").bind(bookingReadOnlyStaffId).run();
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: assignedReadOnlyKey })).response.status).toBe(403);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: otherStaffKey })).response.status).toBe(403);

    const adminViewRetired = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: adminKey });
    expect(adminViewRetired.response.status).toBe(200);
    expect(adminViewRetired.json.data.chart.staffIsRetired).toBe(true);

    // 管理者が新しい現役担当（bookingStaffId）へ付け替えると、前後の staffId が audit_events に記録され、新担当本人が閲覧可能になる
    const reassigned = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: adminKey,
      body: {
        expectedVersion: 1,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: '監査非記録トリートメント5544',
        photos: [{ id: photoId }],
      },
    });
    expect(reassigned.response.status).toBe(200);
    expect(reassigned.json.data.chart.staffIsRetired).toBe(false);
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, { apiKey: assignedStaffKey })).response.status).toBe(200);

    const reassignAudit = await nativeDb.prepare(
      "SELECT before_json, after_json, risk_level FROM audit_events WHERE action = 'salon_chart.update' AND target_id = ?1 AND result = 'success' ORDER BY rowid DESC LIMIT 1",
    ).bind(chartId).first<{ before_json: string; after_json: string; risk_level: string }>();
    expect(JSON.parse(reassignAudit!.before_json)).toMatchObject({
      staffId: bookingReadOnlyStaffId,
      visibilityScope: 'assigned_and_managers',
    });
    expect(JSON.parse(reassignAudit!.after_json)).toMatchObject({
      staffId: bookingStaffId,
      staffChanged: true,
      visibilityChanged: false,
    });

    // assigned_and_managers → all_staff へ緩和すると risk_level = 'high' が記録される
    const relaxed = await requestJson(`/api/friends/${friendId}/salon-charts/${chartId}`, {
      method: 'PUT',
      apiKey: adminKey,
      body: {
        expectedVersion: 2,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'all_staff',
        treatmentSummary: '監査非記録トリートメント5544',
        photos: [{ id: photoId }],
      },
    });
    expect(relaxed.response.status).toBe(200);
    const relaxAudit = await nativeDb.prepare(
      "SELECT risk_level FROM audit_events WHERE action = 'salon_chart.update' AND target_id = ?1 AND result = 'success' ORDER BY rowid DESC LIMIT 1",
    ).bind(chartId).first<{ risk_level: string }>();
    expect(relaxAudit?.risk_level).toBe('high');

    // ④監査テーブルとログ出力のどちらにも施術本文・配合・提案・注意・メニュー・顧客名・ファイル名・R2キーが1文字も含まれない
    const allAuditsDump = JSON.stringify(
      (await nativeDb.prepare("SELECT * FROM audit_events WHERE action GLOB 'salon_chart*'").all()).results,
    );
    for (const secretMarker of [
      '監査非記録チェック注意文5511',
      'audit-secret-filename-5522.png',
      '監査非記録メニュー5533',
      '監査非記録トリートメント5544',
      '監査非記録レシピ5555',
      '監査非記録提案5566',
      '監査非記録当日注意5577',
      '監査非記録キャプション5588',
      '山田花子シークレット名',
      'private/salon-charts/',
    ]) {
      expect(allAuditsDump).not.toContain(secretMarker);
      expect(logLines.join('\n')).not.toContain(secretMarker);
    }

    // ⑤遅延監査フェンス（R2）：認可後に停止 → ①本人削除・②ブロック後保存期限削除・③退会90日後削除が完了 → 再開しても ID が一切再出現しない
    // (a) 本人削除（deleteCustomerData）との競合
    let releasePauseA!: () => void;
    const pauseGateA = new Promise<void>((resolve) => {
      releasePauseA = resolve;
    });
    let markPausedA!: () => void;
    const pausedA = new Promise<void>((resolve) => {
      markPausedA = resolve;
    });
    let hookedOnceA = false;
    auditBeforeRunHook = async () => {
      if (!hookedOnceA) {
        hookedOnceA = true;
        markPausedA();
        await pauseGateA;
      }
    };

    const delayedGetPromise = requestJson(`/api/friends/${friendId}/salon-charts`, { apiKey: ownerKey });
    await pausedA;
    auditBeforeRunHook = null;

    enforceSalonAuditOnly = false;
    await deleteCustomerData(
      { DB: nativeDb, IMAGES: nativeR2 },
      { kind: 'friend_data', id: friendId, friendId, accountId: storeA, lineUserId: `U-${friendId}` } as any,
      ownerMemberId,
    );
    enforceSalonAuditOnly = true;

    releasePauseA();
    await delayedGetPromise;

    const auditsAfterFriendDelete = JSON.stringify(
      (await nativeDb.prepare("SELECT target_id, source_id, before_json, after_json FROM audit_events WHERE action GLOB 'salon_chart*'").all()).results,
    );
    expect(auditsAfterFriendDelete).not.toContain(friendId);
    expect(auditsAfterFriendDelete).not.toContain(chartId);
    expect(auditsAfterFriendDelete).not.toContain(photoId);

    // (b) ブロック後保存期限削除（processPersonalDataRetention）との競合（403 拒否監査の遅延再開）
    const retFriendId = `sp-ret-friend-${seq}`;
    const retChartId = `sp-ret-chart-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name, is_following, last_unfollowed_at) VALUES (?1, ?2, ?3, '期限削除顧客', 0, '2020-01-01T00:00:00Z')",
      ).bind(retFriendId, `U-${retFriendId}`, storeA),
      nativeDb.prepare(
        "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, staff_id, visit_date, visibility_scope, treatment_summary) VALUES (?1, ?2, ?3, ?4, '2026-12-01', 'assigned_and_managers', '期限削除対象カルテ')",
      ).bind(retChartId, storeA, retFriendId, bookingStaffId),
      nativeDb.prepare(
        "INSERT OR REPLACE INTO account_settings(line_account_id, key, value, updated_at) VALUES (?1, ?2, ?3, '2026-12-30T00:00:00Z')",
      ).bind(storeA, RETENTION_POLICY_KEY, JSON.stringify({ enabled: true, hold: false, responseDays: 365, blockedFriendDays: 30 })),
    ]);

    let releasePauseB!: () => void;
    const pauseGateB = new Promise<void>((resolve) => {
      releasePauseB = resolve;
    });
    let markPausedB!: () => void;
    const pausedB = new Promise<void>((resolve) => {
      markPausedB = resolve;
    });
    auditBeforeRunHook = async () => {
      auditBeforeRunHook = null;
      markPausedB();
      await pauseGateB;
    };

    const delayedDeniedPromise = requestJson(`/api/friends/${retFriendId}/salon-charts/${retChartId}`, {
      apiKey: otherStaffKey,
    });
    await pausedB;

    enforceSalonAuditOnly = false;
    const retentionResult = await processPersonalDataRetention({ DB: nativeDb, IMAGES: nativeR2 });
    expect(retentionResult.deleted).toBe(1);
    enforceSalonAuditOnly = true;

    releasePauseB();
    expect((await delayedDeniedPromise).response.status).toBe(403);

    const auditsAfterRetention = JSON.stringify(
      (await nativeDb.prepare("SELECT target_id, source_id, before_json, after_json FROM audit_events WHERE action GLOB 'salon_chart*'").all()).results,
    );
    expect(auditsAfterRetention).not.toContain(retFriendId);
    expect(auditsAfterRetention).not.toContain(retChartId);

    // (c) 退会90日後削除（processTenantDataPurge）との競合：再開後の audit_events で8個人列すべてが NULL になる
    const purgeTenantId = `tenant-purge-${seq}`;
    const purgeStoreId = `store-purge-${seq}`;
    const purgeFriendId = `friend-purge-${seq}`;
    const purgeStaffKey = `key-purge-${seq}`;
    const purgeChartId = `chart-purge-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare("INSERT INTO tenants(id, name, status) VALUES (?1, '退会予定社', 'active')").bind(purgeTenantId),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES (?1, 'false')").bind(`auth.mfa.required:${purgeTenantId}`),
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '退会店舗', ?1, 'tok', 'sec', ?2, 1)",
      ).bind(purgeStoreId, purgeTenantId),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, '退会店舗顧客')",
      ).bind(purgeFriendId, `U-${purgeFriendId}`, purgeStoreId),
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '退会店オーナー', 'owner', ?2, 1, ?3, 'all', '[]', '[]', 'full')",
      ).bind(`owner-purge-${seq}`, purgeStaffKey, purgeTenantId),
      nativeDb.prepare(
        "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, visibility_scope, treatment_summary) VALUES (?1, ?2, ?3, '2026-12-01', 'all_staff', '退会店舗カルテ')",
      ).bind(purgeChartId, purgeStoreId, purgeFriendId),
    ]);

    let releasePauseC!: () => void;
    const pauseGateC = new Promise<void>((resolve) => {
      releasePauseC = resolve;
    });
    let markPausedC!: () => void;
    const pausedC = new Promise<void>((resolve) => {
      markPausedC = resolve;
    });
    auditBeforeRunHook = async () => {
      auditBeforeRunHook = null;
      markPausedC();
      await pauseGateC;
    };

    const delayedTenantGet = requestJson(`/api/friends/${purgeFriendId}/salon-charts/${purgeChartId}`, {
      apiKey: purgeStaffKey,
    });
    await pausedC;

    await nativeDb.prepare(
      "UPDATE tenants SET plan_status = 'canceled', purge_requested_at = '2020-01-01T00:00:00Z', retention_anchor_at = '2020-01-01T00:00:00Z' WHERE id = ?1",
    ).bind(purgeTenantId).run();
    enforceSalonAuditOnly = false;
    await processTenantDataPurge({ DB: nativeDb, IMAGES: nativeR2 } as unknown as Env['Bindings'], {
      now: '2026-12-30T12:00:00Z',
    });
    enforceSalonAuditOnly = true;

    releasePauseC();
    await delayedTenantGet;

    const purgedTenantAudits = await nativeDb.prepare(
      `SELECT source_id, actor_principal_id, target_id, before_json, after_json, reason, request_trace_id, ip_prefix, line_account_id
         FROM audit_events
        WHERE tenant_id = ?1`,
    ).bind(purgeTenantId).all<Record<string, unknown>>();
    expect(purgedTenantAudits.results.length).toBeGreaterThanOrEqual(1);
    for (const row of purgedTenantAudits.results) {
      expect(row).toEqual({
        source_id: null,
        actor_principal_id: null,
        target_id: null,
        before_json: null,
        after_json: null,
        reason: null,
        request_trace_id: null,
        ip_prefix: null,
        line_account_id: null,
      });
    }
  }, 90_000);

  it('カルテ本文・薬剤・提案・毎回の注意・写真が外部および隣接6面（LIFF/LINE差込・友だちAPI・友だち/予約CSVと予約詳細・Webhook・AI要約/下書き・配信セグメント）に一切出ない', async () => {
    const MARKERS = [
      'MARKER_FIXED_NOTE_991',
      'MARKER_TREATMENT_992',
      'MARKER_FORMULA_993',
      'MARKER_PROPOSAL_994',
      'MARKER_DAY_CAUTION_995',
      'MARKER_CHART_MENU_996',
      'marker-secret-photo-997.png',
      'private/salon-charts/',
    ];

    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: ownerKey,
      body: { cautionNote: 'MARKER_FIXED_NOTE_991', isAttention: true, expectedVersion: 0 },
    })).response.status).toBe(200);

    const up = await uploadPhoto(friendId, ownerKey, 'marker-secret-photo-997.png');
    const photoId = up.json.data.photo.id as string;

    const bookingId = `sp-leak-bk-${seq}`;
    await nativeDb.prepare(
      `INSERT INTO bookings(id, line_account_id, friend_id, menu_id, staff_id, starts_at, ends_at, block_ends_at, status, price_at_booking, customer_note, internal_note, requested_at)
       VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-30T06:00:00.000Z', '2026-12-30T07:00:00.000Z', '2026-12-30T07:00:00.000Z', 'confirmed', 6600, '客希望メモ', '予約社内メモ', '2026-12-29T00:00:00.000Z')`,
    ).bind(bookingId, storeA, friendId, menuId, bookingStaffId).run();

    const chartCreated = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: ownerKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        bookingId,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        menuSummary: 'MARKER_CHART_MENU_996',
        visibilityScope: 'all_staff',
        treatmentSummary: 'MARKER_TREATMENT_992',
        formulaNote: 'MARKER_FORMULA_993',
        nextProposal: 'MARKER_PROPOSAL_994',
        cautionNote: 'MARKER_DAY_CAUTION_995',
        photos: [{ id: photoId, caption: 'MARKER_PROPOSAL_994' }],
      },
    });
    expect(chartCreated.response.status).toBe(201);

    const collectedOutputs: string[] = [];

    // ① LIFF 公開口・ファイル口・LINE 差し込み候補・変数展開
    for (const liffPath of [
      `/api/liff/config?liffId=liff-${seq}`,
      `/api/liff/customer-look?liffId=liff-${seq}`,
      `/api/liff/files/${photoId}/download`,
    ]) {
      const res = await requestApp(liffPath);
      collectedOutputs.push(await res.text());
    }
    const interpRes = await requestApp(
      `/api/interpolation/candidates?accountId=${encodeURIComponent(storeA)}&surface=broadcast&media=line`,
      { apiKey: ownerKey },
    );
    expect(interpRes.status).toBe(200);
    collectedOutputs.push(await interpRes.text());
    const renderedMsg = expandVariables(
      'こんにちは {{name}} 様',
      { id: friendId, display_name: '山田花子', user_id: `U-${friendId}`, metadata: '{}' },
      'https://api.example.test',
      'text',
    );
    collectedOutputs.push(renderedMsg);

    // ② 友だち関連 API 一式
    for (const friendPath of [
      `/api/friends?account_id=${storeA}`,
      `/api/friends/${friendId}?account_id=${storeA}`,
      `/api/friends/${friendId}/summary?account_id=${storeA}`,
      `/api/friends/${friendId}/timeline?account_id=${storeA}`,
    ]) {
      const res = await requestApp(friendPath, { apiKey: ownerKey });
      expect(res.status).toBe(200);
      collectedOutputs.push(await res.text());
    }

    // ③ 友だち CSV・予約台帳 CSV・予約管理詳細 API
    enforceSalonAuditOnly = false;
    const friendCsvJob = await requestJson('/api/friends/exports', {
      method: 'POST',
      apiKey: ownerKey,
      body: { accountId: storeA, columns: ['basic'], encoding: 'utf-8' },
    });
    expect(friendCsvJob.response.status).toBe(201);
    const exportJobId = friendCsvJob.json?.data?.id as string;
    expect(exportJobId).toBeTruthy();
    const dl = await requestApp(`/api/friends/exports/${exportJobId}/download`, { apiKey: ownerKey });
    expect(dl.status).toBe(200);
    const friendCsvText = await dl.text();
    expect(friendCsvText).toContain('山田花子シークレット名');
    collectedOutputs.push(friendCsvText);
    const bookingCsvRes = await requestApp(
      `/api/booking/admin/bookings.csv?account_id=${encodeURIComponent(storeA)}&status=all`,
      { apiKey: ownerKey },
    );
    expect(bookingCsvRes.status).toBe(200);
    const bookingCsvText = await bookingCsvRes.text();
    expect(bookingCsvText).toContain(bookingId);
    collectedOutputs.push(bookingCsvText);

    const bookingDetailRes = await requestApp(
      `/api/booking/admin/bookings/${encodeURIComponent(bookingId)}?account_id=${encodeURIComponent(storeA)}`,
      { apiKey: ownerKey },
    );
    expect(bookingDetailRes.status).toBe(200);
    collectedOutputs.push(await bookingDetailRes.text());

    // ④ 送信 Webhook（カルテ/注意の保存では1件も発火せず、通常の message_received 発火にも混入しない）
    const whId = `sp-wh-${seq}`;
    const chatId = `sp-chat-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare(
        `INSERT INTO outgoing_webhooks(id, name, url, event_types, is_active, line_account_id)
         VALUES (?1, '外部Webhook', 'https://webhook.example.com/receive', '["*","message_received"]', 1, ?2)`,
      ).bind(whId, storeA),
      nativeDb.prepare(
        "INSERT INTO ai_settings(account_id, mode, updated_by) VALUES (?1, 'draft_only', ?2)",
      ).bind(storeA, ownerMemberId),
      nativeDb.prepare(
        "INSERT INTO chats(id, friend_id, line_account_id, created_at, updated_at) VALUES (?1, ?2, ?3, '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')",
      ).bind(chatId, friendId, storeA),
      nativeDb.prepare(
        "INSERT INTO messages_log(id, friend_id, line_account_id, direction, message_type, content) VALUES (?1, ?2, ?3, 'incoming', 'text', '次回の予約時間を相談したいです')",
      ).bind(`sp-msg-${seq}`, friendId, storeA),
    ]);

    expect(
      (await nativeDb.prepare('SELECT COUNT(*) AS n FROM outgoing_webhook_deliveries WHERE line_account_id = ?1').bind(storeA).first<{ n: number }>())!.n,
    ).toBe(0);

    vi.stubGlobal('fetch', vi.fn(async (inputUrl: unknown, init?: RequestInit) => {
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      collectedOutputs.push(`${String(inputUrl)}:${bodyStr}`);
      if (String(inputUrl).includes('openai.com')) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ lines: ['要約A', '要約B', '要約C'], text: '返信案です', sourceIds: [] }) } }],
        });
      }
      return new Response('ok', { status: 200 });
    }));

    await fireEvent(
      nativeDb,
      'message_received',
      {
        friendId,
        sourceEventId: `sp-evt-${seq}`,
        occurredAt: '2026-12-30T12:00:00.000Z',
        eventData: { text: 'こんにちは' },
      },
      'tok',
      storeA,
    );
    const deliveries = await nativeDb.prepare(
      'SELECT * FROM outgoing_webhook_deliveries WHERE line_account_id = ?1',
    ).bind(storeA).all();
    expect(deliveries.results.length).toBeGreaterThanOrEqual(1);
    collectedOutputs.push(JSON.stringify(deliveries.results));

    // ⑤ AI 要約・返信下書き
    const aiSummary = await makeAiDraft(nativeDb, {
      account: storeA,
      friend: friendId,
      chat: chatId,
      kind: 'summary',
      apiKey: 'test-openai-key',
      masked: false,
      providerEnabled: true,
    });
    const aiReply = await makeAiDraft(nativeDb, {
      account: storeA,
      friend: friendId,
      chat: chatId,
      kind: 'draft',
      apiKey: 'test-openai-key',
      masked: false,
      providerEnabled: true,
    });
    collectedOutputs.push(JSON.stringify(aiSummary), JSON.stringify(aiReply));

    // ⑥ 配信セグメント絞り込み（未知の salon_chart 条件は 400 で拒否され、通常の絞り込みにもカルテは一切関与しない）
    const illegalSeg = await requestJson('/api/segments/count', {
      method: 'POST',
      apiKey: ownerKey,
      body: {
        accountId: storeA,
        conditions: {
          operator: 'AND',
          rules: [{ type: 'salon_chart', value: 'MARKER_TREATMENT_992' }],
        },
      },
    });
    expect(illegalSeg.response.status).toBe(400);

    const normalSeg = await requestJson('/api/segments/count', {
      method: 'POST',
      apiKey: ownerKey,
      body: {
        accountId: storeA,
        conditions: {
          operator: 'AND',
          rules: [],
        },
      },
    });
    expect(normalSeg.response.status).toBe(200);
    collectedOutputs.push(JSON.stringify(normalSeg.json));
    enforceSalonAuditOnly = true;

    const joined = collectedOutputs.join('\n');
    for (const marker of MARKERS) {
      expect(joined).not.toContain(marker);
    }
  }, 60_000);

  it('1人2,000件・20件ずつのカーソル一覧で読む行数（rows_read）が総件数に比例せず、全100ページを欠落・重複ゼロで走破する', async () => {
    const smallFriendId = `sp-small-friend-${seq}`;
    const prevStoreId = `sp-prev-store-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '旧店舗', ?1, 'tok', 'sec', ?2, 1)",
      ).bind(prevStoreId, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, '60件顧客')",
      ).bind(smallFriendId, `U-${smallFriendId}`, storeA),
    ]);

    // 比較対照：60件のカルテを持つ友だち
    const smallBatch: D1PreparedStatement[] = [];
    for (let i = 0; i < 60; i += 1) {
      const day = String((i % 28) + 1).padStart(2, '0');
      smallBatch.push(
        nativeDb.prepare(
          `INSERT INTO salon_visit_charts(
             id, line_account_id, friend_id, staff_id, visit_date, visibility_scope,
             treatment_summary, created_at, updated_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, 'all_staff', ?6, ?7, ?7)`,
        ).bind(
          `sc60-${seq}-${i}`,
          storeA,
          smallFriendId,
          bookingStaffId,
          `2026-11-${day}`,
          `施術記録60-${i}`,
          `2026-11-${day}T10:00:00.000+09:00`,
        ),
      );
    }
    for (let offset = 0; offset < smallBatch.length; offset += 50) {
      await nativeDb.batch(smallBatch.slice(offset, offset + 50));
    }

    // 本測定：1人の友だちに 2,000 件の現役カルテ（引き継ぎ前の旧店舗分400件＋現在店舗分1,600件、同一来店日・同一作成時刻の500件塊を含む）を投入
    await nativeDb.prepare('UPDATE friends SET line_account_id = ?1 WHERE id = ?2').bind(prevStoreId, friendId).run();
    const prevBatch: D1PreparedStatement[] = [];
    const currBatch: D1PreparedStatement[] = [];
    for (let i = 0; i < 2000; i += 1) {
      const isBurst = i >= 800 && i < 1300;
      const month = String((Math.floor(i / 180) % 12) + 1).padStart(2, '0');
      const day = String((i % 28) + 1).padStart(2, '0');
      const visitDate = isBurst ? '2026-06-15' : `2026-${month}-${day}`;
      const createdAt = isBurst
        ? '2026-06-15T12:00:00.000+09:00'
        : `2026-${month}-${day}T${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000+09:00`;
      const acct = i % 5 === 0 ? prevStoreId : storeA;
      const stf = acct === storeA ? bookingStaffId : null;
      const stmt = nativeDb.prepare(
        `INSERT INTO salon_visit_charts(
           id, line_account_id, friend_id, staff_id, visit_date, visibility_scope,
           treatment_summary, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'all_staff', ?6, ?7, ?7)`,
      ).bind(
        `sc2k-${seq}-${String(i).padStart(4, '0')}`,
        acct,
        friendId,
        stf,
        visitDate,
        `施術記録2000-${i}`,
        createdAt,
      );
      if (acct === prevStoreId) {
        prevBatch.push(stmt);
      } else {
        currBatch.push(stmt);
      }
    }
    for (let offset = 0; offset < prevBatch.length; offset += 50) {
      await nativeDb.batch(prevBatch.slice(offset, offset + 50));
    }
    await nativeDb.prepare('UPDATE friends SET line_account_id = ?1 WHERE id = ?2').bind(storeA, friendId).run();
    for (let offset = 0; offset < currBatch.length; offset += 50) {
      await nativeDb.batch(currBatch.slice(offset, offset + 50));
    }

    // EXPLAIN QUERY PLAN で idx_salon_visit_charts_friend_date が使われ、全表走査や一時B-TREE並べ替えが発生しないことを検証
    const eqp = await nativeDb.prepare(
      `EXPLAIN QUERY PLAN
       SELECT * FROM (
         SELECT c.id FROM salon_visit_charts c
          WHERE c.friend_id = ?1 AND c.lifecycle_status = 'active'
            AND c.visit_date = ?2 AND c.created_at = ?3 AND c.line_account_id = ?4 AND c.rowid > ?5
          ORDER BY c.rowid ASC LIMIT 21
       )
       UNION ALL
       SELECT * FROM (
         SELECT c.id FROM salon_visit_charts c
          WHERE c.friend_id = ?1 AND c.lifecycle_status = 'active'
            AND c.visit_date = ?2 AND c.created_at = ?3 AND c.line_account_id > ?4
          ORDER BY c.line_account_id ASC, c.rowid ASC LIMIT 21
       )
       UNION ALL
       SELECT * FROM (
         SELECT c.id FROM salon_visit_charts c
          WHERE c.friend_id = ?1 AND c.lifecycle_status = 'active'
            AND c.visit_date = ?2 AND c.created_at < ?3
          ORDER BY c.created_at DESC, c.line_account_id ASC, c.rowid ASC LIMIT 21
       )
       UNION ALL
       SELECT * FROM (
         SELECT c.id FROM salon_visit_charts c
          WHERE c.friend_id = ?1 AND c.lifecycle_status = 'active'
            AND c.visit_date < ?2
          ORDER BY c.visit_date DESC, c.created_at DESC, c.line_account_id ASC, c.rowid ASC LIMIT 21
       )
       LIMIT 21`,
    ).bind(friendId, '2026-06-15', '2026-06-15T12:00:00.000+09:00', storeA, 100).all<{ detail: string }>();
    const planText = (eqp.results ?? []).map((r) => r.detail).join('\n');
    expect(planText).toContain('idx_salon_visit_charts_friend_date');
    expect(planText).not.toContain('SCAN c');
    expect(planText).not.toContain('USE TEMP B-TREE');

    // 60件顧客の1ページ目と2ページ目の rows_read を測定
    measuredRowsRead = 0;
    const smallP1 = await requestJson(`/api/friends/${smallFriendId}/salon-charts?limit=20`, { apiKey: assignedStaffKey });
    expect(smallP1.response.status).toBe(200);
    const smallP1RowsRead = measuredRowsRead;

    measuredRowsRead = 0;
    const smallP2 = await requestJson(
      `/api/friends/${smallFriendId}/salon-charts?limit=20&cursor=${encodeURIComponent(smallP1.json.data.paging.nextCursor)}`,
      { apiKey: assignedStaffKey },
    );
    expect(smallP2.response.status).toBe(200);
    const smallP2RowsRead = measuredRowsRead;

    // 2,000件顧客の全100ページ（20件×100ページ＝2,000件）を nextCursor で走破しつつ、各ページの rows_read を実測する
    const seenIds = new Set<string>();
    const perPageRowsRead: number[] = [];
    let cursor: string | null = null;

    for (let page = 1; page <= 100; page += 1) {
      measuredRowsRead = 0;
      measuredQueryCount = 0;
      const url = cursor
        ? `/api/friends/${friendId}/salon-charts?limit=20&cursor=${encodeURIComponent(cursor)}`
        : `/api/friends/${friendId}/salon-charts?limit=20`;
      const res = await requestJson(url, { apiKey: assignedStaffKey });
      expect(res.response.status).toBe(200);
      perPageRowsRead.push(measuredRowsRead);

      const pageItems = res.json.data.items as Array<{ id: string }>;
      expect(pageItems).toHaveLength(20);
      for (const item of pageItems) {
        expect(seenIds.has(item.id)).toBe(false);
        seenIds.add(item.id);
      }
      if (page < 100) {
        expect(res.json.data.paging.hasMore).toBe(true);
        expect(res.json.data.paging.nextCursor).toBeTruthy();
        cursor = res.json.data.paging.nextCursor;
      } else {
        expect(res.json.data.paging.hasMore).toBe(false);
        expect(res.json.data.paging.nextCursor).toBeNull();
      }
    }

    expect(seenIds.size).toBe(2000);

    const p1Rows = perPageRowsRead[0]!;
    const p2Rows = perPageRowsRead[1]!;
    const p50Rows = perPageRowsRead[49]!;
    const p100Rows = perPageRowsRead[99]!;
    const maxCursorPageRows = Math.max(...perPageRowsRead.slice(1));

    // 総件数 2,000 件に対して、1ページ目も 2〜100 ページ目（同一時刻バースト区間・最終ページを含む）も
    // rows_read が総件数に一切比例せず（60件時とほぼ同数の定数オーダー）、150行未満に収まることを検証する
    expect(p1Rows).toBeLessThan(150);
    expect(p2Rows).toBeLessThan(120);
    expect(p50Rows).toBeLessThan(120);
    expect(p100Rows).toBeLessThan(120);
    expect(maxCursorPageRows).toBeLessThan(150);
    expect(p100Rows).toBeLessThanOrEqual(smallP2RowsRead + 40);
    expect(p1Rows).toBeLessThanOrEqual(smallP1RowsRead + 40);
  }, 120_000);
});
