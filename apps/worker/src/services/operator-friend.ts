import { getFriendByLineUserIdForAccount } from '@line-crm/db';

/** 送る人の中で「自分」と言える友だち。 */
export type OperatorFriend = { id: string; displayName: string | null; pictureUrl: string | null };

/**
 * 操作している本人の LINE を、このアカウントの友だちから探す。
 * スタッフの LINE 連携と友だちが一致し、いま友だちでいる時だけ返す。
 * 確かめられない時は null（本人と言い切らない）。
 */
export async function operatorFriendInAccount(db: D1Database, staffId: string, lineAccountId: string): Promise<OperatorFriend | null> {
  const staff = await db.prepare(
    `SELECT line_user_id FROM staff_members WHERE id = ? AND is_active = 1`,
  ).bind(staffId).first<{ line_user_id: string | null }>();
  if (!staff?.line_user_id) return null;
  const friend = await getFriendByLineUserIdForAccount(db, staff.line_user_id, lineAccountId);
  if (!friend || friend.line_account_id !== lineAccountId || !friend.is_following) return null;
  return { id: friend.id, displayName: friend.display_name, pictureUrl: friend.picture_url };
}
