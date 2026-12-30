export type { Friend } from './types.js';
import type { Friend } from './types.js';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { encodeScopedFriendLineUserId, findFriendAccountIdentity, getFriendByLineUserIdForAccount, normalizeFriendLineUserId, withFriendIdentityColumn, type FriendIdentityColumn, type StoredFriend } from '../friend-account-identity.js';
import { liveCustomerCondition } from '../deleted-customer.js';
import { sqlIdSet } from '../id-queries.js';
import { WORKFLOW_WHERE, workflowBindings, workflowJson, type WorkflowStepRef } from '../workflow-steps.js';
import { boundedListLimit, followTimeSql, jstNow, nonNegativeListOffset } from '../utils.js';

export { BEFORE_RESTORE_CODE, beforeRestoreSql, wasBeforeRestore } from './restored-follow-gap.js';

export interface GetFriendsOptions {
  limit?: number;
  offset?: number;
  tagId?: string;
}

export async function getFriends(
  db: D1Database,
  opts: GetFriendsOptions = {},
): Promise<Friend[]> {
  const { tagId } = opts;
  const limit = boundedListLimit(opts.limit, 50);
  const offset = nonNegativeListOffset(opts.offset);

  if (tagId) {
    const result = await db
      .prepare(
        `SELECT f.*
         FROM friends f
         INNER JOIN friend_tags ft ON ft.friend_id = f.id
         WHERE ft.tag_id = ?
           AND ${liveCustomerCondition('f')}
         ORDER BY f.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(tagId, limit, offset)
      .all<StoredFriend>();
    return result.results.map(normalizeFriendLineUserId);
  }

  const result = await db
    .prepare(
      `SELECT * FROM friends
       WHERE ${liveCustomerCondition('friends')}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(limit, offset)
    .all<StoredFriend>();
  return result.results.map(normalizeFriendLineUserId);
}

/**
 * 指定 LINE アカウント内で、指定タグを持ち、現在 friend 状態 (is_following = 1)
 * の友だちの line_user_id 配列を返す。リッチメニューの bulk link 用。
 *
 * - tagId が省略された場合は account 内全員の following を返す
 * - line_user_id は LINE bulk link API の userIds に直接渡す形式 (U... 始まり)
 * - 同一アカウント内のLINEユーザーIDは一意
 */
export async function getFollowingLineUserIdsByTag(
  db: D1Database,
  accountId: string,
  tagId: string | null,
): Promise<string[]> {
  const result = await withFriendIdentityColumn(column => tagId
    ? db
      .prepare(
        `SELECT DISTINCT f.${column} AS line_user_id
           FROM friends f
           INNER JOIN friend_tags ft ON ft.friend_id = f.id
          WHERE ft.tag_id = ?
            AND f.line_account_id = ?
            AND f.is_following = 1
            AND ${liveCustomerCondition('f')}`,
      )
      .bind(tagId, accountId)
      .all<{ line_user_id: string }>()
    : db
    .prepare(
      `SELECT ${column} AS line_user_id
         FROM friends
        WHERE line_account_id = ? AND is_following = 1 AND ${liveCustomerCondition('friends')}`,
    )
    .bind(accountId)
    .all<{ line_user_id: string }>());
  return (result.results ?? []).map((r) => r.line_user_id);
}

export { getFriendByLineUserIdForAccount } from '../friend-account-identity.js';

export async function getFriendByLineUserId(
  db: D1Database,
  lineUserId: string,
): Promise<Friend | null> {
  const { results } = await withFriendIdentityColumn(column => db
    .prepare(`SELECT * FROM friends WHERE ${column} = ? AND ${liveCustomerCondition('friends')} LIMIT 2`)
    .bind(lineUserId)
    .all<StoredFriend>());
  const [friend] = results;
  return results.length === 1 && friend ? normalizeFriendLineUserId(friend) : null;
}

export async function getFriendById(
  db: D1Database,
  id: string,
): Promise<Friend | null> {
  const friend = await db
    .prepare(`SELECT * FROM friends WHERE id = ? AND ${liveCustomerCondition('friends')}`)
    .bind(id)
    .first<StoredFriend>();
  return friend ? normalizeFriendLineUserId(friend) : null;
}

/**
 * 友だち詳細用の1件取得。一覧（GET /api/friends?includeChatStatus=true）
 * と同じ `first_tracked_link_id → tracked_links.name` の LEFT JOIN で
 * 流入元名を添える。リンクが無い・消えている場合は null になる。
 */
export interface FriendWithFirstTrackedLinkName extends Friend {
  first_tracked_link_name: string | null;
}

export async function getFriendWithFirstTrackedLinkName(
  db: D1Database,
  id: string,
): Promise<FriendWithFirstTrackedLinkName | null> {
  const friend = await db
    .prepare(
      `SELECT f.*, tl.name AS first_tracked_link_name
         FROM friends f
         LEFT JOIN tracked_links tl ON tl.id = f.first_tracked_link_id
        WHERE f.id = ?
          AND ${liveCustomerCondition('f')}`,
    )
    .bind(id)
    .first<StoredFriend<FriendWithFirstTrackedLinkName>>();
  return friend ? normalizeFriendLineUserId(friend) : null;
}

/**
 * Set friend.first_tracked_link_id ONLY if it is currently NULL.
 * Used to authoritatively pin a friend to the campaign they entered through,
 * without ever overwriting once set. The conditional `WHERE ... IS NULL` clause
 * makes this safe against client-side ref tampering: an existing friend cannot
 * change their attribution by replaying /auth/callback or /api/liff/send-form-link
 * with a different ref.
 */
export async function setFriendFirstTrackedLinkIfNull(
  db: D1Database,
  friendId: string,
  trackedLinkId: string,
): Promise<void> {
  const now = jstNow();
  await db
    .prepare(
      `UPDATE friends
       SET first_tracked_link_id = ?, updated_at = ?
       WHERE id = ? AND first_tracked_link_id IS NULL`,
    )
    .bind(trackedLinkId, now, friendId)
    .run();
}

export interface UpsertFriendInput {
  lineUserId: string;
  /** 検索対象のLINE公式アカウント。既定統括には旧来の未割当行も含める。 */
  lineAccountId?: string | null;
  displayName?: string | null;
  pictureUrl?: string | null;
  statusMessage?: string | null;
  /** Signed LINE follow occurrence time; guard against older relationship events. */
  followOccurredAt?: string;
}

function isMissingFollowLifecycleColumn(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:no such column:|has no column named) (first_followed_at|current_follow_started_at|last_followed_at|last_unfollowed_at|unfollow_count)/i.test(message);
}

/**
 * 友だちのLINEユーザーIDに関する旧来の全体一意制約とアカウント単位の一意制約。
 * 競合時は対象アカウント内だけを確認する。
 */
export function isFriendLineUserIdConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique constraint failed: (?:friends\.line_account_id,\s*)?friends\.line_(?:platform_)?user_id\b/i.test(message);
}

const FRIEND_ACCOUNT_WRITE_SCOPE = '(line_account_id IS ? OR (line_account_id IS NULL AND ?))';

async function readFriendAfterAccountWrite(
  db: D1Database,
  lineUserId: string,
  lineAccountId: string | null,
  column: FriendIdentityColumn,
  unchangedLegacyFriendId: string | null = null,
): Promise<Friend | null> {
  const friend = await db.prepare(`
    SELECT * FROM friends
    WHERE ${column} = ?
      AND (line_account_id IS ? OR (id = ? AND line_account_id IS NULL))
    ORDER BY (line_account_id IS ?) DESC LIMIT 1`)
    .bind(lineUserId, lineAccountId, unchangedLegacyFriendId, lineAccountId)
    .first<StoredFriend>();
  return friend ? normalizeFriendLineUserId(friend) : null;
}

export async function upsertFriend(
  db: D1Database,
  input: UpsertFriendInput,
): Promise<Friend> {
  // 別アカウントが未割当行を先に取ったときは、対象アカウントについてだけ解決し直す。
  for (let attempt = 0; attempt < 2; attempt++) {
    const friend = await upsertFriendAtAccount(db, input);
    if (friend) return friend;
  }
  throw new Error('friend_account_scope_changed');
}

async function upsertFriendAtAccount(db: D1Database, input: UpsertFriendInput): Promise<Friend | null> {
  const now = jstNow();
  const followAt = input.followOccurredAt ?? now;
  const lineAccountId = input.lineAccountId ?? null;
  const identity = await findFriendAccountIdentity(db, input.lineUserId, lineAccountId);
  const { column } = identity;
  let existing = identity.friend;

  if (!existing) {
    const id = crypto.randomUUID();
    const storageUserId = column === 'line_platform_user_id'
      ? encodeScopedFriendLineUserId(id, input.lineUserId, lineAccountId)
      : input.lineUserId;
    try {
      try {
        await db.prepare(
          `INSERT INTO friends
             (id, line_user_id, line_account_id, display_name, picture_url, status_message, is_following,
              first_followed_at, current_follow_started_at, last_followed_at,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        ).bind(
          id,
          storageUserId,
          lineAccountId,
          input.displayName ?? null,
          input.pictureUrl ?? null,
          input.statusMessage ?? null,
          followAt,
          followAt,
          followAt,
          now,
          now,
        ).run();
      } catch (error) {
        if (input.followOccurredAt || !isMissingFollowLifecycleColumn(error)) throw error;
        await db.prepare(
          `INSERT INTO friends
             (id, line_user_id, line_account_id, display_name, picture_url, status_message, is_following,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).bind(
          id,
          storageUserId,
          lineAccountId,
          input.displayName ?? null,
          input.pictureUrl ?? null,
          input.statusMessage ?? null,
          now,
          now,
        ).run();
      }
    } catch (error) {
      if (!isFriendLineUserIdConflict(error)) throw error;
      // 並行してこのアカウントの行が作られた場合は、その行を更新する。
      existing = await getFriendByLineUserIdForAccount(db, input.lineUserId, lineAccountId);
      if (!existing) throw error;
    }
    if (!existing) {
      const inserted = await readFriendAfterAccountWrite(db, input.lineUserId, lineAccountId, column);
      if (!inserted) throw new Error('friend_account_scope_changed');
      return inserted;
    }
  }

  const includeUnassigned = existing.line_account_id === null ? 1 : 0;
  const upsertScope = `${FRIEND_ACCOUNT_WRITE_SCOPE}
    AND (line_account_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM friends scoped
      WHERE scoped.line_account_id = ? AND scoped.${column} = friends.${column}
    ))`;
  try {
    await db.prepare(
      `UPDATE friends
       SET display_name = ?,
           picture_url = ?,
           status_message = ?,
           line_account_id = COALESCE(line_account_id, ?),
           first_followed_at = COALESCE(first_followed_at, created_at),
           current_follow_started_at = CASE
             WHEN is_following = 0 OR current_follow_started_at IS NULL THEN ?
             ELSE current_follow_started_at
           END,
           last_followed_at = CASE
             WHEN ? IS NOT NULL OR is_following = 0 THEN ?
             ELSE COALESCE(last_followed_at, created_at)
           END,
           is_following = 1,
           updated_at = ?
       WHERE id = ? AND ${upsertScope} AND (? IS NULL OR julianday(?) > MAX(
         COALESCE(${followTimeSql('last_followed_at')},0), COALESCE(${followTimeSql('last_unfollowed_at')},0)))`,
    ).bind(
      'displayName' in input ? (input.displayName ?? null) : existing.display_name,
      'pictureUrl' in input ? (input.pictureUrl ?? null) : existing.picture_url,
      'statusMessage' in input ? (input.statusMessage ?? null) : existing.status_message,
      lineAccountId,
      followAt,
      input.followOccurredAt ?? null,
      followAt,
      now,
      existing.id,
      lineAccountId,
      includeUnassigned,
      lineAccountId,
      input.followOccurredAt ?? null,
      followAt,
    ).run();
  } catch (error) {
    if (input.followOccurredAt || !isMissingFollowLifecycleColumn(error)) throw error;
    // Deployments can briefly run newer Worker code before migration 065 is
    // applied. Preserve the friend-add/OAuth path using the legacy columns;
    // the lifecycle fields are backfilled when the migration is applied.
    await db.prepare(
      `UPDATE friends
       SET display_name = ?, picture_url = ?, status_message = ?,
           line_account_id = COALESCE(line_account_id, ?),
           is_following = 1, updated_at = ?
       WHERE id = ? AND ${upsertScope}`,
    ).bind(
      'displayName' in input ? (input.displayName ?? null) : existing.display_name,
      'pictureUrl' in input ? (input.pictureUrl ?? null) : existing.picture_url,
      'statusMessage' in input ? (input.statusMessage ?? null) : existing.status_message,
      lineAccountId,
      now,
      existing.id,
      lineAccountId,
      includeUnassigned,
      lineAccountId,
    ).run();
  }

  // 古いフォローイベントは状態を変更しない。未割当のままなら同じ行を返せる。
  const unchangedLegacyFriendId = input.followOccurredAt && includeUnassigned ? existing.id : null;
  const scoped = await readFriendAfterAccountWrite(db, input.lineUserId, lineAccountId, column, unchangedLegacyFriendId);
  if (!scoped && (column === 'line_user_id' || !includeUnassigned)) {
    throw new Error('friend_account_scope_changed');
  }
  return scoped;
}

export async function updateFriendFollowStatus(
  db: D1Database,
  lineUserId: string,
  isFollowing: boolean,
  lineAccountId: string | null = null,
  occurredAt?: string,
): Promise<boolean | void> {
  const now = occurredAt ?? jstNow();
  const identity = await findFriendAccountIdentity(db, lineUserId, lineAccountId);
  let existing = identity.friend;
  if (!existing && !isFollowing && occurredAt) {
    const id = crypto.randomUUID();
    const storageUserId = identity.column === 'line_platform_user_id'
      ? encodeScopedFriendLineUserId(id, lineUserId, lineAccountId)
      : lineUserId;
    const inserted = await db.prepare(`INSERT OR IGNORE INTO friends
      (id,line_user_id,line_account_id,is_following,last_unfollowed_at,created_at,updated_at)
      VALUES (?,?,?,0,?,?,?)`).bind(id,storageUserId,lineAccountId,now,jstNow(),jstNow()).run();
    // D1 の変更行数にはトリガーの分も混ざる。1行だけの追加なので、1以上なら自分の行が入っている。
    if (Number(inserted.meta?.changes ?? 0) >= 1) return true;
    existing = await getFriendByLineUserIdForAccount(db, lineUserId, lineAccountId);
  }
  if (!existing) return false;
  const includeUnassigned = existing.line_account_id === null ? 1 : 0;
  if (isFollowing) {
    const applied = await db
      .prepare(
        `UPDATE friends
            SET first_followed_at = COALESCE(first_followed_at, created_at),
                current_follow_started_at = CASE
                  WHEN is_following = 0 OR current_follow_started_at IS NULL THEN ?
                  ELSE current_follow_started_at
                END,
                last_followed_at = CASE WHEN ? IS NOT NULL OR is_following = 0 THEN ? ELSE last_followed_at END,
                is_following = 1, updated_at = ?
          WHERE id = ? AND ${FRIEND_ACCOUNT_WRITE_SCOPE} AND (? IS NULL OR julianday(?) > MAX(
            COALESCE(${followTimeSql('last_followed_at')},0),COALESCE(${followTimeSql('last_unfollowed_at')},0)))`,
      )
      .bind(now, occurredAt ?? null, now, now, existing.id, lineAccountId, includeUnassigned, occurredAt ?? null, now)
      .run();
    return Number(applied.meta?.changes ?? 0) >= 1;
  }
  const applied = await db
    .prepare(
      `UPDATE friends
          SET is_following = 0,
              current_follow_started_at = NULL,
              last_unfollowed_at = CASE WHEN ? IS NOT NULL OR is_following = 1 THEN ? ELSE last_unfollowed_at END,
              unfollow_count = unfollow_count + CASE WHEN is_following = 1 THEN 1 ELSE 0 END,
              updated_at = ?
        WHERE id = ? AND ${FRIEND_ACCOUNT_WRITE_SCOPE} AND (? IS NULL OR julianday(?) > MAX(
            COALESCE(${followTimeSql('last_followed_at')},0),COALESCE(${followTimeSql('last_unfollowed_at')},0)))
          -- 受信でフォロー中へ戻した人は、その受信より古いブロックが遅れて届いても変えない。
          AND NOT EXISTS (SELECT 1 FROM workflow_steps restored WHERE ? IS NOT NULL AND ${WORKFLOW_WHERE}
            AND julianday(json_extract(restored.result_json,'$.contactAt')) > julianday(?))`,
    )
    .bind(occurredAt ?? null, now, now, existing.id, lineAccountId, includeUnassigned, occurredAt ?? null, now,
      occurredAt ?? null, ...workflowBindings(followRestoreRef(existing.id)), now)
    .run();
  return Number(applied.meta?.changes ?? 0) >= 1;
}

/** 1対1の受信でフォロー中へ戻した時刻（updated_at）と、根拠の受信の時刻・その時点の最後のフォロー日時（result_json の contactAt・followedAt）の置き場所。 */
export function followRestoreRef(friendId: string): WorkflowStepRef {
  return { scopeId: 'friend_follow', processKind: 'follow_restore', subjectId: friendId, stepKey: 'restored' };
}

/**
 * 本人から1対1の受信があった人を、フォロー中へ戻す。
 *
 * 最後のブロックより後の受信だけを使い、遅れて届いた古い受信や、
 * ブロックの時刻を読めない人は戻さない。
 * ブロックの時刻が空の人は前後を比べられないので、いま初めて届いた受信（firstDelivery）の時だけ戻す。
 * 直すのは今の状態だけ。フォローの日時と回数は本物の友だち追加が書くもので、
 * ここで書くと継続フォローの特典や友だち追加の集計が動いてしまう。
 */
export async function restoreFollowFromContact(
  db: D1Database,
  input: { lineUserId: string; lineAccountId: string | null; occurredAt: string; firstDelivery: boolean },
): Promise<boolean> {
  const friend = await getFriendByLineUserIdForAccount(db, input.lineUserId, input.lineAccountId);
  if (!friend || friend.is_following !== 0) return false;
  const now = Date.now();
  const [restored] = await db.batch([db.prepare(
    `UPDATE friends SET is_following = 1, updated_at = ?
      WHERE id = ? AND ${FRIEND_ACCOUNT_WRITE_SCOPE} AND is_following = 0
        AND CASE WHEN last_unfollowed_at IS NULL THEN ? ELSE COALESCE(julianday(?) > ${followTimeSql('last_unfollowed_at')}, 0) END`,
  ).bind(jstNow(), friend.id, input.lineAccountId, friend.line_account_id === null ? 1 : 0, input.firstDelivery ? 1 : 0, input.occurredAt),
  // 戻した時刻は1人1行で残す。ブロック中に予定時刻が来た送信と、遅れて届いた古いブロックを見分けるために使う。
  db.prepare(
    `INSERT INTO workflow_steps
       (scope_id,process_kind,subject_id,step_key,retry_key,result_json,status,attempt_count,created_at,updated_at)
     SELECT ?,?,?,?,id,json_object('contactAt',?,'followedAt',last_followed_at),'succeeded',1,?,? FROM friends WHERE id = ? AND changes() = 1
     ON CONFLICT(scope_id,process_kind,subject_id,step_key) DO UPDATE SET result_json = excluded.result_json, updated_at = excluded.updated_at`,
  ).bind(...workflowBindings(followRestoreRef(friend.id)), input.occurredAt, now, now, friend.id)]);
  return Number(restored?.meta?.changes ?? 0) >= 1;
}

/** Get merged metadata across all friend records sharing the same user_id (UUID). */
export async function getMergedMetadataByUserId(
  db: D1Database,
  userId: string,
  lineAccountId?: string | null,
): Promise<Record<string, unknown>> {
  if (!lineAccountId) return {};
  const result = await db
    .prepare(
      `SELECT f.metadata FROM friends f JOIN line_accounts a ON a.id=f.line_account_id
       WHERE f.user_id = ? AND COALESCE(a.tenant_id, ?) = (SELECT COALESCE(tenant_id, ?) FROM line_accounts WHERE id=?)
         AND f.metadata IS NOT NULL AND f.metadata != '{}'
       ORDER BY f.updated_at DESC`,
    )
    .bind(userId, DEFAULT_TENANT_ID, DEFAULT_TENANT_ID, lineAccountId)
    .all<{ metadata: string }>();
  const merged: Record<string, unknown> = {};
  for (const row of result.results) {
    try {
      const meta = JSON.parse(row.metadata);
      for (const [k, v] of Object.entries(meta)) {
        if (v != null && v !== '' && !(merged[k] != null && merged[k] !== '')) {
          merged[k] = v;
        }
      }
    } catch { /* skip invalid JSON */ }
  }
  return merged;
}

/**
 * 直近N日に友だち追加された人を「はじめて」と「以前から」で分けて数える
 * （設計 V2 4-6）。
 *
 * 分ける手がかりは `unfollow_count`。1回でもブロックされたことがあれば、
 * 今回の追加は「以前からの友だち」による再追加。
 *
 * 設計は「初回フォロー日が未記録なら、はじめて」と書いているが、
 * この基準はこのデータでは使えない。マイグレーション 065 が既存の行すべてに
 * `first_followed_at = created_at` を埋めたので、未記録の人はもういない。
 *
 * これは「以前からのお客さまに『はじめまして』が届いた数」でもある。
 * 追加時の配信を1本しか持てないうちは、returning の人数がそのまま
 * 誤って挨拶を送った人数になる。
 */
export async function getFriendAddBreakdown(
  db: D1Database,
  days: number,
  scope: { allowedAccountIds: readonly string[]; includeUnassigned: boolean } | { allTenants: true },
): Promise<{ days: number; firstTime: number; returning: number; unblocked: number }> {
  const allTenants = 'allTenants' in scope;
  const accountBinds = allTenants || !scope.allowedAccountIds.length ? [] : sqlIdSet(scope.allowedAccountIds).binds;
  const placeholders = accountBinds.length ? sqlIdSet((scope as { allowedAccountIds: readonly string[] }).allowedAccountIds).sql : '';
  const accountPredicate = allTenants
    ? '1 = 1'
    : placeholders
      ? `(line_account_id IN (${placeholders})${scope.includeUnassigned ? ' OR line_account_id IS NULL' : ''})`
      : scope.includeUnassigned ? 'line_account_id IS NULL' : '1 = 0';
  const accountClause = `AND ${accountPredicate}`;
  const binds: unknown[] = [days];
  binds.push(...accountBinds);
  const row = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN COALESCE(unfollow_count, 0) = 0 THEN 1 ELSE 0 END) AS first_time,
         SUM(CASE WHEN COALESCE(unfollow_count, 0) > 0 THEN 1 ELSE 0 END) AS returning_count
       FROM friends
       WHERE julianday('now', '+9 hours') - julianday(created_at) <= ?
         AND ${liveCustomerCondition('friends')}
         ${accountClause}`,
    )
    .bind(...binds)
    .first<{ first_time: number | null; returning_count: number | null }>();

  // ブロック解除で戻ってきた人。いまフォロー中で、外れたことがある人。
  const unblockBinds: unknown[] = [days];
  unblockBinds.push(...accountBinds);
  const unblockRow = await db
    .prepare(
      `SELECT COUNT(*) AS count
         FROM friends
        WHERE is_following = 1
          AND COALESCE(unfollow_count, 0) > 0
          AND last_followed_at IS NOT NULL
          AND julianday('now', '+9 hours') - julianday(last_followed_at) <= ?
          AND ${liveCustomerCondition('friends')}
          ${accountClause}`,
    )
    .bind(...unblockBinds)
    .first<{ count: number | null }>();

  return {
    days,
    firstTime: Number(row?.first_time ?? 0),
    returning: Number(row?.returning_count ?? 0),
    unblocked: Number(unblockRow?.count ?? 0),
  };
}
