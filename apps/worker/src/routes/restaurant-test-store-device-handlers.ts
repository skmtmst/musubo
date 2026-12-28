import {
  STORE_DEVICE_OPERATOR_HEADER,
  STORE_DEVICE_PHONE_REVEAL_SECONDS,
  maskPhone,
  normalizePhone,
} from '@line-crm/shared';
import {
  auditDeviceFamily,
  bumpAuthThrottle,
  maskAuditIp,
  recordAuditEvent,
  type Friend,
} from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Context } from 'hono';
import { normalizedPhoneSql as customerPhoneSql } from '../lib/phone-sql.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { redeemCoupon } from '../services/coupon-redemption.js';
import { couponReceiptFor, getFriendCoupon, listFriendCoupons } from '../services/coupon-wallet.js';
import { dbFor } from '../services/db-router.js';
import { restaurantCivilTime, validRestaurantDate } from '../services/restaurant-booking.js';
import {
  buildStoreDeviceMutationAuditStatement,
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

const CHECKOUT_ID_PATTERN = /^[A-Za-z0-9_:-]{1,128}$/;
const CUSTOMER_SEARCH_WINDOW_MS = 10 * 60_000;
const CUSTOMER_SEARCH_LIMIT = 60;
// 10分間で自動読み直し（30秒間隔で20回）＋会計時の画面切替・検索解除（30回）＋1か月分の日付めくり（30回）が重なっても約80回に収まる上限。
const CHECKOUT_DATE_LIST_LIMIT = 120;

function buildCheckoutPhoneSearchPredicate(
  digits: string,
): { sql: string; bind: string } | null {
  if (/^0\d{9,10}$/.test(digits)) {
    return { sql: `${customerPhoneSql.replaceAll('customer_phone', 'r.customer_phone')} = ?`, bind: digits };
  }
  if (/^\d{4}$/.test(digits)) {
    const col = customerPhoneSql.replaceAll('customer_phone', 'r.customer_phone');
    return { sql: `LENGTH(${col}) >= 4 AND substr(${col}, -4) = ?`, bind: digits };
  }
  return null;
}

/**
 * 会計時のスタンプ押印・クーポン使用で対象のお客さま（自店のLINE連携友だち）を選ぶ狭い照会口。
 * 友だち名簿一覧（/api/friends）を開けず、当日の自店来店予約または名前・電話番号（全文か下4桁）検索だけを伏せ字で返す。
 */
export const get__api_restaurant_test_reservations_checkout_customers = async (c: Context<Env>) => {
  c.header('Cache-Control', 'private, no-store');
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const org = await organizationFor(c);
  if (!org) return c.json({ success: false, error: '組織が見つかりません' }, 404);
  const storeId = (c.req.query('storeId') || org.scopedStoreId || '').trim();
  if (!storeId || (org.scopedStoreId && org.scopedStoreId !== storeId) || !await storeBelongsTo(c, org.id, storeId)) {
    return c.json({ success: false, error: 'この店舗を操作する権限がありません' }, 403);
  }
  const db = dbFor(c.env, storeId);
  const store = await db
    .prepare('SELECT id, line_account_id, timezone FROM rt_stores WHERE id = ? LIMIT 1')
    .bind(storeId)
    .first<{ id: string; line_account_id: string | null; timezone: string }>();
  if (!store?.line_account_id) {
    return c.json({ success: true, data: [] });
  }

  const q = (c.req.query('q') ?? '').trim();
  if (q.length > 0) {
    if (q.length < 2 || q.length > 100) {
      return c.json({ success: false, error: '検索文字は2〜100文字で入力してください' }, 400);
    }
    const staff = c.get('staff');
    const now = new Date();
    const throttleKey = `store_device:customer_search:${staff.id}`;
    const searchCount = await bumpAuthThrottle(c.env.DB, throttleKey, CUSTOMER_SEARCH_WINDOW_MS, now);
    if (searchCount > CUSTOMER_SEARCH_LIMIT) {
      const waitSec = await throttleWaitSeconds(c.env.DB, throttleKey, CUSTOMER_SEARCH_WINDOW_MS, now);
      c.header('Retry-After', String(waitSec));
      return c.json(
        {
          success: false,
          code: 'RATE_LIMITED',
          error: `お客さま検索の回数が上限に達しました。あと約${formatJapaneseWaitTime(waitSec)}待ってからもう一度お試しください。`,
        },
        429,
      );
    }

    const asciiQuery = q
      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/[ー－‐−]/g, '-')
      .replace(/[（]/g, '(')
      .replace(/[）]/g, ')')
      .replace(/[＋]/g, '+')
      .replace(/　/g, ' ');
    const looksLikePhone = /^[\d\s()+-]+$/.test(asciiQuery);

    if (looksLikePhone) {
      const predicate = buildCheckoutPhoneSearchPredicate(normalizePhone(asciiQuery));
      if (!predicate) {
        return c.json({ success: true, data: [] });
      }
      const rows = await db
        .prepare(
          `SELECT
             f.id AS friend_id,
             COALESCE(f.display_name, r.customer_name) AS display_name,
             r.customer_name,
             r.customer_phone
           FROM rt_reservations r
           JOIN friends f
             ON f.line_account_id = ? AND f.line_platform_user_id = r.line_uid AND f.is_following = 1
           WHERE r.store_id = ? AND r.hold_expires_at IS NULL
             AND (${predicate.sql})
           ORDER BY r.starts_at DESC, r.id DESC
           LIMIT 20`,
        )
        .bind(store.line_account_id, storeId, predicate.bind)
        .all<{
          friend_id: string;
          display_name: string;
          customer_name: string | null;
          customer_phone: string | null;
        }>();

      const seen = new Set<string>();
      const data = [];
      for (const row of rows.results) {
        if (seen.has(row.friend_id)) continue;
        seen.add(row.friend_id);
        data.push({
          friendId: row.friend_id,
          displayName: row.display_name || row.customer_name || 'LINEの友だち',
          customerName: row.customer_name ?? null,
          maskedPhone: row.customer_phone ? maskPhone(row.customer_phone) : null,
          reservationId: null,
          tableLabel: null,
          startsAt: null,
          status: null,
        });
      }
      return c.json({ success: true, data });
    }

    const rows = await db
      .prepare(
        `SELECT
           f.id AS friend_id,
           COALESCE(f.display_name, 'LINEの友だち') AS display_name,
           (SELECT r.customer_name FROM rt_reservations r
            WHERE r.store_id = ? AND r.hold_expires_at IS NULL AND r.line_uid = f.line_platform_user_id
            ORDER BY r.starts_at DESC LIMIT 1) AS customer_name,
           (SELECT r.customer_phone FROM rt_reservations r
            WHERE r.store_id = ? AND r.hold_expires_at IS NULL AND r.line_uid = f.line_platform_user_id AND r.customer_phone IS NOT NULL
            ORDER BY r.starts_at DESC LIMIT 1) AS customer_phone
         FROM friends f
         WHERE f.line_account_id = ? AND f.is_following = 1
           AND (
             INSTR(COALESCE(f.display_name, ''), ?) > 0
             OR EXISTS (
               SELECT 1 FROM rt_reservations r
               WHERE r.store_id = ? AND r.hold_expires_at IS NULL
                 AND r.line_uid = f.line_platform_user_id
                 AND INSTR(r.customer_name, ?) > 0
             )
           )
         ORDER BY f.display_name ASC, f.id ASC
         LIMIT 20`,
      )
      .bind(storeId, storeId, store.line_account_id, q, storeId, q)
      .all<{
        friend_id: string;
        display_name: string;
        customer_name: string | null;
        customer_phone: string | null;
      }>();

    return c.json({
      success: true,
      data: rows.results.map((row) => ({
        friendId: row.friend_id,
        displayName: row.display_name,
        customerName: row.customer_name ?? null,
        maskedPhone: row.customer_phone ? maskPhone(row.customer_phone) : null,
        reservationId: null,
        tableLabel: null,
        startsAt: null,
        status: null,
      })),
    });
  }

  const date = (c.req.query('date') ?? '').trim();
  if (!validRestaurantDate(date)) {
    return c.json({ success: false, error: '日付または検索文字を指定してください' }, 400);
  }
  const staff = c.get('staff');
  const now = new Date();
  const dateThrottleKey = `store_device:checkout_customers_date:${staff.id}`;
  const dateListCount = await bumpAuthThrottle(c.env.DB, dateThrottleKey, CUSTOMER_SEARCH_WINDOW_MS, now);
  if (dateListCount > CHECKOUT_DATE_LIST_LIMIT) {
    const waitSec = await throttleWaitSeconds(c.env.DB, dateThrottleKey, CUSTOMER_SEARCH_WINDOW_MS, now);
    c.header('Retry-After', String(waitSec));
    return c.json(
      {
        success: false,
        code: 'RATE_LIMITED',
        error: `お客さま一覧の読み込み回数が上限に達しました。あと約${formatJapaneseWaitTime(waitSec)}待ってからもう一度お試しください。`,
      },
      429,
    );
  }
  const from = restaurantCivilTime(date, 0, store.timezone);
  const to = restaurantCivilTime(date, 1440, store.timezone);
  const rows = await db
    .prepare(
      `SELECT
         r.id AS reservation_id,
         r.customer_name,
         r.customer_phone,
         r.starts_at,
         r.status,
         r.departed_at,
         COALESCE(t.code, t.label) AS table_label,
         f.id AS friend_id,
         COALESCE(f.display_name, r.customer_name) AS display_name
       FROM rt_reservations r
       JOIN friends f
         ON f.line_account_id = ? AND f.line_platform_user_id = r.line_uid AND f.is_following = 1
       LEFT JOIN rt_tables t ON t.id = r.table_id
       WHERE r.store_id = ?
         AND r.hold_expires_at IS NULL
         AND r.status NOT IN ('cancelled', 'no_show')
         AND datetime(r.starts_at) < datetime(?)
         AND datetime(r.ends_at) > datetime(?)
       ORDER BY
         CASE
           WHEN r.status IN ('visited', 'seated') AND r.departed_at IS NULL THEN 0
           WHEN r.departed_at IS NOT NULL THEN 1
           ELSE 2
         END ASC,
         r.starts_at ASC,
         r.id ASC`,
    )
    .bind(store.line_account_id, storeId, to, from)
    .all<{
      reservation_id: string;
      customer_name: string;
      customer_phone: string | null;
      starts_at: string;
      status: string;
      departed_at: string | null;
      table_label: string | null;
      friend_id: string;
      display_name: string;
    }>();

  const seen = new Set<string>();
  const data = [];
  for (const row of rows.results) {
    if (seen.has(row.friend_id)) continue;
    seen.add(row.friend_id);
    data.push({
      friendId: row.friend_id,
      displayName: row.display_name || row.customer_name,
      customerName: row.customer_name,
      maskedPhone: row.customer_phone ? maskPhone(row.customer_phone) : null,
      reservationId: row.reservation_id,
      tableLabel: row.table_label ?? null,
      startsAt: row.starts_at,
      status: row.departed_at ? 'departed' : row.status,
    });
  }
  return c.json({ success: true, data });
};

/**
 * 会計時に選んだお客さま1人分の自店クーポン一覧（listFriendCoupons の共通処理をそのまま使用）。
 */
export const get__api_restaurant_test_reservations_customer_coupons = async (c: Context<Env>) => {
  c.header('Cache-Control', 'private, no-store');
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const org = await organizationFor(c);
  if (!org) return c.json({ success: false, error: '組織が見つかりません' }, 404);
  const storeId = (c.req.query('storeId') || org.scopedStoreId || '').trim();
  const friendId = (c.req.query('friendId') ?? '').trim();
  if (!storeId || (org.scopedStoreId && org.scopedStoreId !== storeId) || !await storeBelongsTo(c, org.id, storeId)) {
    return c.json({ success: false, error: 'この店舗を操作する権限がありません' }, 403);
  }
  if (!CHECKOUT_ID_PATTERN.test(friendId)) {
    return c.json({ success: false, error: 'お客さまを確認してください' }, 400);
  }
  const db = dbFor(c.env, storeId);
  const store = await db
    .prepare('SELECT id, line_account_id FROM rt_stores WHERE id = ? LIMIT 1')
    .bind(storeId)
    .first<{ id: string; line_account_id: string | null }>();
  if (!store?.line_account_id) {
    return c.json({ success: false, error: '店舗のLINE公式アカウントが見つかりません' }, 404);
  }
  const friend = await db
    .prepare('SELECT * FROM friends WHERE id = ? AND line_account_id = ? AND is_following = 1 LIMIT 1')
    .bind(friendId, store.line_account_id)
    .first<Friend>();
  if (!friend) {
    return c.json({ success: false, error: 'この店舗の友だちが見つかりません' }, 404);
  }
  return c.json({
    success: true,
    data: await listFriendCoupons(db, friend, store.line_account_id, new Date()),
  });
};

/**
 * 会計時に選んだお客さまのクーポンを1回使用する（redeemCoupon の共通処理＋担当者同一batch監査＋requestId冪等）。
 */
export const post__api_restaurant_test_reservations_customer_coupons_id_use = async (c: Context<Env>) => {
  c.header('Cache-Control', 'private, no-store');
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const org = await organizationFor(c);
  if (!org) return c.json({ success: false, error: '組織が見つかりません' }, 404);
  const couponId = (c.req.param('couponId') ?? '').trim();
  const body = await c.req
    .json<{ storeId?: unknown; friendId?: unknown; requestId?: unknown }>()
    .catch(() => ({} as { storeId?: unknown; friendId?: unknown; requestId?: unknown }));
  const storeId = typeof body.storeId === 'string' ? body.storeId.trim() : org.scopedStoreId ?? '';
  const friendId = typeof body.friendId === 'string' ? body.friendId.trim() : '';
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';

  if (!CHECKOUT_ID_PATTERN.test(couponId) || !CHECKOUT_ID_PATTERN.test(friendId) || !CHECKOUT_ID_PATTERN.test(requestId)) {
    return c.json({ success: false, error: '操作の番号または対象のお客さまを確認してください' }, 400);
  }
  if (!storeId || (org.scopedStoreId && org.scopedStoreId !== storeId) || !await storeBelongsTo(c, org.id, storeId)) {
    return c.json({ success: false, error: 'この店舗を操作する権限がありません' }, 403);
  }

  const opCheck = await requireStoreDeviceOperatorIfDevice(c, storeId);
  if (!opCheck.ok) return opCheck.response;

  const db = dbFor(c.env, storeId);
  const store = await db
    .prepare('SELECT id, line_account_id FROM rt_stores WHERE id = ? LIMIT 1')
    .bind(storeId)
    .first<{ id: string; line_account_id: string | null }>();
  if (!store?.line_account_id) {
    return c.json({ success: false, error: 'このクーポンは使えません' }, 404);
  }

  const friend = await db
    .prepare('SELECT * FROM friends WHERE id = ? AND line_account_id = ? AND is_following = 1 LIMIT 1')
    .bind(friendId, store.line_account_id)
    .first<Friend>();
  if (!friend) {
    return c.json({ success: false, error: 'このクーポンは使えません' }, 404);
  }

  const now = new Date();
  let receipt = await couponReceiptFor(db, store.line_account_id, friend.id, couponId);
  if (!receipt) {
    await listFriendCoupons(db, friend, store.line_account_id, now);
    receipt = await couponReceiptFor(db, store.line_account_id, friend.id, couponId);
  }
  if (!receipt) {
    return c.json({ success: false, error: 'このクーポンは使えません' }, 404);
  }

  const result = await redeemCoupon(
    db,
    friend,
    store.line_account_id,
    couponId,
    `store-coupon:${friend.id}:${requestId}`,
    now,
    undefined,
    {},
    {
      couponReceiptId: receipt.id,
      ...(opCheck.operator
        ? {
            acceptedStatements: (redemptionId: string) => [
              buildStoreDeviceMutationAuditStatement(c, db, {
                operator: opCheck.operator!,
                targetId: redemptionId,
                tenantId: org.tenant_id,
                guard: { sql: 'changes() > 0', params: [] },
              }),
            ],
          }
        : {}),
    },
  );
  if (!result.ok) {
    return c.json({ success: false, error: result.message }, 409);
  }
  const coupon = await getFriendCoupon(db, friend, store.line_account_id, couponId, now);
  return c.json({
    success: true,
    data: {
      message: result.message,
      replayed: result.replayed ?? false,
      usedAt: coupon?.lastUsedAt ?? null,
      coupon,
    },
  });
};
