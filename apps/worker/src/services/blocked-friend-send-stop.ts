import { followTimeSql, wasBeforeRestore } from '@line-crm/db';

export const BLOCKED_FRIEND_CODE = 'friend_not_following';
export const BLOCKED_FRIEND_MESSAGE = '送らなかった（ブロック中）';

/** 送る処理が「失敗ではなく、送らないと決めた」時に返す結果。 */
export interface NotSentResult {
  code: string;
  message: string;
}

export const BLOCKED_FRIEND_NOT_SENT: NotSentResult = {
  code: BLOCKED_FRIEND_CODE,
  message: BLOCKED_FRIEND_MESSAGE,
};

/**
 * 送る直前に、いまブロック中かを読む。
 *
 * お客さまからの受信が最後のブロックより後なら、フォローの記録が古いだけなので
 * 止めない。時刻を読めない受信は、後とみなさない。受信の後にブロックした人（待ち時間を挟んだ実行）は止める。
 *
 * 受信でフォロー中へ戻した人には、復元より前の友だち追加（followedAt）から始まった案内と、
 * 復元より前に予定時刻（dueAt）が来ていた案内も送らない。
 */
export async function isBlockedForSend(
  db: D1Database,
  input: { friendId: string; customerReceivedAt?: string | null; followedAt?: string | null; dueAt?: string | null },
): Promise<boolean> {
  const receivedAt = input.customerReceivedAt ?? null;
  const row = await db.prepare(
    `SELECT 1 AS blocked FROM friends
      WHERE id = ? AND is_following = 0
        AND NOT (? IS NOT NULL AND (last_unfollowed_at IS NULL
          OR COALESCE((SELECT ${followTimeSql('received.at')} FROM (SELECT ? AS at) received)
            > ${followTimeSql('last_unfollowed_at')}, 0)))`,
  ).bind(input.friendId, receivedAt, receivedAt)
    .first<{ blocked: number }>();
  if (row !== null && row !== undefined) return true;
  return wasStartedBeforeRestore(db, input);
}

/** 受信でフォロー中へ戻した人の、復元より前に始まった・予定が来ていた案内か。いまのブロックは見ない。 */
export async function wasStartedBeforeRestore(
  db: D1Database,
  input: { friendId: string; followedAt?: string | null; dueAt?: string | null },
): Promise<boolean> {
  return await wasBeforeRestore(db, input.friendId, input.followedAt ?? null)
    || await wasBeforeRestore(db, input.friendId, input.dueAt ?? null);
}
