import { jstNow } from './utils.js';

// -------------------------------------------------------------------- usage

/** 当日（日本時間）の生成枚数。画面の「今日 N枚」に使う。 */
export async function getBannerUsageToday(db: D1Database, tenantId: string): Promise<number> {
  const dayPrefix = jstNow().slice(0, 10); // YYYY-MM-DD
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(units), 0) AS units
         FROM banner_usage_ledger
        WHERE tenant_id = ? AND substr(created_at, 1, 10) = ?`,
    )
    .bind(tenantId, dayPrefix)
    .first<{ units: number }>();
  return Number(row?.units ?? 0);
}

/**
 * 直近の失敗した生成の数。短時間に失敗が続いたら自動で一時停止するために使う
 * （鍵の失効や上流の障害で、無駄な呼び出しが積み上がるのを防ぐ）。
 */
export async function countRecentFailedBannerGenerations(
  db: D1Database,
  tenantId: string,
  sinceJst: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM banner_generations
        WHERE tenant_id = ? AND status = 'failed' AND done_count = 0 AND finished_at >= ?`,
    )
    .bind(tenantId, sinceJst)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** 当月（日本時間）の生成枚数の合計（units は1枚＝1）。 */
export async function getBannerUsageThisMonth(db: D1Database, tenantId: string): Promise<number> {
  const monthPrefix = jstNow().slice(0, 7); // YYYY-MM
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(units), 0) AS units
         FROM banner_usage_ledger
        WHERE tenant_id = ? AND substr(created_at, 1, 7) = ?`,
    )
    .bind(tenantId, monthPrefix)
    .first<{ units: number }>();
  return Number(row?.units ?? 0);
}

export async function recordBannerUsage(
  db: D1Database,
  input: { tenantId: string; generationId: string | null; units: number; reason: 'generate' | 'refund' | 'edit' },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO banner_usage_ledger (id, tenant_id, generation_id, units, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), input.tenantId, input.generationId, input.units, input.reason, jstNow())
    .run();
}

const LEGACY_TENANT_ID = '00000000-0000-4000-8000-000000000001';

/**
 * バナー生成の月間上限を数える元になるLINEアカウント数。`tenantExpr` は統括IDのSQL式。
 * 新料金の統括は請求の対象（稼働中・終了予定）、ほかは停止中・アーカイブ済みを除く。
 */
export function bannerLineAccountCountSql(tenantExpr: string): string {
  return `CASE WHEN (SELECT bt.plan_key FROM tenants bt WHERE bt.id = ${tenantExpr}) = 'musubo'
    THEN (SELECT COUNT(*) FROM musubo_line_usage bu WHERE bu.tenant_id = ${tenantExpr} AND bu.status IN ('active','ending'))
    ELSE (SELECT COUNT(*) FROM line_accounts ba
           WHERE COALESCE(ba.tenant_id, '${LEGACY_TENANT_ID}') = ${tenantExpr} AND ba.is_active = 1 AND ba.archived_at IS NULL)
    END`;
}

/** 統括のバナー上限に数えるLINEアカウント数。その時点の数を毎回読む。 */
export async function countBannerLineAccounts(db: D1Database, tenantId: string): Promise<number> {
  const row = await db.prepare(`SELECT ${bannerLineAccountCountSql('?1')} AS n`).bind(tenantId).first<{ n: number }>();
  return Number(row?.n ?? 0);
}
