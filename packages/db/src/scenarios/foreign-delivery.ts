import { jstNow } from '../utils.js';
import { allConditions, foreignFriendSql, friendOfOwnerCondition, type WriteCondition } from './reference-tenant.js';

/** 友だちがシナリオを読んでよいか。登録・再開の書き込みと、送る直前の判定で同じ決まりを使う。 */
export const friendCanReadScenario = (friendId: string, scenarioId: string): WriteCondition =>
  friendOfOwnerCondition(friendId, { scenarioId });

/**
 * シナリオ currentId から、友だちが前に読んでいた previousId へ戻してよいか。
 * どちらも友だちが読めて、シナリオ同士も別の統括の物でないこと。全店共通のシナリオは、どちらの側でも断らない。
 */
export const canResumePreviousScenario = (friendId: string, currentId: string, previousId: string): WriteCondition => allConditions(
  friendCanReadScenario(friendId, previousId), friendCanReadScenario(friendId, currentId), {
    sql: `NOT EXISTS (SELECT 1 FROM scenarios p JOIN scenarios c ON c.id = ? WHERE p.id = ? AND ${foreignFriendSql('p.line_account_id', 'c.line_account_id')})`,
    binds: [currentId, previousId],
  },
);

export interface ForeignScenarioDelivery { friendAccountId: string }

/** 送る相手（購読した友だちと、実際に届ける友だち）に、別の統括の店の友だちがいるか。 */
export async function findForeignScenarioDelivery(
  db: D1Database, input: { scenarioId: string; friendIds: string[] },
): Promise<ForeignScenarioDelivery | null> {
  const row = await db.prepare(
    `SELECT f.line_account_id AS account FROM friends f JOIN scenarios s ON s.id = ?
      WHERE f.id IN (SELECT value FROM json_each(?)) AND ${foreignFriendSql('f.line_account_id', 's.line_account_id')} LIMIT 1`,
  ).bind(input.scenarioId, JSON.stringify(input.friendIds)).first<{ account: string }>();
  return row ? { friendAccountId: row.account } : null;
}

/** 動いている購読を止める。止めた行があれば true。 */
export async function stopFriendScenario(db: D1Database, friendId: string, scenarioId: string): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE friend_scenarios
        SET confirmation_revision = confirmation_revision + 1, status = 'paused', pause_reason = 'delivery_failed', updated_at = ?
      WHERE friend_id = ? AND scenario_id = ? AND status IN ('active', 'delivering')`,
  ).bind(jstNow(), friendId, scenarioId).run();
  return Boolean(result.meta.changes);
}
