import {
  STORE_DEVICE_OPERATOR_HEADER,
  STORE_DEVICE_PHONE_REVEAL_SECONDS,
  normalizePhone,
} from '@line-crm/shared';
import {
  auditDeviceFamily,
  bumpAuthThrottle,
  maskAuditIp,
  recordAuditEvent,
} from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Context } from 'hono';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { dbFor } from '../services/db-router.js';
import {
  requireStoreDeviceOperatorIfDevice,
  verifyStoreDeviceOperator,
} from '../services/store-device-operator.js';
import type { Env } from '../worker-env.js';
import {
  hasOrganizationSelector,
  organizationFor,
  requiredAccount,
  storeBelongsTo,
} from './restaurant-test-definition.js';

const PHONE_REVEAL_WINDOW_MS = 10 * 60 * 1000;
const PHONE_REVEAL_LIMIT = 20;

async function throttleWaitSeconds(
  db: D1Database,
  key: string,
  windowMs: number,
  now: Date,
): Promise<number> {
  const row = await db
    .prepare('SELECT window_start FROM auth_throttles WHERE key = ? LIMIT 1')
    .bind(key)
    .first<{ window_start: string }>();
  const startedMs = row?.window_start ? Date.parse(row.window_start) : Number.NaN;
  const remainingMs = Number.isFinite(startedMs)
    ? Math.max(1_000, startedMs + windowMs - now.getTime())
    : windowMs;
  return Math.max(1, Math.ceil(remainingMs / 1_000));
}

function formatJapaneseWaitTime(seconds: number): string {
  return seconds >= 60 ? `${Math.ceil(seconds / 60)}分` : `${seconds}秒`;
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
    logger.error('store_device.operator_switch_audit_failed');
    return c.json(
      { success: false, error: '担当者の切り替え記録を保存できなかったため切り替えられません' },
      503,
    );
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
 * 明示的に押された時だけ担当者と回数上限（10分に20回）を検証し、監査ログ確定後に生番号を返す。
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

  const staff = c.get('staff');
  const now = new Date();
  const throttleKey = `store_device:reveal_phone:${staff.id}`;
  const count = await bumpAuthThrottle(c.env.DB, throttleKey, PHONE_REVEAL_WINDOW_MS, now);
  if (count > PHONE_REVEAL_LIMIT) {
    const waitSec = await throttleWaitSeconds(c.env.DB, throttleKey, PHONE_REVEAL_WINDOW_MS, now);
    const waitLabel = formatJapaneseWaitTime(waitSec);
    c.header('Retry-After', String(waitSec));
    return c.json(
      {
        success: false,
        code: 'RATE_LIMITED',
        error: `電話番号の表示回数が上限（10分間に20回）を超えました。お客さま情報を守るため、あと約${waitLabel}待ってからもう一度お試しください。`,
      },
      429,
    );
  }

  const rawPhone = typeof row.customer_phone === 'string' ? row.customer_phone.trim() : '';
  if (!rawPhone) {
    return c.json({ success: false, error: '電話番号は登録されていません' }, 404);
  }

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
