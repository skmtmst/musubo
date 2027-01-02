import { sqlIdSet } from '@line-crm/db/id-queries';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { getFriendById, getFriendByLineUserIdForAccount, type Friend } from '@line-crm/db';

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
  return usable(await getFriendByLineUserIdForAccount(db, staff.line_user_id, lineAccountId), lineAccountId);
}

function usable(friend: Friend | null, lineAccountId: string): OperatorFriend | null {
  if (!friend || friend.line_account_id !== lineAccountId || !friend.is_following) return null;
  return { id: friend.id, displayName: friend.display_name, pictureUrl: friend.picture_url };
}

/** ユーザー管理で「この人の LINE」として選んだ友だち。スタッフの id と友だちの id の組。 */
export const TEST_STAFF_FRIENDS_KEY = 'test_recipient_staff';

export async function testStaffFriends(db: D1Database, lineAccountId: string): Promise<Record<string, string>> {
  const row = await db.prepare(`SELECT value FROM account_settings WHERE line_account_id = ? AND key = ?`)
    .bind(lineAccountId, TEST_STAFF_FRIENDS_KEY).first<{ value: string }>();
  if (!row) return {};
  try {
    const value: unknown = JSON.parse(row.value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch { return {}; }
}

/** 本人だけに試す時の LINE。ユーザー管理で選んだ「この人の LINE」を先に使い、無ければログインの LINE 連携を使う。 */
export async function staffTestLineUserId(db: D1Database, lineAccountId: string, staff: { id: string; line_user_id?: string | null } | null): Promise<string | null> {
  if (!staff) return null;
  const friendId = (await testStaffFriends(db, lineAccountId))[staff.id];
  const friend = friendId ? await db.prepare('SELECT line_platform_user_id AS id FROM friends WHERE id = ? AND line_account_id = ? AND is_following = 1')
    .bind(friendId, lineAccountId).first<{ id: string | null }>() : null;
  return friend?.id ?? staff.line_user_id ?? null;
}

export async function testRecipientIds(db: D1Database, lineAccountId: string): Promise<string[]> {
  const row = await db.prepare(`SELECT value FROM account_settings WHERE line_account_id = ? AND key = 'test_recipients'`)
    .bind(lineAccountId).first<{ value: string }>();
  return row ? JSON.parse(row.value) as string[] : [];
}

/** この友だちが、ほかの人の LINE として登録されているか（選んだ組と、スタッフの LINE 連携の両方を見る）。 */
export async function testFriendTakenByOther(db: D1Database, lineAccountId: string, registered: string[], pair: { staffId: string; friendId: string }, tenantId: string): Promise<boolean> {
  const pairs = await testStaffFriends(db, lineAccountId);
  if (registered.includes(pair.friendId) && Object.entries(pairs).some(([staffId, friendId]) => staffId !== pair.staffId && friendId === pair.friendId)) return true;
  const friend = await getFriendById(db, pair.friendId);
  if (!friend?.line_user_id) return false;
  return await db.prepare(`SELECT 1 AS found FROM staff_members WHERE line_user_id = ? AND id <> ? AND is_active = 1 AND COALESCE(tenant_id, ?) = ? LIMIT 1`)
    .bind(friend.line_user_id, pair.staffId, tenantId, tenantId).first() !== null;
}

/**
 * テスト送信先のうち、いまこの店を担当していない人の LINE。
 * 止めた・削除した人と、店の担当から外れた人。スタッフと結び付かない友だちは入れない。
 * 1つの LINE を複数の人が使う時は、担当している人が1人でもいれば外さない。
 */
export async function testFriendsOffDuty(db: D1Database, lineAccountId: string, tenantId: string, friendIds: string[]): Promise<string[]> {
  if (!friendIds.length) return [];
  const ids = sqlIdSet(friendIds);
  const linked = await db.prepare(`SELECT f.id AS friend_id, sm.id AS staff_id FROM friends f
    JOIN staff_members sm ON sm.line_user_id = f.line_platform_user_id AND COALESCE(sm.tenant_id, ?) = ?
    WHERE f.line_account_id = ? AND f.id IN (${ids.sql})`)
    .bind(DEFAULT_TENANT_ID, tenantId, lineAccountId, ...ids.binds).all<{ friend_id: string; staff_id: string }>();
  const pairs = Object.entries(await testStaffFriends(db, lineAccountId)).filter(([, friendId]) => friendIds.includes(friendId));
  const owners = [...linked.results.map((row) => [row.staff_id, row.friend_id] as const), ...pairs];
  if (!owners.length) return [];
  const staff = sqlIdSet([...new Set(owners.map(([staffId]) => staffId))]);
  const onDuty = await db.prepare(`SELECT id FROM staff_members sm WHERE sm.is_active = 1 AND COALESCE(sm.tenant_id, ?) = ? AND sm.id IN (${staff.sql})
    AND (sm.account_scope <> 'accounts' OR EXISTS (SELECT 1 FROM staff_account_scopes s WHERE s.staff_id = sm.id AND s.line_account_id = ?))`)
    .bind(DEFAULT_TENANT_ID, tenantId, ...staff.binds, lineAccountId).all<{ id: string }>();
  const working = new Set(onDuty.results.map((row) => row.id));
  const kept = new Set(owners.filter(([staffId]) => working.has(staffId)).map(([, friendId]) => friendId));
  return [...new Set(owners.map(([, friendId]) => friendId))].filter((friendId) => !kept.has(friendId));
}

/** 試し送りの「自分」。LINE 連携で確かめられる人を先に、無ければユーザー管理で選んだ友だちにする。 */
export async function testSelfFriend(db: D1Database, staffId: string, lineAccountId: string): Promise<OperatorFriend | null> {
  const linked = await operatorFriendInAccount(db, staffId, lineAccountId);
  if (linked) return linked;
  const friendId = (await testStaffFriends(db, lineAccountId))[staffId];
  // 選んだ友だちは、テスト送信先に入っている間だけ「自分」とする。入っていない人へは届けない。
  if (!friendId || !(await testRecipientIds(db, lineAccountId)).includes(friendId)) return null;
  return usable(await getFriendById(db, friendId), lineAccountId);
}
