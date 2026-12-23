import { followTimeSql, jstNow, toJstString } from './utils.js';

export type FriendAddKind = 'first_time' | 'returning';
export type FriendAddAttributionStatus = 'captured' | 'unavailable';
export type FriendAddCandidateSource = 'line_login' | 'liff' | 'short_link';
export type FriendAddCandidateStatus = 'pending' | 'consumed' | 'expired' | 'late';
export type FriendAddRoutingStatus = 'pending' | 'completed' | 'failed' | 'suppressed' | 'partial_failed';

export type FriendAddActionRunStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface FriendAddActionRunRow {
  id: string;
  event_id: string;
  action_stable_id: string;
  action_type: string;
  action_snapshot: string;
  idempotency_key: string;
  status: FriendAddActionRunStatus;
  attempt_count: number;
  next_retry_at: string | null;
  last_error_code: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * 初回実行の処理行を予約する。同じ event/action は一意なので、Webhook再送でも
 * completed/running の処理をもう一度動かさない。
 */
export async function claimInitialFriendAddActionRun(
  db: D1Database,
  input: {
    eventId: string;
    actionStableId: string;
    actionType: string;
    actionSnapshot: string;
    idempotencyKey: string;
  },
): Promise<{ id: string; acquired: boolean; status: FriendAddActionRunStatus }> {
  const id = crypto.randomUUID();
  const now = jstNow();
  await db.prepare(
    `INSERT OR IGNORE INTO friend_add_action_runs
       (id, event_id, action_stable_id, action_type, action_snapshot,
        idempotency_key, status, attempt_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
  ).bind(
    id, input.eventId, input.actionStableId, input.actionType,
    input.actionSnapshot, input.idempotencyKey, now, now,
  ).run();
  const row = await db.prepare(
    `SELECT id, status FROM friend_add_action_runs
      WHERE event_id = ? AND action_stable_id = ? LIMIT 1`,
  ).bind(input.eventId, input.actionStableId).first<{ id: string; status: FriendAddActionRunStatus }>();
  if (!row) throw new Error('friend_add_action_run_not_reserved');
  const claimed = await db.prepare(
    `UPDATE friend_add_action_runs
        SET status = 'running', attempt_count = attempt_count + 1,
            started_at = ?, completed_at = NULL, last_error_code = NULL, updated_at = ?
      WHERE id = ? AND status = 'pending'`,
  ).bind(now, now, row.id).run();
  const acquired = (claimed.meta?.changes ?? 0) === 1;
  return { id: row.id, acquired, status: acquired ? 'running' : row.status };
}

/** 成功/失敗だけを安全なコードで確定する。例外本文は永続化しない。 */
export async function finishFriendAddActionRun(
  db: D1Database,
  input: { id: string; status: 'completed' | 'failed'; errorCode?: string | null },
): Promise<void> {
  const now = jstNow();
  await db.prepare(
    `UPDATE friend_add_action_runs
        SET status = ?, last_error_code = ?, completed_at = ?, updated_at = ?
      WHERE id = ? AND status = 'running'`,
  ).bind(input.status, input.errorCode ?? null, now, now, input.id).run();
}

/**
 * 実行単位を1文で再試行中へ進める。同時POSTはこのCASを通った1本だけが勝つ。
 * 別アカウントは行が返らず、存在を明かさない。
 */
export async function claimFriendAddEventForActionRetry(
  db: D1Database,
  input: { eventId: string; lineAccountId: string },
): Promise<{ friendId: string } | null> {
  const row = await db.prepare(
    `UPDATE friend_add_events
        SET routing_status = 'pending', processed_at = NULL
      WHERE id = ? AND line_account_id = ? AND routing_status = 'partial_failed'
        AND EXISTS (
          SELECT 1 FROM friend_add_action_runs ar
           WHERE ar.event_id = friend_add_events.id AND ar.status = 'failed'
        )
      RETURNING friend_id`,
  ).bind(input.eventId, input.lineAccountId).first<{ friend_id: string }>();
  return row ? { friendId: row.friend_id } : null;
}

/** CASを勝った再試行だけが、失敗行をまとめて確保する。成功済み行は触らない。 */
export async function claimFailedFriendAddActionRuns(
  db: D1Database,
  eventId: string,
): Promise<FriendAddActionRunRow[]> {
  const now = jstNow();
  const rows = await db.prepare(
    `UPDATE friend_add_action_runs
        SET status = 'running', attempt_count = attempt_count + 1,
            started_at = ?, completed_at = NULL, last_error_code = NULL, updated_at = ?
      WHERE event_id = ? AND status = 'failed'
      RETURNING *`,
  ).bind(now, now, eventId).all<FriendAddActionRunRow>();
  return rows.results ?? [];
}

/** 再試行後の親状態を、子処理行の現在値から確定する。 */
export async function finishFriendAddEventActionRetry(
  db: D1Database,
  input: { eventId: string; lineAccountId: string },
): Promise<FriendAddRoutingStatus | null> {
  const now = jstNow();
  const row = await db.prepare(
    `UPDATE friend_add_events
        SET routing_status = CASE
              WHEN EXISTS (
                SELECT 1 FROM friend_add_action_runs ar
                 WHERE ar.event_id = friend_add_events.id AND ar.status != 'completed'
              ) THEN 'partial_failed'
              ELSE COALESCE(action_base_status, 'completed')
            END,
            error_code = CASE
              WHEN EXISTS (
                SELECT 1 FROM friend_add_action_runs ar
                 WHERE ar.event_id = friend_add_events.id AND ar.status != 'completed'
              ) THEN 'action_failed'
              ELSE action_base_error_code
            END,
            processed_at = ?,
            action_base_status = CASE
              WHEN EXISTS (
                SELECT 1 FROM friend_add_action_runs ar
                 WHERE ar.event_id = friend_add_events.id AND ar.status != 'completed'
              ) THEN action_base_status
              ELSE NULL
            END,
            action_base_error_code = CASE
              WHEN EXISTS (
                SELECT 1 FROM friend_add_action_runs ar
                 WHERE ar.event_id = friend_add_events.id AND ar.status != 'completed'
              ) THEN action_base_error_code
              ELSE NULL
            END
      WHERE id = ? AND line_account_id = ? AND routing_status = 'pending'
      RETURNING routing_status`,
  ).bind(now, input.eventId, input.lineAccountId)
    .first<{ routing_status: FriendAddRoutingStatus }>();
  return row?.routing_status ?? null;
}

export interface FriendAddAttributionCandidate {
  id: string;
  lineAccountId: string;
  friendId: string;
  refCode: string;
  entryRouteId: string | null;
  source: FriendAddCandidateSource;
  status: FriendAddCandidateStatus;
  occurredAt: string;
  expiresAt: string;
}

export interface FriendAddEventListItem {
  id: string;
  friendId: string;
  displayName: string | null;
  pictureUrl: string | null;
  kind: FriendAddKind;
  isUnblockedHint: boolean | null;
  attributionStatus: FriendAddAttributionStatus;
  refCode: string | null;
  entryRouteId: string | null;
  entryRouteName: string | null;
  routingStatus: FriendAddRoutingStatus;
  occurredAt: string;
  processedAt: string | null;
}

export interface FriendAddEventSummary {
  total: number;
  firstTime: number;
  returning: number;
  captured: number;
  unavailable: number;
  pending: number;
  failed: number;
}

export interface FriendAddEventListResult {
  items: FriendAddEventListItem[];
  summary: FriendAddEventSummary;
  nextCursor: string | null;
}

function addMinutes(value: string, minutes: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  date.setMinutes(date.getMinutes() + minutes);
  return toJstString(date);
}

export async function recordFriendAddAttributionCandidate(
  db: D1Database,
  input: {
    lineAccountId: string;
    friendId: string;
    refCode: string;
    entryRouteId?: string | null;
    source: FriendAddCandidateSource;
    occurredAt?: string;
  },
): Promise<FriendAddAttributionCandidate> {
  const occurredAt = input.occurredAt ?? jstNow();
  const refCode = input.refCode.trim();
  if (!refCode || refCode.startsWith('xh:')) {
    throw new Error('friend_add_candidate_invalid_ref');
  }

  await db.prepare(
    `UPDATE friend_add_attribution_candidates
        SET status = 'expired'
      WHERE line_account_id = ? AND friend_id = ? AND status = 'pending' AND expires_at < ?`,
  ).bind(input.lineAccountId, input.friendId, occurredAt).run();

  const recent = await db.prepare(
    `SELECT id, line_account_id, friend_id, ref_code, entry_route_id, source, status,
            occurred_at, expires_at
       FROM friend_add_attribution_candidates
      WHERE line_account_id = ? AND friend_id = ? AND ref_code = ? AND source = ?
        AND status = 'pending' AND expires_at >= ?
      ORDER BY occurred_at DESC LIMIT 1`,
  ).bind(input.lineAccountId, input.friendId, refCode, input.source, occurredAt)
    .first<{
      id: string; line_account_id: string; friend_id: string; ref_code: string;
      entry_route_id: string | null; source: FriendAddCandidateSource;
      status: FriendAddCandidateStatus; occurred_at: string; expires_at: string;
    }>();
  if (recent) return mapCandidate(recent);

  const lateEvent = await db.prepare(
    `SELECT id FROM friend_add_events
      WHERE line_account_id = ? AND friend_id = ? AND attribution_status = 'unavailable'
        AND routing_status != 'pending'
        AND occurred_at >= ? AND occurred_at <= ?
      ORDER BY occurred_at DESC LIMIT 1`,
  ).bind(input.lineAccountId, input.friendId, addMinutes(occurredAt, -2), occurredAt)
    .first<{ id: string }>();

  const id = crypto.randomUUID();
  const status: FriendAddCandidateStatus = lateEvent ? 'late' : 'pending';
  const expiresAt = addMinutes(occurredAt, 10);
  await db.prepare(
    `INSERT INTO friend_add_attribution_candidates
      (id, line_account_id, friend_id, ref_code, entry_route_id, source, status,
       occurred_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, input.lineAccountId, input.friendId, refCode, input.entryRouteId ?? null,
    input.source, status, occurredAt, expiresAt,
  ).run();

  return {
    id, lineAccountId: input.lineAccountId, friendId: input.friendId, refCode,
    entryRouteId: input.entryRouteId ?? null, source: input.source, status,
    occurredAt, expiresAt,
  };
}

export async function recordFriendAddEvent(
  db: D1Database,
  input: {
    lineAccountId: string;
    friendId: string;
    webhookEventId: string;
    friendKind: FriendAddKind;
    isUnblockedHint?: boolean | null;
    occurredAt: string;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT OR IGNORE INTO friend_add_events
      (id, line_account_id, friend_id, webhook_event_id, friend_kind,
       is_unblocked_hint, attribution_status, routing_status, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, 'unavailable', 'pending', ?)`,
  ).bind(
    id, input.lineAccountId, input.friendId, input.webhookEventId, input.friendKind,
    input.isUnblockedHint == null ? null : (input.isUnblockedHint ? 1 : 0), input.occurredAt,
  ).run();
  const row = await db.prepare(
    `SELECT id FROM friend_add_events WHERE line_account_id = ? AND webhook_event_id = ?`,
  ).bind(input.lineAccountId, input.webhookEventId).first<{ id: string }>();
  if (!row) throw new Error('friend_add_event_insert_failed');
  return row.id;
}

/**
 * 友だちの最後のフォロー日時が、このフォローより新しい時に、続きへ進んでよいかを確かめる。
 *
 * 最後のフォロー日時は、メッセージや LIFF の登録が友だちの行を先に作った時にも入る。
 * そのため、この店のこの人について、フォロー中で、同時刻か新しいブロックも、追加の台帳により新しい
 * フォローも無い時だけ true を返す。時刻を読めない記録は「新しい」とみなす。
 * 行を読めない時は例外にし、呼び出し側が失敗として残す。
 *
 * 台帳に残らないフォロー（台帳を作る前・店の契約の停止中・台帳の保存の失敗）は見分けられず、
 * それより古いフォローが遅れて届くと true になる。登録より前の時刻で遅れて届き、反映されなかったブロックも同じ。
 */
export async function canContinueOlderFollow(
  db: D1Database,
  input: { lineAccountId: string; friendId: string; occurredAt: string },
): Promise<boolean> {
  const row = await db.prepare(
    `SELECT (f.is_following = 1
        AND (f.last_unfollowed_at IS NULL OR COALESCE(${followTimeSql('f.last_unfollowed_at')} < julianday(?), 0))
        AND NOT EXISTS (SELECT 1 FROM friend_add_events e
          WHERE e.line_account_id = f.line_account_id AND e.friend_id = f.id
            AND COALESCE(${followTimeSql('e.occurred_at')} > julianday(?), 1))) AS allowed
       FROM friends f WHERE f.id = ? AND f.line_account_id = ?`,
  ).bind(input.occurredAt, input.occurredAt, input.friendId, input.lineAccountId)
    .first<{ allowed: number }>();
  if (!row) throw new Error('friend_follow_order_unavailable');
  return row.allowed === 1;
}

/**
 * startedAt と同じか後にブロックがあり、その後に本物の友だち追加が無いか。
 * 1対1の受信でフォロー中へ戻しただけでは、ブロック前の案内を再開しない。
 */
function blockedSinceSql(startedAtSql: string): string {
  const blockedAt = followTimeSql('f.last_unfollowed_at');
  return `(COALESCE(${blockedAt} >= ${startedAtSql}, 0) AND NOT COALESCE(${followTimeSql('f.last_followed_at')} > ${blockedAt}, 0))`;
}

/** 友だち追加で始まったシナリオの登録が、その後のブロックで終わっているか。 */
export async function isFriendAddScenarioBlocked(db: D1Database, friendScenarioId: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS blocked FROM friend_scenarios fs
       JOIN friends f ON f.id = fs.friend_id
       JOIN scenarios s ON s.id = fs.scenario_id
      WHERE fs.id = ? AND ${blockedSinceSql(followTimeSql('fs.started_at'))}
        AND (s.trigger_type = 'friend_add' OR EXISTS (
          SELECT 1 FROM friend_add_events e WHERE e.scenario_enrollment_id = fs.id AND e.friend_id = fs.friend_id))`,
  ).bind(friendScenarioId).first<{ blocked: number }>();
  return row !== null;
}

export type FollowSendStop = 'friend_blocked' | 'newer_follow_sent';

/** 送った、または届いたか分からない台帳の行。 */
const FOLLOW_SENT_SQL = `(e.routing_status = 'completed' OR e.delivery_count > 0
  OR e.first_delivery_sent_at IS NOT NULL OR e.error_code = 'delivery_unknown')`;

/**
 * お客さまへ送る直前に、このフォローの案内を今も送ってよいかを確かめる。
 *
 * stop は送ってはいけない理由。
 * - friend_blocked: 今はフォロー中ではない、またはこのフォローの後にブロックがあり、友だち追加し直していない
 * - newer_follow_sent: より新しいフォローが、もう案内を送っている
 *
 * finished はこのフォローの結末が決まっているか、sentCount は送れた記録の数。どちらもこの実行が
 * 書いた分を含むので、前の実行の結末として使えるのは、送り始める前に読んだ時だけ。
 * 送ってよいか確かめられずに終えた行は、結末が決まっていない。
 *
 * 行を読めない時は例外にし、呼び出し側は送らない。
 */
export async function getFollowSendStop(
  db: D1Database,
  input: { lineAccountId: string | null; friendId: string; eventId: string | null; occurredAt: string },
): Promise<{ stop: FollowSendStop | null; finished: boolean; sentCount: number }> {
  const row = await db.prepare(
    `SELECT f.is_following, ${blockedSinceSql('julianday(?)')} AS blocked_since,
        (SELECT e.processed_at IS NOT NULL AND ((e.routing_status = 'suppressed' AND e.error_code IS NOT 'send_claim_unavailable') OR ${FOLLOW_SENT_SQL})
           FROM friend_add_events e WHERE e.id = ? AND e.friend_id = f.id) AS finished,
        (SELECT MAX(e.delivery_count, e.first_delivery_sent_at IS NOT NULL)
           FROM friend_add_events e WHERE e.id = ? AND e.friend_id = f.id) AS sent_count,
        EXISTS (SELECT 1 FROM friend_add_events e
          WHERE e.line_account_id = f.line_account_id AND e.friend_id = f.id AND e.id IS NOT ?
            AND COALESCE(${followTimeSql('e.occurred_at')} > julianday(?), 1) AND ${FOLLOW_SENT_SQL}) AS newer
       FROM friends f WHERE f.id = ? AND (? IS NULL OR f.line_account_id = ?)`,
  ).bind(input.occurredAt, input.eventId, input.eventId, input.eventId, input.occurredAt,
    input.friendId, input.lineAccountId, input.lineAccountId)
    .first<{ is_following: number; blocked_since: number; finished: number | null; sent_count: number | null; newer: number }>();
  if (!row) throw new Error('friend_follow_recipient_unavailable');
  const stop = row.is_following !== 1 || row.blocked_since === 1 ? 'friend_blocked' : row.newer ? 'newer_follow_sent' : null;
  return { stop, finished: Boolean(row.finished), sentCount: row.sent_count ?? 0 };
}

/** 最新の未使用候補を、対象イベントへ一度だけ結び付ける。 */
export async function captureFriendAddEventAttribution(
  db: D1Database,
  input: { eventId: string; lineAccountId: string; friendId: string; now?: string },
): Promise<{ refCode: string; entryRouteId: string | null } | null> {
  const now = input.now ?? jstNow();
  const existing = await db.prepare(
    `SELECT attribution_status, ref_code, entry_route_id
       FROM friend_add_events
      WHERE id = ? AND line_account_id = ? AND friend_id = ?`,
  ).bind(input.eventId, input.lineAccountId, input.friendId).first<{
    attribution_status: FriendAddAttributionStatus;
    ref_code: string | null;
    entry_route_id: string | null;
  }>();
  if (existing?.attribution_status === 'captured' && existing.ref_code) {
    return { refCode: existing.ref_code, entryRouteId: existing.entry_route_id };
  }

  if (!existing) return null;

  await db.prepare(
    `UPDATE friend_add_attribution_candidates SET status = 'expired'
      WHERE line_account_id = ? AND friend_id = ? AND status = 'pending' AND expires_at < ?`,
  ).bind(input.lineAccountId, input.friendId, now).run();

  const candidate = await db.prepare(
    `SELECT id, ref_code, entry_route_id
       FROM friend_add_attribution_candidates
      WHERE line_account_id = ? AND friend_id = ?
        AND ((status = 'pending' AND expires_at >= ?)
          OR (status = 'consumed' AND consumed_by_event_id = ?))
      ORDER BY CASE WHEN consumed_by_event_id = ? THEN 0 ELSE 1 END, occurred_at DESC, id DESC LIMIT 1`,
  ).bind(input.lineAccountId, input.friendId, now, input.eventId, input.eventId)
    .first<{ id: string; ref_code: string; entry_route_id: string | null }>();
  if (!candidate) return null;

  await db.batch([
    db.prepare(`UPDATE friend_add_attribution_candidates
        SET status = 'consumed', consumed_by_event_id = ?
      WHERE id = ? AND line_account_id = ? AND friend_id = ?
        AND ((status = 'pending' AND expires_at >= ?) OR (status = 'consumed' AND consumed_by_event_id = ?))
        AND EXISTS (SELECT 1 FROM friend_add_events
          WHERE id = ? AND line_account_id = ? AND friend_id = ? AND attribution_status = 'unavailable')`)
      .bind(input.eventId, candidate.id, input.lineAccountId, input.friendId, now, input.eventId,
        input.eventId, input.lineAccountId, input.friendId),
    db.prepare(`UPDATE friend_add_events
        SET attribution_status = 'captured', ref_code = ?, entry_route_id = ?, candidate_id = ?
      WHERE id = ? AND line_account_id = ? AND friend_id = ? AND attribution_status = 'unavailable'
        AND EXISTS (SELECT 1 FROM friend_add_attribution_candidates
          WHERE id = ? AND line_account_id = ? AND friend_id = ?
            AND status = 'consumed' AND consumed_by_event_id = ?)`)
      .bind(candidate.ref_code, candidate.entry_route_id, candidate.id,
        input.eventId, input.lineAccountId, input.friendId,
        candidate.id, input.lineAccountId, input.friendId, input.eventId),
  ]);
  const saved = await db.prepare(`SELECT ref_code, entry_route_id FROM friend_add_events
    WHERE id = ? AND line_account_id = ? AND friend_id = ? AND attribution_status = 'captured'`)
    .bind(input.eventId, input.lineAccountId, input.friendId)
    .first<{ ref_code: string; entry_route_id: string | null }>();
  return saved ? { refCode: saved.ref_code, entryRouteId: saved.entry_route_id } : null;
}

/**
 * 送信権の予約の有効期間（分）。処理が終われば予約を消すので、残るのは
 * 処理中に落ちたときだけ。その予約は古くなれば奪い直せる。
 * 通常の処理は数秒で終わるため、2分でも余裕がある。
 */
export const FRIEND_ADD_SEND_CLAIM_TTL_MINUTES = 2;

/**
 * 「送り始めた」印（dispatched_at）が効く時間（分）。
 *
 * この印は「並行して走っている別の実行が、いま送っている最中かもしれない」
 * ことを表す。守りたいのはその**同時実行の窓**だけで、Workers の実行時間の
 * 上限を考えれば数分で足りる。ここを無期限にすると、通信が1回切れただけで
 * その友だちへ**二度と**友だち追加配信が届かなくなる（印を消す経路が
 * 予約の解放しか無く、送達不明では解放しないため）。混雑時の 429 でも
 * 起きるので、例外的な出来事ではない。
 *
 * 期限を過ぎたあとの「送ったかもしれない相手へ送り直さない」は、台帳側の
 * 再送制限が受け持つ（`delivery_unknown` の行を届いた形跡として数える）。
 * そちらは運用者が時間を決められる。二重の防ぎ方を、短い同時実行の窓と
 * 運用者が決める再送の窓に分けている。
 *
 * 予約の TTL（2分）より十分に長くとる。長い送信が続いていても、
 * 関門を通るたびに claimed_at が延びるので予約自体は奪われない。
 */
export const FRIEND_ADD_DISPATCH_MARK_TTL_MINUTES = 30;

/**
 * 別webhook IDで並行に届いたfollowの二重送信を防ぐ送信権の予約。
 * (line_account_id, friend_id) に1行だけ置き、先に置いた実行だけが送る。
 */
export interface FriendAddSendClaim {
  /** 送ってよいか。 */
  held: boolean;
  /**
   * 奪い直したとき、**前の持ち主が外部送信を始めた印が残っていた**か。
   * true なら送ったかもしれないので、奪った側は送らない（送達不明）。
   * 送り直すと同じ人へ2通届く。
   */
  previousDispatchUnknown: boolean;
  /**
   * 予約の世代。回収（奪い直し）のたびに1つ進む。外部送信・アクション・
   * 台帳の確定はすべて (event_id, generation) の組で持ち主を確かめてから
   * 行う。回収された古い持ち主はここで弾かれる（fencing）。
   * 取れなかったときは 0。
   */
  generation: number;
}

/**
 * 送信権の予約を**1文の CAS（compare-and-set）**で取る。
 *
 * 空いていれば置く。誰かの予約があっても、古い（TTL超過）ときだけ
 * 自分の event_id へ書き換えて世代を1つ進める。同じ event_id の予約は、途中で
 * 止まった自分の物なので待たずに取り直す（前の実行は世代で弾かれ、送り始めた印は残る）。**取れた行そのものを
 * RETURNING で受け取る**ので、「置いた」あとに別の実行が奪って、
 * その世代を自分のものと読み違える隙が無い。
 *
 * 予約表が読めないときは投げる。呼ぶ側は送らない（fail-closed）。
 * ここで「送ってよい」に倒すと、fencing の無い実行が二重送信する。
 */
export async function claimFriendAddSendRight(
  db: D1Database,
  input: { lineAccountId: string; friendId: string; eventId: string; now?: string },
): Promise<FriendAddSendClaim> {
  const now = input.now ?? jstNow();
  const cutoff = addMinutes(now, -FRIEND_ADD_SEND_CLAIM_TTL_MINUTES);
  const dispatchCutoff = addMinutes(now, -FRIEND_ADD_DISPATCH_MARK_TTL_MINUTES);
  const won = await db.prepare(
    `INSERT INTO friend_add_send_claims
       (line_account_id, friend_id, event_id, generation, claimed_at, dispatched_at)
     VALUES (?, ?, ?, 1, ?, NULL)
     ON CONFLICT (line_account_id, friend_id) DO UPDATE
        SET event_id = excluded.event_id,
            generation = friend_add_send_claims.generation + 1,
            claimed_at = excluded.claimed_at,
            -- 期限を過ぎた「送り始めた」印は、奪い直すこの1文で落とす。
            -- 残したままにすると、通信が1回切れただけでその友だちへ
            -- 二度と届かなくなる。まだ新しい印はそのまま残す。
            -- 自分の印は期限で落とさない。このフォローが送り始めていたことは変わらない。
            dispatched_at = CASE
              WHEN friend_add_send_claims.dispatched_at IS NULL THEN NULL
              WHEN friend_add_send_claims.event_id = excluded.event_id THEN friend_add_send_claims.dispatched_at
              WHEN friend_add_send_claims.dispatched_at < ? THEN NULL
              ELSE friend_add_send_claims.dispatched_at
            END
      WHERE friend_add_send_claims.claimed_at < ? OR friend_add_send_claims.event_id = excluded.event_id
     RETURNING event_id, generation, dispatched_at`,
  ).bind(
    input.lineAccountId, input.friendId, input.eventId, now, dispatchCutoff, cutoff,
  ).first<{ event_id: string; generation: number; dispatched_at: string | null }>();
  // 他人の予約が生きている（DO UPDATE の WHERE が偽）ときは行が返らない。
  if (!won || won.event_id !== input.eventId) {
    return { held: false, generation: 0, previousDispatchUnknown: false };
  }
  /*
   * 奪い直したときに、**まだ期限内の**「送り始めた」印が残っていたら、
   * その実行は送っている最中かもしれない。予約は持てても送らない。
   * RETURNING は書き換えたあとの値を返すので、期限切れの印はここで
   * すでに NULL になっている。
   */
  return {
    held: true,
    generation: won.generation,
    previousDispatchUnknown: won.dispatched_at != null,
  };
}

/**
 * まだ予約の持ち主かを確かめ、**同じ1文で貸出期限を延ばす**（heartbeat）。
 *
 * 外部送信の直前に必ず通す。確認と延長を別の文に分けると、確認して
 * から送っている最中に期限切れとみなされ、別の実行に奪われる。奪った側も
 * 送るため、同じ人に2通届く。TTL より長くかかる送信でも、この1文を
 * くぐるたびに期限が延びるので奪われない。
 *
 * 戻り値 false は「もう持ち主ではない」。呼ぶ側は外部効果を行わない。
 */
export async function touchFriendAddSendClaim(
  db: D1Database,
  input: {
    lineAccountId: string; friendId: string; eventId: string;
    generation: number; now?: string;
    /**
     * これから外部へ送る場合は true。予約に「送り始めた」印を立てる。
     * 途中で消えても、奪った側がこの印を見て送らないようにするため。
     * DBだけを触る効果（登録・アクション）では立てない。
     */
    markDispatching?: boolean;
  },
): Promise<boolean> {
  if (!Number.isInteger(input.generation) || input.generation < 1) return false;
  const now = input.now ?? jstNow();
  const result = await db.prepare(
    `UPDATE friend_add_send_claims
        SET claimed_at = ?,
            dispatched_at = CASE WHEN ? = 1 THEN COALESCE(dispatched_at, ?) ELSE dispatched_at END
      WHERE line_account_id = ? AND friend_id = ? AND event_id = ? AND generation = ?`,
  ).bind(
    now, input.markDispatching ? 1 : 0, now,
    input.lineAccountId, input.friendId, input.eventId, input.generation,
  ).run();
  return (result.meta?.changes ?? 0) === 1;
}

/**
 * 使い終わった予約を消す。**自分の event_id と世代の行だけ**消す。
 * 回収で世代が進んでいたら（別の持ち主の行になっていたら）消さない。
 */
export async function releaseFriendAddSendRight(
  db: D1Database,
  input: { lineAccountId: string; friendId: string; eventId: string; generation: number },
): Promise<void> {
  if (!Number.isInteger(input.generation) || input.generation < 1) return;
  await db.prepare(
    `DELETE FROM friend_add_send_claims
      WHERE line_account_id = ? AND friend_id = ? AND event_id = ? AND generation = ?`,
  ).bind(input.lineAccountId, input.friendId, input.eventId, input.generation).run();
}

/**
 * **送れたという事実だけを、確定とは別の1文で先に残す。**
 *
 * 台帳の確定（`markFriendAddEventRouting`）は、状態・理由・規則・購読まで
 * まとめて書く大きな1文で、そこが落ちると行は `pending` のまま残る。
 * `pending` は再送制限が数える材料（`completed` / `delivery_count > 0` /
 * `first_delivery_sent_at` / `delivery_unknown`）のどれにも当たらないので、
 * 「送り始めた印」の期限が切れたあと、次の追加が**もう1通送ってしまう**。
 *
 * そこで、送れたと分かったその場で、送信の事実だけを小さな1文で残す。
 * 確定が落ちても、この行が再送制限の材料になって2通目を止める。
 *
 * 世代で締めない（fence を取らない）のは、これが**自分のイベント行**への
 * 「自分が送った」という記録だから。回収されていても、送った事実は事実で、
 * 残すほうが安全側になる。
 */
export async function recordFriendAddDelivery(
  db: D1Database,
  input: { eventId: string; lineAccountId: string; sentAt?: string },
): Promise<void> {
  const sentAt = input.sentAt ?? jstNow();
  await db.prepare(
    `UPDATE friend_add_events
        SET delivery_count = delivery_count + 1,
            first_delivery_sent_at = COALESCE(first_delivery_sent_at, ?)
      WHERE id = ? AND line_account_id = ?`,
  ).bind(sentAt, input.eventId, input.lineAccountId).run();
}

/** 送れた記録がある台帳の行。 */
const DELIVERED_SQL = '(COALESCE(delivery_count, 0) > 0 OR first_delivery_sent_at IS NOT NULL)';

/**
 * 台帳の確定。
 *
 * **送れた記録は減らさない。** 送れた行へ「送らなかった・失敗した」を書こうとしても、
 * 送れた数と「完了」を保つ（処理だけの失敗は残す）。やり直しのどの道から来ても同じ。
 *
 * `fence` を渡すと、**同じ1文の中で**送信権の予約（event_id と世代）を
 * 突き合わせ、持ち主でなければ1行も書かない。確かめてから書く2文にすると
 * その隙に回収されることがあり、回収後の古い持ち主が結果を上書きできる。
 *
 * 戻り値は書けたかどうか。false は「持ち主でなくなっていた」を表す。
 */
export async function markFriendAddEventRouting(
  db: D1Database,
  input: {
    eventId: string;
    lineAccountId: string;
    status: FriendAddRoutingStatus;
    routingRuleId?: string | null;
    winningRuleVersionId?: string | null;
    errorCode?: string | null;
    scenarioEnrollmentId?: string | null;
    deliveryCount?: number;
    /** 処理失敗を除いた送信側の結末。失敗分の再試行完了後にここへ戻す。 */
    actionBaseStatus?: FriendAddRoutingStatus | null;
    actionBaseErrorCode?: string | null;
    fence?: { friendId: string; generation: number };
  },
): Promise<boolean> {
  const fence = input.fence;
  const fenceSql = fence
    ? ` AND EXISTS (SELECT 1 FROM friend_add_send_claims c
                     WHERE c.line_account_id = ? AND c.friend_id = ?
                       AND c.event_id = ? AND c.generation = ?)`
    : '';
  // 処理の失敗（actionBaseStatus あり）は、送れたことと両立する。
  const undelivered = input.status !== 'completed' && input.status !== 'pending' && input.actionBaseStatus == null ? 1 : 0;
  const bindings: unknown[] = [
    undelivered,
    input.status,
    input.routingRuleId ?? null,
    input.winningRuleVersionId ?? null,
    undelivered,
    input.errorCode ?? null,
    input.scenarioEnrollmentId ?? null,
    Math.max(0, Math.floor(input.deliveryCount ?? 0)),
    Math.max(0, Math.floor(input.deliveryCount ?? 0)),
    jstNow(),
    input.actionBaseStatus ?? null,
    input.actionBaseStatus ?? null,
    input.actionBaseErrorCode ?? null,
    jstNow(),
    input.eventId,
    input.lineAccountId,
  ];
  if (fence) {
    bindings.push(input.lineAccountId, fence.friendId, input.eventId, fence.generation);
  }
  const result = await db.prepare(
    `UPDATE friend_add_events
        SET routing_status = CASE WHEN ? = 1 AND ${DELIVERED_SQL} THEN 'completed' ELSE ? END,
            routing_rule_id = ?, winning_rule_version_id = ?,
            error_code = CASE WHEN ? = 1 AND ${DELIVERED_SQL} THEN error_code ELSE ? END,
            scenario_enrollment_id = ?, delivery_count = MAX(COALESCE(delivery_count, 0), ?),
            first_delivery_sent_at = CASE
              WHEN ? > 0 THEN COALESCE(first_delivery_sent_at, ?)
              ELSE first_delivery_sent_at
            END,
            action_base_status = CASE WHEN ? IS NOT NULL AND ${DELIVERED_SQL} THEN 'completed' ELSE ? END,
            action_base_error_code = ?,
            processed_at = ?
      WHERE id = ? AND line_account_id = ?${fenceSql}`,
  ).bind(...bindings).run();
  if ((result.meta?.changes ?? 0) !== 1) return false;
  // 取得待ちを閉じた直後に届いた候補を、次回の再追加へ持ち越さない。
  await db.prepare(
    `UPDATE friend_add_attribution_candidates
        SET status = 'late'
      WHERE line_account_id = ? AND status = 'pending'
        AND friend_id = (SELECT friend_id FROM friend_add_events WHERE id = ? AND line_account_id = ?)
        AND occurred_at >= (SELECT occurred_at FROM friend_add_events WHERE id = ? AND line_account_id = ?)`,
  ).bind(
    input.lineAccountId, input.eventId, input.lineAccountId,
    input.eventId, input.lineAccountId,
  ).run();
  return true;
}

export async function listFriendAddEvents(
  db: D1Database,
  input: {
    lineAccountId: string;
    limit?: number;
    cursor?: string | null;
    kind?: FriendAddKind;
    attributionStatus?: FriendAddAttributionStatus;
    routingStatus?: FriendAddRoutingStatus;
  },
): Promise<FriendAddEventListResult> {
  const limit = Math.max(1, Math.min(input.limit ?? 50, 100));
  const clauses = ['e.line_account_id = ?'];
  const bindings: Array<string | number> = [input.lineAccountId];
  if (input.cursor) { clauses.push('e.occurred_at < ?'); bindings.push(input.cursor); }
  if (input.kind) { clauses.push('e.friend_kind = ?'); bindings.push(input.kind); }
  if (input.attributionStatus) { clauses.push('e.attribution_status = ?'); bindings.push(input.attributionStatus); }
  if (input.routingStatus) { clauses.push('e.routing_status = ?'); bindings.push(input.routingStatus); }
  bindings.push(limit + 1);

  const result = await db.prepare(
    `SELECT e.id, e.friend_id, f.display_name, f.picture_url, e.friend_kind,
            e.is_unblocked_hint, e.attribution_status, e.ref_code, e.entry_route_id,
            er.name AS entry_route_name, e.routing_status, e.occurred_at, e.processed_at
       FROM friend_add_events e
       JOIN friends f ON f.id = e.friend_id AND f.line_account_id = e.line_account_id
       LEFT JOIN entry_routes er ON er.id = e.entry_route_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`,
  ).bind(...bindings).all<{
    id: string; friend_id: string; display_name: string | null; picture_url: string | null;
    friend_kind: FriendAddKind; is_unblocked_hint: number | null;
    attribution_status: FriendAddAttributionStatus; ref_code: string | null;
    entry_route_id: string | null; entry_route_name: string | null;
    routing_status: FriendAddRoutingStatus; occurred_at: string; processed_at: string | null;
  }>();
  const rows = result.results ?? [];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);

  const summary = await db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN friend_kind = 'first_time' THEN 1 ELSE 0 END) AS first_time,
            SUM(CASE WHEN friend_kind = 'returning' THEN 1 ELSE 0 END) AS returning_count,
            SUM(CASE WHEN attribution_status = 'captured' THEN 1 ELSE 0 END) AS captured,
            SUM(CASE WHEN attribution_status = 'unavailable' THEN 1 ELSE 0 END) AS unavailable,
            SUM(CASE WHEN routing_status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN routing_status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM friend_add_events WHERE line_account_id = ?`,
  ).bind(input.lineAccountId).first<{
    total: number; first_time: number | null; returning_count: number | null;
    captured: number | null; unavailable: number | null; pending: number | null; failed: number | null;
  }>();

  return {
    items: page.map((row) => ({
      id: row.id, friendId: row.friend_id, displayName: row.display_name,
      pictureUrl: row.picture_url, kind: row.friend_kind,
      isUnblockedHint: row.is_unblocked_hint == null ? null : row.is_unblocked_hint === 1,
      attributionStatus: row.attribution_status, refCode: row.ref_code,
      entryRouteId: row.entry_route_id, entryRouteName: row.entry_route_name,
      routingStatus: row.routing_status, occurredAt: row.occurred_at, processedAt: row.processed_at,
    })),
    summary: {
      total: summary?.total ?? 0, firstTime: summary?.first_time ?? 0,
      returning: summary?.returning_count ?? 0, captured: summary?.captured ?? 0,
      unavailable: summary?.unavailable ?? 0, pending: summary?.pending ?? 0,
      failed: summary?.failed ?? 0,
    },
    nextCursor: hasMore ? (page.at(-1)?.occurred_at ?? null) : null,
  };
}

function mapCandidate(row: {
  id: string; line_account_id: string; friend_id: string; ref_code: string;
  entry_route_id: string | null; source: FriendAddCandidateSource;
  status: FriendAddCandidateStatus; occurred_at: string; expires_at: string;
}): FriendAddAttributionCandidate {
  return {
    id: row.id, lineAccountId: row.line_account_id, friendId: row.friend_id,
    refCode: row.ref_code, entryRouteId: row.entry_route_id, source: row.source,
    status: row.status, occurredAt: row.occurred_at, expiresAt: row.expires_at,
  };
}
