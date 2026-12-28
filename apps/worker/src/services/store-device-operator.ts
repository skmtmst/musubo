import {
  STORE_DEVICE_OPERATOR_HEADER,
  STORE_DEVICE_OPERATOR_INVALID_CODE,
  STORE_DEVICE_OPERATOR_REQUIRED_CODE,
  effectiveStaffEditKeys,
  hqRoleForStaff,
  isStoreDeviceAccess,
} from '@line-crm/shared';
import {
  auditDeviceFamily,
  auditEventStatement,
  getStaffAccountScopeIds,
  getStaffById,
  maskAuditIp,
  type StaffMember,
} from '@line-crm/db';
import type { Context } from 'hono';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { isStoreDeviceContext } from '../middleware/store-device-guard.js';
import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';

export type VerifiedStoreDeviceOperator = {
  id: string;
  name: string;
  storeId: string;
  lineAccountId: string;
};

function safeJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 店舗共用端末の「担当者」として選べる条件（候補一覧と更新時検証で同じ関数を共有）。
 * - 同じ会社（tenant_id）の有効な人間スタッフであり、店舗端末アカウントではないこと
 * - 閲覧のみ（read_only / hq_viewer）ではないこと
 * - その店舗の予約を編集できる権限（owner / admin / hq_operator または edit 権限の /restaurant-test/reservations）を持つこと
 * - その店舗の LINE アカウントが担当範囲に含まれること
 */
export function canStaffOperateStoreDeviceReservations(
  member: Pick<
    StaffMember,
    | 'id'
    | 'tenant_id'
    | 'role'
    | 'access_level'
    | 'role_bundle'
    | 'account_scope'
    | 'assigned_line_account_id'
    | 'is_active'
    | 'invite_status'
    | 'permission_keys'
    | 'view_permission_keys'
  >,
  options: {
    actorTenantId: string;
    lineAccountId: string;
    scopedLineAccountIds: ReadonlyArray<string>;
    accountCreatorStaffId?: string | null;
  },
): boolean {
  const memberTenantId = member.tenant_id ?? DEFAULT_TENANT_ID;
  if (memberTenantId !== options.actorTenantId) return false;
  if (!member.is_active || (member.invite_status || 'active') !== 'active') return false;

  const rawEditKeys = safeJsonStringArray(member.permission_keys);
  const rawViewKeys = safeJsonStringArray(member.view_permission_keys);
  if (isStoreDeviceAccess({ permissionKeys: rawEditKeys, viewPermissionKeys: rawViewKeys })) {
    return false;
  }

  if (member.access_level === 'read_only') return false;
  const hqRole = hqRoleForStaff(member);
  if (hqRole === 'viewer') return false;

  const canEditReservations =
    member.role === 'owner'
    || member.role === 'admin'
    || hqRole === 'operator'
    || effectiveStaffEditKeys(rawEditKeys).includes('/restaurant-test/reservations');
  if (!canEditReservations) return false;

  return (
    member.account_scope === 'all'
    || member.assigned_line_account_id === options.lineAccountId
    || (member.account_scope === 'accounts' && options.scopedLineAccountIds.includes(options.lineAccountId))
    || Boolean(options.accountCreatorStaffId && member.id === options.accountCreatorStaffId)
  );
}

/**
 * 店舗共用端末で選ばれた担当者が、その店舗の予約を編集できる有効な人間スタッフであることを
 * 毎回サーバーの D1 で検証する。c.get('staff') は一切書き換えないため、権限が増えることはない。
 */
export async function verifyStoreDeviceOperator(
  c: Context<Env>,
  storeId: string,
  explicitOperatorId?: string | null,
): Promise<
  | { ok: true; operator: VerifiedStoreDeviceOperator }
  | { ok: false; response: Response }
> {
  const operatorStaffId = (
    explicitOperatorId ?? c.req.header(STORE_DEVICE_OPERATOR_HEADER) ?? ''
  ).trim();
  if (!operatorStaffId) {
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          code: STORE_DEVICE_OPERATOR_REQUIRED_CODE,
          error: '操作する担当者を選んでください',
        },
        400,
      ),
    };
  }

  const store = await dbFor(c.env, storeId)
    .prepare('SELECT id, line_account_id FROM rt_stores WHERE id = ? LIMIT 1')
    .bind(storeId)
    .first<{ id: string; line_account_id: string | null }>();
  if (!store?.line_account_id) {
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          code: STORE_DEVICE_OPERATOR_INVALID_CODE,
          error: '選んだ担当者はこの店舗で有効ではありません。担当者を選び直してください',
        },
        403,
      ),
    };
  }

  const actor = c.get('staff');
  const actorTenantId = actor?.tenantId ?? DEFAULT_TENANT_ID;
  const member = await getStaffById(c.env.DB, operatorStaffId);
  if (!member) {
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          code: STORE_DEVICE_OPERATOR_INVALID_CODE,
          error: '選んだ担当者はこの店舗で有効ではありません。担当者を選び直してください',
        },
        403,
      ),
    };
  }

  const [scopedLineAccountIds, creator] = await Promise.all([
    member.account_scope === 'accounts' ? getStaffAccountScopeIds(c.env.DB, member.id) : Promise.resolve([]),
    c.env.DB
      .prepare('SELECT created_by_staff_id FROM line_accounts WHERE id = ? LIMIT 1')
      .bind(store.line_account_id)
      .first<{ created_by_staff_id: string | null }>(),
  ]);

  const eligible = canStaffOperateStoreDeviceReservations(member, {
    actorTenantId,
    lineAccountId: store.line_account_id,
    scopedLineAccountIds,
    accountCreatorStaffId: creator?.created_by_staff_id ?? null,
  });
  if (!eligible) {
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          code: STORE_DEVICE_OPERATOR_INVALID_CODE,
          error: '選んだ担当者はこの店舗の予約を編集できません。担当者を選び直してください',
        },
        403,
      ),
    };
  }

  const verified: VerifiedStoreDeviceOperator = {
    id: member.id,
    name: member.name,
    storeId: store.id,
    lineAccountId: store.line_account_id,
  };
  c.set('storeDeviceOperator', { id: verified.id, name: verified.name });
  return { ok: true, operator: verified };
}

/**
 * 店舗共用端末からの更新操作では必ず有効な担当者の指定を求め、印のない通常スタッフでは素通しする。
 */
export async function requireStoreDeviceOperatorIfDevice(
  c: Context<Env>,
  storeId: string,
): Promise<
  | { ok: true; operator: VerifiedStoreDeviceOperator | null }
  | { ok: false; response: Response }
> {
  if (!isStoreDeviceContext(c)) {
    return { ok: true, operator: null };
  }
  return verifyStoreDeviceOperator(c, storeId);
}

/**
 * LINE アカウントIDを入口とする口（来店スタンプ等）で、そのアカウントに紐づく有効な店舗の担当者を検証する。
 * 印のない通常スタッフでは素通しする。
 */
export async function requireStoreDeviceOperatorForLineAccountIfDevice(
  c: Context<Env>,
  lineAccountId: string,
): Promise<
  | { ok: true; operator: VerifiedStoreDeviceOperator | null }
  | { ok: false; response: Response }
> {
  if (!isStoreDeviceContext(c)) {
    return { ok: true, operator: null };
  }
  const store = await dbFor(c.env)
    .prepare(
      `SELECT id FROM rt_stores
       WHERE line_account_id = ? AND status = 'active'
       ORDER BY id ASC
       LIMIT 1`,
    )
    .bind(lineAccountId)
    .first<{ id: string }>();
  if (!store?.id) {
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          code: STORE_DEVICE_OPERATOR_INVALID_CODE,
          error: '選んだ担当者はこの店舗で有効ではありません。担当者を選び直してください',
        },
        403,
      ),
    };
  }
  return verifyStoreDeviceOperator(c, store.id);
}

/**
 * 店舗共用端末からの業務更新で、予約の更新と同じ db.batch に含める監査記録文を作る。
 * これにより監査テーブルへの書き込みが失敗した場合は予約更新自体もロールバックされる。
 */
export function buildStoreDeviceMutationAuditStatement(
  c: Context<Env>,
  db: D1Database,
  options: {
    operator: VerifiedStoreDeviceOperator;
    targetId: string;
    tenantId?: string | null;
    guard?: { sql: string; params: unknown[] };
  },
): D1PreparedStatement {
  const staff = c.get('staff');
  const routePath = c.req.routePath || new URL(c.req.url).pathname;
  const method = c.req.method.toLowerCase();
  const targetSegment = routePath.split('/').filter(Boolean)[1]?.slice(0, 100) ?? 'restaurant-test';
  return auditEventStatement(
    db,
    {
      tenantId: staff.tenantId ?? options.tenantId ?? DEFAULT_TENANT_ID,
      lineAccountId: options.operator.lineAccountId,
      category: 'business',
      actorPrincipalId: staff.id,
      actorRole: staff.role,
      action: `api.${method}.${routePath}`,
      targetKind: targetSegment,
      targetId: options.targetId,
      result: 'success',
      requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
      ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
      deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
      after: {
        storeDeviceAccountId: staff.id,
        operatorStaffId: options.operator.id,
        operatorStaffName: options.operator.name,
      },
    },
    options.guard,
  );
}
