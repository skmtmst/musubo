import {
  STORE_DEVICE_OPERATOR_HEADER,
  STORE_DEVICE_OPERATOR_INVALID_CODE,
  STORE_DEVICE_OPERATOR_REQUIRED_CODE,
  STORE_DEVICE_PHONE_REVEAL_SECONDS,
  isStoreDeviceAccess,
  normalizePhone,
} from '@line-crm/shared';
import {
  auditDeviceFamily,
  getStaffAccountScopeIds,
  getStaffById,
  maskAuditIp,
  recordAuditEvent,
} from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Context } from 'hono';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { isStoreDeviceContext } from '../middleware/store-device-guard.js';
import {
  hasOrganizationSelector,
  organizationFor,
  requiredAccount,
  storeBelongsTo,
} from '../routes/restaurant-test-definition.js';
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
 * 店舗共用端末で選ばれた担当者が「同じ会社・有効・端末アカウントではない人間スタッフ・その店舗の担当範囲に含まれる」
 * ことを毎回サーバーの D1 で検証する。c.get('staff') は一切書き換えないため、権限が増えることはない。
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

  const memberTenantId = member.tenant_id ?? DEFAULT_TENANT_ID;
  const activeHuman =
    memberTenantId === actorTenantId
    && Boolean(member.is_active)
    && (member.invite_status || 'active') === 'active'
    && !isStoreDeviceAccess({
      permissionKeys: safeJsonStringArray(member.permission_keys),
      viewPermissionKeys: safeJsonStringArray(member.view_permission_keys),
    });
  if (!activeHuman) {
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

  let inStoreScope =
    member.account_scope === 'all' || member.assigned_line_account_id === store.line_account_id;
  if (!inStoreScope && member.account_scope === 'accounts') {
    const scopeIds = await getStaffAccountScopeIds(c.env.DB, member.id);
    inStoreScope = scopeIds.includes(store.line_account_id);
  }
  if (!inStoreScope) {
    const creator = await c.env.DB
      .prepare('SELECT created_by_staff_id FROM line_accounts WHERE id = ? LIMIT 1')
      .bind(store.line_account_id)
      .first<{ created_by_staff_id: string | null }>();
    inStoreScope = Boolean(creator?.created_by_staff_id && creator.created_by_staff_id === member.id);
  }

  if (!inStoreScope) {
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

/** 担当者の切替タップ時にサーバーでその店の有効なスタッフかを検証し、監査に切替記録を残す。 */
export const get__api_restaurant_test_reservations_operator_verify = async (c: Context<Env>) => {
  c.header('Cache-Control', 'private, no-store');
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const org = await organizationFor(c);
  if (!org) return c.json({ success: false, error: '組織が見つかりません' }, 404);
  const storeId = (c.req.query('storeId') || org.scopedStoreId || '').trim();
  if (!storeId || (org.scopedStoreId && org.scopedStoreId !== storeId) || !await storeBelongsTo(c, org.id, storeId)) {
    return c.json({ success: false, error: 'この店舗を操作する権限がありません' }, 403);
  }
  const operatorStaffId = c.req.query('operatorStaffId') ?? c.req.header(STORE_DEVICE_OPERATOR_HEADER) ?? '';
  const check = await verifyStoreDeviceOperator(c, storeId, operatorStaffId);
  if (!check.ok) return check.response;

  const staff = c.get('staff');
  try {
    await recordAuditEvent(c.env.DB, {
      tenantId: staff.tenantId ?? org.tenant_id ?? DEFAULT_TENANT_ID,
      lineAccountId: check.operator.lineAccountId,
      category: 'business',
      actorPrincipalId: staff.id,
      actorRole: staff.role,
      action: 'store_device.operator_switch',
      targetKind: 'staff',
      targetId: check.operator.id,
      result: 'success',
      requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
      ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
      deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
      after: {
        storeDeviceAccountId: staff.id,
        operatorStaffId: check.operator.id,
        operatorStaffName: check.operator.name,
        storeId: check.operator.storeId,
      },
    });
  } catch {
    logger.warn('store_device.operator_switch_audit_failed');
  }

  return c.json({
    success: true,
    data: {
      operator: {
        id: check.operator.id,
        name: check.operator.name,
        storeId: check.operator.storeId,
      },
    },
  });
};

/**
 * 電話番号の10秒一時表示専用口。一覧・詳細応答では伏せ字だけを返し、
 * 明示的に押された時だけ担当者を検証して監査ログ（端末アカウント＋担当者）を確定保存した上で生番号を返す。
 */
export const post__api_restaurant_test_reservations_id_reveal_phone = async (c: Context<Env>) => {
  c.header('Cache-Control', 'private, no-store');
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const org = await organizationFor(c);
  if (!org) return c.json({ success: false, error: '組織が見つかりません' }, 404);
  const id = c.req.param('id');
  const scopedAccountId = c.get('restaurantScopedAccountId') ?? null;
  const row = await dbFor(c.env)
    .prepare(
      `SELECT r.id, r.store_id, r.customer_phone, s.line_account_id
       FROM rt_reservations r
       JOIN rt_stores s ON s.id = r.store_id
       WHERE r.id = ? AND s.organization_id = ? AND (? IS NULL OR s.line_account_id = ?)
       LIMIT 1`,
    )
    .bind(id, org.id, scopedAccountId, scopedAccountId)
    .first<{ id: string; store_id: string; customer_phone: string | null; line_account_id: string | null }>();
  if (!row) return c.json({ success: false, error: '予約が見つかりません' }, 404);
  if ((org.scopedStoreId && row.store_id !== org.scopedStoreId) || !await storeBelongsTo(c, org.id, row.store_id)) {
    return c.json({ success: false, error: 'この店舗を操作する権限がありません' }, 403);
  }

  const opCheck = await requireStoreDeviceOperatorIfDevice(c, row.store_id);
  if (!opCheck.ok) return opCheck.response;

  const rawPhone = typeof row.customer_phone === 'string' ? row.customer_phone.trim() : '';
  if (!rawPhone) {
    return c.json({ success: false, error: '電話番号は登録されていません' }, 404);
  }

  const staff = c.get('staff');
  try {
    await recordAuditEvent(c.env.DB, {
      tenantId: staff.tenantId ?? org.tenant_id ?? DEFAULT_TENANT_ID,
      lineAccountId: row.line_account_id,
      category: 'business',
      actorPrincipalId: staff.id,
      actorRole: staff.role,
      action: 'restaurant_reservation.phone_reveal',
      targetKind: 'restaurant_reservation',
      targetId: row.id,
      result: 'success',
      riskLevel: 'high',
      requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
      ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
      deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
      after: {
        storeId: row.store_id,
        reservationId: row.id,
        expiresInSeconds: STORE_DEVICE_PHONE_REVEAL_SECONDS,
        ...(opCheck.operator
          ? {
              storeDeviceAccountId: staff.id,
              operatorStaffId: opCheck.operator.id,
              operatorStaffName: opCheck.operator.name,
            }
          : {}),
      },
    });
    c.set('auditRecorded', true);
  } catch {
    logger.error('store_device.phone_reveal_audit_failed');
    return c.json(
      { success: false, error: '監査記録を保存できなかったため電話番号を表示できません' },
      503,
    );
  }

  return c.json({
    success: true,
    data: {
      customerPhone: normalizePhone(rawPhone) || rawPhone,
      expiresInSeconds: STORE_DEVICE_PHONE_REVEAL_SECONDS,
    },
  });
};
