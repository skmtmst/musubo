import { createHash } from 'node:crypto';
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
} from '../features/salon-charts/index.js';
import {
  SAMPLE_BASELINE_JPEG,
  SAMPLE_LOSSLESS_WEBP,
  SAMPLE_PROGRESSIVE_JPEG,
  buildExtendedWebpWithMetadata,
  buildJpegSegment,
  buildPngChunk,
  buildRgbPngWithMetadata,
  buildRichExifPayload,
  concatUint8,
  decodeJpegToRgb,
  decodeRgbPng,
  injectJpegSegmentsAfterSoi,
  inspectJpegExifSegments,
} from '../test-utils/salon-chart-photo-fixtures.js';
import { FILE_SCAN_TAIL_BYTES, builtinFileScan } from '../services/file-scan.js';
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

describe('サロンカルテ写真の予約・検査・認証配信・定期回収（Miniflare D1/R2）', () => {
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

  it('初版3形式（JPEG・PNG・WebP）の10MBちょうどを受理し、受け取り10MB超・0バイト・HEIC/HEIF・PDF・SVG・偽装・破損/途中切れデータをR2/DB残存0で拒否し、共通file-scanの末尾検査は変えない', async () => {
    for (const [mime, filename, exactBytes] of [
      ['image/jpeg', 'exact.jpg', makeExactSizeJpeg(SALON_CHART_PHOTO_MAX_BYTES)],
      ['image/png', 'exact.png', makeExactSizePng(SALON_CHART_PHOTO_MAX_BYTES)],
      ['image/webp', 'exact.webp', makeValidWebp(SALON_CHART_PHOTO_MAX_BYTES)],
    ] as const) {
      expect(exactBytes.byteLength).toBe(SALON_CHART_PHOTO_MAX_BYTES);
      const uploaded = await postPhoto(friendId, assignedStaffKey, exactBytes as unknown as BodyInit, {
        mime,
        filename,
      });
      expect(uploaded.response.status, mime).toBe(201);
      expect(uploaded.json.data.scanStatus).toBe('clean');
      expect(JSON.stringify(uploaded.json)).not.toContain('private/salon-charts/');
      const fetched = await getPhotoContent(uploaded.json.data.photo.id, assignedStaffKey);
      expect(fetched.status).toBe(200);
      expect(fetched.headers.get('Cache-Control')).toBe('private, no-store');
      expect(fetched.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'");
      expect(fetched.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(fetched.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect((await fetched.arrayBuffer()).byteLength).toBe(SALON_CHART_PHOTO_MAX_BYTES);
    }

    const beforeKeys = await listBucketKeys();
    const beforePhotoCount = (await nativeDb.prepare('SELECT COUNT(*) AS n FROM salon_visit_chart_photos').first<{ n: number }>())!.n;
    const beforeScanCount = (await nativeDb.prepare('SELECT COUNT(*) AS n FROM media_file_scans').first<{ n: number }>())!.n;
    putCalls = 0;

    // 10,485,761 バイト（Content-Length 明示、および Content-Length なしストリーム）→ 413
    const overDeclared = await postPhoto(friendId, assignedStaffKey, new Uint8Array(1) as unknown as BodyInit, {
      mime: 'image/jpeg',
      filename: 'over.jpg',
      extraHeaders: { 'Content-Length': String(SALON_CHART_PHOTO_MAX_BYTES + 1) },
    });
    expect(overDeclared.response.status).toBe(413);

    let streamPulls = 0;
    let streamCanceled = false;
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        streamPulls += 1;
        controller.enqueue(new Uint8Array(3 * 1024 * 1024));
        if (streamPulls >= 8) controller.close();
      },
      cancel() {
        streamCanceled = true;
      },
    });
    const app = buildApp();
    const overStreamRes = await app.request(
      new Request(`https://api.example.test/api/friends/${friendId}/salon-chart-photos?filename=stream.png`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${assignedStaffKey}`, 'Content-Type': 'image/png' },
        body: hugeStream,
        duplex: 'half',
      } as RequestInit),
      undefined,
      bindings(),
    );
    expect(overStreamRes.status).toBe(413);
    expect(streamPulls).toBeLessThan(8);
    expect(streamCanceled).toBe(true);

    // 0 バイト → 400
    expect((await postPhoto(friendId, assignedStaffKey, new Uint8Array(0) as unknown as BodyInit, {
      mime: 'image/png',
      filename: 'empty.png',
    })).response.status).toBe(400);

    // HEIC / HEIF / PDF / SVG / GIF → 400
    const heicBytes = new TextEncoder().encode('\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heic');
    for (const [mime, filename, payload] of [
      ['image/heic', 'iphone.heic', heicBytes],
      ['image/heif', 'iphone.heif', heicBytes],
      ['application/pdf', 'chart.pdf', new TextEncoder().encode('%PDF-1.7\n%%EOF')],
      ['image/svg+xml', 'vector.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')],
      ['image/gif', 'anim.gif', new TextEncoder().encode('GIF89a\x01\x00\x01\x00\x00\x00\x00;')],
    ] as const) {
      const res = await postPhoto(friendId, assignedStaffKey, payload as unknown as BodyInit, { mime, filename });
      expect(res.response.status, mime).toBe(400);
    }

    // 本体自体は小さくても、受け取った全体の大きさが 10,485,761 バイトなら 413 で断る
    const smallBodyOver10Mb = new Uint8Array(SALON_CHART_PHOTO_MAX_BYTES + 1);
    smallBodyOver10Mb.set(VALID_JPEG, 0);
    const overReceived = await postPhoto(friendId, assignedStaffKey, smallBodyOver10Mb as unknown as BodyInit, {
      mime: 'image/jpeg',
      filename: 'motion-over-10mb.jpg',
    });
    expect(overReceived.response.status).toBe(413);

    // 拡張子偽装・署名不一致・実行ファイル偽装・途中切れ/嘘の区切り長/本体無し → 422
    const truncatedJpeg = SAMPLE_BASELINE_JPEG.subarray(0, SAMPLE_BASELINE_JPEG.byteLength - 6);
    const liedLengthJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x7f, 0xff, 0x45, 0x78, 0xff, 0xd9]);
    const truncatedPng = VALID_PNG.subarray(0, VALID_PNG.byteLength - 5);
    const liedLengthPng = VALID_PNG.slice();
    liedLengthPng[33] = 0x00;
    liedLengthPng[34] = 0x05;
    const baseWebp = makeValidWebp(40);
    const liedLengthWebp = baseWebp.slice();
    liedLengthWebp[4] = 0xff;
    liedLengthWebp[5] = 0x01;

    for (const [label, mime, filename, payload] of [
      ['拡張子偽装exe', 'image/png', 'evil.exe', VALID_PNG],
      ['拡張子不一致jpg', 'image/png', 'mismatch.jpg', VALID_PNG],
      ['署名不一致', 'image/jpeg', 'fake.jpg', new TextEncoder().encode('not-a-jpeg-file')],
      ['MZ実行体偽装', 'image/jpeg', 'mz.jpg', new TextEncoder().encode('MZ\x90\x00executable')],
      ['JPEG途中切れ', 'image/jpeg', 'truncated.jpg', truncatedJpeg],
      ['JPEG嘘のセグメント長', 'image/jpeg', 'lied.jpg', liedLengthJpeg],
      ['PNG途中切れ', 'image/png', 'truncated.png', truncatedPng],
      ['PNG嘘のチャンク長', 'image/png', 'lied.png', liedLengthPng],
      ['WebP嘘のRIFF長', 'image/webp', 'lied.webp', liedLengthWebp],
    ] as const) {
      const res = await postPhoto(friendId, assignedStaffKey, payload as unknown as BodyInit, { mime, filename });
      expect(res.response.status, label).toBe(422);
      expect(res.json.code, label).toBe('file_scan_blocked');
    }

    // 共通の file-scan.ts の末尾検査は他の用途のために変更していないことを確認する
    const jpegWithTrailing = concatUint8(VALID_JPEG, new TextEncoder().encode('TRAILING'));
    const pngWithTrailing = concatUint8(VALID_PNG, new TextEncoder().encode('EXTRA_TRAILING!!'));
    expect(
      builtinFileScan(jpegWithTrailing, {
        filename: 'common.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: jpegWithTrailing.byteLength,
        width: 1,
        height: 1,
        tail: jpegWithTrailing.subarray(Math.max(0, jpegWithTrailing.byteLength - FILE_SCAN_TAIL_BYTES)),
      }),
    ).toMatchObject({ verdict: 'quarantined', reasonCode: 'trailing_data' });
    expect(
      builtinFileScan(pngWithTrailing, {
        filename: 'common.png',
        mimeType: 'image/png',
        sizeBytes: pngWithTrailing.byteLength,
        width: 1,
        height: 1,
        tail: pngWithTrailing.subarray(Math.max(0, pngWithTrailing.byteLength - FILE_SCAN_TAIL_BYTES)),
      }),
    ).toMatchObject({ verdict: 'quarantined', reasonCode: 'trailing_data' });

    expect(putCalls).toBe(0);
    expect(await listBucketKeys()).toEqual(beforeKeys);
    expect((await nativeDb.prepare('SELECT COUNT(*) AS n FROM salon_visit_chart_photos').first<{ n: number }>())!.n).toBe(beforePhotoCount);
    expect((await nativeDb.prepare('SELECT COUNT(*) AS n FROM media_file_scans').first<{ n: number }>())!.n).toBe(beforeScanCount);
  }, 60_000);

  it('Motion Photo動画・MPO2枚・70KB/数MB末尾データ・EXIFサムネイルFFD9・位置情報つきのJPEG/PNG/WebPを断らず本体だけ保存し、R2実体・size_bytes・ハッシュ・外部検査・デコード画素を一致させる', async () => {
    await nativeDb.prepare(
      "INSERT INTO file_scan_configs(line_account_id, external_provider, external_endpoint_url, external_secret_ref, external_timeout_ms, updated_at) VALUES (?1, 'scanner', 'https://scan.example.com/check', 'FILE_SCAN_SECRET_PRIMARY', 2000, '2026-12-30')",
    ).bind(storeA).run();
    const scannerEnv = { FILE_SCAN_SECRET_PRIMARY: 'scanner-token' } as Partial<Env['Bindings']>;

    const scannedPayloads: Array<{ bytes: Uint8Array; headerSize: string | null }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      const raw = init?.body instanceof Uint8Array
        ? init.body.slice()
        : new Uint8Array(await new Response(init?.body ?? null).arrayBuffer());
      const headers = new Headers(init?.headers);
      scannedPayloads.push({ bytes: raw, headerSize: headers.get('x-file-scan-size') });
      return new Response(JSON.stringify({ verdict: 'clean' }), { status: 200 });
    }));

    const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

    const mp4Trailer = new TextEncoder().encode(
      '\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom\x00\x00\x00\x1cmdat_short_motion_video_\xff\xd9',
    );
    const exifWithThumbAndGps = buildJpegSegment(
      0xe1,
      buildRichExifPayload({
        orientation: 6,
        littleEndian: true,
        includeThumbnailWithEoi: true,
        extraPaddingBytes: 20_000,
      }),
    );
    const xmpSeg = buildJpegSegment(
      0xe1,
      new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta GPS="35.6580,139.7016" GCamera:MotionPhoto="1"/>'),
    );
    const iccSeg = buildJpegSegment(
      0xe2,
      concatUint8(new TextEncoder().encode('ICC_PROFILE\0'), Uint8Array.of(1, 1), new Uint8Array(16_000).fill(0x52)),
    );
    const mpfSeg = buildJpegSegment(0xe2, concatUint8(new TextEncoder().encode('MPF\0'), new Uint8Array(24).fill(1)));
    const commentSeg = buildJpegSegment(0xfe, new TextEncoder().encode('Shibuya_Salon_Private_Location'));

    const richBaselineCore = injectJpegSegmentsAfterSoi(SAMPLE_BASELINE_JPEG, [
      exifWithThumbAndGps,
      xmpSeg,
      iccSeg,
      commentSeg,
    ]);
    const expectedBaseRgb = decodeJpegToRgb(SAMPLE_BASELINE_JPEG);
    const expectedProgRgb = decodeJpegToRgb(SAMPLE_PROGRESSIVE_JPEG);

    // JPEG 4パターン（①短い動画付き Motion Photo、②70KB 付き、③2MB 付き、④MPO 2枚 + 進行式1枚目）
    const trailer70k = new Uint8Array(70_000).fill(0xee);
    const trailer2Mb = new Uint8Array(2 * 1024 * 1024).fill(0xab);
    trailer2Mb[900_000] = 0xff;
    trailer2Mb[900_001] = 0xd9;

    const jpegCases = [
      {
        label: '短い動画付きMotionPhoto＋EXIFサムネイルFFD9',
        input: concatUint8(richBaselineCore, mp4Trailer),
        expectedRgb: expectedBaseRgb,
        expectedOrientation: 6,
      },
      {
        label: '70KB付加データ付きJPEG',
        input: concatUint8(richBaselineCore, trailer70k),
        expectedRgb: expectedBaseRgb,
        expectedOrientation: 6,
      },
      {
        label: '2MB付加データ（途中に偽FFD9あり）付きJPEG',
        input: concatUint8(richBaselineCore, trailer2Mb),
        expectedRgb: expectedBaseRgb,
        expectedOrientation: 6,
      },
      {
        label: '進行式1枚目＋MPO2枚組＋Orientation=1（EXIF除去）',
        input: concatUint8(
          injectJpegSegmentsAfterSoi(SAMPLE_PROGRESSIVE_JPEG, [
            buildJpegSegment(0xe1, buildRichExifPayload({ orientation: 1, includeThumbnailWithEoi: true })),
            mpfSeg,
          ]),
          SAMPLE_BASELINE_JPEG,
        ),
        expectedRgb: expectedProgRgb,
        expectedOrientation: null,
      },
    ] as const;

    const storedBaseBodies: Uint8Array[] = [];
    for (const tc of jpegCases) {
      scannedPayloads.length = 0;
      const res = await postPhoto(friendId, assignedStaffKey, tc.input as unknown as BodyInit, {
        mime: 'image/jpeg',
        filename: 'camera.jpg',
        envExtra: scannerEnv,
      });
      expect(res.response.status, tc.label).toBe(201);
      const photoId = res.json.data.photo.id as string;
      const dbRow = await nativeDb.prepare(
        `SELECT p.r2_key, p.size_bytes AS photo_size, s.size_bytes AS scan_size
           FROM salon_visit_chart_photos p
           JOIN media_file_scans s ON s.id = p.scan_id
          WHERE p.id = ?1`,
      ).bind(photoId).first<{ r2_key: string; photo_size: number; scan_size: number }>();
      expect(dbRow).toBeTruthy();

      const r2Obj = await nativeR2.get(dbRow!.r2_key);
      const r2Bytes = new Uint8Array(await r2Obj!.arrayBuffer());
      const deliveredRes = await getPhotoContent(photoId, assignedStaffKey);
      expect(deliveredRes.status).toBe(200);
      const deliveredBytes = new Uint8Array(await deliveredRes.arrayBuffer());

      // R2 保存実体・配信応答・DB size_bytes・外部スキャナ送信バイト列・SHA-256 がすべて完全一致する
      expect(r2Bytes.byteLength).toBeLessThan(tc.input.byteLength);
      expect(r2Bytes[r2Bytes.byteLength - 2]).toBe(0xff);
      expect(r2Bytes[r2Bytes.byteLength - 1]).toBe(0xd9);
      expect(dbRow!.photo_size).toBe(r2Bytes.byteLength);
      expect(dbRow!.scan_size).toBe(r2Bytes.byteLength);
      expect(res.json.data.photo.sizeBytes).toBe(r2Bytes.byteLength);
      expect(scannedPayloads).toHaveLength(1);
      expect(scannedPayloads[0]!.headerSize).toBe(String(r2Bytes.byteLength));
      expect(sha256(scannedPayloads[0]!.bytes)).toBe(sha256(r2Bytes));
      expect(sha256(deliveredBytes)).toBe(sha256(r2Bytes));

      // デコードした全画素が元の本体と一致し、場所や機種の情報が1バイトも残らない
      expect(decodeJpegToRgb(r2Bytes)).toEqual(tc.expectedRgb);
      const exifInfo = inspectJpegExifSegments(r2Bytes);
      expect(exifInfo.orientation).toBe(tc.expectedOrientation);
      expect(exifInfo.exifCount).toBe(tc.expectedOrientation === null ? 0 : 1);

      const latin = new TextDecoder('latin1').decode(r2Bytes);
      for (const secret of ['SecretCameraMaker', '35.6580', '2026:12:30', 'Shibuya_Salon', 'MPF\0', 'ftypmp42', 'MotionPhoto']) {
        expect(latin).not.toContain(secret);
      }
      if (tc.expectedOrientation === 6) {
        expect(latin).toContain('ICC_PROFILE');
        storedBaseBodies.push(r2Bytes);
      }
    }
    // 短い動画付き・70KB付き・2MB付きの3つは切り落とし後の保存実体ハッシュが完全に同一になる
    expect(sha256(storedBaseBodies[0]!)).toBe(sha256(storedBaseBodies[1]!));
    expect(sha256(storedBaseBodies[0]!)).toBe(sha256(storedBaseBodies[2]!));

    // PNG（位置メタデータ + 70KB 末尾データ）
    const { png: metaPng, pixels: expectedPngPixels } = buildRgbPngWithMetadata(10, 8, [
      buildPngChunk('eXIf', buildRichExifPayload({ orientation: 6 }).subarray(6)),
      buildPngChunk('tEXt', new TextEncoder().encode('GPS\0Shibuya_35.6580')),
      buildPngChunk('iTXt', new TextEncoder().encode('Place\0\0\0\0\0東京都渋谷区')),
    ]);
    scannedPayloads.length = 0;
    const pngUp = await postPhoto(
      friendId,
      assignedStaffKey,
      concatUint8(metaPng, trailer70k) as unknown as BodyInit,
      { mime: 'image/png', filename: 'shot.png', envExtra: scannerEnv },
    );
    expect(pngUp.response.status).toBe(201);
    const pngRow = await nativeDb.prepare('SELECT r2_key, size_bytes FROM salon_visit_chart_photos WHERE id = ?1')
      .bind(pngUp.json.data.photo.id).first<{ r2_key: string; size_bytes: number }>();
    const savedPng = new Uint8Array(await (await nativeR2.get(pngRow!.r2_key))!.arrayBuffer());
    expect(savedPng.byteLength).toBe(pngRow!.size_bytes);
    expect(sha256(scannedPayloads[0]!.bytes)).toBe(sha256(savedPng));
    expect(Array.from(savedPng.subarray(savedPng.byteLength - 12)))
      .toEqual([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    expect(decodeRgbPng(savedPng).pixels).toEqual(expectedPngPixels);
    expect(new TextDecoder('latin1').decode(savedPng)).not.toContain('35.6580');
    expect(new TextDecoder().decode(savedPng)).not.toContain('渋谷区');

    // WebP（VP8X + ICC + EXIF + XMP + 末尾動画データ）
    const metaWebp = buildExtendedWebpWithMetadata({
      iccBytes: new TextEncoder().encode('ICC_COLOR_SPACE_P3'),
      exifBytes: buildRichExifPayload({ orientation: 6 }),
      xmpBytes: new TextEncoder().encode('<x:xmpmeta>35.6580,139.7016</x:xmpmeta>'),
    });
    scannedPayloads.length = 0;
    const webpUp = await postPhoto(
      friendId,
      assignedStaffKey,
      concatUint8(metaWebp, mp4Trailer) as unknown as BodyInit,
      { mime: 'image/webp', filename: 'shot.webp', envExtra: scannerEnv },
    );
    expect(webpUp.response.status).toBe(201);
    const webpRow = await nativeDb.prepare('SELECT r2_key, size_bytes FROM salon_visit_chart_photos WHERE id = ?1')
      .bind(webpUp.json.data.photo.id).first<{ r2_key: string; size_bytes: number }>();
    const savedWebp = new Uint8Array(await (await nativeR2.get(webpRow!.r2_key))!.arrayBuffer());
    expect(savedWebp.byteLength).toBe(webpRow!.size_bytes);
    expect(sha256(scannedPayloads[0]!.bytes)).toBe(sha256(savedWebp));
    const savedRiffSize = (savedWebp[4]! | (savedWebp[5]! << 8) | (savedWebp[6]! << 16) | (savedWebp[7]! << 24)) >>> 0;
    expect(savedRiffSize).toBe(savedWebp.byteLength - 8);
    expect(savedWebp[20]).toBe(0x30);
    expect(Buffer.from(savedWebp).includes(Buffer.from(SAMPLE_LOSSLESS_WEBP.subarray(12)))).toBe(true);
    const webpText = new TextDecoder('latin1').decode(savedWebp);
    expect(webpText).toContain('ICC_COLOR_SPACE_P3');
    expect(webpText).not.toContain('35.6580');
    expect(webpText).not.toContain('ftypmp42');
  }, 60_000);

  it('uploading中・未添付下書き・限定カルテ・公開画像口・LIFF・CSV・Webhook・AIの境界を守り、拒否監査を毎回記録し閲覧監査を1時間集約する', async () => {
    // 1. uploading 状態ではアップロード本人からも 409 で配信しない
    let releasePut!: () => void;
    let enteredPut!: () => void;
    const putEnteredPromise = new Promise<void>((resolve) => { enteredPut = resolve; });
    putHook = async (key, value, opts) => {
      enteredPut();
      await new Promise<void>((resolve) => { releasePut = resolve; });
      return nativeR2.put(key, value as Parameters<R2Bucket['put']>[1], opts);
    };

    const inflightUpload = postPhoto(friendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      mime: 'image/png',
      filename: 'draft.png',
    });
    await putEnteredPromise;

    const uploadingRow = await nativeDb.prepare(
      "SELECT id, r2_key FROM salon_visit_chart_photos WHERE friend_id = ?1 AND purge_status = 'uploading'",
    ).bind(friendId).first<{ id: string; r2_key: string }>();
    expect(uploadingRow).toBeTruthy();

    const whileUploadingSelf = await getPhotoContent(uploadingRow!.id, assignedStaffKey);
    expect(whileUploadingSelf.status).toBe(409);
    expect((await whileUploadingSelf.json() as any).code).toBe('photo_uploading');

    const whileUploadingOther = await getPhotoContent(uploadingRow!.id, otherStaffKey);
    expect(whileUploadingOther.status).toBe(403);

    releasePut();
    const completedUpload = await inflightUpload;
    expect(completedUpload.response.status).toBe(201);
    putHook = null;

    const draftPhotoId = completedUpload.json.data.photo.id as string;

    // 2. active 未添付下書きはアップロード本人のみ 200、同店の別スタッフ・管理者・オーナーは 403、別店舗・別テナントは 404、未認証/LIFF は 401
    expect((await getPhotoContent(draftPhotoId, assignedStaffKey)).status).toBe(200);
    expect((await getPhotoContent(draftPhotoId, assignedStaffKey)).status).toBe(200);

    // 同じ1時間枠内の成功閲覧監査は1行に集約され、source_id は日本時間の YYYYMMDDHH 10桁で終わり、ファイル名等は含まない
    const selfViewAudits = await nativeDb.prepare(
      "SELECT * FROM audit_events WHERE action = 'salon_chart_photo.view' AND target_id = ?1 AND result = 'success'",
    ).bind(draftPhotoId).all<{ source_id: string }>();
    expect(selfViewAudits.results).toHaveLength(1);
    expect(selfViewAudits.results[0]!.source_id).toMatch(/^[^:]+:[^:]+:photo:[^:]+:\d{10}$/);
    expect(JSON.stringify(selfViewAudits.results)).not.toContain('draft.png');
    expect(await buildSalonChartViewSourceId('acc', 'actor', 'photo', 'p1', new Date('2026-12-30T14:59:59Z')))
      .toBe('acc:actor:photo:p1:2026123023');
    expect(await buildSalonChartViewSourceId('acc', 'actor', 'photo', 'p1', new Date('2026-12-30T15:00:00Z')))
      .toBe('acc:actor:photo:p1:2026123100');
    expect(await buildSalonChartViewSourceId('a'.repeat(100), 'b'.repeat(80), 'photo', 'p1', new Date('2026-12-30T15:00:00Z')))
      .toMatch(/^v1:[0-9a-f]{64}$/);

    for (const deniedKey of [otherStaffKey, adminKey, ownerKey, hqOperatorKey, hqViewerKey]) {
      expect((await getPhotoContent(draftPhotoId, deniedKey)).status).toBe(403);
    }
    for (const outOfScopeKey of [storeBStaffKey, storeBOwnerKey, foreignOwnerKey]) {
      expect((await getPhotoContent(draftPhotoId, outOfScopeKey)).status).toBe(404);
    }
    expect((await getPhotoContent(draftPhotoId)).status).toBe(401);
    expect((await getPhotoContent(draftPhotoId, 'liff-id-token-cannot-authenticate')).status).toBe(401);

    // 公開配信経路・汎用画像口・LIFFダウンロード口からは一切取得できない
    const app = buildApp();
    expect((await app.request(`https://api.example.test/images/${uploadingRow!.r2_key}`, {}, bindings())).status).toBe(404);
    expect((await app.request(`https://api.example.test/images/${SALON_CHART_SWEEP_STATE_KEY}`, {}, bindings())).status).toBe(404);
    expect((await app.request(`https://api.example.test/api/images/${ encodeURIComponent(uploadingRow!.r2_key) }`, {
      headers: { Authorization: `Bearer ${ownerKey}` },
    }, bindings())).status).toBe(404);
    expect((await app.request(`https://api.example.test/api/liff/files/${draftPhotoId}/download`, {
      headers: { Authorization: 'Bearer liff-token' },
    }, bindings())).status).toBe(404);

    // 3. 限定カルテ（assigned_and_managers）へ添付した後の権限マトリクスと退職後の非拡大
    const chartId = `chart-restricted-${seq}`;
    await nativeDb.prepare(
      `INSERT INTO salon_visit_charts(id, line_account_id, friend_id, staff_id, visit_date, visibility_scope, treatment_summary)
       VALUES (?1, ?2, ?3, ?4, '2026-12-30', 'assigned_and_managers', '頭皮保護トリートメント')`,
    ).bind(chartId, storeA, friendId, bookingReadOnlyStaffId).run();
    await nativeDb.prepare(
      'UPDATE salon_visit_chart_photos SET chart_id = ?1 WHERE id = ?2',
    ).bind(chartId, draftPhotoId).run();

    // 担当本人（閲覧のみ権限 readOnly=true・viewPermissionKeys=['/friends']）は GET=200、POST=403
    expect((await getPhotoContent(draftPhotoId, assignedReadOnlyKey)).status).toBe(200);
    expect((await postPhoto(friendId, assignedReadOnlyKey, VALID_PNG as unknown as BodyInit)).response.status).toBe(403);

    // 店舗 owner/admin、担当範囲内の統括 operator/viewer は GET=200（統括 viewer は POST=403）
    for (const allowedKey of [ownerKey, adminKey, hqOperatorKey, hqViewerKey]) {
      expect((await getPhotoContent(draftPhotoId, allowedKey)).status).toBe(200);
    }
    expect((await postPhoto(friendId, hqViewerKey, VALID_PNG as unknown as BodyInit)).response.status).toBe(403);

    // 同店の他スタッフ（元のアップロード者であっても現カルテの担当本人でない一般 staff）は 403＋毎回 denied 監査
    const deniedBefore = (await nativeDb.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'salon_chart_photo.view' AND target_id = ?1 AND result = 'denied'",
    ).bind(draftPhotoId).first<{ n: number }>())!.n;
    expect((await getPhotoContent(draftPhotoId, otherStaffKey)).status).toBe(403);
    expect((await getPhotoContent(draftPhotoId, otherStaffKey)).status).toBe(403);
    const deniedAfter = (await nativeDb.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'salon_chart_photo.view' AND target_id = ?1 AND result = 'denied' AND risk_level = 'suspicious'",
    ).bind(draftPhotoId).first<{ n: number }>())!.n;
    expect(deniedAfter - deniedBefore).toBe(2);

    // 担当スタッフが退職（deleted_at 設定）しても公開範囲は広がらず、元担当も 403、管理者は引き続き 200
    await nativeDb.prepare("UPDATE staff SET deleted_at = '2026-12-30T12:00:00Z' WHERE id = ?1").bind(bookingReadOnlyStaffId).run();
    expect((await getPhotoContent(draftPhotoId, assignedReadOnlyKey)).status).toBe(403);
    expect((await getPhotoContent(draftPhotoId, adminKey)).status).toBe(200);

    // 友だち詳細・一覧・タイムライン・概要・友だちCSVに写真キーやカルテ本文は一切出ない
    for (const friendApiPath of [
      `/api/friends?account_id=${storeA}`,
      `/api/friends/${friendId}?account_id=${storeA}`,
      `/api/friends/${friendId}/summary?account_id=${storeA}`,
      `/api/friends/${friendId}/timeline?account_id=${storeA}`,
    ]) {
      const res = await app.request(`https://api.example.test${friendApiPath}`, {
        headers: { Authorization: `Bearer ${ownerKey}` },
      }, bindings());
      expect(res.status).toBe(200);
      const bodyText = await res.text();
      expect(bodyText).not.toContain(uploadingRow!.r2_key);
      expect(bodyText).not.toContain('draft.png');
      expect(bodyText).not.toContain('頭皮保護トリートメント');
    }

    const csvJobRes = await app.request(`https://api.example.test/api/friends/exports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lineAccountId: storeA }),
    }, bindings());
    if (csvJobRes.status === 200 || csvJobRes.status === 201) {
      const csvJob = await csvJobRes.json() as any;
      const jobId = csvJob?.data?.id ?? csvJob?.data?.job?.id;
      if (jobId) {
        const dl = await app.request(`https://api.example.test/api/friends/exports/${jobId}/download`, {
          headers: { Authorization: `Bearer ${ownerKey}` },
        }, bindings());
        const csvText = await dl.text();
        expect(csvText).not.toContain(uploadingRow!.r2_key);
        expect(csvText).not.toContain('頭皮保護トリートメント');
      }
    }

    // 送信WebhookおよびAI要約・返信案の入力にも写真キー・ファイル名・カルテ本文が一切混入しないことを確認する
    const whId = `wh-salon-${seq}`;
    const chatId = `chat-salon-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare(
        `INSERT INTO outgoing_webhooks(id, name, url, event_types, is_active, line_account_id)
         VALUES (?1, '外部連携', 'https://webhook.example.com/hook', '["*","message_received","friend_add"]', 1, ?2)`,
      ).bind(whId, storeA),
      nativeDb.prepare(
        "INSERT INTO ai_settings(account_id, mode, updated_by) VALUES (?1, 'draft_only', ?2)",
      ).bind(storeA, `owner-${seq}`),
      nativeDb.prepare(
        "INSERT INTO chats(id, friend_id, line_account_id, created_at, updated_at) VALUES (?1, ?2, ?3, '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')",
      ).bind(chatId, friendId, storeA),
      nativeDb.prepare(
        "INSERT INTO messages_log(id, friend_id, line_account_id, direction, message_type, content) VALUES (?1, ?2, ?3, 'incoming', 'text', '予約の相談です')",
      ).bind(`msg-salon-${seq}`, friendId, storeA),
    ]);

    const capturedExternalBodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (inputUrl: unknown, init?: RequestInit) => {
      const bodyStr = typeof init?.body === 'string'
        ? init.body
        : init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : '';
      capturedExternalBodies.push(`${String(inputUrl)}:${bodyStr}`);
      if (String(inputUrl).includes('openai.com')) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ lines: ['要約1', '要約2', '要約3'] }) } }],
        });
      }
      return new Response('ok', { status: 200 });
    }));

    // 写真のアップロード・閲覧では送信Webhook台帳が0件のまま、通常の友だちイベント発火でも写真やカルテが乗らない
    const extraUpload = await postPhoto(friendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, {
      filename: 'no-webhook.png',
    });
    expect(extraUpload.response.status).toBe(201);
    expect(await nativeDb.prepare('SELECT COUNT(*) AS n FROM outgoing_webhook_deliveries WHERE line_account_id = ?1').bind(storeA).first())
      .toEqual({ n: 0 });

    await fireEvent(
      createProxiedDb(),
      'message_received',
      {
        friendId,
        sourceEventId: `evt-salon-${seq}`,
        occurredAt: '2026-12-30T12:00:00.000Z',
        eventData: { text: 'こんにちは' },
      },
      'tok',
      storeA,
    );
    const webhookBodies = await nativeDb.prepare(
      'SELECT * FROM outgoing_webhook_deliveries WHERE line_account_id = ?1',
    ).bind(storeA).all();
    expect(webhookBodies.results.length).toBeGreaterThanOrEqual(1);

    const aiSummary = await makeAiDraft(createProxiedDb(), {
      account: storeA,
      friend: friendId,
      chat: chatId,
      kind: 'summary',
      apiKey: 'test-ai-token',
      masked: false,
      providerEnabled: true,
    });
    expect(aiSummary).toBeTruthy();

    const combinedExternal = [
      JSON.stringify(webhookBodies.results),
      JSON.stringify(aiSummary),
      ...capturedExternalBodies,
    ].join('\n');
    expect(combinedExternal).not.toContain('private/salon-charts/');
    expect(combinedExternal).not.toContain(uploadingRow!.r2_key);
    expect(combinedExternal).not.toContain('draft.png');
    expect(combinedExternal).not.toContain('no-webhook.png');
    expect(combinedExternal).not.toContain('頭皮保護トリートメント');
  }, 60_000);

  it('店舗引き継ぎ後（A→B・切り戻し・3店A→B→C）は今の店のスタッフに前の店の写真を見せ、前の店からは見せず追加も断り、閲覧監査を今の店で記録する', async () => {
    const upAll = await postPhoto(friendId, assignedStaffKey, VALID_PNG as unknown as BodyInit, { filename: 'all.png' });
    const upRestricted = await postPhoto(friendId, assignedStaffKey, VALID_JPEG as unknown as BodyInit, {
      mime: 'image/jpeg',
      filename: 'restricted.jpg',
    });
    const allPhotoId = upAll.json.data.photo.id as string;
    const restrictedPhotoId = upRestricted.json.data.photo.id as string;

    await nativeDb.batch([
      nativeDb.prepare(
        "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, staff_id, visit_date, visibility_scope, treatment_summary) VALUES (?1, ?2, ?3, ?4, '2026-12-20', 'all_staff', '全体共有カルテ')",
      ).bind(`chart-all-${seq}`, storeA, friendId, bookingStaffId),
      nativeDb.prepare(
        "INSERT INTO salon_visit_charts(id, line_account_id, friend_id, staff_id, visit_date, visibility_scope, treatment_summary) VALUES (?1, ?2, ?3, ?4, '2026-12-21', 'assigned_and_managers', '担当限定カルテ')",
      ).bind(`chart-lim-${seq}`, storeA, friendId, bookingStaffId),
      nativeDb.prepare('UPDATE salon_visit_chart_photos SET chart_id = ?1 WHERE id = ?2').bind(`chart-all-${seq}`, allPhotoId),
      nativeDb.prepare('UPDATE salon_visit_chart_photos SET chart_id = ?1 WHERE id = ?2').bind(`chart-lim-${seq}`, restrictedPhotoId),
    ]);

    // 店舗Bにも同じログイン担当者 assignedStaffMemberId を一般 staff として追加し、引き継ぎ後に前の店の担当資格で限定記録が見えないことも検証する
    await nativeDb.prepare(
      "INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
    ).bind(assignedStaffMemberId, storeB).run();

    // A → B へ引き継ぎ
    const handoverAB = await handover(storeA, storeB);

    // 前の店（店舗A専用オーナー・スタッフ）からは写真閲覧もアップロードも 404
    expect((await getPhotoContent(allPhotoId, ownerKey)).status).toBe(404);
    expect((await getPhotoContent(restrictedPhotoId, ownerKey)).status).toBe(404);
    expect((await postPhoto(friendId, ownerKey, VALID_PNG as unknown as BodyInit)).response.status).toBe(404);

    // 両店舗を見られる統括 operator が前の店（storeA）を指定して追加しようとすると 409 chart_from_previous_store
    const addToPreviousStore = await postPhoto(friendId, hqOperatorKey, VALID_PNG as unknown as BodyInit, {
      query: `accountId=${storeA}`,
    });
    expect(addToPreviousStore.response.status).toBe(409);
    expect(addToPreviousStore.json.code).toBe('chart_from_previous_store');

    // 今の店（店舗B）の一般スタッフは前の店の all_staff 写真を見られ（200）、監査は今の店（storeB）で書かれる
    expect((await getPhotoContent(allPhotoId, storeBStaffKey)).status).toBe(200);
    const viewAuditInB = await nativeDb.prepare(
      "SELECT line_account_id, result FROM audit_events WHERE action = 'salon_chart_photo.view' AND target_id = ?1 ORDER BY rowid DESC LIMIT 1",
    ).bind(allPhotoId).first<{ line_account_id: string; result: string }>();
    expect(viewAuditInB).toEqual({ line_account_id: storeB, result: 'success' });

    // 前の店の assigned_and_managers 写真は、今の店の一般スタッフ（前の店の担当だった同一人物を含む）からは 403、今の店のオーナーからは 200
    expect((await getPhotoContent(restrictedPhotoId, storeBStaffKey)).status).toBe(403);
    expect((await getPhotoContent(restrictedPhotoId, assignedStaffKey)).status).toBe(403);
    expect((await getPhotoContent(restrictedPhotoId, storeBOwnerKey)).status).toBe(200);

    // 切り戻し（B → A）後は店舗Aのスタッフと担当本人に戻り、店舗Bからは 404 になる
    await nativeDb.prepare("UPDATE account_handovers SET status = 'completed', completed_at = ?1 WHERE id = ?2")
      .bind(new Date().toISOString(), handoverAB).run();
    expect(await rollbackHandover(createProxiedDb(), handoverAB, {})).toMatchObject({ ok: true, restoredCount: 1 });

    expect((await getPhotoContent(allPhotoId, otherStaffKey)).status).toBe(200);
    expect((await getPhotoContent(restrictedPhotoId, assignedStaffKey)).status).toBe(200);
    expect((await getPhotoContent(allPhotoId, storeBStaffKey)).status).toBe(404);

    // 3店（A → B → C）を回った場合：店舗Cスタッフと同一テナント統括 operator/viewer から見え、A・Bのみ担当の admin や前の店A/B専任・他社からは 404
    const storeCStaffKey = `key-storec-${seq}`;
    const otherTenantFriendId = `friend-other-tenant-${seq}`;
    await nativeDb.batch([
      nativeDb.prepare(
        `INSERT INTO staff_members(id, name, role, api_key, is_active, tenant_id, account_scope, permission_keys, view_permission_keys, access_level)
         VALUES (?1, '店舗Cスタッフ', 'staff', ?2, 1, ?3, 'accounts', '["/friends"]', '[]', 'full')`,
      ).bind(`storec-staff-${seq}`, storeCStaffKey, DEFAULT_TENANT_ID),
      nativeDb.prepare("INSERT INTO staff_account_scopes(staff_id, line_account_id, created_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')").bind(`storec-staff-${seq}`, storeC),
      nativeDb.prepare("INSERT INTO friends(id, line_user_id, line_account_id, display_name) VALUES (?1, ?2, ?3, '他社顧客')").bind(otherTenantFriendId, `U-${otherTenantFriendId}`, storeOtherTenant),
    ]);
    await handover(storeA, storeB);
    await handover(storeB, storeC);

    expect((await getPhotoContent(allPhotoId, storeCStaffKey)).status).toBe(200);
    expect((await getPhotoContent(allPhotoId, hqOperatorKey)).status).toBe(200);
    expect((await getPhotoContent(allPhotoId, hqViewerKey)).status).toBe(200);
    expect((await getPhotoContent(allPhotoId, adminKey)).status).toBe(404);
    expect((await getPhotoContent(allPhotoId, storeBStaffKey)).status).toBe(404);
    expect((await getPhotoContent(allPhotoId, ownerKey)).status).toBe(404);
    expect((await postPhoto(otherTenantFriendId, hqOperatorKey, VALID_PNG as unknown as BodyInit)).response.status).toBe(404);
    const viewAuditInC = await nativeDb.prepare(
      "SELECT line_account_id FROM audit_events WHERE action = 'salon_chart_photo.view' AND target_id = ?1 AND result = 'success' ORDER BY rowid DESC LIMIT 1",
    ).bind(allPhotoId).first<{ line_account_id: string }>();
    expect(viewAuditInC).toEqual({ line_account_id: storeC });
  }, 60_000);

});
