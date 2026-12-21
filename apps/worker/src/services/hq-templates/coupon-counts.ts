import { sqlIdSet } from '@line-crm/db/id-queries';

export interface HqCouponCounts { received_count: number | null; used_count: number | null }

/**
 * 統括のクーポンの「配った数」「使われた数」（配った先の合計）。
 * アカウントごとに最後に配れた記録を見る。店でできたクーポンの記録が無い配布があるときは数えられないので null（画面では「—」）。
 */
export async function hqCouponCounts(db: D1Database, tenantId: string, templateIds: readonly string[]): Promise<Map<string, HqCouponCounts>> {
  const result = new Map<string, HqCouponCounts>();
  if (!templateIds.length) return result;
  const ids = sqlIdSet(templateIds);
  const latest = await db.prepare(`SELECT r.template_id AS template_id, r.target_asset_id AS asset_id
    FROM hq_template_distribution_results r
    JOIN line_accounts a ON a.id=r.target_account_id AND a.tenant_id=r.tenant_id
    WHERE r.tenant_id=? AND r.status='succeeded' AND r.template_id IN (${ids.sql})
      AND NOT EXISTS (SELECT 1 FROM hq_template_distribution_results n WHERE n.tenant_id=r.tenant_id AND n.template_id=r.template_id
        AND n.target_account_id=r.target_account_id AND n.status='succeeded'
        AND (n.finished_at>r.finished_at OR (n.finished_at=r.finished_at AND n.rowid>r.rowid)))`)
    .bind(tenantId, ...ids.binds).all<{ template_id: string; asset_id: string | null }>();
  const assetsOf = new Map<string, string[] | null>();
  for (const row of latest.results) {
    const current = assetsOf.has(row.template_id) ? assetsOf.get(row.template_id)! : [];
    assetsOf.set(row.template_id, current === null || !row.asset_id ? null : [...current, row.asset_id]);
  }
  const assets = [...new Set([...assetsOf.values()].flatMap(list => list ?? []))];
  const received = new Map<string, number>(), used = new Map<string, number>();
  if (assets.length) {
    const set = sqlIdSet(assets);
    for (const row of (await db.prepare(`SELECT asset_id, COUNT(*) AS n FROM coupon_receipts WHERE asset_id IN (${set.sql}) GROUP BY asset_id`).bind(...set.binds).all<{ asset_id: string; n: number }>()).results) received.set(row.asset_id, Number(row.n));
    for (const row of (await db.prepare(`SELECT asset_id, COUNT(*) AS n FROM coupon_redemptions WHERE asset_id IN (${set.sql}) AND revoked_at IS NULL GROUP BY asset_id`).bind(...set.binds).all<{ asset_id: string; n: number }>()).results) used.set(row.asset_id, Number(row.n));
  }
  for (const id of templateIds) {
    const list = assetsOf.has(id) ? assetsOf.get(id)! : [];
    if (list === null) { result.set(id, { received_count: null, used_count: null }); continue; }
    const usedCount = list.reduce((sum, asset) => sum + (used.get(asset) ?? 0), 0);
    // 受け取りの記録を始める前に配った分は数えられない（店のクーポン一覧と同じ扱い）。
    const unknownReceipts = list.some(asset => (received.get(asset) ?? 0) === 0 && (used.get(asset) ?? 0) > 0);
    result.set(id, { received_count: unknownReceipts ? null : list.reduce((sum, asset) => sum + (received.get(asset) ?? 0), 0), used_count: usedCount });
  }
  return result;
}
