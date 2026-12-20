import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { restaurantTestEnabled } from '../lib/environment-features.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { dbFor } from './db-router.js';

/**
 * 統括（テナント）が指定の機能パックを持っているか。
 *
 * `tenants.feature_packs` はこれまで運営コンソールの表示専用ラベルだったが、
 * 統括単位で飲食店機能を実効的にオン/オフするため、ここで読む側を作る。
 */
export async function tenantHasFeaturePack(
  db: D1Database,
  tenantId: string,
  pack: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT feature_packs FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<{ feature_packs: string }>();
  if (!row) return false;
  try {
    const packs = JSON.parse(row.feature_packs) as unknown;
    return Array.isArray(packs) && packs.includes(pack);
  } catch {
    return false;
  }
}

/** 保存済みの飲食店スタイルは、選択したLINEアカウントの基本機能だけを有効にする。 */
export async function restaurantAccessMode(
  c: Context<Env>,
  accountId: string | null,
): Promise<'legacy' | 'account' | null> {
  const staff = c.get('staff');
  if (!staff || !restaurantTestEnabled(c.env)) return null;
  const db = dbFor(c.env);
  const tenantId = staff.tenantId ?? DEFAULT_TENANT_ID;
  if (await tenantHasFeaturePack(db, tenantId, 'restaurant')) return 'legacy';
  if (!accountId) return null;
  return await hasConfiguredRestaurantStyle(db, accountId, tenantId) ? 'account' : null;
}

export async function hasConfiguredRestaurantStyle(db: D1Database, accountId: string, tenantId: string): Promise<boolean> {
  const configured = await db.prepare(`SELECT 1 FROM line_accounts a
    JOIN account_styles p ON p.line_account_id = a.id
    WHERE a.id = ? AND COALESCE(a.tenant_id, ?) = ?
      AND a.is_active = 1 AND a.archived_at IS NULL
      AND p.style = 'restaurant' AND p.selection_mode = 'configured' AND p.selected_at IS NOT NULL`)
    .bind(accountId, DEFAULT_TENANT_ID, tenantId).first();
  return configured !== null;
}

/**
 * 飲食店機能（口コミ・投稿・分析など）をこのLINEアカウントで使えるか。
 * 統括に飲食店パックがあるか、アカウントの業種を「飲食店」に設定済みなら使える。
 * 環境の切り替え（RESTAURANT_TEST_ENABLED）は見ない。呼ぶ側の入口がそれぞれ確かめる。
 */
export async function restaurantContentAllowed(
  db: D1Database,
  tenantId: string,
  accountId: string | null,
): Promise<boolean> {
  if (await tenantHasFeaturePack(db, tenantId, 'restaurant')) return true;
  if (!accountId) return false;
  return hasConfiguredRestaurantStyle(db, accountId, tenantId);
}

export async function restaurantEffectivelyEnabledForAccount(c: Context<Env>, accountId: string): Promise<boolean> {
  return (await restaurantAccessMode(c, accountId)) !== null;
}

/** 変更前の店が残るアカウントだけ、以前の予約を扱う口へ通す。 */
export async function hasPastRestaurantAccess(c: Context<Env>, accountId: string): Promise<boolean> {
  const staff = c.get('staff');
  if (!staff || !restaurantTestEnabled(c.env)) return false;
  const tenantId = staff.tenantId ?? DEFAULT_TENANT_ID;
  const row = await dbFor(c.env).prepare(`SELECT 1 FROM line_accounts a
    JOIN account_styles p ON p.line_account_id=a.id
    JOIN rt_stores s ON s.line_account_id=a.id
    JOIN rt_organizations o ON o.id=s.organization_id
    WHERE a.id=? AND COALESCE(a.tenant_id,?)=? AND COALESCE(o.tenant_id,?)=?
      AND a.is_active=1 AND a.archived_at IS NULL
      AND NOT (p.style='restaurant' AND p.selection_mode='configured' AND p.selected_at IS NOT NULL)
      AND p.first_selected_at IS NOT NULL LIMIT 1`)
    .bind(accountId, DEFAULT_TENANT_ID, tenantId, DEFAULT_TENANT_ID, tenantId).first();
  return row !== null;
}

/** 過去の予約を確かめ、既存の予約を変更・取消・復活する口だけ。 */
export function isPastRestaurantReservationRoute(path: string, method: string, excludeReservationId?: string): boolean {
  const base = '/api/restaurant-test';
  if (method === 'GET' && path === base + '/availability') return Boolean(excludeReservationId?.trim());
  if (method === 'GET' && [base + '/stores', base + '/snapshot', base + '/reservations/day'].includes(path)) return true;
  if (method === 'GET' && /^\/api\/restaurant-test\/reservations\/[^/]+(?:\/confirmations)?$/.test(path)) return true;
  return method === 'PATCH' && /^\/api\/restaurant-test\/reservations\/[^/]+$/.test(path);
}
