import { sqlIdSet } from '../id-queries.js';
import { DEFAULT_MILEAGE_PROGRAM_ID, ensureBuiltInProgram } from './program.js';
import { type MileageSummary, type MileageHistoryItem, type MileageEntryType, type MileageEntryStatus, type MileageSelfInsights, type MileageConnectedAccount } from './types.js';


/**
 * 台帳の行がその人の財布に入るかを決める式。財布の数え方はどこでもこの式だけを使う。
 * 本人の印がある行は、その本人の財布にだけ入る（友だちが別の本人へ結び替えられていても、前の本人に残る）。
 * 本人の印が無い行だけを友だちで拾う。本人がいれば、その本人に結ばれた友だちの行。いなければ、その友だちの行。
 * row は台帳の別名。userId・friendId は、その人の本人と友だちを表す SQL の式（? なら walletRowScope を使う）。
 */
export function walletRowScopeSql(row: string, userId: string, friendId: string): string {
  return `(
  ${row}.beneficiary_user_id = ${userId}
  OR (
    ${row}.beneficiary_user_id IS NULL
    AND (
      (${userId} IS NULL AND ${row}.beneficiary_friend_id = ${friendId})
      OR ${row}.beneficiary_friend_id IN (
        SELECT linked.id FROM friends linked WHERE linked.user_id = ${userId}
      )
    )
  )
)`;
}

/** 本人未連携の台帳を友だちの索引で選ぶ。friendIds は友だちIDを返す SELECT。 */
export function unownedMileageFriendsScopeSql(friendIds: string): string {
  return `program_id IN (SELECT id FROM mileage_programs) AND beneficiary_user_id IS NULL AND beneficiary_friend_id IN (${friendIds})`;
}

/** 本人の財布と指定した友だちの台帳を、各索引から行番号で選ぶ。 */
export function identityMileageRowIdsSql(userId: string, friendIds: string): string {
  return `SELECT rowid FROM mileage_ledger WHERE program_id IN (SELECT id FROM mileage_programs) AND beneficiary_user_id=${userId}
    UNION SELECT rowid FROM mileage_ledger INDEXED BY idx_mileage_ledger_friend
      WHERE ${unownedMileageFriendsScopeSql(`SELECT id FROM friends WHERE user_id=${userId} UNION ${friendIds}`)}`;
}

/** walletRowScopeSql を値で渡す形。値は本人・本人・友だち・本人の順に入る。 */
export function walletRowScope(row: string, userId: string | null, friendId: string | null): { sql: string; binds: unknown[] } {
  return { sql: walletRowScopeSql(row, '?', '?'), binds: [userId, userId, friendId, userId] };
}

/**
 * 友だち1人の財布（台帳の別名は ml）。値は friendWalletScopeBinds(友だちの id) を渡す。
 * 本人は先に1つの値として読む形にし、台帳の索引（本人ごと・友だちごと）で行を探せるようにする。
 */
export const FRIEND_WALLET_SCOPE_SQL = walletRowScopeSql(
  'ml', '(SELECT wallet_friend.user_id FROM friends wallet_friend WHERE wallet_friend.id = ?)', '?',
);

/** FRIEND_WALLET_SCOPE_SQL の値。本人を読む友だち・本人・友だち・本人の順に、どれも同じ友だちの id。 */
export function friendWalletScopeBinds(friendId: string): unknown[] {
  return [friendId, friendId, friendId, friendId];
}


/**
 * Resolve a wallet through friends.user_id when available. This makes balances
 * follow the same person across multiple LINE accounts without rewriting old
 * ledger rows; an unlinked friend still has a safe friend-scoped wallet.
 */
/**
 * 交換の内訳選びと同じ「使える」基準。
 * 期限切れロットの残数は、台帳に残っていても使えない。残高からも外す。
 * 期限が読めないロット（日時として読めない値）も、交換の内訳に選ばれないので同じく外す。
 * 比較は交換予約と同じ now で行い、基準のずれを作らない。
 * 値はプログラム・今・友だち・友だちの順に渡す。
 */
export function expiredLotHoldbackSql(): string {
  return `COALESCE((
           SELECT SUM(l.remaining_amount) FROM mileage_grant_lots l
            WHERE l.program_id = ?
              AND l.status = 'available'
              AND l.remaining_amount > 0
              AND l.expires_at IS NOT NULL AND (julianday(l.expires_at) IS NULL OR julianday(l.expires_at) <= julianday(?))
              AND (l.beneficiary_key = 'friend:' || ?
                   OR l.beneficiary_key = 'user:' || (SELECT user_id FROM friends WHERE id = ?))
         ), 0)`;
}

/**
 * 画面に出す使えるマイル（台帳の使える合計 − 期限切れの山の残り）。画面の残高と交換の予約の守りは、どちらもこの式を使う。
 * 値は mileageDisplayAvailableBinds の順に渡す。
 */
export function mileageDisplayAvailableSql(): string {
  return `(COALESCE((
             SELECT SUM(CASE WHEN ml.status = 'available' THEN ml.amount ELSE 0 END)
               FROM mileage_ledger ml
              WHERE ml.program_id = ?
                AND ${FRIEND_WALLET_SCOPE_SQL}
           ), 0) - ${expiredLotHoldbackSql()})`;
}

export function mileageDisplayAvailableBinds(friendId: string, programId: string, now: string): unknown[] {
  return [programId, ...friendWalletScopeBinds(friendId), programId, now, friendId, friendId];
}

export async function getMileageSummaryForFriend(
  db: D1Database,
  friendId: string,
  programId = DEFAULT_MILEAGE_PROGRAM_ID,
  now = new Date().toISOString(),
): Promise<MileageSummary> {
  await ensureBuiltInProgram(db, programId);
  const row = await db
    .prepare(
      `SELECT mp.name AS program_name,
              ${mileageDisplayAvailableSql()} AS available,
              COALESCE(SUM(CASE WHEN ml.status = 'pending' THEN ml.amount ELSE 0 END), 0) AS pending,
              COALESCE(SUM(CASE WHEN ml.entry_type = 'grant' AND ml.amount > 0
                                THEN ml.amount ELSE 0 END), 0) AS lifetime_earned,
              COALESCE(-SUM(CASE WHEN ml.entry_type = 'spend' AND ml.amount < 0
                                 THEN ml.amount ELSE 0 END), 0) AS spent
         FROM mileage_programs mp
         LEFT JOIN mileage_ledger ml
           ON ml.program_id = ?
          AND ${FRIEND_WALLET_SCOPE_SQL}
        WHERE mp.id = ?
        GROUP BY mp.id, mp.name`,
    )
    .bind(...mileageDisplayAvailableBinds(friendId, programId, now), programId, ...friendWalletScopeBinds(friendId), programId)
    .first<{
      program_name: string;
      available: number;
      pending: number;
      lifetime_earned: number;
      spent: number;
    }>();

  if (!row) throw new Error(`Mileage program not found: ${programId}`);
  return {
    programId,
    programName: row.program_name,
    available: Number(row.available),
    pending: Number(row.pending),
    lifetimeEarned: Number(row.lifetime_earned),
    spent: Number(row.spent),
  };
}

export async function getMileageHistoryForFriend(
  db: D1Database,
  friendId: string,
  options: { programId?: string; limit?: number; visibleAccountIds?: string[] } = {},
): Promise<MileageHistoryItem[]> {
  const programId = options.programId ?? DEFAULT_MILEAGE_PROGRAM_ID;
  await ensureBuiltInProgram(db, programId);
  const limit = Math.min(100, Math.max(1, options.limit ?? 20));
  const visible = options.visibleAccountIds ? new Set(options.visibleAccountIds) : null;
  const result = await db
    .prepare(
      `SELECT ml.id, ml.entry_type, ml.status, ml.amount, ml.reason,
              ml.source, ml.source_event_id, mr.name AS rule_name,
              json_extract(ml.metadata, '$.sourceReferenceId') AS source_reference_id,
              json_extract(ml.metadata, '$.executedByStaffName') AS executed_by_staff_name,
              json_extract(ml.metadata, '$.lineAccountId') AS metadata_account_id,
              bf.line_account_id AS entry_account_id,
              man.status AS notification_status,
              man.error_code AS notification_error_code,
              ml.occurred_at
         FROM mileage_ledger ml
         LEFT JOIN mileage_rules mr ON mr.id = ml.mileage_rule_id
         LEFT JOIN friends bf ON bf.id = ml.beneficiary_friend_id
         LEFT JOIN mileage_adjustment_notifications man ON man.ledger_entry_id = ml.id
        WHERE ml.program_id = ?
          AND ${FRIEND_WALLET_SCOPE_SQL}
        ORDER BY julianday(ml.occurred_at) DESC, julianday(ml.created_at) DESC, ml.id DESC
        LIMIT ?`,
    )
    .bind(programId, ...friendWalletScopeBinds(friendId), limit)
    .all<{
      id: string;
      entry_type: MileageEntryType;
      status: MileageEntryStatus;
      amount: number;
      reason: string;
      source: string;
      source_event_id: string | null;
      source_reference_id: string | null;
      rule_name: string | null;
      executed_by_staff_name: string | null;
      metadata_account_id: string | null;
      entry_account_id: string | null;
      notification_status: string | null;
      notification_error_code: string | null;
      occurred_at: string;
    }>();

  return result.results.map((row) => {
    const lineAccountId = row.metadata_account_id ?? row.entry_account_id;
    /*
     * 所属アカウントが分からない行も伏せる。分からない以上「見てよい」
     * とは証明できないため、権限の外側と同じ扱いにする（安全側）。
     */
    const restricted = visible !== null && (lineAccountId === null || !visible.has(lineAccountId));
    return {
      id: row.id,
      entryType: row.entry_type,
      status: row.status,
      amount: row.amount,
      reason: restricted ? null : row.reason,
      source: row.source,
      sourceEventId: restricted ? null : row.source_event_id,
      sourceReferenceId: restricted ? null : row.source_reference_id,
      ruleName: restricted ? null : row.rule_name,
      mode: row.entry_type === 'adjustment' || row.source === 'manual' || row.source === 'admin_adjustment'
        ? 'manual'
        : 'automatic',
      executedByStaffName: restricted ? null : row.executed_by_staff_name,
      occurredAt: row.occurred_at,
      lineAccountId,
      restricted,
      // 通知の失敗は履歴の行から再送できるように、状態だけを返す。
      // 権限外アカウントの行では通知の有無も伏せる。
      notificationStatus: restricted ? null : row.notification_status,
      notificationErrorCode: restricted ? null : row.notification_error_code,
    };
  });
}

/**
 * Personal mileage-page counters for one verified friend.
 *
 * The wallet scope deliberately matches getMileageSummaryForFriend: once a
 * friend is linked to a canonical users.id, activity from every connected LINE
 * Official Account is shown as one wallet. Unlinked friends remain isolated to
 * their own friend row.
 */
export async function getMileageSelfInsights(
  db: D1Database,
  friendId: string,
  programId = DEFAULT_MILEAGE_PROGRAM_ID,
): Promise<MileageSelfInsights> {
  await ensureBuiltInProgram(db, programId);
  const row = await db
    .prepare(
      `WITH identity AS (
         SELECT user_id FROM friends WHERE id = ?
       ), friend_scope AS (
         SELECT f.id, f.line_account_id
           FROM friends f
           LEFT JOIN identity ON 1 = 1
          WHERE f.id = ?
             OR (identity.user_id IS NOT NULL AND f.user_id = identity.user_id)
       )
       SELECT (SELECT COUNT(DISTINCT line_account_id) FROM friend_scope) AS account_count,
              COUNT(CASE
                WHEN ml.entry_type = 'grant' AND ml.status != 'void' THEN 1
                ELSE NULL END) AS rewarded_actions,
              COALESCE(SUM(CASE
                WHEN ml.status = 'available'
                 AND (ml.source = 'tag_referral'
                      OR json_extract(ml.metadata, '$.beneficiaryType') = 'referrer')
                THEN ml.amount ELSE 0 END), 0) AS referral_miles,
              COUNT(DISTINCT CASE
                WHEN ml.entry_type = 'grant'
                 AND ml.status != 'void'
                 AND (ml.source = 'tag_referral'
                      OR json_extract(ml.metadata, '$.beneficiaryType') = 'referrer')
                THEN COALESCE(json_extract(ml.metadata, '$.referredUserId'),
                              json_extract(ml.metadata, '$.referredFriendId'))
                ELSE NULL END) AS quality_referral_count,
              strftime('%Y-%m-%dT%H:%M:%f+09:00', MAX(CASE
                WHEN ml.entry_type = 'grant' AND ml.status != 'void'
                THEN julianday(ml.occurred_at) ELSE NULL END), '+9 hours') AS last_earned_at
         FROM mileage_ledger ml
        WHERE ml.program_id = ?
          AND ${FRIEND_WALLET_SCOPE_SQL}`,
    )
    .bind(friendId, friendId, programId, ...friendWalletScopeBinds(friendId))
    .first<{
      account_count: number;
      rewarded_actions: number;
      referral_miles: number;
      quality_referral_count: number;
      last_earned_at: string | null;
    }>();

  return {
    accountCount: Number(row?.account_count ?? 0),
    rewardedActions: Number(row?.rewarded_actions ?? 0),
    referralMiles: Number(row?.referral_miles ?? 0),
    qualityReferralCount: Number(row?.quality_referral_count ?? 0),
    lastEarnedAt: row?.last_earned_at ?? null,
  };
}

/**
 * List only connected accounts the authenticated operator may see. The caller
 * provides its resolved account scope so a verified cross-account wallet does
 * not reveal a hidden account name or friend id.
 */
export async function getMileageConnectedAccountsForFriend(
  db: D1Database,
  friendId: string,
  allowedAccountIds: string[],
): Promise<MileageConnectedAccount[]> {
  if (allowedAccountIds.length === 0) return [];
  const placeholders = sqlIdSet(allowedAccountIds).sql;
  const rows = await db
    .prepare(
      `WITH identity AS (
         SELECT user_id FROM friends WHERE id = ?
       )
       SELECT f.line_account_id AS account_id,
              COALESCE(la.name, '名前未設定') AS account_name,
              f.id AS friend_id
         FROM friends f
         LEFT JOIN identity ON 1 = 1
         LEFT JOIN line_accounts la ON la.id = f.line_account_id
        WHERE f.line_account_id IN (${placeholders})
          AND (f.id = ? OR (identity.user_id IS NOT NULL AND f.user_id = identity.user_id))
        ORDER BY COALESCE(la.display_order, 0) ASC, account_name ASC, f.id ASC`,
    )
    .bind(friendId, ...(allowedAccountIds.length ? sqlIdSet(allowedAccountIds).binds : []), friendId)
    .all<{ account_id: string; account_name: string; friend_id: string }>();
  return rows.results.map((row) => ({
    accountId: row.account_id,
    accountName: row.account_name,
    friendId: row.friend_id,
  }));
}
