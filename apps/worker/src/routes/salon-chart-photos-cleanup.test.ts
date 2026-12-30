import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { rollbackHandover } from '@line-crm/db';
import {
  SALON_CHART_PHOTO_MAX_BYTES,
  SALON_CHART_SWEEP_STATE_KEY,
  buildSalonChartViewSourceId,
  finalizeArchivingSalonChart,
  purgeSalonChartPhotos,
  sweepOrphanSalonChartPhotosFromR2,
  uploadSalonChartPhoto,
} from '../features/salon-charts/index.js';
import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { authMiddleware } from '../middleware/auth.js';
import { businessAuditMiddleware } from '../middleware/business-audit.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { outputAuditMiddleware } from '../middleware/output-audit.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { moveHandoverFriend } from '../services/account-handover-move.js';
import { makeAiDraft } from '../services/ai-drafts.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';
import { fireEvent } from '../services/event-bus.js';
import { processPersonalDataRetention, RETENTION_POLICY_KEY } from '../services/personal-data-retention.js';
import { processTenantDataPurge } from '../services/tenant-data-purge.js';
import type { Env } from '../worker-env.js';
import { customerDownloads } from './customer-downloads.js';
import { fileScan, processDueFileScans } from './file-scan.js';
import { friendMigrations } from './friend-migrations.js';
import { friends } from './friends.js';
import { images } from './images.js';
import { salonChartPhotos } from './salon-chart-photos.js';

// 1x1 の有効な PNG・JPEG・WebP バイナリ。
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

const VALID_JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xd2, 0xcf, 0x20,
  0xff, 0xd9,
]);

function makeValidWebp(exactTotalBytes = 34): Uint8Array {
  // RIFF + size + WEBP + VP8L チャンクで任意の偶数サイズ（最小34バイト）を生成する。
  const total = Math.max(34, exactTotalBytes);
  const vp8lLen = total - 20;
  const riffSize = total - 8;
  const out = new Uint8Array(total);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  out.set([riffSize & 0xff, (riffSize >> 8) & 0xff, (riffSize >> 16) & 0xff, (riffSize >> 24) & 0xff], 4);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  out.set([vp8lLen & 0xff, (vp8lLen >> 8) & 0xff, (vp8lLen >> 16) & 0xff, (vp8lLen >> 24) & 0xff], 16);
  // VP8L signature 0x2f + width=2 (1), height=2 (1 << 14 = 0x4000) -> bits = 0x00004001
  out[20] = 0x2f;
  out[21] = 0x01;
  out[22] = 0x40;
  out[23] = 0x00;
  out[24] = 0x00;
  return out;
}

function makeExactSizeJpeg(totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes);
  out.set(VALID_JPEG.subarray(0, VALID_JPEG.length - 2), 0);
  // EOI (FF D9) を末尾2バイトに置き、途中に 0xFF が出ない安全なデータで埋める。
  out.fill(0x20, VALID_JPEG.length - 2, totalBytes - 2);
  out[totalBytes - 2] = 0xff;
  out[totalBytes - 1] = 0xd9;
  return out;
}

function makeExactSizePng(totalBytes: number): Uint8Array {
  // IHDR(25) + PNG signature(8) + IDAT header/crc(12) + IEND(12) = 57 bytes overhead
  const idatLen = totalBytes - 57;
  const out = new Uint8Array(totalBytes);
  out.set(VALID_PNG.subarray(0, 33), 0);
  out[33] = (idatLen >>> 24) & 0xff;
  out[34] = (idatLen >>> 16) & 0xff;
  out[35] = (idatLen >>> 8) & 0xff;
  out[36] = idatLen & 0xff;
  out.set([0x49, 0x44, 0x41, 0x54], 37);
  const iendOffset = 33 + 12 + idatLen;
  out.set([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], iendOffset);
  return out;
}

let mf: Miniflare;
let nativeDb: D1Database;
let nativeR2: R2Bucket;
let seq = 0;

type PutHook = (key: string, value: unknown, options?: R2PutOptions) => Promise<R2Object | null>;
type DeleteHook = (keys: string | string[]) => Promise<void>;
type ListHook = (options?: R2ListOptions) => Promise<R2Objects>;
type GetHook = (key: string, options?: R2GetOptions) => Promise<R2ObjectBody | null>;
type AuditBeforeRunHook = (sql: string) => Promise<void>;

let putHook: PutHook | null = null;
let deleteHook: DeleteHook | null = null;
let listHook: ListHook | null = null;
let getHook: GetHook | null = null;
let failSweepDbRead = false;
let auditBeforeRunHook: AuditBeforeRunHook | null = null;
let putCalls = 0;
let deleteCalls = 0;

function createProxiedDb(): D1Database {
  return new Proxy(nativeDb, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (failSweepDbRead && sql.includes('FROM salon_visit_chart_photos') && sql.includes('r2_key IN')) {
            throw new Error('simulated_db_sweep_read_failure');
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
                if (member === 'run' && auditBeforeRunHook && (sql.trimStart().startsWith('WITH scope AS') || sql.includes('INTO audit_events'))) {
                  return async () => {
                    const hook = auditBeforeRunHook;
                    if (hook) await hook(sql);
                    return inner.run();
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
          putCalls += 1;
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
      if (prop === 'list') {
        return async (options?: R2ListOptions) => {
          if (listHook) return listHook(options);
          return target.list(options);
        };
      }
      if (prop === 'get') {
        return async (key: string, options?: R2GetOptions) => {
          if (getHook) return getHook(key, options);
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
  instance.route('/', customerDownloads);
  instance.route('/', friendMigrations);
  instance.route('/', salonChartPhotos);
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

describe('サロンカルテ写真のリース直列化・外部再検査・R2起点回収・遅延監査（Miniflare D1/R2）', () => {
  let storeA: string;
  let storeB: string;
  let storeC: string;
  let storeOtherTenant: string;
  let friendId: string;
  let ownerKey: string;
  let adminKey: string;
  let assignedStaffMemberId: string;
  let assignedStaffKey: string;
  let assignedReadOnlyMemberId: string;
  let assignedReadOnlyKey: string;
  let otherStaffMemberId: string;
  let otherStaffKey: string;
  let storeBStaffKey: string;
  let storeBOwnerKey: string;
  let hqOperatorKey: string;
  let hqViewerKey: string;
  let foreignOwnerKey: string;
  let bookingStaffId: string;
  let bookingReadOnlyStaffId: string;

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
      nativeDb.prepare("INSERT OR IGNORE INTO tenants(id, name, status) VALUES ('tenant-other', '別テナント', 'active')"),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES (?1, 'false')").bind(`auth.mfa.required:${DEFAULT_TENANT_ID}`),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES ('auth.mfa.required:tenant-other', 'false')"),
    ]);
  }, 120_000);

  afterAll(async () => {
    await mf?.dispose();
  });

  beforeEach(async () => {
    seq += 1;
    putHook = null;
    deleteHook = null;
    listHook = null;
    getHook = null;
    failSweepDbRead = false;
    auditBeforeRunHook = null;
    putCalls = 0;
    deleteCalls = 0;
    await clearBucketPrefix('private/');

    storeA = `store-a-${seq}`;
    storeB = `store-b-${seq}`;
    storeC = `store-c-${seq}`;
    storeOtherTenant = `store-other-${seq}`;
    friendId = `friend-${seq}`;

    ownerKey = `key-owner-${seq}`;
    adminKey = `key-admin-${seq}`;
    assignedStaffMemberId = `member-assigned-${seq}`;
    assignedStaffKey = `key-assigned-${seq}`;
    assignedReadOnlyMemberId = `member-assigned-ro-${seq}`;
    assignedReadOnlyKey = `key-assigned-ro-${seq}`;
    otherStaffMemberId = `member-other-${seq}`;
    otherStaffKey = `key-other-${seq}`;
    storeBStaffKey = `key-storeb-staff-${seq}`;
    storeBOwnerKey = `key-storeb-owner-${seq}`;
    hqOperatorKey = `key-hq-op-${seq}`;
    hqViewerKey = `key-hq-view-${seq}`;
    foreignOwnerKey = `key-foreign-owner-${seq}`;
    bookingStaffId = `booking-staff-${seq}`;
    bookingReadOnlyStaffId = `booking-staff-ro-${seq}`;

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
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '他社店舗', ?1, 'tok', 'sec', 'tenant-other', 1)",
      ).bind(storeOtherTenant),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, 'テスト顧客')",
      ).bind(friendId, `U-${friendId}`, storeA),

      // 店舗Aだけに所属する owner / admin / 担当staff / 閲覧のみ担当staff / 別staff
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, 'オーナーA', 'owner', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(`owner-${seq}`, ownerKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`owner-${seq}`, storeA),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '管理者A', 'admin', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(`admin-${seq}`, adminKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z'), (?1, ?3, '2026-12-30T00:00:00Z')",
      ).bind(`admin-${seq}`, storeA, storeB),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '担当スタッフ', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(assignedStaffMemberId, assignedStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(assignedStaffMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '担当閲覧のみ', 'staff', ?2, 1, ?3, 'accounts', '[]', '["/friends"]', 'read_only')`,
      ).bind(assignedReadOnlyMemberId, assignedReadOnlyKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(assignedReadOnlyMemberId, storeA),

      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '別スタッフA', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(otherStaffMemberId, otherStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(otherStaffMemberId, storeA),

      // 店舗B所属スタッフ・オーナー
      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '店舗Bスタッフ', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(`storeb-staff-${seq}`, storeBStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`storeb-staff-${seq}`, storeB),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, 'オーナーB', 'owner', ?2, 1, ?3, 'accounts', '[]', '[]', 'full')",
      ).bind(`owner-b-${seq}`, storeBOwnerKey, DEFAULT_TENANT_ID),
      nativeDb.prepare(
        "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
      ).bind(`owner-b-${seq}`, storeB),

      // 統括 operator / viewer（同一テナント全店舗 account_scope='all' ＋ role_bundle='hq_operator'/'hq_viewer'、他社テナントは範囲外）
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括運用', 'staff', 'hq_operator', ?2, 1, ?3, 'all', '[]', '[]', 'full')",
      ).bind(`hq-op-${seq}`, hqOperatorKey, DEFAULT_TENANT_ID),

      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, role_bundle, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '統括閲覧', 'staff', 'hq_viewer', ?2, 1, ?3, 'all', '[]', '[]', 'read_only')",
      ).bind(`hq-view-${seq}`, hqViewerKey, DEFAULT_TENANT_ID),

      // 別テナント owner
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '他社オーナー', 'owner', ?2, 1, 'tenant-other', 'all', '[]', '[]', 'full')",
      ).bind(`foreign-owner-${seq}`, foreignOwnerKey),

      // 予約担当スタッフ（staff 表）とログイン担当者（staff_members）の紐付け
      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active) VALUES (?1, ?2, '担当美容師', '担当美容師', ?3, 1)",
      ).bind(bookingStaffId, storeA, assignedStaffMemberId),
      nativeDb.prepare(
        "INSERT INTO staff(id, line_account_id, name, display_name, staff_member_id, is_active) VALUES (?1, ?2, '担当美容師RO', '担当美容師RO', ?3, 1)",
      ).bind(bookingReadOnlyStaffId, storeA, assignedReadOnlyMemberId),
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function postPhoto(
    targetFriendId: string,
    apiKey: string,
    body: BodyInit | null,
    options: {
      mime?: string;
      filename?: string;
      extraHeaders?: Record<string, string>;
      query?: string;
      envExtra?: Partial<Env['Bindings']>;
    } = {},
  ) {
    const app = buildApp();
    const params = new URLSearchParams(options.query ?? '');
    if (options.filename !== undefined) params.set('filename', options.filename);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      ...(options.mime !== undefined ? { 'Content-Type': options.mime } : { 'Content-Type': 'image/png' }),
      ...(options.extraHeaders ?? {}),
    };
    const response = await app.request(
      `https://api.example.test/api/friends/${encodeURIComponent(targetFriendId)}/salon-chart-photos${qs}`,
      { method: 'POST', headers, body },
      bindings(options.envExtra),
    );
    const json = await response.json() as Record<string, any>;
    return { response, json };
  }

  async function getPhotoContent(
    photoId: string,
    apiKey?: string,
    options: { query?: string; extraHeaders?: Record<string, string>; envExtra?: Partial<Env['Bindings']> } = {},
  ) {
    const app = buildApp();
    const qs = options.query ? `?${options.query}` : '';
    const headers: Record<string, string> = {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(options.extraHeaders ?? {}),
    };
    return app.request(
      `https://api.example.test/api/salon-chart-photos/${encodeURIComponent(photoId)}/content${qs}`,
      { method: 'GET', headers },
      bindings(options.envExtra),
    );
  }

  async function handover(fromAccount: string, toAccount: string) {
    const handoverId = `handover-${friendId}-${fromAccount}-${toAccount}-${Math.random().toString(36).slice(2, 7)}`;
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

  it('IMAGES.put後の中断・補償失敗・残リース75秒検査・削除後の遅い再開・外部検査5回上限と隔離消去・cron保管主体固定を直列化する', async () => {
    // ① IMAGES.put 直後に Worker が中断した状態を再現（DB は uploading、R2 に実体あり）
    const crashedPhotoId = `crashed-photo-${seq}`;
    const crashedScanId = `crashed-scan-${seq}`;
    const crashedKey = `private/salon-charts/2026-12-30/${storeA}/${crashedPhotoId}.png`;
    const baseNow = new Date('2026-12-30T10:00:00.000Z');
    const leaseExpiresIso = new Date(baseNow.getTime() + 120_000).toISOString();
    await nativeR2.put(crashedKey, VALID_PNG, { httpMetadata: { contentType: 'image/png' } });
    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO media_file_scans(id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, attempts, next_retry_at, created_at, updated_at) VALUES (?1, ?2, 'generic_image', ?3, 'crashed.png', 'image/png', ?4, 'pending', 0, ?5, ?6, ?6)",
      ).bind(crashedScanId, storeA, crashedKey, VALID_PNG.byteLength, leaseExpiresIso, baseNow.toISOString()),
      nativeDb.prepare(
        "INSERT INTO salon_visit_chart_photos(id, line_account_id, friend_id, r2_key, filename, mime_type, size_bytes, scan_id, uploaded_by_staff_id, created_at, purge_status, upload_expires_at) VALUES (?1, ?2, ?3, ?4, 'crashed.png', 'image/png', ?5, ?6, ?7, ?8, 'uploading', ?9)",
      ).bind(crashedPhotoId, storeA, friendId, crashedKey, VALID_PNG.byteLength, crashedScanId, assignedStaffMemberId, baseNow.toISOString(), leaseExpiresIso),
    ]);

    // リース有効中は定期掃除が触らない
    const duringLease = await purgeSalonChartPhotos(createProxiedDb(), createProxiedR2(), new Date(baseNow.getTime() + 60_000));
    expect(duringLease).toEqual({ claimed: 0, purged: 0, finalizedCharts: 0 });
    expect(await nativeR2.head(crashedKey)).not.toBeNull();

    // リース期限経過後は deleting → IMAGES.delete → purged で R2 残存 0 に回収し、pending スキャン行も閉じる
    const afterLease = await purgeSalonChartPhotos(createProxiedDb(), createProxiedR2(), new Date(baseNow.getTime() + 121_000));
    expect(afterLease).toMatchObject({ claimed: 1, purged: 1 });
    expect(await nativeR2.head(crashedKey)).toBeNull();
    expect(await nativeDb.prepare('SELECT purge_status, deletion_reason FROM salon_visit_chart_photos WHERE id = ?1').bind(crashedPhotoId).first())
      .toEqual({ purge_status: 'purged', deletion_reason: 'upload_expired' });
    expect(await nativeDb.prepare('SELECT status FROM media_file_scans WHERE id = ?1').bind(crashedScanId).first())
      .toEqual({ status: 'rejected' });

    // archiving カルテの第3段階 cron 確定が第1段階の管理者 ID を引き継ぎ、同時実行でも単一監査1行だけ書く
    const archChartId = `arch-chart-${seq}`;
    const adminMemberId = `admin-${seq}`;
    await nativeDb.prepare(
      "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, treatment_summary, lifecycle_status, archived_by_staff_id, updated_by_staff_id, updated_at) VALUES (?1, ?2, ?3, '2026-12-29', '誤記カルテ', 'archiving', ?4, ?4, ?5)",
    ).bind(archChartId, storeA, friendId, adminMemberId, baseNow.toISOString()).run();

    const [fin1, fin2] = await Promise.all([
      finalizeArchivingSalonChart(createProxiedDb(), archChartId, '2026-12-30T10:05:00.000Z', 'system:cron'),
      finalizeArchivingSalonChart(createProxiedDb(), archChartId, '2026-12-30T10:05:00.000Z', 'request'),
    ]);
    expect([fin1, fin2].filter(Boolean)).toHaveLength(1);
    const archAudits = await nativeDb.prepare(
      "SELECT actor_principal_id, after_json FROM audit_events WHERE action = 'salon_chart.archive' AND target_id = ?1",
    ).bind(archChartId).all<{ actor_principal_id: string; after_json: string }>();
    expect(archAudits.results).toHaveLength(1);
    expect(archAudits.results[0]!.actor_principal_id).toBe(adminMemberId);

    // ② 予約後に本人削除を開始して昇格フェンスで敗北させ、さらに補償の IMAGES.delete を失敗させたとき
    let unblockDefeatedPut!: () => void;
    let enteredDefeatedPut!: () => void;
    const defeatedPutEntered = new Promise<void>((resolve) => { enteredDefeatedPut = resolve; });
    putHook = async (key, value, opts) => {
      enteredDefeatedPut();
      await new Promise<void>((resolve) => { unblockDefeatedPut = resolve; });
      return nativeR2.put(key, value as Parameters<R2Bucket['put']>[1], opts);
    };
    deleteHook = async () => {
      throw new Error('simulated_r2_delete_outage');
    };

    const defeatedUploadPromise = postPhoto(friendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      filename: 'race-delete.png',
    });
    await defeatedPutEntered;

    // リース有効中の本人削除は予約行を消さず 503 で待機し、削除意図（operation_audit）を残す
    await expect(
      deleteCustomerData(
        { DB: createProxiedDb(), IMAGES: createProxiedR2() },
        { kind: 'friend_data', id: friendId, friendId, accountId: storeA, lineUserId: `U-${friendId}` },
        adminMemberId,
      ),
    ).rejects.toMatchObject({ status: 503 });

    // 削除開始直後の別アップロードは IMAGES.put を1回も呼ばず 409 で拒否される
    const putCallsBeforeBlocked = putCalls;
    const blockedDuringDelete = await postPhoto(friendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      filename: 'blocked-new.png',
    });
    expect(blockedDuringDelete.response.status).toBe(409);
    expect(putCalls).toBe(putCallsBeforeBlocked);

    // 保留していた put が完了 → 昇格フェンス敗北 → 補償 IMAGES.delete 失敗 → DB 行は消されず deleting で残る
    unblockDefeatedPut();
    const defeatedUploadRes = await defeatedUploadPromise;
    expect(defeatedUploadRes.response.status).toBe(409);
    putHook = null;

    const preservedDeleting = await nativeDb.prepare(
      "SELECT id, r2_key, scan_id, purge_status FROM salon_visit_chart_photos WHERE friend_id = ?1 AND filename = 'race-delete.png'",
    ).bind(friendId).first<{ id: string; r2_key: string; scan_id: string; purge_status: string }>();
    expect(preservedDeleting?.purge_status).toBe('deleting');
    expect(await nativeR2.head(preservedDeleting!.r2_key)).not.toBeNull();

    // R2 復旧後の本人削除再試行で、R2・写真行・スキャン行すべて残存 0 で消え切る
    deleteHook = null;
    await deleteCustomerData(
      { DB: createProxiedDb(), IMAGES: createProxiedR2() },
      { kind: 'friend_data', id: friendId, friendId, accountId: storeA, lineUserId: `U-${friendId}` },
      adminMemberId,
    );
    expect(await nativeR2.head(preservedDeleting!.r2_key)).toBeNull();
    expect(await nativeDb.prepare('SELECT id FROM salon_visit_chart_photos WHERE friend_id = ?1').bind(friendId).first()).toBeNull();
    expect(await nativeDb.prepare('SELECT id FROM media_file_scans WHERE id = ?1').bind(preservedDeleting!.scan_id).first()).toBeNull();

    // ③ 残リース75秒未満（例：予約直後に46秒経過し残り74秒）またはリース超過・保存期限削除完了後に再開した遅い Worker は IMAGES.put をスキップする
    const slowFriendId = `friend-slow-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare("INSERT INTO friends(id, line_user_id, line_account_id, is_following, last_unfollowed_at) VALUES (?1, ?2, ?3, 0, '2000-01-01')").bind(slowFriendId, `U-${slowFriendId}`, storeA),
      nativeDb.prepare('INSERT OR REPLACE INTO account_settings(line_account_id, key, value) VALUES (?1, ?2, ?3)').bind(
        storeA,
        RETENTION_POLICY_KEY,
        JSON.stringify({ enabled: true, hold: false, responseDays: 3650, blockedFriendDays: 30 }),
      ),
    ]);

    let clockStep = 0;
    const baseMs = Date.parse('2026-12-30T12:00:00.000Z');
    const stepApp = new Hono<Env>();
    stepApp.use('*', async (c, next) => {
      c.set('staff', {
        id: assignedStaffMemberId,
        name: '担当',
        role: 'staff',
        readOnly: false,
        tenantId: DEFAULT_TENANT_ID,
        permissionKeys: ['/friends'],
        assignedLineAccountId: storeA,
        canAccessDescendantAccounts: false,
      });
      await next();
    });
    stepApp.post('/api/friends/:friendId/salon-chart-photos', (c) =>
      uploadSalonChartPhoto(c, {
        now: () => {
          clockStep += 1;
          // 1回目（予約時）= baseMs、2回目（IMAGES.put 直前）= baseMs + 46秒（残リース 74秒 < 75秒）
          return clockStep === 1 ? baseMs : baseMs + 46_000;
        },
      }),
    );
    putCalls = 0;
    const lowLeaseRes = await stepApp.request(
      `https://api.example.test/api/friends/${slowFriendId}/salon-chart-photos?filename=low-lease.png`,
      { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: VALID_PNG as unknown as BodyInit },
      bindings(),
    );
    expect(lowLeaseRes.status).toBe(409);
    expect(((await lowLeaseRes.json()) as any).code).toBe('upload_lease_expired');
    expect(putCalls).toBe(0);

    // 予約後にリース超過し、その間に保存期限削除が完了してから再開した場合も IMAGES.put は 0 回
    const origBatch = nativeDb.batch.bind(nativeDb);
    let interceptedReserve = false;
    const raceSlowApp = new Hono<Env>();
    raceSlowApp.use('*', async (c, next) => {
      c.set('staff', {
        id: assignedStaffMemberId,
        name: '担当',
        role: 'staff',
        readOnly: false,
        tenantId: DEFAULT_TENANT_ID,
        permissionKeys: ['/friends'],
        assignedLineAccountId: storeA,
        canAccessDescendantAccounts: false,
      });
      await next();
    });
    let slowClockCalls = 0;
    raceSlowApp.post('/api/friends/:friendId/salon-chart-photos', (c) =>
      uploadSalonChartPhoto(c, {
        now: () => {
          slowClockCalls += 1;
          return slowClockCalls === 1 ? baseMs : baseMs + 10_000;
        },
      }),
    );
    const raceDb = new Proxy(createProxiedDb(), {
      get(target, prop) {
        if (prop === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            const res = await origBatch(stmts);
            if (!interceptedReserve) {
              interceptedReserve = true;
              // 予約直後にリース期限切れ＋保存期限削除が完了した状態を再現
              await nativeDb.prepare("UPDATE salon_visit_chart_photos SET upload_expires_at = '2000-01-01T00:00:00Z' WHERE friend_id = ?1").bind(slowFriendId).run();
              const retention = await processPersonalDataRetention({ DB: createProxiedDb(), IMAGES: createProxiedR2() });
              expect(retention.deleted).toBeGreaterThan(0);
            }
            return res;
          };
        }
        const val = Reflect.get(target, prop);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    }) as unknown as D1Database;

    putCalls = 0;
    const afterPurgeRes = await raceSlowApp.request(
      `https://api.example.test/api/friends/${slowFriendId}/salon-chart-photos?filename=after-retention.png`,
      { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: VALID_PNG as unknown as BodyInit },
      { ...bindings(), DB: raceDb },
    );
    expect(afterPurgeRes.status).toBe(409);
    expect(putCalls).toBe(0);
    expect(await listBucketKeys()).toEqual([]);

    // ④ 外部スキャナ一時失敗（pending）→ 全文再試行 clean 昇格 / quarantined 即時消去 / 5回超過 rejected
    const extFriendId = `friend-ext-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare("INSERT INTO friends(id, line_user_id, line_account_id) VALUES (?1, ?2, ?3)").bind(extFriendId, `U-${extFriendId}`, storeA),
      nativeDb.prepare(
        "INSERT INTO file_scan_configs(line_account_id, external_provider, external_endpoint_url, external_secret_ref, external_timeout_ms, updated_at) VALUES (?1, 'scanner', 'https://scan.example.com/check', 'FILE_SCAN_SECRET_PRIMARY', 2000, '2026-12-30')",
      ).bind(storeA),
    ]);
    const scannerEnv = { FILE_SCAN_SECRET_PRIMARY: 'scanner-token' } as Partial<Env['Bindings']>;

    // 256KB を超える画像（300KB）で外部スキャナ一時障害 → pending になり、再試行で全文300KBが送られて clean になる
    const largeCleanPng = makeExactSizePng(300_000);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('scanner_offline'); }));
    const pendingUp = await postPhoto(extFriendId, assignedStaffKey, largeCleanPng as unknown as BodyInit, {
      mime: 'image/png',
      filename: 'large.png',
      envExtra: scannerEnv,
    });
    expect(pendingUp.response.status).toBe(201);
    expect(pendingUp.json.data.scanStatus).toBe('pending');
    expect((await getPhotoContent(pendingUp.json.data.photo.id, assignedStaffKey)).status).toBe(409);

    await nativeDb.prepare("UPDATE media_file_scans SET next_retry_at = '2000-01-01T00:00:00Z' WHERE status = 'pending'").run();
    const fullBodySpy = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect((init?.body as Uint8Array).byteLength).toBe(300_000);
      return new Response(JSON.stringify({ verdict: 'clean' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fullBodySpy);
    await processDueFileScans(bindings(scannerEnv));
    expect(fullBodySpy).toHaveBeenCalledOnce();
    expect((await getPhotoContent(pendingUp.json.data.photo.id, assignedStaffKey)).status).toBe(200);

    // 外部スキャナ隔離判定（再試行時）→ 即時 R2 削除＋purged、release/retry は 409、DELETE /api/file-scans/:id は RESTRICT 違反なく成功
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('scanner_offline'); }));
    const willQuarantine = await postPhoto(extFriendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      filename: 'quarantine.png',
      envExtra: scannerEnv,
    });
    const qPhotoId = willQuarantine.json.data.photo.id as string;
    const qRow = await nativeDb.prepare('SELECT r2_key, scan_id FROM salon_visit_chart_photos WHERE id = ?1').bind(qPhotoId).first<{ r2_key: string; scan_id: string }>();
    await nativeDb.prepare("UPDATE media_file_scans SET next_retry_at = '2000-01-01T00:00:00Z' WHERE id = ?1").bind(qRow!.scan_id).run();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ verdict: 'quarantined' }), { status: 200 })));
    await processDueFileScans(bindings(scannerEnv));
    expect(await nativeR2.head(qRow!.r2_key)).toBeNull();
    expect(await nativeDb.prepare('SELECT purge_status, deletion_reason FROM salon_visit_chart_photos WHERE id = ?1').bind(qPhotoId).first())
      .toEqual({ purge_status: 'purged', deletion_reason: 'unsafe' });

    const app = buildApp();
    expect((await app.request(`https://api.example.test/api/file-scans/${qRow!.scan_id}/release`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: storeA, reason: '戻したい' }),
    }, bindings())).status).toBe(409);
    expect((await app.request(`https://api.example.test/api/file-scans/${qRow!.scan_id}/retry`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: storeA }),
    }, bindings())).status).toBe(409);
    expect((await app.request(`https://api.example.test/api/file-scans/${qRow!.scan_id}?accountId=${storeA}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerKey}` },
    }, bindings())).status).toBe(200);

    // 5回失敗で rejected 確定
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('scanner_offline'); }));
    const fiveFail = await postPhoto(extFriendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      filename: 'exhaust.png',
      envExtra: scannerEnv,
    });
    const fiveRow = await nativeDb.prepare('SELECT scan_id FROM salon_visit_chart_photos WHERE id = ?1').bind(fiveFail.json.data.photo.id).first<{ scan_id: string }>();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await nativeDb.prepare("UPDATE media_file_scans SET next_retry_at = '2000-01-01T00:00:00Z' WHERE id = ?1 AND status = 'pending'").bind(fiveRow!.scan_id).run();
      await processDueFileScans(bindings(scannerEnv));
    }
    expect(await nativeDb.prepare('SELECT status, attempts, next_retry_at FROM media_file_scans WHERE id = ?1').bind(fiveRow!.scan_id).first())
      .toEqual({ status: 'rejected', attempts: 5, next_retry_at: null });
  }, 90_000);

  it('R2起点の回収（手順6）が遅延put孤児・24時間境界・生きた行保護・失敗停止・8日超走査・上限分割・途中失敗再開・壊れた状態/切り替え先頭再開・数えるだけ・ログ非漏洩をすべて満たす', async () => {
    const logLines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }

    // 「put を保留 → タイムアウト打切り → リース切れ → cron 削除 → 本人削除で写真行・スキャン行 0件 → 保留した put が遅延成功」で実体1件・DB行0件を作る
    let resolveDelayedPut!: () => Promise<void>;
    let capturedOrphanKey = '';
    const putStarted = new Promise<void>((resolve) => {
      putHook = async (key, value, opts) => {
        capturedOrphanKey = key;
        let finish!: () => void;
        const gate = new Promise<void>((r) => { finish = r; });
        resolveDelayedPut = async () => {
          finish();
          await gate;
        };
        resolve();
        await gate;
        return nativeR2.put(key, value as Parameters<R2Bucket['put']>[1], opts);
      };
    });

    const timeoutApp = new Hono<Env>();
    timeoutApp.use('*', async (c, next) => {
      c.set('staff', {
        id: assignedStaffMemberId,
        name: '担当',
        role: 'staff',
        readOnly: false,
        tenantId: DEFAULT_TENANT_ID,
        permissionKeys: ['/friends'],
        assignedLineAccountId: storeA,
        canAccessDescendantAccounts: false,
      });
      await next();
    });
    timeoutApp.post('/api/friends/:friendId/salon-chart-photos', (c) =>
      uploadSalonChartPhoto(c, { putTimeoutMs: 25 }),
    );

    const timedOutUpload = timeoutApp.request(
      `https://api.example.test/api/friends/${friendId}/salon-chart-photos?filename=delayed-orphan.png`,
      { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: VALID_PNG as unknown as BodyInit },
      bindings(),
    );
    await putStarted;
    const timedOutRes = await timedOutUpload;
    expect(timedOutRes.status).toBe(503);
    putHook = null;

    await purgeSalonChartPhotos(createProxiedDb(), createProxiedR2(), new Date(Date.now() + 180_000));
    await deleteCustomerData(
      { DB: createProxiedDb(), IMAGES: createProxiedR2() },
      { kind: 'friend_data', id: friendId, friendId, accountId: storeA, lineUserId: `U-${friendId}` },
      `owner-${seq}`,
    );
    expect(await nativeDb.prepare('SELECT COUNT(*) AS n FROM salon_visit_chart_photos WHERE friend_id = ?1').bind(friendId).first())
      .toEqual({ n: 0 });

    // 本人削除完了後に遅れていた R2 put が完了し、DB 行 0件のまま R2 に実体1件が出現する
    await resolveDelayedPut();
    expect(await nativeR2.head(capturedOrphanKey)).not.toBeNull();

    // ⑨ 初期設定（「数えるだけ」、SALON_CHART_R2_PURGE_ENABLED 未設定 / 'false'）では 24時間経過後でも削除 0件
    const after25h = new Date(Date.now() + 25 * 3600_000);
    const countOnlyRes = await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'false' }), {
      now: after25h,
    });
    expect(countOnlyRes.mode).toBe('count_only');
    expect(countOnlyRes.orphansFound).toBe(1);
    expect(countOnlyRes.deleted).toBe(0);
    expect(await nativeR2.head(capturedOrphanKey)).not.toBeNull();

    // ① 消すモード（SALON_CHART_R2_PURGE_ENABLED='true'）でも 24時間未満は消さない
    const under24h = new Date(Date.now() + 23 * 3600_000);
    const youngRes = await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
      now: under24h,
    });
    expect(youngRes.deleted).toBe(0);
    expect(await nativeR2.head(capturedOrphanKey)).not.toBeNull();

    // ③ 'active'・'uploading'・'deleting' の生きた行は 24時間以上経っていても1件も消えない（'purged' で実体が残る物は消える）
    const keepFriendId = `friend-keep-${seq}`;
    await nativeDb.prepare('INSERT INTO friends(id, line_user_id, line_account_id) VALUES (?1, ?2, ?3)').bind(keepFriendId, `U-${keepFriendId}`, storeA).run();
    const liveKeys: string[] = [];
    for (const status of ['active', 'uploading', 'deleting', 'purged'] as const) {
      const pid = `status-${status}-${seq}`;
      const sid = `scan-${status}-${seq}`;
      const key = `private/salon-charts/2026-11-10/${storeA}/${pid}.png`;
      await nativeR2.put(key, VALID_PNG);
      await nativeDb.batch([
        nativeDb.prepare(
          "INSERT INTO media_file_scans(id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status) VALUES (?1, ?2, 'generic_image', ?3, 's.png', 'image/png', 10, 'clean')",
        ).bind(sid, storeA, key),
        nativeDb.prepare(
          'INSERT INTO salon_visit_chart_photos(id, line_account_id, friend_id, r2_key, filename, mime_type, size_bytes, scan_id, purge_status, upload_expires_at, deleted_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)',
        ).bind(
          pid,
          storeA,
          keepFriendId,
          key,
          's.png',
          'image/png',
          VALID_PNG.byteLength,
          sid,
          status,
          status === 'uploading' ? '2099-01-01T00:00:00.000Z' : null,
          status === 'purged' ? '2026-11-11T00:00:00.000Z' : null,
        ),
      ]);
      if (status !== 'purged') liveKeys.push(key);
    }
    const purgedResidualKey = `private/salon-charts/2026-11-10/${storeA}/status-purged-${seq}.png`;
    // ⑤ 直近8日よりずっと古い（40日以上前）孤児キーも置く
    const ancientOrphanKey = `private/salon-charts/2026-10-15/${storeA}/ancient-orphan-${seq}.png`;
    await nativeR2.put(ancientOrphanKey, VALID_PNG);

    // ④ 一覧（IMAGES.list）または DB 読取を失敗させると削除 0件
    deleteCalls = 0;
    listHook = async () => { throw new Error(`r2_list_failed_for_${capturedOrphanKey}`); };
    await expect(
      sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), { now: after25h }),
    ).rejects.toThrow();
    expect(deleteCalls).toBe(0);
    listHook = null;

    failSweepDbRead = true;
    await expect(
      sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), { now: after25h }),
    ).rejects.toThrow();
    expect(deleteCalls).toBe(0);
    failSweepDbRead = false;

    // ② & ⑤ 24時間以後の回収で遅延 put 孤児・直近8日超の古い孤児・purged 残骸が消え、生きた3状態は無傷
    const sweepSuccess = await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
      now: after25h,
    });
    expect(sweepSuccess.deleted).toBe(3);
    expect(await nativeR2.head(capturedOrphanKey)).toBeNull();
    expect(await nativeR2.head(ancientOrphanKey)).toBeNull();
    expect(await nativeR2.head(purgedResidualKey)).toBeNull();
    for (const liveKey of liveKeys) {
      expect(await nativeR2.head(liveKey), liveKey).not.toBeNull();
    }

    // 生きたテスト行を片付けて、⑥・⑦・⑧ のページ分割・途中失敗・毎日増加・状態破損・モード切替を検証する
    await clearBucketPrefix('private/');

    // ⑥・⑦ 小さい上限（maxKeysPerRun=2, pageSize=1, recentMaxKeysPerRun=0）＋ページ途中失敗＋毎日日付が1つ増える並びで一周する
    const seqOrphans = [
      `private/salon-charts/2026-11-01/${storeA}/o1.png`,
      `private/salon-charts/2026-11-02/${storeA}/o2.png`,
      `private/salon-charts/2026-11-03/${storeA}/o3.png`,
      `private/salon-charts/2026-11-04/${storeA}/o4.png`,
    ];
    for (const k of seqOrphans) await nativeR2.put(k, VALID_PNG);

    // 1日目（2ページの途中で2ページ目の R2 delete を失敗させる → 1ページ目だけ進み、2ページ目は位置を進めず次回見直す）
    let pageDeletes = 0;
    deleteHook = async (keys) => {
      pageDeletes += 1;
      if (pageDeletes === 2) throw new Error('mid_page_delete_failure');
      return nativeR2.delete(keys);
    };
    await expect(
      sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
        now: new Date('2027-01-10T00:00:00.000Z'),
        maxKeysPerRun: 2,
        recentMaxKeysPerRun: 0,
        pageSize: 1,
      }),
    ).rejects.toThrow();
    deleteHook = null;

    // 1ページ目の o1 だけ消え、2ページ目の o2 は消えておらず state.json の lastKey は o1 のまま
    expect(await nativeR2.head(seqOrphans[0]!)).toBeNull();
    expect(await nativeR2.head(seqOrphans[1]!)).not.toBeNull();

    // 2日目（新しい日付接頭辞のキーが増える中、前回の失敗ページ o2 から再開して o2・o3 を回収する）
    const addedDay2 = `private/salon-charts/2027-01-11/${storeA}/tail-day2.png`;
    await nativeR2.put(addedDay2, VALID_PNG);
    await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
      now: new Date('2027-01-11T00:00:00.000Z'),
      maxKeysPerRun: 2,
      recentMaxKeysPerRun: 0,
      pageSize: 1,
    });
    expect(await nativeR2.head(seqOrphans[1]!)).toBeNull();
    expect(await nativeR2.head(seqOrphans[2]!)).toBeNull();
    expect(await nativeR2.head(seqOrphans[3]!)).not.toBeNull();

    // ⑧ 毎日上限（2件）を超える大量キーが末尾に追加されても、固定した終点接頭辞で先頭へ戻り、先頭に後から現れた孤児も回収する
    for (let i = 0; i < 6; i += 1) {
      await nativeR2.put(`private/salon-charts/2027-01-12/${storeA}/flood-${i}.png`, VALID_PNG);
    }
    const lateHeadOrphan = `private/salon-charts/2026-10-01/${storeA}/late-head.png`;
    await nativeR2.put(lateHeadOrphan, VALID_PNG);

    // 45日後の実行（30日超の周回警告も同時に検証）で o4 の回収直後に終点へ到達し、先頭へ折り返して lateHeadOrphan も回収する
    const wrapRun = await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
      now: new Date('2027-02-25T00:00:00.000Z'),
      maxKeysPerRun: 2,
      recentMaxKeysPerRun: 0,
      pageSize: 2,
    });
    expect(wrapRun.cycleCompleted).toBe(true);
    expect(wrapRun.cycleDays).toBeGreaterThan(30);
    expect(await nativeR2.head(seqOrphans[3]!)).toBeNull();
    expect(await nativeR2.head(lateHeadOrphan)).toBeNull();

    // ⑧ state.json が壊れている時は先頭から歩き直す
    await clearBucketPrefix('private/');
    const brokenStateOrphan = `private/salon-charts/2026-11-01/${storeA}/broken-state.png`;
    await nativeR2.put(brokenStateOrphan, VALID_PNG);
    await nativeR2.put(SALON_CHART_SWEEP_STATE_KEY, '{corrupted-json');
    await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
      now: new Date('2027-01-10T00:00:00.000Z'),
      maxKeysPerRun: 1,
      recentMaxKeysPerRun: 0,
    });
    expect(await nativeR2.head(brokenStateOrphan)).toBeNull();

    // ⑧ 「数えるだけ」で先頭を通り過ぎた後、「消す」へ切り替えた最初の回は位置を捨てて先頭から始まり、通り過ぎた孤児を消す
    await clearBucketPrefix('private/');
    const passedInCountOnly = `private/salon-charts/2026-11-01/${storeA}/passed-first.png`;
    const secondOrphan = `private/salon-charts/2026-11-02/${storeA}/second.png`;
    await nativeR2.put(passedInCountOnly, VALID_PNG);
    await nativeR2.put(secondOrphan, VALID_PNG);

    // 数えるだけで1件目だけ歩いて lastKey が passed-first.png に進んだ状態を作る
    const countedFirst = await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'false' }), {
      now: new Date('2027-01-10T00:00:00.000Z'),
      maxKeysPerRun: 1,
      recentMaxKeysPerRun: 0,
      pageSize: 1,
    });
    expect(countedFirst.orphansFound).toBe(1);
    expect(countedFirst.deleted).toBe(0);
    const savedCountState = JSON.parse(await (await nativeR2.get(SALON_CHART_SWEEP_STATE_KEY))!.text());
    expect(savedCountState).toMatchObject({ lastKey: passedInCountOnly, mode: 'count_only' });

    // 消すモードに切り替えた初回（maxKeysPerRun=1）：lastKey を捨てて先頭から歩くため passedInCountOnly が消える！
    const switchedFirst = await sweepOrphanSalonChartPhotosFromR2(bindings({ SALON_CHART_R2_PURGE_ENABLED: 'true' }), {
      now: new Date('2027-01-10T01:00:00.000Z'),
      maxKeysPerRun: 1,
      recentMaxKeysPerRun: 0,
      pageSize: 1,
    });
    expect(switchedFirst.deleted).toBe(1);
    expect(await nativeR2.head(passedInCountOnly)).toBeNull();

    // ⑩ 全ログに R2 キー・ファイル名・店舗 ID・友だち ID が1文字も出力されていないことを確認する
    const joinedLogs = logLines.join('\n');
    expect(joinedLogs).toContain('salon_chart_photo.r2_sweep_cycle_slow');
    for (const secretToken of [
      capturedOrphanKey,
      ancientOrphanKey,
      passedInCountOnly,
      'delayed-orphan.png',
      storeA,
      friendId,
      keepFriendId,
    ]) {
      expect(joinedLogs).not.toContain(secretToken);
    }
  }, 90_000);

  it('写真GETの認可後（200成功・403拒否とも）に停止し、本人削除および退会削除の完了後に再開してもaudit_eventsに識別子や個人列を残さない', async () => {
    // 1. 本人削除との競合（200成功 と 403拒否 の両方）
    const uploaded = await postPhoto(friendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      filename: 'audit-race.png',
    });
    const racePhotoId = uploaded.json.data.photo.id as string;
    const raceChartId = `chart-audit-race-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, staff_id, visit_date, visibility_scope, treatment_summary) VALUES (?1, ?2, ?3, ?4, '2026-12-30', 'assigned_and_managers', '監査競合検証')",
      ).bind(raceChartId, storeA, friendId, bookingStaffId),
      nativeDb.prepare('UPDATE salon_visit_chart_photos SET chart_id = ?1 WHERE id = ?2').bind(raceChartId, racePhotoId),
    ]);

    // 200 成功経路と 403 拒否経路の両方を認可後・監査 INSERT 実行直前で止める
    const releases: Array<() => void> = [];
    let pausedCount = 0;
    let bothPaused!: () => void;
    const bothPausedPromise = new Promise<void>((resolve) => { bothPaused = resolve; });
    auditBeforeRunHook = async () => {
      pausedCount += 1;
      if (pausedCount === 2) bothPaused();
      await new Promise<void>((resolve) => { releases.push(resolve); });
    };

    const allowedGetPromise = getPhotoContent(racePhotoId, assignedStaffKey);
    const deniedGetPromise = getPhotoContent(racePhotoId, otherStaffKey);
    await bothPausedPromise;
    auditBeforeRunHook = null;

    // 認可後に本人削除が完了する
    await deleteCustomerData(
      { DB: nativeDb as unknown as D1Database, IMAGES: nativeR2 as unknown as R2Bucket },
      { kind: 'friend_data', id: friendId, friendId, accountId: storeA, lineUserId: `U-${friendId}` },
      `owner-${seq}`,
    );

    // 止めていた2つの監査 INSERT を再開する
    for (const release of releases) release();
    const [allowedRes, deniedRes] = await Promise.all([allowedGetPromise, deniedGetPromise]);
    expect(allowedRes.status).toBe(200);
    expect(deniedRes.status).toBe(403);

    const auditsAfterFriendDelete = await nativeDb.prepare(
      "SELECT source_id, target_id, before_json, after_json FROM audit_events WHERE action = 'salon_chart_photo.view'",
    ).all();
    const serializedFriendAudits = JSON.stringify(auditsAfterFriendDelete.results);
    expect(serializedFriendAudits).not.toContain(friendId);
    expect(serializedFriendAudits).not.toContain(raceChartId);
    expect(serializedFriendAudits).not.toContain(racePhotoId);

    // 2. 退会削除との競合（200成功 と 403拒否 の両方）
    const purgeTenantId = `tenant-purge-race-${seq}`;
    const purgeAccountId = `store-purge-race-${seq}`;
    const purgeFriendId = `friend-purge-race-${seq}`;
    const purgeChartId = `chart-purge-race-${seq}`;
    const purgeOwnerKey = `key-purge-owner-${seq}`;
    const purgeStaffId = `member-purge-staff-${seq}`;
    const purgeStaffKey = `key-purge-staff-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare("INSERT INTO tenants(id, name, status, plan_status) VALUES (?1, '退会検証社', 'active', 'active')").bind(purgeTenantId),
      nativeDb.prepare("INSERT OR IGNORE INTO platform_settings(key, value) VALUES (?1, 'false')").bind(`auth.mfa.required:${purgeTenantId}`),
      nativeDb.prepare(
        "INSERT INTO line_accounts(id, name, channel_id, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?1, '退会店舗', ?1, 'tok', 'sec', ?2, 1)",
      ).bind(purgeAccountId, purgeTenantId),
      nativeDb.prepare(
        "INSERT INTO friends(id, line_user_id, line_account_id) VALUES (?1, ?2, ?3)",
      ).bind(purgeFriendId, `U-${purgeFriendId}`, purgeAccountId),
      nativeDb.prepare(
        "INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level) VALUES (?1, '退会社オーナー', 'owner', ?2, 1, ?3, 'all', '[]', '[]', 'full')",
      ).bind(`purge-owner-${seq}`, purgeOwnerKey, purgeTenantId),
      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '退会社スタッフ', 'staff', ?2, 1, ?3, 'all', '["/friends"]', '[]', 'full')`,
      ).bind(purgeStaffId, purgeStaffKey, purgeTenantId),
    ]);

    const purgeUp = await postPhoto(purgeFriendId, purgeOwnerKey, VALID_PNG as unknown as BodyInit, {
      filename: 'tenant-purge.png',
    });
    const purgePhotoId = purgeUp.json.data.photo.id as string;
    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, visit_date, visibility_scope, treatment_summary) VALUES (?1, ?2, ?3, '2026-12-30', 'assigned_and_managers', '退会競合カルテ')",
      ).bind(purgeChartId, purgeAccountId, purgeFriendId),
      nativeDb.prepare('UPDATE salon_visit_chart_photos SET chart_id = ?1 WHERE id = ?2').bind(purgeChartId, purgePhotoId),
    ]);

    const tenantReleases: Array<() => void> = [];
    let tenantPausedCount = 0;
    let bothTenantPaused!: () => void;
    const bothTenantPausedPromise = new Promise<void>((resolve) => { bothTenantPaused = resolve; });
    auditBeforeRunHook = async () => {
      tenantPausedCount += 1;
      if (tenantPausedCount === 2) bothTenantPaused();
      await new Promise<void>((resolve) => { tenantReleases.push(resolve); });
    };

    const tenantAllowedGet = getPhotoContent(purgePhotoId, purgeOwnerKey);
    const tenantDeniedGet = getPhotoContent(purgePhotoId, purgeStaffKey);
    await bothTenantPausedPromise;
    auditBeforeRunHook = null;

    // 退会90日超過状態にして退会削除を完走させる
    await nativeDb.prepare(
      "UPDATE tenants SET plan_status = 'canceled', retention_anchor_at = '2000-01-01T00:00:00Z' WHERE id = ?1",
    ).bind(purgeTenantId).run();
    const tenantPurgeResult = await processTenantDataPurge({
      DB: nativeDb as unknown as D1Database,
      IMAGES: nativeR2 as unknown as R2Bucket,
      TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true',
    });
    expect(tenantPurgeResult.failedTenants).toBe(0);

    for (const release of tenantReleases) release();
    const [tAllowedRes, tDeniedRes] = await Promise.all([tenantAllowedGet, tenantDeniedGet]);
    expect(tAllowedRes.status).toBe(200);
    expect(tDeniedRes.status).toBe(403);

    const tenantAudits = await nativeDb.prepare(
      `SELECT source_id, actor_principal_id, target_id, before_json, after_json, reason, request_trace_id, ip_prefix
         FROM audit_events
        WHERE tenant_id = ?1 AND action = 'salon_chart_photo.view'`,
    ).bind(purgeTenantId).all<Record<string, unknown>>();
    expect(tenantAudits.results.length).toBeGreaterThanOrEqual(2);
    for (const auditRow of tenantAudits.results) {
      expect(Object.values(auditRow)).toEqual(Array(8).fill(null));
    }
    const serializedTenantAudits = JSON.stringify(tenantAudits.results);
    expect(serializedTenantAudits).not.toContain(purgeFriendId);
    expect(serializedTenantAudits).not.toContain(purgeChartId);
    expect(serializedTenantAudits).not.toContain(purgePhotoId);
  }, 90_000);
});
