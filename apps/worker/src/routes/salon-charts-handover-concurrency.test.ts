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
import { moveHandoverFriend } from '../services/account-handover-move.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';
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

type QueryInterceptRule = {
  match: (sql: string, op: 'all' | 'first' | 'run') => boolean;
  timing: 'before' | 'after';
  once: boolean;
  handler: (sql: string) => Promise<void>;
};

let queryRule: QueryInterceptRule | null = null;
let beforeBatchHook: (() => Promise<void>) | null = null;
let afterBatchHook: (() => Promise<void>) | null = null;
let r2GetHook: ((key: string, target: R2Bucket) => Promise<R2ObjectBody | null>) | null = null;
let r2GetCalls = 0;
let enforceSalonAuditOnly = true;

function createProxiedDb(): D1Database {
  return new Proxy(nativeDb, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          if (beforeBatchHook) {
            const fn = beforeBatchHook;
            beforeBatchHook = null;
            await fn();
          }
          const res = await target.batch(stmts);
          if (afterBatchHook) {
            const fn = afterBatchHook;
            afterBatchHook = null;
            await fn();
          }
          return res;
        };
      }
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
                if (member === 'all' || member === 'first' || member === 'run') {
                  return async (...args: unknown[]) => {
                    const op = member as 'all' | 'first' | 'run';
                    const activeBefore = queryRule && queryRule.timing === 'before' && queryRule.match(sql, op)
                      ? queryRule
                      : null;
                    if (activeBefore) {
                      if (activeBefore.once) queryRule = null;
                      await activeBefore.handler(sql);
                    }
                    const fn = Reflect.get(inner, member) as (...a: unknown[]) => Promise<unknown>;
                    const out = await fn.apply(inner, args);
                    const activeAfter = queryRule && queryRule.timing === 'after' && queryRule.match(sql, op)
                      ? queryRule
                      : null;
                    if (activeAfter) {
                      if (activeAfter.once) queryRule = null;
                      await activeAfter.handler(sql);
                    }
                    return out;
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
      if (prop === 'get') {
        return async (key: string, options?: R2GetOptions) => {
          r2GetCalls += 1;
          if (r2GetHook) {
            return r2GetHook(key, target);
          }
          return options !== undefined ? target.get(key, options) : target.get(key);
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

function bindings(extra: Record<string, unknown> = {}): Env['Bindings'] {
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
    FILE_SCAN_ALLOWED_PAIRS: 'scan.example.com=FILE_SCAN_SECRET_PRIMARY',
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

describe('サロンカルテの引き継ぎ競合・削除後遅延応答・店舗指定整合性・カーソル走査（Miniflare D1/R2）', () => {
  let storeA: string;
  let storeB: string;
  let storeC: string;
  let friendId: string;
  let ownerMemberId: string;
  let ownerKey: string;
  let adminMemberId: string;
  let adminKey: string;
  let assignedStaffMemberId: string;
  let assignedStaffKey: string;
  let otherStaffMemberId: string;
  let otherStaffKey: string;
  let storeBStaffKey: string;
  let storeBOwnerMemberId: string;
  let storeBOwnerKey: string;
  let hqOperatorKey: string;
  let bookingStaffId: string;
  let bookingOtherStaffId: string;
  let logLines: string[];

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
    queryRule = null;
    beforeBatchHook = null;
    afterBatchHook = null;
    r2GetHook = null;
    r2GetCalls = 0;
    enforceSalonAuditOnly = true;
    logLines = [];
    for (const level of ['info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logLines.push(JSON.stringify(args));
      });
    }
    await clearBucketPrefix('private/');

    storeA = `hc-store-a-${seq}`;
    storeB = `hc-store-b-${seq}`;
    storeC = `hc-store-c-${seq}`;
    friendId = `hc-friend-${seq}`;

    ownerMemberId = `hc-owner-${seq}`;
    ownerKey = `hc-key-owner-${seq}`;
    adminMemberId = `hc-admin-${seq}`;
    adminKey = `hc-key-admin-${seq}`;
    assignedStaffMemberId = `hc-assigned-${seq}`;
    assignedStaffKey = `hc-key-assigned-${seq}`;
    otherStaffMemberId = `hc-other-${seq}`;
    otherStaffKey = `hc-key-other-${seq}`;
    storeBStaffKey = `hc-key-b-staff-${seq}`;
    storeBOwnerMemberId = `hc-b-owner-${seq}`;
    storeBOwnerKey = `hc-key-b-owner-${seq}`;
    hqOperatorKey = `hc-key-hq-op-${seq}`;
    bookingStaffId = `hc-bstaff-a-${seq}`;
    bookingOtherStaffId = `hc-bstaff-b-${seq}`;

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
         VALUES (?1, '別担当A', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(otherStaffMemberId, otherStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(otherStaffMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '店舗B担当', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(`hc-b-staff-${seq}`, storeBStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`hc-b-staff-${seq}`, storeB),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, 'オーナーB', 'owner', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(storeBOwnerMemberId, storeBOwnerKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(storeBOwnerMemberId, storeB),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括運用', 'staff', 'hq_operator', ?2, 1, ?3, 'all', '[]', '[]', 'full')",
      ).bind(`hc-hq-op-${seq}`, hqOperatorKey, DEFAULT_TENANT_ID),

      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active, sort_order) VALUES (?1, ?2, '美容師A', '美容師A', ?3, 1, 1)",
      ).bind(bookingStaffId, storeA, assignedStaffMemberId),
      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active, sort_order) VALUES (?1, ?2, '美容師B', '美容師B', ?3, 1, 2)",
      ).bind(bookingOtherStaffId, storeA, otherStaffMemberId),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function requestRaw(
    path: string,
    options: { method?: string; apiKey?: string; body?: unknown; rawBody?: BodyInit | null; headers?: Record<string, string>; envExtra?: Record<string, unknown> } = {},
  ): Promise<Response> {
    const app = buildApp();
    const method = options.method ?? 'GET';
    const hasJsonBody = options.body !== undefined;
    const headers: Record<string, string> = {
      ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      ...(hasJsonBody ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    };
    const reqBody = options.rawBody !== undefined ? options.rawBody : hasJsonBody ? JSON.stringify(options.body) : undefined;
    return app.request(`https://api.example.test${path}`, { method, headers, body: reqBody }, bindings(options.envExtra));
  }

  async function requestJson(
    path: string,
    options: { method?: string; apiKey?: string; body?: unknown; rawBody?: BodyInit | null; headers?: Record<string, string>; envExtra?: Record<string, unknown> } = {},
  ) {
    const response = await requestRaw(path, options);
    const json = (await response.json()) as Record<string, any>;
    return { response, json };
  }

  async function uploadPhoto(
    targetFriendId: string,
    apiKey: string,
    filename = 'photo.png',
    options: { query?: string; headers?: Record<string, string>; envExtra?: Record<string, unknown> } = {},
  ) {
    const qs = new URLSearchParams(options.query ?? '');
    qs.set('filename', filename);
    return requestJson(`/api/friends/${encodeURIComponent(targetFriendId)}/salon-chart-photos?${qs.toString()}`, {
      method: 'POST',
      apiKey,
      rawBody: VALID_PNG as unknown as BodyInit,
      headers: { 'Content-Type': 'image/png', ...(options.headers ?? {}) },
      envExtra: options.envExtra,
    });
  }

  async function handoverDirect(fromAccount: string, toAccount: string) {
    const handoverId = `ho-${friendId}-${fromAccount}-${toAccount}-${Math.random().toString(36).slice(2, 8)}`;
    await nativeDb.prepare(
      "INSERT INTO account_handovers(id, from_account_id, to_account_id, code, code_expires_at, status, created_at) VALUES (?1, ?2, ?3, ?1, '2999-01-01', 'executing', '2026-12-30')",
    ).bind(handoverId, fromAccount, toAccount).run();
    expect(
      await moveHandoverFriend(nativeDb, {
        handoverId,
        friendId,
        fromAccountId: fromAccount,
        toAccountId: toAccount,
        targetFriendId: null,
      }),
    ).toBe(true);
    return handoverId;
  }

  async function writeNewStoreSecretsDirect(tag: string) {
    const noteSecret = `NEW_STORE_NOTE_SECRET_${tag}`;
    const chartSecret = `NEW_STORE_CHART_SECRET_${tag}`;
    const nowIso = new Date().toISOString();
    await nativeDb.batch([
      nativeDb.prepare(
        `INSERT OR REPLACE INTO salon_friend_chart_notes(
           friend_id, line_account_id, caution_note, is_attention, lock_version, created_at, updated_at
         ) VALUES (?1, ?2, ?3, 1, 1, ?4, ?4)`,
      ).bind(friendId, storeB, noteSecret, nowIso),
      nativeDb.prepare(
        `INSERT INTO salon_visit_charts(
           id, line_account_id, friend_id, visit_date, visibility_scope, treatment_summary, formula_note, created_at, updated_at
         ) VALUES (?1, ?2, ?3, '2026-12-30', 'all_staff', ?4, ?4, ?5, ?5)`,
      ).bind(`b-secret-chart-${tag}-${seq}`, storeB, friendId, chartSecret, nowIso),
    ]);
    return { noteSecret, chartSecret };
  }

  async function countStoreAudits(accountId: string): Promise<number> {
    const row = await nativeDb.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE line_account_id = ?1 AND action GLOB 'salon_chart*'",
    ).bind(accountId).first<{ n: number }>();
    return Number(row?.n ?? 0);
  }

  it('一覧と詳細の読取途中で店舗引き継ぎが完了し新店が注意・カルテを追加しても、旧店の応答・監査・ログに一切出さず404とする', async () => {
    await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'OLD_STORE_A_NOTE_11', isAttention: false, expectedVersion: 0 },
    });
    const up = await uploadPhoto(friendId, assignedStaffKey, 'old-a.png');
    const photoId = up.json.data.photo.id as string;
    const created = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-28',
        treatmentSummary: 'OLD_STORE_A_CHART_22',
        photos: [{ id: photoId, caption: '旧店写真' }],
      },
    });
    const chartAId = created.json.data.chart.id as string;
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();

    // 1. 一覧：店舗認可を通過した直後・注意テーブル SELECT の直前で引き継ぎと新店注意PUTが完了した場合
    queryRule = {
      match: (sql, op) => op === 'all' && sql.includes('FROM salon_friend_chart_notes n'),
      timing: 'before',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        const savedInB = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
          method: 'PUT',
          apiKey: storeBStaffKey,
          body: { cautionNote: 'SECRET_B_NOTE_BEFORE_LIST_READ', isAttention: true, expectedVersion: 0 },
        });
        expect(savedInB.response.status).toBe(200);
      },
    };
    const listBeforeNote = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      apiKey: assignedStaffKey,
    });
    expect(listBeforeNote.response.status).toBe(404);
    expect(JSON.stringify(listBeforeNote.json)).not.toContain('SECRET_B_NOTE_BEFORE_LIST_READ');
    expect(JSON.stringify(listBeforeNote.json)).not.toContain('OLD_STORE_A_NOTE_11');
    expect(JSON.stringify(listBeforeNote.json)).not.toContain('OLD_STORE_A_CHART_22');
    expect(await countStoreAudits(storeA)).toBe(0);

    // 店舗Aへ戻して次の停止地点を検証する
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();

    // 2. 一覧：注意・一覧・選択中カルテをすべて読んだ後、閲覧監査を書く直前で引き継ぎが完了した場合も中身を捨てて404、旧店監査0件
    let secret2 = { noteSecret: '', chartSecret: '' };
    queryRule = {
      match: (sql, op) => op === 'run' && sql.trimStart().startsWith('WITH scope AS'),
      timing: 'before',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        secret2 = await writeNewStoreSecretsDirect('list_after_read');
      },
    };
    const listAtAudit = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      apiKey: assignedStaffKey,
    });
    expect(listAtAudit.response.status).toBe(404);
    expect(JSON.stringify(listAtAudit.json)).not.toContain(secret2.noteSecret);
    expect(JSON.stringify(listAtAudit.json)).not.toContain('OLD_STORE_A_CHART_22');
    expect(await countStoreAudits(storeA)).toBe(0);

    // 3. 詳細：入口認可後・カルテ本体読取直前で引き継ぎが完了した場合
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();

    let secret3 = { noteSecret: '', chartSecret: '' };
    queryRule = {
      match: (sql, op) => op === 'first' && sql.includes('FROM salon_visit_charts c') && sql.includes('WHERE c.id = ?1'),
      timing: 'before',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        secret3 = await writeNewStoreSecretsDirect('detail_before_row');
      },
    };
    const detailBeforeRow = await requestJson(`/api/friends/${friendId}/salon-charts/${chartAId}`, {
      apiKey: assignedStaffKey,
    });
    expect(detailBeforeRow.response.status).toBe(404);
    expect(JSON.stringify(detailBeforeRow.json)).not.toContain(secret3.chartSecret);
    expect(JSON.stringify(detailBeforeRow.json)).not.toContain('OLD_STORE_A_CHART_22');
    expect(await countStoreAudits(storeA)).toBe(0);

    // 4. 詳細：カルテ本体を読んだ後・添付写真 SELECT の直前で引き継ぎが完了した場合
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();

    let secret4 = { noteSecret: '', chartSecret: '' };
    queryRule = {
      match: (sql, op) => op === 'all' && sql.includes('FROM salon_visit_chart_photos p') && sql.includes('WHERE p.chart_id = ?1'),
      timing: 'before',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        secret4 = await writeNewStoreSecretsDirect('detail_before_photos');
      },
    };
    const detailBeforePhotos = await requestJson(`/api/friends/${friendId}/salon-charts/${chartAId}`, {
      apiKey: assignedStaffKey,
    });
    expect(detailBeforePhotos.response.status).toBe(404);
    expect(JSON.stringify(detailBeforePhotos.json)).not.toContain(secret4.chartSecret);
    expect(JSON.stringify(detailBeforePhotos.json)).not.toContain('OLD_STORE_A_CHART_22');
    expect(await countStoreAudits(storeA)).toBe(0);
    expect(logLines.join('\n')).not.toContain('SECRET_B_NOTE_BEFORE_LIST_READ');
  }, 60_000);

  it('写真本体の配信（R2読取前・応答返却直前）、409の現在値、403の拒否応答、再送応答、保存後の読み直しで引き継ぎ競合が起きても旧店へ中身と監査を残さない', async () => {
    await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'NOTE_A_V1_BODY', isAttention: true, expectedVersion: 0 },
    });
    const up = await uploadPhoto(friendId, assignedStaffKey, 'body-check.png');
    const photoId = up.json.data.photo.id as string;
    const pubChartRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': '11111111-1111-4111-8111-111111111111' },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-29',
        visibilityScope: 'all_staff',
        treatmentSummary: 'CHART_A_PUBLIC_BODY',
        photos: [{ id: photoId, caption: '写真A' }],
      },
    });
    const pubChartId = pubChartRes.json.data.chart.id as string;

    const limChartRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        visibilityScope: 'assigned_and_managers',
        treatmentSummary: 'CHART_A_RESTRICTED_BODY',
      },
    });
    const limChartId = limChartRes.json.data.chart.id as string;
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();

    // 1. 写真配信：初回スナップショット認可を通過した後、R2 から読む前の再確認直前に引き継ぎ完了 → R2 get 0回・404・旧店監査0件
    let snapshotCount = 0;
    r2GetCalls = 0;
    queryRule = {
      match: (sql, op) => op === 'first' && sql.includes('p.line_account_id AS photo_account_id'),
      timing: 'before',
      once: false,
      handler: async () => {
        snapshotCount += 1;
        if (snapshotCount === 2) {
          queryRule = null;
          await handoverDirect(storeA, storeB);
          await writeNewStoreSecretsDirect('photo_before_r2');
        }
      },
    };
    const photoBeforeR2 = await requestRaw(`/api/salon-chart-photos/${photoId}/content`, {
      apiKey: assignedStaffKey,
    });
    expect(photoBeforeR2.status).toBe(404);
    expect(r2GetCalls).toBe(0);
    expect(await countStoreAudits(storeA)).toBe(0);

    // 2. 写真配信：R2 からバイト列を読んでいる最中（応答を返す直前）に引き継ぎ完了 → バイト列を破棄して404・旧店監査0件
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();
    r2GetHook = async (key, target) => {
      const obj = await target.get(key);
      await handoverDirect(storeA, storeB);
      await writeNewStoreSecretsDirect('photo_during_r2');
      return obj;
    };
    const photoAfterR2 = await requestRaw(`/api/salon-chart-photos/${photoId}/content`, {
      apiKey: assignedStaffKey,
    });
    r2GetHook = null;
    expect(photoAfterR2.status).toBe(404);
    expect(photoAfterR2.headers.get('Content-Type')).toContain('application/json');
    expect(await countStoreAudits(storeA)).toBe(0);

    // 3. 409 の現在値（注意 PUT・カルテ PUT・カルテ保管 DELETE）：現在値を組み立てる直前に引き継ぎが完了したら currentNote/currentChart を捨てて404
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();
    let noteReadCalls = 0;
    queryRule = {
      match: (sql, op) => op === 'first' && sql.includes('FROM salon_friend_chart_notes n') && sql.includes('AND n.line_account_id = ?2'),
      timing: 'after',
      once: false,
      handler: async () => {
        noteReadCalls += 1;
        if (noteReadCalls === 2) {
          queryRule = null;
          await handoverDirect(storeA, storeB);
          await writeNewStoreSecretsDirect('note_409');
        }
      },
    };
    const noteConflictRace = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: '古い版からの注意保存', isAttention: false, expectedVersion: 0 },
    });
    expect(noteConflictRace.response.status).toBe(404);
    expect(noteConflictRace.json.currentNote).toBeUndefined();
    expect(JSON.stringify(noteConflictRace.json)).not.toContain('NOTE_A_V1_BODY');
    expect(JSON.stringify(noteConflictRace.json)).not.toContain('NEW_STORE_NOTE_SECRET_note_409');

    // カルテ PUT の 409 現在値
    await handoverDirect(storeB, storeA);
    queryRule = {
      match: (sql, op) => op === 'all' && sql.includes('FROM salon_visit_chart_photos p') && sql.includes('WHERE p.chart_id = ?1'),
      timing: 'after',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        await writeNewStoreSecretsDirect('chart_put_409');
      },
    };
    const chartConflictRace = await requestJson(`/api/friends/${friendId}/salon-charts/${pubChartId}`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: {
        expectedVersion: 99,
        visitDate: '2026-12-29',
        treatmentSummary: '版不一致の更新試行',
      },
    });
    expect(chartConflictRace.response.status).toBe(404);
    expect(chartConflictRace.json.currentChart).toBeUndefined();
    expect(JSON.stringify(chartConflictRace.json)).not.toContain('CHART_A_PUBLIC_BODY');

    // カルテ DELETE（両店舗を見られる adminKey でさえも！）の 409 現在値で引き継ぎが完了したら 404 で中身を返さない
    await handoverDirect(storeB, storeA);
    queryRule = {
      match: (sql, op) => op === 'all' && sql.includes('FROM salon_visit_chart_photos p') && sql.includes('WHERE p.chart_id = ?1'),
      timing: 'before',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        await writeNewStoreSecretsDirect('chart_del_409');
      },
    };
    const archiveConflictRace = await requestJson(
      `/api/friends/${friendId}/salon-charts/${pubChartId}?expectedVersion=99`,
      { method: 'DELETE', apiKey: adminKey },
    );
    expect(archiveConflictRace.response.status).toBe(404);
    expect(archiveConflictRace.json.currentChart).toBeUndefined();
    expect(JSON.stringify(archiveConflictRace.json)).not.toContain('CHART_A_PUBLIC_BODY');

    // 4. 403 の応答：限定カルテへのアクセスで拒否監査を書く直前に引き継ぎが完了したら、403 も旧店拒否監査も出さず 404
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare("DELETE FROM audit_events WHERE action GLOB 'salon_chart*'").run();
    queryRule = {
      match: (sql, op) => op === 'run' && sql.trimStart().startsWith('WITH scope AS'),
      timing: 'before',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
      },
    };
    const deniedRace = await requestJson(`/api/friends/${friendId}/salon-charts/${limChartId}`, {
      apiKey: otherStaffKey,
    });
    expect(deniedRace.response.status).toBe(404);
    expect(deniedRace.json.code).toBeUndefined();
    expect(await countStoreAudits(storeA)).toBe(0);

    // 5. 再送（replayed）の応答：同一 Idempotency-Key の POST 再送で受領台帳照合後に引き継ぎが完了したら 404
    await handoverDirect(storeB, storeA);
    queryRule = {
      match: (sql, op) => op === 'first' && sql.includes('FROM operation_request_receipts'),
      timing: 'after',
      once: true,
      handler: async () => {
        await handoverDirect(storeA, storeB);
        await writeNewStoreSecretsDirect('post_replay');
      },
    };
    const replayRace = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': '11111111-1111-4111-8111-111111111111' },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-29',
        visibilityScope: 'all_staff',
        treatmentSummary: 'CHART_A_PUBLIC_BODY',
        photos: [{ id: photoId, caption: '写真A' }],
      },
    });
    expect(replayRace.response.status).toBe(404);
    expect(JSON.stringify(replayRace.json)).not.toContain('CHART_A_PUBLIC_BODY');

    // 6. 保存後の読み直し（注意 PUT・カルテ POST・カルテ PUT）：D1.batch 確定直後に引き継ぎが完了したら null 成功応答にせず 404
    await handoverDirect(storeB, storeA);
    afterBatchHook = async () => {
      await handoverDirect(storeA, storeB);
      await writeNewStoreSecretsDirect('after_note_save');
    };
    const noteAfterSaveRace = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'NOTE_A_V2_SAVED', isAttention: false, expectedVersion: 1 },
    });
    expect(noteAfterSaveRace.response.status).toBe(404);
    expect(noteAfterSaveRace.json.data).toBeUndefined();

    await handoverDirect(storeB, storeA);
    afterBatchHook = async () => {
      await handoverDirect(storeA, storeB);
      await writeNewStoreSecretsDirect('after_chart_create');
    };
    const createAfterSaveRace = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        staffId: bookingStaffId,
        visitDate: '2026-12-31',
        treatmentSummary: 'CREATED_BEFORE_HANDOVER',
      },
    });
    expect(createAfterSaveRace.response.status).toBe(404);
    expect(createAfterSaveRace.json.data).toBeUndefined();

    await handoverDirect(storeB, storeA);
    afterBatchHook = async () => {
      await handoverDirect(storeA, storeB);
      await writeNewStoreSecretsDirect('after_chart_update');
    };
    const updateAfterSaveRace = await requestJson(`/api/friends/${friendId}/salon-charts/${pubChartId}`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: {
        expectedVersion: 1,
        staffId: bookingStaffId,
        visitDate: '2026-12-29',
        treatmentSummary: 'UPDATED_BEFORE_HANDOVER',
        photos: [{ id: photoId, caption: '写真A' }],
      },
    });
    expect(updateAfterSaveRace.response.status).toBe(404);
    expect(updateAfterSaveRace.json.data).toBeUndefined();

    // カルテ更新 D1.batch 確定直後・読み直し前に保管済みへ遷移していた場合は null 成功ではなく 410 chart_archived を返す
    await handoverDirect(storeB, storeA);
    afterBatchHook = async () => {
      await nativeDb.prepare("UPDATE salon_visit_charts SET lifecycle_status = 'archived' WHERE id = ?1").bind(pubChartId).run();
    };
    const updateArchivedRace = await requestJson(`/api/friends/${friendId}/salon-charts/${pubChartId}`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: {
        expectedVersion: 2,
        staffId: bookingStaffId,
        visitDate: '2026-12-29',
        treatmentSummary: 'UPDATED_THEN_ARCHIVED',
        photos: [{ id: photoId, caption: '写真A' }],
      },
    });
    expect(updateArchivedRace.response.status).toBe(410);
    expect(updateArchivedRace.json.code).toBe('chart_archived');

    // 保管済みカルテへの DELETE 再送（replayed）で応答直前に引き継ぎが完了した場合も 404
    let archiveRowReads = 0;
    queryRule = {
      match: (sql, op) => op === 'first' && sql.includes('FROM salon_visit_charts c') && sql.includes('WHERE c.id = ?1'),
      timing: 'after',
      once: false,
      handler: async () => {
        archiveRowReads += 1;
        if (archiveRowReads === 1) {
          queryRule = null;
          await handoverDirect(storeA, storeB);
        }
      },
    };
    const deleteReplayRace = await requestJson(
      `/api/friends/${friendId}/salon-charts/${pubChartId}?expectedVersion=3`,
      { method: 'DELETE', apiKey: ownerKey },
    );
    expect(deleteReplayRace.response.status).toBe(404);

    // 写真アップロード：外部検査中（201応答返却直前）に引き継ぎが完了した場合は 201 で返さず 404 とし R2 の未添付実体も残さない
    await handoverDirect(storeB, storeA);
    await nativeDb.prepare(
      "INSERT OR REPLACE INTO file_scan_configs(line_account_id, external_provider, external_endpoint_url, external_secret_ref, external_timeout_ms, updated_at) VALUES (?1, 'scanner', 'https://scan.example.com/check', 'FILE_SCAN_SECRET_PRIMARY', 2000, '2026-12-30')",
    ).bind(storeA).run();
    vi.stubGlobal('fetch', vi.fn(async () => {
      await handoverDirect(storeA, storeB);
      return new Response(JSON.stringify({ verdict: 'clean' }), { status: 200 });
    }));
    const uploadHandoverRace = await uploadPhoto(friendId, assignedStaffKey, 'race-upload.png', {
      envExtra: { FILE_SCAN_SECRET_PRIMARY: 'scanner-token' },
    });
    vi.unstubAllGlobals();
    expect(uploadHandoverRace.response.status).toBe(404);
    expect(uploadHandoverRace.json.data).toBeUndefined();

    // 注意の保存 CAS 直前に引き継ぎが完了した場合は旧店保存自体がロールバックされ、旧店の注意行が増えない
    const freshFriendId = `hc-cas-friend-${seq}`;
    await nativeDb.prepare(
      "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, 'CAS確認顧客')",
    ).bind(freshFriendId, `U-${freshFriendId}`, storeA).run();
    beforeBatchHook = async () => {
      const hoId = `ho-${freshFriendId}`;
      await nativeDb.prepare(
        "INSERT INTO account_handovers(id, from_account_id, to_account_id, code, code_expires_at, status, created_at) VALUES (?1, ?2, ?3, ?1, '2999-01-01', 'executing', '2026-12-30')",
      ).bind(hoId, storeA, storeB).run();
      await moveHandoverFriend(nativeDb, {
        handoverId: hoId,
        friendId: freshFriendId,
        fromAccountId: storeA,
        toAccountId: storeB,
        targetFriendId: null,
      });
    };
    const staleNoteCas = await requestJson(`/api/friends/${freshFriendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'STALE_CAS_NOTE', isAttention: true, expectedVersion: 0 },
    });
    expect(staleNoteCas.response.status).toBe(404);
    expect(
      await nativeDb.prepare('SELECT * FROM salon_friend_chart_notes WHERE friend_id = ?1').bind(freshFriendId).first(),
    ).toBeNull();
  }, 90_000);

  it('友だち本人の削除が完了した後に再開した遅れたGET（一覧・詳細・写真配信）・409現在値・保存後の読み直しが中身を1バイトも返さず404になる', async () => {
    async function seedDeletableFriend(tag: string) {
      const targetFriendId = `hc-del-${tag}-${seq}`;
      await nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, '削除競合顧客')",
      ).bind(targetFriendId, `U-${targetFriendId}`, storeA).run();
      await requestJson(`/api/friends/${targetFriendId}/salon-chart-note`, {
        method: 'PUT',
        apiKey: assignedStaffKey,
        body: { cautionNote: `DELETED_NOTE_SECRET_${tag}`, isAttention: true, expectedVersion: 0 },
      });
      const up = await uploadPhoto(targetFriendId, assignedStaffKey, `del-${tag}.png`);
      const pId = up.json.data.photo.id as string;
      const cRes = await requestJson(`/api/friends/${targetFriendId}/salon-charts`, {
        method: 'POST',
        apiKey: assignedStaffKey,
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: {
          staffId: bookingStaffId,
          visitDate: '2026-12-30',
          treatmentSummary: `DELETED_CHART_SECRET_${tag}`,
          formulaNote: `DELETED_FORMULA_SECRET_${tag}`,
          photos: [{ id: pId, caption: `DELETED_CAPTION_${tag}` }],
        },
      });
      const cId = cRes.json.data.chart.id as string;
      return { targetFriendId, photoId: pId, chartId: cId };
    }

    async function completeDeletionNow(targetFriendId: string) {
      enforceSalonAuditOnly = false;
      await deleteCustomerData(
        { DB: nativeDb, IMAGES: nativeR2 },
        {
          kind: 'friend_data',
          id: targetFriendId,
          friendId: targetFriendId,
          accountId: storeA,
          lineUserId: `U-${targetFriendId}`,
        } as any,
        ownerMemberId,
      );
      enforceSalonAuditOnly = true;
    }

    // 1. 遅れた GET 一覧（全データ読込後・閲覧監査直前で削除完了）
    const f1 = await seedDeletableFriend('list');
    queryRule = {
      match: (sql, op) => op === 'run' && sql.trimStart().startsWith('WITH scope AS'),
      timing: 'before',
      once: true,
      handler: async () => {
        await completeDeletionNow(f1.targetFriendId);
      },
    };
    const delayedList = await requestJson(`/api/friends/${f1.targetFriendId}/salon-charts`, {
      apiKey: ownerKey,
    });
    expect(delayedList.response.status).toBe(404);
    expect(JSON.stringify(delayedList.json)).not.toContain('DELETED_NOTE_SECRET_list');
    expect(JSON.stringify(delayedList.json)).not.toContain('DELETED_CHART_SECRET_list');

    // 2. 遅れた GET 詳細（本体・写真読込後・閲覧監査直前で削除完了）
    const f2 = await seedDeletableFriend('detail');
    queryRule = {
      match: (sql, op) => op === 'run' && sql.trimStart().startsWith('WITH scope AS'),
      timing: 'before',
      once: true,
      handler: async () => {
        await completeDeletionNow(f2.targetFriendId);
      },
    };
    const delayedDetail = await requestJson(`/api/friends/${f2.targetFriendId}/salon-charts/${f2.chartId}`, {
      apiKey: ownerKey,
    });
    expect(delayedDetail.response.status).toBe(404);
    expect(JSON.stringify(delayedDetail.json)).not.toContain('DELETED_CHART_SECRET_detail');
    expect(JSON.stringify(delayedDetail.json)).not.toContain('DELETED_FORMULA_SECRET_detail');

    // 3. 遅れた GET 写真配信（R2 からバイト列を取得した直後・応答返却前に削除完了）
    const f3 = await seedDeletableFriend('photo');
    r2GetHook = async (key, target) => {
      const obj = await target.get(key);
      await completeDeletionNow(f3.targetFriendId);
      return obj;
    };
    const delayedPhoto = await requestRaw(`/api/salon-chart-photos/${f3.photoId}/content`, {
      apiKey: ownerKey,
    });
    r2GetHook = null;
    expect(delayedPhoto.status).toBe(404);
    expect(delayedPhoto.headers.get('Content-Type')).toContain('application/json');

    // 4. 遅れた 409 現在値（カルテ PUT 版不一致で currentChart を読んだ直後に削除完了）
    const f4 = await seedDeletableFriend('conflict');
    queryRule = {
      match: (sql, op) => op === 'all' && sql.includes('FROM salon_visit_chart_photos p') && sql.includes('WHERE p.chart_id = ?1'),
      timing: 'after',
      once: true,
      handler: async () => {
        await completeDeletionNow(f4.targetFriendId);
      },
    };
    const delayedConflict = await requestJson(`/api/friends/${f4.targetFriendId}/salon-charts/${f4.chartId}`, {
      method: 'PUT',
      apiKey: ownerKey,
      body: {
        expectedVersion: 99,
        visitDate: '2026-12-30',
        treatmentSummary: '遅れた版競合',
      },
    });
    expect(delayedConflict.response.status).toBe(404);
    expect(delayedConflict.json.currentChart).toBeUndefined();
    expect(JSON.stringify(delayedConflict.json)).not.toContain('DELETED_CHART_SECRET_conflict');

    // 5. 遅れた保存後の読み直し（注意 PUT・カルテ POST・カルテ PUT の batch 確定直後に削除完了 → null 成功応答にせず 404）
    const f5 = await seedDeletableFriend('after_note');
    afterBatchHook = async () => {
      await completeDeletionNow(f5.targetFriendId);
    };
    const delayedNoteSave = await requestJson(`/api/friends/${f5.targetFriendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: 'AFTER_SAVE_DELETED_NOTE', isAttention: false, expectedVersion: 1 },
    });
    expect(delayedNoteSave.response.status).toBe(404);
    expect(delayedNoteSave.json.data).toBeUndefined();

    const f6 = await seedDeletableFriend('after_create');
    afterBatchHook = async () => {
      await completeDeletionNow(f6.targetFriendId);
    };
    const delayedChartCreate = await requestJson(`/api/friends/${f6.targetFriendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: { visitDate: '2026-12-31', treatmentSummary: 'AFTER_CREATE_DELETED_CHART' },
    });
    expect(delayedChartCreate.response.status).toBe(404);
    expect(delayedChartCreate.json.data).toBeUndefined();

    const f7 = await seedDeletableFriend('after_update');
    afterBatchHook = async () => {
      await completeDeletionNow(f7.targetFriendId);
    };
    const delayedChartUpdate = await requestJson(`/api/friends/${f7.targetFriendId}/salon-charts/${f7.chartId}`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: {
        expectedVersion: 1,
        staffId: bookingStaffId,
        visitDate: '2026-12-30',
        treatmentSummary: 'AFTER_UPDATE_DELETED_CHART',
      },
    });
    expect(delayedChartUpdate.response.status).toBe(404);
    expect(delayedChartUpdate.json.data).toBeUndefined();

    // 削除された全7名の friendId が audit_events に1件も残っていないことも検証する
    const allAudits = JSON.stringify(
      (await nativeDb.prepare("SELECT target_id, source_id, before_json, after_json FROM audit_events WHERE action GLOB 'salon_chart*'").all()).results,
    );
    for (const f of [f1, f2, f3, f4, f5, f6, f7]) {
      expect(allAudits).not.toContain(f.targetFriendId);
      expect(allAudits).not.toContain(f.chartId);
      expect(allAudits).not.toContain(f.photoId);
    }
  }, 90_000);

  it('店舗指定の食い違い・別名・同名重複を全8口で統一判定（前店混入409・見られない/無関係店404・重複/形式不備422）し、選択中店舗が揃った正規操作はすべて通す', async () => {
    // 1. 引き継ぎ前：query=現店A なのに header/body に見られない別店B が混じる保存を 404 で拒否し、保存しない
    const mismatchUnseen = await requestJson(`/api/friends/${friendId}/salon-chart-note?accountId=${storeA}`, {
      method: 'PUT',
      apiKey: ownerKey,
      headers: { 'X-Line-Account-Id': storeB },
      body: { lineAccountId: storeB, cautionNote: 'WRONG_STORE_WRITE', isAttention: true, expectedVersion: 0 },
    });
    expect(mismatchUnseen.response.status).toBe(404);
    expect(await nativeDb.prepare('SELECT * FROM salon_friend_chart_notes WHERE friend_id = ?1').bind(friendId).first()).toBeNull();

    // 店舗Aで注意・カルテ2件（うち1件は引き継ぎ後の誤記保管検証用）・写真を作成してから店舗Bへ引き継ぐ
    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { cautionNote: '店舗Aの元注意', isAttention: true, expectedVersion: 0 },
    })).response.status).toBe(200);

    const upInA = await uploadPhoto(friendId, assignedStaffKey, 'from-a.png');
    const photoInAId = upInA.json.data.photo.id as string;

    const chartInARes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-20',
        treatmentSummary: '店舗Aのカルテ',
        photos: [{ id: photoInAId }],
      },
    });
    const chartInAId = chartInARes.json.data.chart.id as string;

    const mistakeInARes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: assignedStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-19',
        treatmentSummary: '店舗Aの誤記カルテ',
      },
    });
    const mistakeInAId = mistakeInARes.json.data.chart.id as string;

    await handoverDirect(storeA, storeB);

    // 店舗Bで注意（version=1）とカルテ（version=1）を作成する
    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: storeBStaffKey,
      body: { cautionNote: '店舗Bの重要注意', isAttention: true, expectedVersion: 0 },
    })).response.status).toBe(200);

    const chartInBRes = await requestJson(`/api/friends/${friendId}/salon-charts`, {
      method: 'POST',
      apiKey: storeBStaffKey,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        visitDate: '2026-12-30',
        treatmentSummary: '店舗Bの現役カルテ',
      },
    });
    const chartInBId = chartInBRes.json.data.chart.id as string;

    // 2. query=storeB & header=storeB でも本文に旧店 storeA（lineAccountId / targetAccountId / noteAccountId / 生JSON重複キー）があれば 409 で断り、Bの注意を上書きしない
    for (const aliasKey of ['lineAccountId', 'accountId', 'targetAccountId', 'noteAccountId', 'line_account_id'] as const) {
      const res = await requestJson(`/api/friends/${friendId}/salon-chart-note?accountId=${storeB}`, {
        method: 'PUT',
        apiKey: storeBOwnerKey,
        headers: { 'X-Line-Account-Id': storeB },
        body: {
          [aliasKey]: storeA,
          cautionNote: '旧店Aのつもりで送った上書き文',
          isAttention: false,
          expectedVersion: 1,
        },
      });
      expect(res.response.status, aliasKey).toBe(409);
      expect(res.json.code, aliasKey).toBe('chart_from_previous_store');
    }

    // JSON.parse では後勝ちで storeB に見える生の重複キー JSON {"lineAccountId":"storeA","lineAccountId":"storeB",...} も保存前に 409 で断る
    const rawDupPrevRes = await requestJson(`/api/friends/${friendId}/salon-chart-note?accountId=${storeB}`, {
      method: 'PUT',
      apiKey: storeBOwnerKey,
      headers: { 'Content-Type': 'application/json', 'X-Line-Account-Id': storeB },
      rawBody: `{"lineAccountId":${JSON.stringify(storeA)},"lineAccountId":${JSON.stringify(storeB)},"cautionNote":"生JSON重複上書き","isAttention":false,"expectedVersion":1}`,
    });
    expect(rawDupPrevRes.response.status).toBe(409);
    expect(rawDupPrevRes.json.code).toBe('chart_from_previous_store');

    const noteInBAfter = await nativeDb.prepare(
      'SELECT caution_note, is_attention, lock_version FROM salon_friend_chart_notes WHERE friend_id = ?1 AND line_account_id = ?2',
    ).bind(friendId, storeB).first<{ caution_note: string; is_attention: number; lock_version: number }>();
    expect(noteInBAfter).toEqual({
      caution_note: '店舗Bの重要注意',
      is_attention: 1,
      lock_version: 1,
    });

    // 3. 全8口すべてに対する ①前店混入=409、②無関係店(storeC)混入=404、③同名重複/空指定=422 の統一検証
    const endpoints: Array<{
      name: string;
      send: (opts: { query: string; headers?: Record<string, string>; bodyExtra?: Record<string, unknown> }) => Promise<Response>;
    }> = [
      { name: '一覧GET', send: ({ query, headers }) => requestRaw(`/api/friends/${friendId}/salon-charts?${query}`, { apiKey: hqOperatorKey, headers }) },
      { name: '詳細GET', send: ({ query, headers }) => requestRaw(`/api/friends/${friendId}/salon-charts/${chartInBId}?${query}`, { apiKey: hqOperatorKey, headers }) },
      {
        name: '注意PUT',
        send: ({ query, headers, bodyExtra }) => requestRaw(`/api/friends/${friendId}/salon-chart-note?${query}`, {
          method: 'PUT', apiKey: hqOperatorKey, headers, body: { cautionNote: '検査', isAttention: true, expectedVersion: 1, ...(bodyExtra ?? {}) },
        }),
      },
      {
        name: '作成POST',
        send: ({ query, headers, bodyExtra }) => requestRaw(`/api/friends/${friendId}/salon-charts?${query}`, {
          method: 'POST', apiKey: hqOperatorKey, headers: { 'Idempotency-Key': crypto.randomUUID(), ...(headers ?? {}) },
          body: { visitDate: '2026-12-30', treatmentSummary: '検査作成', ...(bodyExtra ?? {}) },
        }),
      },
      {
        name: '更新PUT',
        send: ({ query, headers, bodyExtra }) => requestRaw(`/api/friends/${friendId}/salon-charts/${chartInBId}?${query}`, {
          method: 'PUT', apiKey: hqOperatorKey, headers, body: { expectedVersion: 1, visitDate: '2026-12-30', treatmentSummary: '検査更新', ...(bodyExtra ?? {}) },
        }),
      },
      {
        name: '保管DELETE',
        send: ({ query, headers, bodyExtra }) => requestRaw(`/api/friends/${friendId}/salon-charts/${chartInBId}?expectedVersion=1&${query}`, {
          method: 'DELETE', apiKey: hqOperatorKey, headers, body: { expectedVersion: 1, ...(bodyExtra ?? {}) },
        }),
      },
      {
        name: '写真追加POST',
        send: ({ query, headers }) => requestRaw(`/api/friends/${friendId}/salon-chart-photos?filename=t.png&${query}`, {
          method: 'POST', apiKey: hqOperatorKey, rawBody: VALID_PNG as unknown as BodyInit, headers: { 'Content-Type': 'image/png', ...(headers ?? {}) },
        }),
      },
      { name: '写真配信GET', send: ({ query, headers }) => requestRaw(`/api/salon-chart-photos/${photoInAId}/content?${query}`, { apiKey: hqOperatorKey, headers }) },
    ];

    for (const ep of endpoints) {
      // ① 前の店 storeA が混じる（query=storeB, header=storeA） → 409 chart_from_previous_store
      const r409 = await ep.send({
        query: `accountId=${encodeURIComponent(storeB)}`,
        headers: { 'X-Line-Account-Id': storeA },
      });
      expect(r409.status, `${ep.name}: 前店ヘッダ混入`).toBe(409);
      expect(((await r409.json()) as any).code, `${ep.name}: 前店コード`).toBe('chart_from_previous_store');

      // ② 統括が見られる店であっても、この友だちと無関係な storeC が混じる → 存在を漏らさず 404
      const r404 = await ep.send({
        query: `accountId=${encodeURIComponent(storeB)}`,
        headers: { 'X-Line-Account-Id': storeC },
      });
      expect(r404.status, `${ep.name}: 無関係店混入`).toBe(404);

      // ③ 同じ名前の重複（?accountId=storeB&accountId=storeB）および空指定（?accountId=） → 422
      const r422Dup = await ep.send({
        query: `accountId=${encodeURIComponent(storeB)}&accountId=${encodeURIComponent(storeB)}`,
      });
      expect(r422Dup.status, `${ep.name}: 同名クエリ重複`).toBe(422);

      const r422HeaderDup = await ep.send({
        query: '',
        headers: { 'X-Line-Account-Id': `${storeB}, ${storeB}` },
      });
      expect(r422HeaderDup.status, `${ep.name}: 同名ヘッダ重複`).toBe(422);

      const r422Empty = await ep.send({
        query: 'accountId=',
        headers: { 'X-Line-Account-Id': storeB },
      });
      expect(r422Empty.status, `${ep.name}: 空クエリ食い違い`).toBe(422);
    }

    // JSON 本文がある4口では、生JSONの同一キー重複 {"accountId":"B","accountId":"B"} や型不正 {"lineAccountId":123} も 422 で断る
    const rawSameStoreDup = await requestJson(`/api/friends/${friendId}/salon-chart-note`, {
      method: 'PUT',
      apiKey: storeBOwnerKey,
      headers: { 'Content-Type': 'application/json' },
      rawBody: `{"accountId":${JSON.stringify(storeB)},"accountId":${JSON.stringify(storeB)},"cautionNote":"重複","isAttention":true,"expectedVersion":1}`,
    });
    expect(rawSameStoreDup.response.status).toBe(422);

    const malformedTypeBody = await requestJson(`/api/friends/${friendId}/salon-charts/${chartInBId}?accountId=${storeB}`, {
      method: 'PUT',
      apiKey: storeBOwnerKey,
      body: { lineAccountId: 12345, expectedVersion: 1, visitDate: '2026-12-30', treatmentSummary: '型不備' },
    });
    expect(malformedTypeBody.response.status).toBe(422);

    // 4. 今の画面の共通の送り方（クエリ ?accountId=storeB とヘッダ X-Line-Account-Id: storeB が両方現在の店舗で揃う操作）は全8口とも断らず通す
    const commonHeaders = { 'X-Line-Account-Id': storeB };
    expect((await requestJson(`/api/friends/${friendId}/salon-charts?accountId=${storeB}`, {
      apiKey: storeBStaffKey,
      headers: commonHeaders,
    })).response.status).toBe(200);

    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${chartInAId}?accountId=${storeB}`, {
      apiKey: storeBStaffKey,
      headers: commonHeaders,
    })).response.status).toBe(200);

    const validPhotoUp = await uploadPhoto(friendId, storeBStaffKey, 'valid-b.png', {
      query: `accountId=${encodeURIComponent(storeB)}`,
      headers: commonHeaders,
    });
    expect(validPhotoUp.response.status).toBe(201);
    const validPhotoBId = validPhotoUp.json.data.photo.id as string;

    expect((await requestRaw(`/api/salon-chart-photos/${validPhotoBId}/content?accountId=${storeB}`, {
      apiKey: storeBStaffKey,
      headers: commonHeaders,
    })).status).toBe(200);

    expect((await requestJson(`/api/friends/${friendId}/salon-chart-note?accountId=${storeB}`, {
      method: 'PUT',
      apiKey: storeBStaffKey,
      headers: commonHeaders,
      body: { lineAccountId: storeB, cautionNote: '正規の店舗一致保存', isAttention: false, expectedVersion: 1 },
    })).response.status).toBe(200);

    const validCreate = await requestJson(`/api/friends/${friendId}/salon-charts?accountId=${storeB}`, {
      method: 'POST',
      apiKey: storeBStaffKey,
      headers: { ...commonHeaders, 'Idempotency-Key': crypto.randomUUID() },
      body: {
        lineAccountId: storeB,
        visitDate: '2026-12-31',
        treatmentSummary: '正規の店舗一致カルテ作成',
        photos: [{ id: validPhotoBId }],
      },
    });
    expect(validCreate.response.status).toBe(201);
    const validCreatedId = validCreate.json.data.chart.id as string;

    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${validCreatedId}?accountId=${storeB}`, {
      method: 'PUT',
      apiKey: storeBStaffKey,
      headers: commonHeaders,
      body: {
        lineAccountId: storeB,
        expectedVersion: 1,
        visitDate: '2026-12-31',
        treatmentSummary: '正規の店舗一致カルテ更新',
        photos: [{ id: validPhotoBId }],
      },
    })).response.status).toBe(200);

    // 現在の店 storeB を選択したまま、前の店の誤記カルテ mistakeInAId を今の店のオーナーが保管する正規操作も断らず 200 で通る
    expect((await requestJson(`/api/friends/${friendId}/salon-charts/${mistakeInAId}?expectedVersion=1&accountId=${storeB}`, {
      method: 'DELETE',
      apiKey: storeBOwnerKey,
      headers: commonHeaders,
      body: { expectedVersion: 1 },
    })).response.status).toBe(200);
  }, 90_000);

  it('一覧のoffset指定を拒否してnextCursorのみとし、途中追加・境界保管・破損カーソルおよび既存行visitDate変更時の重複と抜けの挙動を実証する', async () => {
    // 1. offset パラメータは 0 でも正数でも 400 offset_not_supported で断り、応答 paging にも offset / nextOffset を含めない
    for (const rawOffset of ['0', '20', '-1', 'abc']) {
      const offRes = await requestJson(`/api/friends/${friendId}/salon-charts?offset=${rawOffset}`, {
        apiKey: assignedStaffKey,
      });
      expect(offRes.response.status).toBe(400);
      expect(offRes.json.code).toBe('offset_not_supported');
    }

    // 2. 45件の同日・同作成時刻で1ページ目取得後に境界行の保管と新規行の追加が起きても、元の45件を重複・欠落なく走破し、破損カーソルは400とする
    const batch45: D1PreparedStatement[] = [];
    for (let i = 0; i < 45; i += 1) {
      batch45.push(
        nativeDb.prepare(
          "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, treatment_summary, created_at) VALUES (?1, ?2, ?3, '2026-12-20', '同日記録', '2026-12-20T10:00:00.000+09:00')",
        ).bind(`same-ts-${seq}-${i}`, storeA, friendId),
      );
    }
    await nativeDb.batch(batch45);

    const firstPage = await requestJson(`/api/friends/${friendId}/salon-charts?limit=20`, {
      apiKey: assignedStaffKey,
    });
    expect(firstPage.response.status).toBe(200);
    expect(Object.keys(firstPage.json.data.paging).sort()).toEqual(['hasMore', 'limit', 'nextCursor']);

    const collectedIds: string[] = firstPage.json.data.items.map((x: any) => x.id as string);
    const boundaryId = collectedIds.at(-1)!;
    expect(
      (await requestJson(`/api/friends/${friendId}/salon-charts/${boundaryId}?expectedVersion=1`, {
        method: 'DELETE',
        apiKey: ownerKey,
      })).response.status,
    ).toBe(200);

    await nativeDb.prepare(
      "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, treatment_summary) VALUES (?1, ?2, ?3, '2026-12-30', '先頭追加')",
    ).bind(`newer-${seq}`, storeA, friendId).run();

    let cursor: string | null = firstPage.json.data.paging.nextCursor;
    while (cursor) {
      const next = await requestJson(
        `/api/friends/${friendId}/salon-charts?limit=20&cursor=${encodeURIComponent(cursor)}`,
        { apiKey: assignedStaffKey },
      );
      expect(next.response.status).toBe(200);
      expect(Object.keys(next.json.data.paging).sort()).toEqual(['hasMore', 'limit', 'nextCursor']);
      collectedIds.push(...next.json.data.items.map((x: any) => x.id as string));
      cursor = next.json.data.paging.nextCursor;
    }
    expect(collectedIds).toHaveLength(45);
    expect(new Set(collectedIds).size).toBe(45);
    expect(collectedIds).not.toContain(`newer-${seq}`);

    for (const malformed of ['%%%', 'e30', 'a'.repeat(513)]) {
      const bad = await requestJson(
        `/api/friends/${friendId}/salon-charts?limit=20&cursor=${encodeURIComponent(malformed)}`,
        { apiKey: assignedStaffKey },
      );
      expect(bad.response.status).toBe(400);
      expect(bad.json.code).toBe('invalid_cursor');
    }

    // 3. 既存行の visitDate がページ送りの途中で変更された場合の挙動を実証する（合計6件・limit=3 で2ページ構成）
    const visitMoveFriendId = `hc-visit-move-${seq}`;
    await nativeDb.prepare(
      "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, '日付移動確認顧客')",
    ).bind(visitMoveFriendId, `U-${visitMoveFriendId}`, storeA).run();

    const dates = ['2026-12-26', '2026-12-25', '2026-12-24', '2026-12-23', '2026-12-22', '2026-12-21'];
    for (let idx = 0; idx < dates.length; idx += 1) {
      await nativeDb.prepare(
        `INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, treatment_summary, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-01T09:00:00.000+09:00')`,
      ).bind(`vm-${idx}`, storeA, visitMoveFriendId, dates[idx], `記録${idx}`).run();
    }

    // (a) 1ページ目（先頭3件）取得後に、取得済み vm-1 の visitDate が古い日付（後方）へ下がった場合：
    //     カーソル続きには残り3件に加えて移動後の vm-1 が再度現れる（重複1件・他行の欠落0件、id重複除去で全6件一致）
    const p1Down = await requestJson(`/api/friends/${visitMoveFriendId}/salon-charts?limit=3`, {
      apiKey: assignedStaffKey,
    });
    expect(p1Down.json.data.items.map((x: any) => x.id)).toEqual(['vm-0', 'vm-1', 'vm-2']);

    expect((await requestJson(`/api/friends/${visitMoveFriendId}/salon-charts/vm-1`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { expectedVersion: 1, visitDate: '2026-12-10', treatmentSummary: '記録1日付後方変更' },
    })).response.status).toBe(200);

    const rawSeenDown: string[] = p1Down.json.data.items.map((x: any) => x.id as string);
    let curDown: string | null = p1Down.json.data.paging.nextCursor;
    while (curDown) {
      const page = await requestJson(
        `/api/friends/${visitMoveFriendId}/salon-charts?limit=3&cursor=${encodeURIComponent(curDown)}`,
        { apiKey: assignedStaffKey },
      );
      rawSeenDown.push(...page.json.data.items.map((x: any) => x.id as string));
      curDown = page.json.data.paging.nextCursor;
    }
    expect(rawSeenDown).toEqual(['vm-0', 'vm-1', 'vm-2', 'vm-3', 'vm-4', 'vm-5', 'vm-1']);
    expect([...new Set(rawSeenDown)].sort()).toEqual(['vm-0', 'vm-1', 'vm-2', 'vm-3', 'vm-4', 'vm-5']);

    // (b) 次の走査で1ページ目（先頭3件）取得後に、未取得の vm-5 が新しい日付（前方）へ上がった場合：
    //     現在のカーソル続きからは vm-5 だけが抜け（他の未取得行は欠落なし）、先頭から再読込すると vm-5 を先頭に全6件が揃う
    const p1Up = await requestJson(`/api/friends/${visitMoveFriendId}/salon-charts?limit=3`, {
      apiKey: assignedStaffKey,
    });
    expect(p1Up.json.data.items.map((x: any) => x.id)).toEqual(['vm-0', 'vm-2', 'vm-3']);

    expect((await requestJson(`/api/friends/${visitMoveFriendId}/salon-charts/vm-5`, {
      method: 'PUT',
      apiKey: assignedStaffKey,
      body: { expectedVersion: 1, visitDate: '2026-12-28', treatmentSummary: '記録5日付前方変更' },
    })).response.status).toBe(200);

    const rawSeenUp: string[] = p1Up.json.data.items.map((x: any) => x.id as string);
    let curUp: string | null = p1Up.json.data.paging.nextCursor;
    while (curUp) {
      const page = await requestJson(
        `/api/friends/${visitMoveFriendId}/salon-charts?limit=3&cursor=${encodeURIComponent(curUp)}`,
        { apiKey: assignedStaffKey },
      );
      rawSeenUp.push(...page.json.data.items.map((x: any) => x.id as string));
      curUp = page.json.data.paging.nextCursor;
    }
    expect(rawSeenUp).toEqual(['vm-0', 'vm-2', 'vm-3', 'vm-4', 'vm-1']);

    const reloadedAll = await requestJson(`/api/friends/${visitMoveFriendId}/salon-charts?limit=10`, {
      apiKey: assignedStaffKey,
    });
    expect(reloadedAll.json.data.items.map((x: any) => x.id)).toEqual([
      'vm-5',
      'vm-0',
      'vm-2',
      'vm-3',
      'vm-4',
      'vm-1',
    ]);
  }, 60_000);
});
