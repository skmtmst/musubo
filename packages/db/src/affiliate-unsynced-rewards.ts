import { UNSYNCED_REWARDS_SQL } from './affiliate-settlements.js';

/** 判断と報酬の記録が食い違う成果の1行。別の店の物は、店・案件・友だちの名前を持たない。 */
export interface UnsyncedRewardItem {
  eventId: string;
  /** この店の紹介者の名前。外れている時は null。 */
  affiliateName: string | null;
  amount: number;
  occurredAt: string;
  /** reversal は取り消しの反映待ち、approval は承認の反映待ち。 */
  kind: 'reversal' | 'approval';
  /** 成果地点と友だちの両方がこの店の時だけ入る。 */
  friendName: string | null;
  place: 'here' | 'other' | 'none';
  /** 残りの処理をやり直して直せるか。紹介者が外れた成果は直せない。 */
  fixable: boolean;
}

export const UNSYNCED_REWARD_LIST_LIMIT = 20;

/** 報酬を付けた紹介者が、今もその成果とこの店に付いているか。 */
const FIXABLE = `COALESCE(ce.affiliate_id = credit.affiliate_id AND a.id IS NOT NULL, 0)`;
const PLACE = `(SELECT CASE WHEN cp.line_account_id = credit.line_account_id THEN 'here' WHEN cp.line_account_id IS NOT NULL THEN 'other' END
           FROM conversion_points cp WHERE cp.id = ce.conversion_point_id)`;
const JOINED = UNSYNCED_REWARDS_SQL.replace('WHERE credit.organization_id',
  `LEFT JOIN affiliates a ON a.id = credit.affiliate_id AND a.tenant_id = credit.organization_id AND a.line_account_id = credit.line_account_id
       WHERE credit.organization_id`);

type Scope = { tenantId: string; lineAccountId: string };

/** 店の食い違いを、直せる物・新しい物から並べる。数は並べきれない分も含む全件。 */
export async function listUnsyncedRewards(db: D1Database, scope: Scope): Promise<{ count: number; unfixableCount: number; items: UnsyncedRewardItem[] }> {
  const { results } = await db.prepare(
    `SELECT v.*, COUNT(*) OVER () AS total, SUM(v.fixable) OVER () AS fixable_total,
            CASE WHEN v.place = 'here' THEN (SELECT f.display_name FROM friends f WHERE f.id = v.friend_id AND f.line_account_id = v.line_account_id) END AS friend_name
       FROM (SELECT ce.id, ce.created_at, ce.friend_id, ce.approval_status, credit.line_account_id, credit.amount_minor,
                    a.name AS affiliate_name, ${FIXABLE} AS fixable, COALESCE(${PLACE}, 'none') AS place
               ${JOINED}) v
      ORDER BY v.fixable DESC, v.created_at DESC, v.id LIMIT ?`,
  ).bind(scope.tenantId, scope.lineAccountId, UNSYNCED_REWARD_LIST_LIMIT).all<{
    id: string; created_at: string; approval_status: string; amount_minor: number; affiliate_name: string | null;
    fixable: number; place: UnsyncedRewardItem['place']; friend_name: string | null; total: number; fixable_total: number;
  }>();
  const count = Number(results[0]?.total ?? 0);
  return {
    count,
    unfixableCount: count - Number(results[0]?.fixable_total ?? 0),
    items: results.map((row) => ({
      eventId: row.id, affiliateName: row.affiliate_name, amount: Number(row.amount_minor), occurredAt: row.created_at,
      kind: row.approval_status === 'rejected' ? 'reversal' : 'approval',
      friendName: row.friend_name, place: row.place, fixable: Number(row.fixable) === 1,
    })),
  };
}

/** この店で今も食い違っている成果の、保存済みの判断。食い違いが無い・別の店の物なら null。 */
export async function getUnsyncedReward(
  db: D1Database,
  input: Scope & { eventId: string },
): Promise<{ status: 'approved' | 'rejected'; fixable: boolean; place: UnsyncedRewardItem['place'] } | null> {
  const row = await db.prepare(
    `SELECT ce.approval_status, ${FIXABLE} AS fixable, COALESCE(${PLACE}, 'none') AS place ${JOINED} AND ce.id = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.eventId).first<{ approval_status: 'approved' | 'rejected'; fixable: number; place: UnsyncedRewardItem['place'] }>();
  return row ? { status: row.approval_status, fixable: Number(row.fixable) === 1, place: row.place } : null;
}
