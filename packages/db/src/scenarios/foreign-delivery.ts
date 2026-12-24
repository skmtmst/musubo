import { tenantOfAccountSql as tenantOf } from './reference-tenant.js';

/** 別の統括のシナリオを始めてしまっている購読。知らせる店と、そこへ移した元のシナリオ。 */
export interface ForeignScenarioDelivery {
  noticeAccountId: string | null;
  /** 知らせる店の統括のシナリオだけを返す。 */
  movedFrom: { id: string; name: string } | null;
}

/**
 * 店のシナリオを、別の統括の友だちが読んでいないか。
 *
 * 移動先を確かめる前に始まった購読が残っていると、つながっている別の店の友だちへ本文が届く。
 * 店が決まっていない友だちは統括を決められず、その店のシナリオを自分で始めた人には届けるので、
 * 別の統括のシナリオを読み終えた直後に、完了後の移動で始まった購読だけを対象にする。
 */
export async function findForeignScenarioDelivery(
  db: D1Database,
  enrollmentId: string,
): Promise<ForeignScenarioDelivery | null> {
  const row = await db.prepare(
    `WITH current AS (
       SELECT e.id, e.friend_id, e.scenario_id, e.started_at, f.line_account_id AS friend_account,
              ${tenantOf('f.line_account_id')} AS friend_tenant, ${tenantOf('s.line_account_id')} AS scenario_tenant
         FROM friend_scenarios e JOIN friends f ON f.id = e.friend_id JOIN scenarios s ON s.id = e.scenario_id
        WHERE e.id = ? AND s.line_account_id IS NOT NULL
     ), moved AS (
       SELECT src.id, src.name, src.line_account_id AS account, ${tenantOf('src.line_account_id')} AS tenant
         FROM current c JOIN friend_scenarios p ON p.friend_id = c.friend_id AND p.status = 'completed'
         JOIN scenario_versions v ON v.id = p.published_version_id AND v.on_complete_mode = 'move' AND v.on_complete_scenario_id = c.scenario_id
         JOIN scenarios src ON src.id = p.scenario_id
        WHERE ${tenantOf('src.line_account_id')} <> c.scenario_tenant
          AND unixepoch(c.started_at) - unixepoch(p.updated_at) BETWEEN 0 AND 60
        ORDER BY p.updated_at DESC LIMIT 1
     )
     SELECT COALESCE(c.friend_account, m.account) AS account,
            CASE WHEN c.friend_account IS NULL OR m.tenant = c.friend_tenant THEN m.id END AS moved_id,
            CASE WHEN c.friend_account IS NULL OR m.tenant = c.friend_tenant THEN m.name END AS moved_name
       FROM current c LEFT JOIN moved m ON 1 = 1
      WHERE CASE WHEN c.friend_account IS NULL THEN m.id IS NOT NULL ELSE c.friend_tenant <> c.scenario_tenant END`,
  ).bind(enrollmentId).first<{ account: string | null; moved_id: string | null; moved_name: string | null }>();
  if (!row) return null;
  return { noticeAccountId: row.account, movedFrom: row.moved_id ? { id: row.moved_id, name: row.moved_name ?? '' } : null };
}
