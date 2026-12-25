import { ACCESS_USER_EMAIL_VIEW_KEY, hasStaffAccess, maskPhone } from '@line-crm/shared';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { isStoreDeviceContext } from '../middleware/store-device-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { dbFor } from '../services/db-router.js';

const RESERVATION_MONEY_KEYS = [
  'checkout_amount',
  'checkoutAmount',
  'price',
  'course_price',
  'coursePrice',
  'unit_price',
  'unitPrice',
  'pendingPrice',
  'pending_price',
  'amount_total',
  'amountTotal',
  'deposit_amount',
  'depositAmount',
  'balance_due',
  'balanceDue',
  'total_amount',
  'totalAmount',
] as const;

const MENU_MONEY_KEYS = [
  'price',
  'tax_mode',
  'taxMode',
  'pendingPrice',
  'pending_price',
  'pendingEffectiveAt',
  'pending_effective_at',
  'priceChangeStatus',
  'price_change_status',
  'before_price',
  'beforePrice',
  'after_price',
  'afterPrice',
] as const;

export function isStoreDeviceRequest(c: Pick<Context<Env>, 'get'>): boolean {
  return isStoreDeviceContext(c);
}

function omitMoneyKeysFromRecord(record: Record<string, unknown>): { changed: boolean; next: Record<string, unknown> } {
  let changed = false;
  const next: Record<string, unknown> = { ...record };
  for (const key of RESERVATION_MONEY_KEYS) {
    if (key in next) {
      delete next[key];
      changed = true;
    }
  }
  if (next.original && typeof next.original === 'object' && !Array.isArray(next.original)) {
    const nested = omitMoneyKeysFromRecord(next.original as Record<string, unknown>);
    if (nested.changed) {
      next.original = nested.next;
      changed = true;
    }
  }
  return { changed, next };
}

/** 店舗端末アカウントの応答から会計額・価格を除去し、電話番号も伏せ字にする（生番号は監査付きの10秒表示口でのみ返す）。通常スタッフの応答は一切変更しない。 */
export function stripStoreDeviceReservationMoney<T extends Record<string, unknown>>(
  c: Pick<Context<Env>, 'get'>,
  row: T,
): T {
  if (!isStoreDeviceRequest(c)) return row;
  const { next } = omitMoneyKeysFromRecord(row);
  if ('customer_phone' in next) {
    next.customer_phone =
      typeof next.customer_phone === 'string' && next.customer_phone.trim()
        ? maskPhone(next.customer_phone)
        : null;
  }
  if ('customerPhone' in next) {
    next.customerPhone =
      typeof next.customerPhone === 'string' && next.customerPhone.trim()
        ? maskPhone(next.customerPhone)
        : null;
  }
  if (next.dining && typeof next.dining === 'object' && !Array.isArray(next.dining)) {
    const cleanedDining = omitMoneyKeysFromRecord(next.dining as Record<string, unknown>);
    if (cleanedDining.changed) next.dining = cleanedDining.next;
  }
  if (typeof next.dining_snapshot_json === 'string') {
    try {
      const parsed: unknown = JSON.parse(next.dining_snapshot_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const cleanedSnapshot = omitMoneyKeysFromRecord(parsed as Record<string, unknown>);
        if (cleanedSnapshot.changed) {
          next.dining_snapshot_json = JSON.stringify(cleanedSnapshot.next);
        }
      }
    } catch {
      // 壊れたJSON文字列は元のまま保つ。
    }
  }
  return next as T;
}

/** 店舗端末アカウントのメニュー応答から価格・税区分・価格改定情報を落とす。通常スタッフは一切変更しない。 */
export function sanitizeRestaurantMenuItemRow<T extends Record<string, unknown>>(
  c: Pick<Context<Env>, 'get'>,
  row: T,
): T {
  if (!isStoreDeviceRequest(c)) return row;
  const next: Record<string, unknown> = { ...row };
  for (const key of MENU_MONEY_KEYS) {
    delete next[key];
  }
  return next as T;
}

/** 店舗端末アカウントの一括応答から価格変更承認の申請行・価格情報を除く。通常スタッフは一切変更しない。 */
export function sanitizeRestaurantApprovalRows<T extends Record<string, unknown>>(
  c: Pick<Context<Env>, 'get'>,
  rows: T[],
): T[] {
  if (!isStoreDeviceRequest(c)) return rows;
  return rows
    .filter((row) => row.kind !== 'menu_change')
    .map((row) => {
      if (typeof row.payload_json !== 'string') return row;
      try {
        const parsed: unknown = JSON.parse(row.payload_json);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return row;
        const nextPayload: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
        let changed = false;
        for (const key of MENU_MONEY_KEYS) {
          if (key in nextPayload) {
            delete nextPayload[key];
            changed = true;
          }
        }
        return changed ? ({ ...row, payload_json: JSON.stringify(nextPayload) } as T) : row;
      } catch {
        return row;
      }
    });
}

/**
 * 閲覧のみの役割（access_level=read_only）または飲食予約の編集権限（edit）を持たない
 * 担当者に対して、予約・顧客応答の個人情報と店舗内部メモを制限するかどうかを返す。
 */
export function shouldRestrictRestaurantReservationPii(c: Context<Env>): boolean {
  const staff = c.get('staff');
  if (!staff || staff.readOnly) return true;
  return !hasStaffAccess(staff, '/restaurant-test/reservations', false);
}

/**
 * 内部メモから私的な記載を取り除く。
 * 手動登録のウォークイン予約は画面が note 先頭の「ウォークイン」で来店経路を見分けるため、
 * 私的な追記を切り落とした固定の定型印「ウォークイン」だけを保つ。
 */
export function sanitizeRestaurantNote(source: unknown, note: unknown): string | null {
  if (typeof note !== 'string') return null;
  if (source === 'manual' && note.trim().startsWith('ウォークイン')) {
    return 'ウォークイン';
  }
  return null;
}

/** 予約1行の電話番号・内部メモ・個別会計額を権限に応じて伏せる（アレルギー安全情報は保つ）。 */
export function sanitizeRestaurantReservationRow<T extends Record<string, unknown>>(
  c: Context<Env>,
  row: T,
): T {
  const restrictPii = shouldRestrictRestaurantReservationPii(c);
  const storeDevice = isStoreDeviceRequest(c);
  if (!restrictPii && !storeDevice) return row;
  let next: Record<string, unknown> = { ...row };
  if (restrictPii) {
    if ('customer_phone' in next) {
      next.customer_phone =
        typeof next.customer_phone === 'string' && next.customer_phone.trim()
          ? maskPhone(next.customer_phone)
          : null;
    }
    if ('customerPhone' in next) {
      next.customerPhone =
        typeof next.customerPhone === 'string' && next.customerPhone.trim()
          ? maskPhone(next.customerPhone)
          : null;
    }
    if ('note' in next) {
      next.note = sanitizeRestaurantNote(next.source, next.note);
    }
    if ('staff_memo' in next) {
      next.staff_memo = null;
    }
    if ('checkout_amount' in next) {
      next.checkout_amount = null;
    }
    if ('checkoutAmount' in next) {
      next.checkoutAmount = null;
    }
  }
  if (storeDevice) {
    next = stripStoreDeviceReservationMoney(c, next);
  }
  return next as T;
}

/** スタッフ名簿行の連絡先（メール・Googleメール・LINE UID）を権限に応じて伏せる。 */
export function sanitizeRestaurantMembershipRow<T extends Record<string, unknown>>(
  c: Context<Env>,
  row: T,
): T {
  const staff = c.get('staff');
  const canViewContacts = Boolean(
    staff
      && !isStoreDeviceRequest(c)
      && !staff.readOnly
      && (staff.role === 'owner'
        || staff.role === 'admin'
        || hasStaffAccess(staff, ACCESS_USER_EMAIL_VIEW_KEY, true)),
  );
  if (canViewContacts) return row;
  return {
    ...row,
    ...('email' in row ? { email: null } : {}),
    ...('google_email' in row ? { google_email: null } : {}),
    ...('line_uid' in row ? { line_uid: null } : {}),
  };
}

/** 臨時休業の影響予約プレビューに含まれる電話番号を権限に応じて伏せる。 */
export function sanitizeClosurePreview<
  T extends { reservations: Array<{ customerPhone: string | null }> },
>(c: Context<Env>, preview: T): T {
  if (!shouldRestrictRestaurantReservationPii(c)) return preview;
  return {
    ...preview,
    reservations: preview.reservations.map((reservation) => ({
      ...reservation,
      customerPhone:
        typeof reservation.customerPhone === 'string' && reservation.customerPhone.trim()
          ? maskPhone(reservation.customerPhone)
          : null,
    })),
  };
}

/**
 * 呼び出し元が組織内で閲覧・操作できる店舗ID集合を解決する。
 * 全アカウント担当（!scope.isAccountScoped）かつ単一店舗絞込が無い場合は null（組織内全店可）を返す。
 */
export async function visibleRestaurantStoreIds(
  c: Context<Env>,
  organizationId: string,
  scopedStoreId: string | null,
): Promise<string[] | null> {
  const scope = await getVisibleLineAccountScope(dbFor(c.env), c.get('staff'));
  if (!scope.isAccountScoped) {
    return scopedStoreId ? [scopedStoreId] : null;
  }
  const stores = await dbFor(c.env)
    .prepare(
      `SELECT id, line_account_id
         FROM rt_stores
        WHERE organization_id = ?
          AND (? IS NULL OR id = ?)`,
    )
    .bind(organizationId, scopedStoreId, scopedStoreId)
    .all<{ id: string; line_account_id: string | null }>();
  return stores.results
    .filter((store) => store.line_account_id !== null && scope.ids.includes(store.line_account_id))
    .map((store) => store.id);
}

export function filterRowsByStoreIds<T>(
  rows: T[],
  allowedStoreIds: string[] | null,
  getStoreId: (row: T) => string | null | undefined,
): T[] {
  if (allowedStoreIds === null) return rows;
  const allowed = new Set(allowedStoreIds);
  return rows.filter((row) => {
    const storeId = getStoreId(row);
    return typeof storeId === 'string' && allowed.has(storeId);
  });
}

export function appendAllowedStoreFilter(
  where: string,
  params: unknown[],
  column: string,
  allowedStoreIds: string[] | null,
): { where: string; params: unknown[] } {
  if (allowedStoreIds === null) return { where, params };
  if (allowedStoreIds.length === 0) return { where: `${where} AND 1 = 0`, params };
  return {
    where: `${where} AND ${column} IN (${allowedStoreIds.map(() => '?').join(', ')})`,
    params: [...params, ...allowedStoreIds],
  };
}
