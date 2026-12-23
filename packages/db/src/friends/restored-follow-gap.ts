import { followTimeSql } from '../utils.js';

/** 受信での復元より前の分を送らなかった時に、行へ残す理由。ブロック中に処理した時と同じ値を使う。 */
export const BEFORE_RESTORE_CODE = 'friend_not_following';

/**
 * 受信でフォロー中へ戻した人について、atSql の時刻が最新の復元以前か。
 *
 * 予定時刻にも、案内のもとになったフォローの時刻にも使う。ブロックの時刻が残っているか、
 * 何回ブロックしたかには頼らない。復元の後に届いた本物の友だち追加で、最後のフォロー日時が
 * 復元した時の控えより進んだ人と、復元の記録が無い人は当てはまらない。友だち追加は復元の処理より
 * 前の時刻で遅れて届くことがあるので、復元の時刻とは比べない。控えの無い記録だけは復元の時刻と比べる。
 * friendIdSql は友だちの ID、atSql は julianday の値を返す式。
 */
export function beforeRestoreSql(friendIdSql: string, atSql: string): string {
  const restoredAt = "julianday(restored.updated_at / 1000.0, 'unixepoch')";
  return `EXISTS (SELECT 1 FROM workflow_steps restored JOIN friends restored_friend ON restored_friend.id = restored.subject_id
    WHERE restored.scope_id = 'friend_follow' AND restored.process_kind = 'follow_restore' AND restored.step_key = 'restored'
      AND restored.subject_id = ${friendIdSql} AND ${atSql} <= ${restoredAt}
      AND NOT COALESCE(${followTimeSql('restored_friend.last_followed_at')} > CASE json_type(restored.result_json, '$.followedAt')
        WHEN 'null' THEN 0 WHEN 'text' THEN ${followTimeSql("json_extract(restored.result_json, '$.followedAt')")}
        ELSE COALESCE(${followTimeSql('restored_friend.last_unfollowed_at')}, ${restoredAt}) END, 0))`;
}

/** 予定が過去の時刻で作られることがある種類は createdAt を渡す。復元の後に作った予定は止めない。 */
export async function wasBeforeRestore(
  db: D1Database, friendId: string, dueAt: string | null, createdAt: string | null = null,
): Promise<boolean> {
  if (!dueAt) return false;
  return await db.prepare(
    `SELECT 1 AS before_restore FROM (SELECT ? AS friend_id, ? AS due_at, ? AS created_at) item
      WHERE ${beforeRestoreSql('item.friend_id', `MAX(${followTimeSql('item.due_at')}, COALESCE(${followTimeSql('item.created_at')}, 0))`)}`,
  ).bind(friendId, dueAt, createdAt).first<{ before_restore: number }>() !== null;
}
