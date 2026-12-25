import {
  STORE_DEVICE_OPERATOR_HEADER,
  STORE_DEVICE_OPERATOR_INVALID_CODE,
  STORE_DEVICE_OPERATOR_REQUIRED_CODE,
  isStoreDeviceAccess,
} from '@line-crm/shared';
import {
  getStaffAccountScopeIds,
  getStaffById,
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
