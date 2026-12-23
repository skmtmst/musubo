import { followTimeSql } from '../utils.js';

/** 復元の直後に送らなかった行へ残す理由。ブロック中に処理した時と同じ値を使う。 */
export const DUE_WHILE_BLOCKED_CODE = 'friend_not_following';

/**
 * 予定時刻が「最後のブロックから、受信でフォロー中へ戻すまで」に入っていたか。
 *
 * 本人がもう一度友だち追加した人と、受信で戻していない人は当てはまらない。
 * friendIdSql は友だちの ID、dueSql は julianday の値を返す式。
 */
export function dueWhileBlockedSql(friendIdSql: string, dueSql: string): string {
  const blockedAt = followTimeSql('gap_friend.last_unfollowed_at');
  const restoredAt = "julianday(gap.updated_at / 1000.0, 'unixepoch')";
  return `EXISTS (SELECT 1 FROM workflow_steps gap JOIN friends gap_friend ON gap_friend.id = gap.subject_id
    WHERE gap.scope_id = 'friend_follow' AND gap.process_kind = 'follow_restore' AND gap.step_key = 'restored'
      AND gap.subject_id = ${friendIdSql}
      AND ${dueSql} <= ${restoredAt} AND ${dueSql} >= COALESCE(${blockedAt}, 0)
      AND NOT COALESCE(${followTimeSql('gap_friend.last_followed_at')} > COALESCE(${blockedAt}, ${restoredAt}), 0))`;
}

export async function wasDueWhileBlocked(db: D1Database, friendId: string, dueAt: string | null): Promise<boolean> {
  if (!dueAt) return false;
  return await db.prepare(
    `SELECT 1 AS due FROM (SELECT ? AS friend_id, ? AS due_at) item
      WHERE ${dueWhileBlockedSql('item.friend_id', followTimeSql('item.due_at'))}`,
  ).bind(friendId, dueAt).first<{ due: number }>() !== null;
}
