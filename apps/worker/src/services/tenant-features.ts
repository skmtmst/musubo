import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { restaurantChoiceRequired, restaurantTestEnabled } from '../lib/environment-features.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { isLineAccountTenantActive } from '@line-crm/db';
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

/** 1つの要求の中で同じアカウントの飲食店の可否を何度も読まないよう、要求ごとに覚えておく。 */
const restaurantModeReads = new WeakMap<Request, Map<string, Promise<'legacy' | 'account' | null>>>();

/** 保存済みの飲食店スタイルは、選択したLINEアカウントの基本機能だけを有効にする。 */
export function restaurantAccessMode(
  c: Context<Env>,
  accountId: string | null,
): Promise<'legacy' | 'account' | null> {
  const staff = c.get('staff');
  if (!staff || !restaurantTestEnabled(c.env)) return Promise.resolve(null);
  const tenantId = staff.tenantId ?? DEFAULT_TENANT_ID;
  let reads = restaurantModeReads.get(c.req.raw);
  if (!reads) {
    reads = new Map();
    restaurantModeReads.set(c.req.raw, reads);
  }
  const key = `${tenantId}\u0000${accountId ?? ''}`;
  const cached = reads.get(key);
  if (cached) return cached;
  const read = readRestaurantAccessMode(dbFor(c.env), tenantId, accountId, restaurantChoiceRequired(c.env));
  reads.set(key, read);
  read.catch(() => reads!.delete(key));
  return read;
}

async function readRestaurantAccessMode(
  db: D1Database,
  tenantId: string,
  accountId: string | null,
  choiceRequired: boolean,
): Promise<'legacy' | 'account' | null> {
  // 本番では選択だけで決める。古い統括の許可が残っていても、範囲は選んだアカウントの店に限る。
  if (choiceRequired) return accountId && await hasConfiguredRestaurantStyle(db, accountId, tenantId) ? 'account' : null;
  // 統括のパックとアカウントの業種は互いに依存しないので、同時に読む（パックがあればそちらを優先）。
  const [hasPack, configured] = await Promise.all([
    tenantHasFeaturePack(db, tenantId, 'restaurant'),
    accountId ? hasConfiguredRestaurantStyle(db, accountId, tenantId) : Promise.resolve(false),
  ]);
  if (hasPack) return 'legacy';
  return configured ? 'account' : null;
}

async function hasConfiguredRestaurantStyle(db: D1Database, accountId: string, tenantId: string): Promise<boolean> {
  const configured = await db.prepare(`SELECT 1 FROM line_accounts a
    JOIN account_styles p ON p.line_account_id = a.id
    WHERE a.id = ? AND COALESCE(a.tenant_id, ?) = ?
      AND a.is_active = 1 AND a.archived_at IS NULL
      AND p.style = 'restaurant' AND p.selection_mode = 'configured' AND p.selected_at IS NOT NULL`)
    .bind(accountId, DEFAULT_TENANT_ID, tenantId).first();
  return configured !== null;
}

/** デリバリーと外部予約の対応表を使えるか。検証では統括の許可、本番では飲食店を選んだことで決まる。 */
export async function restaurantDeliveryAllowed(c: Context<Env>, accountId: string | null): Promise<boolean> {
  const mode = await restaurantAccessMode(c, accountId);
  return mode === 'legacy' || (mode === 'account' && restaurantChoiceRequired(c.env));
}

/**
 * 定期処理（担当者のいない場面）から、そのアカウントで配達の受付を扱ってよいか。画面の入口（restaurantDeliveryAllowed）と同じ決まり。
 * アカウントの統括は line_accounts から読む。止めた・保管したアカウント、止めた統括には送らない。
 */
export async function restaurantDeliveryAllowedForAccount(env: Env['Bindings'], accountId: string): Promise<boolean> {
  if (!restaurantTestEnabled(env)) return false;
  const db = dbFor(env);
  const account = await db.prepare('SELECT tenant_id FROM line_accounts WHERE id = ? AND is_active = 1 AND archived_at IS NULL')
    .bind(accountId).first<{ tenant_id: string | null }>();
  if (!account || !await isLineAccountTenantActive(db, accountId)) return false;
  const choiceRequired = restaurantChoiceRequired(env);
  const mode = await readRestaurantAccessMode(db, account.tenant_id ?? DEFAULT_TENANT_ID, accountId, choiceRequired);
  return mode === 'legacy' || (mode === 'account' && choiceRequired);
}

/** お客さまの画面で、新しい予約とキャンセル待ちを受けてよい店か。登録済みの予約の確認・取消には使わない。 */
export async function restaurantOpenForCustomers(env: Env['Bindings'], accountId: string): Promise<boolean> {
  if (!restaurantTestEnabled(env)) return false;
  if (!restaurantChoiceRequired(env)) return true;
  return await dbFor(env).prepare(`SELECT 1 FROM account_styles
    WHERE line_account_id = ? AND style = 'restaurant' AND selection_mode = 'configured' AND selected_at IS NOT NULL`)
    .bind(accountId).first() !== null;
}

export async function restaurantEffectivelyEnabledForAccount(c: Context<Env>, accountId: string): Promise<boolean> {
  return (await restaurantAccessMode(c, accountId)) !== null;
}

/** 前に飲食店だった店、または飲食店の予約が残っている店だけ、以前の予約を扱う口へ通す。 */
export async function hasPastRestaurantAccess(c: Context<Env>, accountId: string): Promise<boolean> {
  const staff = c.get('staff');
  if (!staff || !restaurantTestEnabled(c.env)) return false;
  const tenantId = staff.tenantId ?? DEFAULT_TENANT_ID;
  // 確定の印（mode=configured かつ value=restaurant）が無い保存設定は、
  // 予約も変更記録も無ければ帯で見せる対象が無いため、安全側として除外する。
  const row = await dbFor(c.env).prepare(`SELECT 1 FROM line_accounts a
    LEFT JOIN account_styles p ON p.line_account_id=a.id
    JOIN rt_stores s ON s.line_account_id=a.id
    JOIN rt_organizations o ON o.id=s.organization_id
    WHERE a.id=? AND COALESCE(a.tenant_id,?)=? AND COALESCE(o.tenant_id,?)=?
      AND a.is_active=1 AND a.archived_at IS NULL
      AND NOT COALESCE(p.style='restaurant' AND p.selection_mode='configured' AND p.selected_at IS NOT NULL, 0)
      AND (
        EXISTS (SELECT 1 FROM booking_entitlements e WHERE e.issuing_store_id=s.id AND e.line_account_id=a.id)
        OR EXISTS (SELECT 1 FROM rt_reservations r WHERE r.store_id=s.id)
        OR EXISTS (
          SELECT 1 FROM account_style_preferences pref
          WHERE pref.line_account_id=a.id AND pref.style='restaurant'
            AND json_valid(pref.answers_json)
            AND json_extract(pref.answers_json,'$.style.mode')='configured'
            AND json_extract(pref.answers_json,'$.style.value')='restaurant'
        )
        OR EXISTS (SELECT 1 FROM style_starter_items si WHERE si.line_account_id=a.id AND si.style='restaurant')
        OR EXISTS (
          SELECT 1 FROM style_change_logs l
          WHERE l.line_account_id=a.id AND l.action='profile.save'
            AND (
              (json_valid(l.after_json) AND json_extract(l.after_json,'$.style')='restaurant'
                AND json_extract(l.after_json,'$.answers.style.mode')='configured')
              OR (json_valid(l.before_json) AND json_extract(l.before_json,'$.style')='restaurant'
                AND COALESCE(json_extract(l.before_json,'$.selection_mode'),'configured')='configured'
                AND json_extract(l.before_json,'$.selected_at') IS NOT NULL)
            )
        )
      )
    LIMIT 1`)
    .bind(accountId, DEFAULT_TENANT_ID, tenantId, DEFAULT_TENANT_ID, tenantId).first();
  return row !== null;
}

/** 過去の予約を確かめ、既存の予約を変更・取消・復活する口だけ。 */
export function isPastRestaurantReservationRoute(path: string, method: string, excludeReservationId?: string): boolean {
  const base = '/api/restaurant-test';
  if(method==='POST'&&/^\/api\/restaurant-test\/reservations\/customer-passes\/[^/]+\/(?:use|operations\/[^/]+\/reverse)$/.test(path))return true;
  if (method === 'GET' && path === base + '/availability') return Boolean(excludeReservationId?.trim());
  if (method === 'GET' && [base + '/stores', base + '/snapshot', base + '/reservations/day'].includes(path)) return true;
  if (method === 'GET' && /^\/api\/restaurant-test\/reservations\/[^/]+(?:\/confirmations)?$/.test(path)) return true;
  return method === 'PATCH' && /^\/api\/restaurant-test\/reservations\/[^/]+$/.test(path);
}
