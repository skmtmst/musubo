import type { BroadcastRetryBreakdown, BroadcastRetryScope, BroadcastRetryScopeSnapshot } from '@line-crm/shared';
import { bulkScopeToken } from './bulk-operation-scope.js';
import { jstNow } from './utils.js';
import { DELIVERY_CONSENT_ALLOWED_SQL } from './friend-delivery-consents.js';

/**
 * 一斉配信の送達台帳。
 *
 * 配信×相手で1行。**「送ったかどうか」を、送る前と送った後の2回に分けて
 * 書く**のが要点。
 *
 *   claimed  … この試行で送る相手として押さえた。まだ外へ出していない
 *   sent     … 外へ出て、受け付けられた
 *   failed   … 外へ出たが断られた／外へ出す前に止まった。**送り直してよい**
 *   unknown  … 外へ出したところで結果が分からなくなった。**送り直さない**
 *
 * unknown を送り直さないのは、この現場の既定が at-most-once だから。
 * 二重に届くと相手のトークに残って取り消せないが、1回分欠けたほうは
 * この台帳に `unknown` として残るので、こちら側で気づいて手当てできる。
 */
export type BroadcastSendClaimState = 'claimed' | 'sent' | 'failed' | 'unknown';

export interface BroadcastLedgerCounts {
  /** 送達を確かめられた相手。 */
  sent: number;
  /** 送れなかったと断定できた相手。再送の対象。 */
  failed: number;
  /** 外へ出たかもしれないが確かめられない相手。再送の対象にしない。 */
  unknown: number;
  /** まだ決着していない相手（送信中の tick が抱えている）。 */
  claimed: number;
}

/**
 * この配信で「もう送ってはいけない相手」の集合。
 *
 * 送達済み（sent）、送達不明（unknown）、クーポン見送り（明示的な再送まで）。**1回のクエリで配信ぶんをまとめて
 * 引く。**相手の id を並べて `IN (...)` で引くと、D1 の 100 個という
 * バインド上限に当たる（500人ぶん並べた瞬間に落ちる）。
 */
export async function getBlockedRecipientIds(
  db: D1Database,
  broadcastId: string,
): Promise<Set<string>> {
  const rows = await db
    .prepare(
      `SELECT friend_id FROM broadcast_send_claims
        WHERE broadcast_id = ? AND (state IN ('sent', 'unknown') OR (state='failed' AND error_code='coupon_not_deliverable'))`,
    )
    .bind(broadcastId)
    .all<{ friend_id: string }>();
  return new Set((rows.results ?? []).map((row) => row.friend_id));
}

/** 宛先台帳の alias c に対する、完了・停止中で再送できる未送信行の条件。 */
const RETRYABLE_UNSENT_CORE_SQL = `(c.state='claimed' AND c.dispatched_at IS NULL
  AND COALESCE(c.error_code,'') NOT LIKE 'simulation_%'
  AND NOT EXISTS (SELECT 1 FROM messages_log m WHERE m.broadcast_id=c.broadcast_id AND m.friend_id=c.friend_id
    AND m.direction='outgoing' AND COALESCE(m.delivery_type,'') != 'test'))`;
export const RETRYABLE_UNSENT_CLAIM_SQL = `(${RETRYABLE_UNSENT_CORE_SQL}
  AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.id=c.broadcast_id AND
    (b.status='sent' OR (b.status='sending' AND b.stopped_at IS NOT NULL))))`;
const RETRYABLE_FAILED_CLAIM_SQL = `(c.state='failed' AND (c.error_code IN ('line_http_429','stopped_before_dispatch','coupon_not_deliverable') OR (c.error_code='recipient_interpolation_unresolved' AND c.dispatched_at IS NULL)))`;
const RETRYABLE_CLAIM = `(${RETRYABLE_FAILED_CLAIM_SQL} OR ${RETRYABLE_UNSENT_CLAIM_SQL})`;
export const RETRYABLE_CLAIM_CORE_SQL = `(${RETRYABLE_FAILED_CLAIM_SQL} OR ${RETRYABLE_UNSENT_CORE_SQL})`;

const CLAIM_EFFECTIVE_ACCOUNT_SQL = `COALESCE(c.line_account_id, (SELECT b2.line_account_id FROM broadcasts b2 WHERE b2.id = c.broadcast_id))`;
export const ACTIVE_CLAIM_ACCOUNT_SQL = `(${CLAIM_EFFECTIVE_ACCOUNT_SQL} IS NULL
  OR EXISTS (SELECT 1 FROM line_accounts la WHERE la.id = ${CLAIM_EFFECTIVE_ACCOUNT_SQL} AND COALESCE(la.is_active, 1) = 1))`;

export type BroadcastRetryCandidate = {
  friend_id: string;
  line_account_id: string | null;
  candidate_key: string;
  reason: keyof BroadcastRetryBreakdown;
};

export type UnclaimedDedupRecipient = {
  friend_id: string;
  line_account_id: string;
};

export type UnclaimedDedupPartition = {
  active: BroadcastRetryCandidate[];
  inactive: UnclaimedDedupRecipient[];
  activeAccountIds: string[];
  inactiveAccountIds: string[];
};

export function broadcastRetryCandidateQuery(broadcastId:string,includeStopped:boolean) {
  return {sql:`SELECT c.friend_id, c.line_account_id,
    json_array(c.friend_id,c.state,c.error_code,c.attempt_no,c.dispatched_at,c.updated_at,c.line_account_id) AS candidate_key,
    CASE WHEN c.state='claimed' THEN 'unsent' WHEN c.error_code='stopped_before_dispatch' THEN 'stopped'
      WHEN c.error_code='recipient_interpolation_unresolved' THEN 'interpolation'
      WHEN c.error_code='coupon_not_deliverable' THEN 'coupon' ELSE 'rateLimited' END AS reason
    FROM broadcast_send_claims c WHERE c.broadcast_id=? AND ${RETRYABLE_CLAIM} AND ${ACTIVE_CLAIM_ACCOUNT_SQL}
      ${includeStopped?'':"AND (c.state='claimed' OR c.error_code<>'stopped_before_dispatch')"}`,values:[broadcastId]};
}

export async function readBroadcastDbRetryCandidates(db:D1Database,broadcastId:string,includeStopped:boolean):Promise<BroadcastRetryCandidate[]> {
  const query=broadcastRetryCandidateQuery(broadcastId,includeStopped);
  return (await db.prepare(query.sql).bind(...query.values).all<BroadcastRetryCandidate>()).results ?? [];
}

/** 稼働停止中の店舗に属する台帳上の再送候補数と未送信押さえIDを返す。 */
export async function readInactiveBroadcastDbRetryCandidates(
  db: D1Database,
  broadcastId: string,
): Promise<{ totalCount: number; unsentFriendIds: string[] }> {
  const rows = (await db.prepare(
    `SELECT c.friend_id, CASE WHEN c.state = 'claimed' THEN 1 ELSE 0 END AS is_unsent
       FROM broadcast_send_claims c
      WHERE c.broadcast_id = ? AND ${RETRYABLE_CLAIM} AND NOT (${ACTIVE_CLAIM_ACCOUNT_SQL})`,
  ).bind(broadcastId).all<{ friend_id: string; is_unsent: number }>()).results ?? [];
  const unsentFriendIds: string[] = [];
  for (const row of rows) {
    if (Number(row.is_unsent) === 1) unsentFriendIds.push(row.friend_id);
  }
  return { totalCount: rows.length, unsentFriendIds };
}

/** 送信記録があるのに台帳が送信前（claimed, dispatched_at IS NULL）のまま残っている異常行数を返す。 */
export async function countOutOfScopeUnsentClaims(db: D1Database, broadcastId: string): Promise<number> {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM broadcast_send_claims c
      WHERE c.broadcast_id = ? AND c.state = 'claimed' AND c.dispatched_at IS NULL
        AND NOT (${RETRYABLE_UNSENT_CORE_SQL})`,
  ).bind(broadcastId).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** 複数アカウント重複除外で台帳に未登録の宛先を、稼働中店舗と停止中店舗に分けて抽出する。 */
export async function readUnclaimedDedupRecipients(db:D1Database,broadcastId:string):Promise<UnclaimedDedupPartition> {
  const empty: UnclaimedDedupPartition = { active: [], inactive: [], activeAccountIds: [], inactiveAccountIds: [] };
  const row=await db.prepare(`SELECT target_type, status, stopped_at, send_attempt_no, dedup_progress, line_account_id, account_ids
    FROM broadcasts WHERE id=?`).bind(broadcastId).first<{
      target_type:string;status:string;stopped_at:string|null;send_attempt_no:number|null;dedup_progress:string|null;
      line_account_id:string|null;account_ids:string|null;
    }>();
  if (!row || !(row.status==='sent' || (row.status==='sending' && row.stopped_at!=null))) {
    return empty;
  }
  if (row.target_type!=='multi-account-dedup') {
    if (!row.line_account_id) return empty;
    const acc = await db.prepare(`SELECT id FROM line_accounts WHERE id = ? AND COALESCE(is_active, 1) = 1`)
      .bind(row.line_account_id).first<{ id: string }>();
    return acc
      ? { ...empty, activeAccountIds: [row.line_account_id] }
      : { ...empty, inactiveAccountIds: [row.line_account_id] };
  }
  if (!row.dedup_progress) return empty;
  let parsed:{sentIdentKeys?:unknown;audience?:{perAccount?:Array<{accountId?:unknown;recipients?:Array<{friendId?:unknown;identKey?:unknown}>}>}};
  try { parsed=JSON.parse(row.dedup_progress); } catch { return empty; }
  const perAccount=Array.isArray(parsed?.audience?.perAccount)?parsed.audience!.perAccount!:[];
  const configuredIds = (() => {
    try {
      const arr = row.account_ids ? JSON.parse(row.account_ids) : [];
      return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
    } catch {
      return [];
    }
  })();
  const accountIds=[...new Set([
    ...configuredIds,
    ...perAccount.map(entry=>typeof entry?.accountId==='string'?entry.accountId:'').filter(Boolean),
  ])];
  if (accountIds.length===0) return empty;
  const [activeRows,claimedRows]=await db.batch([
    db.prepare(`SELECT id FROM line_accounts WHERE COALESCE(is_active, 1)=1 AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(accountIds)),
    db.prepare(`SELECT friend_id FROM broadcast_send_claims WHERE broadcast_id=?`).bind(broadcastId),
  ]);
  const activeAccounts=new Set(((activeRows.results??[]) as Array<{id:string}>).map(item=>item.id));
  const activeAccountIds=accountIds.filter(id=>activeAccounts.has(id));
  const inactiveAccountIds=accountIds.filter(id=>!activeAccounts.has(id));
  const claimedIds=new Set(((claimedRows.results??[]) as Array<{friend_id:string}>).map(item=>item.friend_id));
  const sentKeys=new Set(Array.isArray(parsed.sentIdentKeys)?parsed.sentIdentKeys.filter((item):item is string=>typeof item==='string'):[]);
  const attemptNo=Number(row.send_attempt_no??1)||1;
  const active:BroadcastRetryCandidate[]=[];
  const inactive:UnclaimedDedupRecipient[]=[];
  const seenFriends=new Set<string>();
  const marker=row.stopped_at ?? 'unclaimed';
  for (const account of perAccount) {
    const accountId=typeof account?.accountId==='string'?account.accountId:'';
    if (!accountId) continue;
    const isStoreActive = activeAccounts.has(accountId);
    for (const recipient of Array.isArray(account?.recipients)?account.recipients:[]) {
      const friendId=typeof recipient?.friendId==='string'?recipient.friendId:'';
      const identKey=typeof recipient?.identKey==='string'?recipient.identKey:'';
      if (!friendId || seenFriends.has(friendId)) continue;
      if (claimedIds.has(friendId) || (identKey && sentKeys.has(identKey))) continue;
      seenFriends.add(friendId);
      if (isStoreActive) {
        active.push({
          friend_id:friendId,
          line_account_id:accountId,
          candidate_key:JSON.stringify([friendId,'unclaimed_stopped','stopped_before_dispatch',attemptNo,null,marker,accountId]),
          reason:'stopped',
        });
      } else {
        inactive.push({ friend_id: friendId, line_account_id: accountId });
      }
    }
  }
  return { active, inactive, activeAccountIds, inactiveAccountIds };
}

export async function readUnclaimedStoppedDedupRecipients(db:D1Database,broadcastId:string):Promise<BroadcastRetryCandidate[]> {
  return (await readUnclaimedDedupRecipients(db,broadcastId)).active;
}

export async function readBroadcastRetryCandidates(db:D1Database,broadcastId:string,includeStopped:boolean) {
  const dbRows=await readBroadcastDbRetryCandidates(db,broadcastId,includeStopped);
  if (!includeStopped) return dbRows;
  const unclaimed=await readUnclaimedDedupRecipients(db,broadcastId);
  return unclaimed.active.length===0 ? dbRows : [...dbRows,...unclaimed.active];
}

export async function getBroadcastRetryScopes(db:D1Database,broadcastId:string):Promise<BroadcastRetryScopeSnapshot> {
  const [broadcastRow, dbRows, inactiveDb, unclaimed, outOfScopeUnsentCount] = await Promise.all([
    db.prepare(`SELECT COALESCE(lock_version, 1) AS lock_version FROM broadcasts WHERE id = ?`)
      .bind(broadcastId).first<{ lock_version: number }>(),
    readBroadcastDbRetryCandidates(db, broadcastId, true),
    readInactiveBroadcastDbRetryCandidates(db, broadcastId),
    readUnclaimedDedupRecipients(db, broadcastId),
    countOutOfScopeUnsentClaims(db, broadcastId),
  ]);
  const rows = unclaimed.active.length === 0 ? dbRows : [...dbRows, ...unclaimed.active];
  const retryBreakdown:BroadcastRetryBreakdown={rateLimited:0,stopped:0,interpolation:0,coupon:0,unsent:0};
  for(const row of rows) retryBreakdown[row.reason]++;
  const before=jstNow();
  const withoutStopped=dbRows.filter(row=>row.reason!=='stopped');
  const make=async(candidates:BroadcastRetryCandidate[],includeStopped:boolean):Promise<BroadcastRetryScope>=>({
    before,includeStopped,expectedCount:candidates.length,token:await bulkScopeToken(candidates.map(row=>row.candidate_key)),
  });
  return {
    version: Number(broadcastRow?.lock_version ?? 1),
    retryableCount: rows.length,
    inactiveAccountCount: inactiveDb.totalCount + unclaimed.inactive.length,
    outOfScopeUnsentCount,
    retryBreakdown,
    retryScopes: { all: await make(rows, true), withoutStopped: await make(withoutStopped, false) },
  };
}

/**
 * 再送の対象（一時的な失敗だけ）。
 *
 * failed のうち、送り直す意味がある理由（混み合い・止める前で未送信・クーポンの公開待ち）だけ。
 * ブロック・友だち解除などの恒常的な失敗は送り直しても通らないので入れない。
 * unknown と sent は入らない（at-most-once）。
 */
export async function getRetryableRecipientIds(
  db: D1Database,
  broadcastId: string,
): Promise<string[]> {
  const rows = await readBroadcastRetryCandidates(db, broadcastId, true);
  return rows.map((row) => row.friend_id).sort();
}

/** 完了・停止中に残った未送信の押さえも再送対象として数える。詳細の定期読取で重くならないようハッシュ生成や行展開は行わない。 */
export async function countRetryableRecipients(db: D1Database, broadcastId: string): Promise<number> {
  const row = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM broadcast_send_claims c
         WHERE c.broadcast_id = b.id AND ${RETRYABLE_CLAIM} AND ${ACTIVE_CLAIM_ACCOUNT_SQL}) AS n,
       CASE WHEN b.target_type = 'multi-account-dedup' AND b.dedup_progress IS NOT NULL
                 AND (b.status = 'sent' OR (b.status = 'sending' AND b.stopped_at IS NOT NULL))
            THEN 1 ELSE 0 END AS has_dedup
     FROM broadcasts b WHERE b.id = ?`,
  ).bind(broadcastId).first<{ n: number; has_dedup: number }>();
  if (!row) return 0;
  const base = Number(row.n ?? 0);
  if (Number(row.has_dedup) !== 1) return base;
  const unclaimed = await readUnclaimedDedupRecipients(db, broadcastId);
  return base + unclaimed.active.length;
}

/** 世代を更新した後、前の世代で外へ出していない押さえだけを引き継ぐ。 */
export async function reopenUnsentClaims(db: D1Database, broadcastId: string, attemptNo: number, at?: string): Promise<number> {
  const result = await db.prepare(`UPDATE broadcast_send_claims SET attempt_no=?,updated_at=?
    WHERE broadcast_id=? AND state='claimed' AND dispatched_at IS NULL AND attempt_no<?
      AND NOT EXISTS (SELECT 1 FROM messages_log m WHERE m.broadcast_id=broadcast_send_claims.broadcast_id
        AND m.friend_id=broadcast_send_claims.friend_id AND m.direction='outgoing' AND COALESCE(m.delivery_type,'') != 'test')
      AND EXISTS (SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL AND send_attempt_no=?)`)
    .bind(attemptNo,at ?? jstNow(),broadcastId,attemptNo,broadcastId,attemptNo).run();
  return result.meta.changes ?? 0;
}

export async function countBroadcastLedger(
  db: D1Database,
  broadcastId: string,
): Promise<BroadcastLedgerCounts> {
  const rows = await db
    .prepare(
      `SELECT state, COUNT(*) AS cnt FROM broadcast_send_claims
        WHERE broadcast_id = ? AND COALESCE(error_code,'') NOT LIKE 'simulation_%' GROUP BY state`,
    )
    .bind(broadcastId)
    .all<{ state: BroadcastSendClaimState; cnt: number }>();
  const counts: BroadcastLedgerCounts = { sent: 0, failed: 0, unknown: 0, claimed: 0 };
  for (const row of rows.results ?? []) {
    if (row.state in counts) counts[row.state] = Number(row.cnt);
  }
  return counts;
}

export interface MarkDispatchedInput {
  broadcastId: string;
  attemptNo: number;
  lineAccountId: string | null;
  friendIds: string[];
  /** キュー処理が取得した版。復旧や停止後の古い処理は送信できない。 */
  expectedLockVersion?: number;
  /** 重複除外配信では世代を送信直前に照合する。 */
  guardAttempt?: boolean;
  guardLockVersion?: number;
  /** その場送信にはキューロックが無いが、版の照合は必要。 */
  requireBatchLock?: boolean;
  expectedRecipients?: Array<{ id: string; lineUserId: string }>;
  at?: string;
}

/**
 * 外へ出す**直前**に「出す」と書く。
 *
 * ここを送信のあとに回すと、送信と記録のあいだで Worker が消えたときに
 * 「届いたのに台帳は空」になる。次の試行がその相手を再送対象と読んで、
 * 同じ人へ2通目が出る。**先に書くから、消えても unknown として残る。**
 *
 * 1文ずつに分けて `batch` で流すのは、D1 のバインド上限（100）に当てない
 * ため。1行あたり7個なので、まとめて VALUES に並べると14行で超える。
 *
 * 送達済み・送達不明の行には**書かない**（`WHERE` で弾く）。停止をまたいだ
 * 再送でも、既に外へ出た相手を押さえ直すことはない。
 */
export async function markBroadcastRecipientsDispatched(
  db: D1Database,
  input: MarkDispatchedInput,
): Promise<string[]> {
  if (input.friendIds.length === 0) return [];
  const now = input.at ?? jstNow();
  if (input.expectedLockVersion !== undefined) {
    const lockClause = input.requireBatchLock === false ? '' : ' AND batch_offset=-1';
    const statements=input.friendIds.map(friendId=>db.prepare(`UPDATE broadcast_send_claims
      SET state='claimed',attempt_no=?,dispatched_at=?,settled_at=NULL,error_code=NULL,updated_at=?
      WHERE broadcast_id=? AND friend_id=? AND ((state='claimed' AND dispatched_at IS NULL AND (?=1 OR attempt_no=?))
        OR (state='failed' AND error_code IN ('line_http_429','stopped_before_dispatch') AND attempt_no=?))
      AND EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL${lockClause} AND lock_version=?)`)
      .bind(input.attemptNo,now,now,input.broadcastId,friendId,input.attemptNo,input.attemptNo,input.attemptNo,input.broadcastId,input.expectedLockVersion));
    if (input.expectedRecipients) {
      if (input.expectedRecipients.length !== input.friendIds.length || input.expectedRecipients.some((item,index) => item.id !== input.friendIds[index])) return [];
      const guard=db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL${lockClause} AND lock_version=?)
        AND NOT EXISTS(SELECT 1 FROM json_each(?) e WHERE NOT EXISTS(
          SELECT 1 FROM friends f JOIN broadcast_send_claims c ON c.friend_id=f.id AND c.broadcast_id=?
          WHERE f.id=json_extract(e.value,'$.id') AND f.line_platform_user_id=json_extract(e.value,'$.lineUserId')
            AND f.line_account_id IS ? AND f.is_following=1 AND COALESCE(f.is_hidden,0)=0 AND (${DELIVERY_CONSENT_ALLOWED_SQL})
            AND ((c.state='claimed' AND c.dispatched_at IS NULL AND (?=1 OR c.attempt_no=?)) OR (c.state='failed' AND c.error_code IN ('line_http_429','stopped_before_dispatch') AND c.attempt_no=?))))
        THEN 1 ELSE json('HQ_RECIPIENT_CHANGED') END`)
        .bind(input.broadcastId,input.expectedLockVersion,JSON.stringify(input.expectedRecipients),input.broadcastId,input.lineAccountId,input.attemptNo,input.attemptNo,input.attemptNo);
      try {
        const results=await db.batch([guard,...statements]);
        return input.friendIds.filter((_,i)=>(results[i+1].meta.changes??0)>0);
      } catch (error) {
        if (error instanceof Error && /malformed json/i.test(error.message)) return [];
        throw error;
      }
    }
    const results=await db.batch(statements);
    return input.friendIds.filter((_,i)=>(results[i].meta.changes??0)>0);
  }
  if (input.guardAttempt) {
    if (input.attemptNo > 1) {
      const statements = input.friendIds.map(friendId => db.prepare(`UPDATE broadcast_send_claims
        SET line_account_id=?, attempt_no=?, state='claimed', dispatched_at=?, settled_at=NULL, error_code=NULL, updated_at=?
        WHERE broadcast_id=? AND friend_id=? AND attempt_no=?
          AND ((state='claimed' AND dispatched_at IS NULL)
            OR (state='failed' AND error_code IN ('line_http_429','stopped_before_dispatch')))
          AND EXISTS (SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL AND send_attempt_no=?)`)
        .bind(input.lineAccountId,input.attemptNo,now,now,input.broadcastId,friendId,input.attemptNo,input.broadcastId,input.attemptNo));
      const guard = db.prepare(`SELECT CASE WHEN EXISTS
        (SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL AND send_attempt_no=?
         AND (? IS NULL OR lock_version=?)) AND NOT EXISTS (
          SELECT 1 FROM json_each(?) e WHERE NOT EXISTS (
            SELECT 1 FROM broadcast_send_claims c
              WHERE c.broadcast_id=? AND c.friend_id=e.value AND c.attempt_no=?
                AND ((c.state='claimed' AND c.dispatched_at IS NULL)
                  OR (c.state='failed' AND c.error_code IN ('line_http_429','stopped_before_dispatch')))))
        THEN 1 ELSE json('STALE_DEDUP_ATTEMPT') END`)
        .bind(input.broadcastId,input.attemptNo,input.guardLockVersion ?? null,input.guardLockVersion ?? null,
          JSON.stringify(input.friendIds),input.broadcastId,input.attemptNo);
      try {
        const results = await db.batch([guard, ...statements]);
        return input.friendIds.filter((_,i)=>(results[i+1].meta.changes ?? 0)>0);
      } catch (error) {
        if (error instanceof Error && /malformed json/i.test(error.message)) return [];
        throw error;
      }
    }
    const statements = input.friendIds.map(friendId => db.prepare(`INSERT INTO broadcast_send_claims
      (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, created_at, updated_at)
      SELECT ?, ?, ?, ?, 'claimed', ?, ?, ? WHERE EXISTS
        (SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL AND send_attempt_no=?)
      ON CONFLICT (broadcast_id, friend_id) DO UPDATE SET
        line_account_id=excluded.line_account_id, attempt_no=excluded.attempt_no,
        state='claimed', dispatched_at=excluded.dispatched_at, settled_at=NULL, error_code=NULL, updated_at=excluded.updated_at
      WHERE (broadcast_send_claims.state='claimed' AND broadcast_send_claims.dispatched_at IS NULL) OR
        (broadcast_send_claims.attempt_no=excluded.attempt_no AND broadcast_send_claims.state='failed'
          AND broadcast_send_claims.error_code IN ('line_http_429','stopped_before_dispatch'))`)
      .bind(input.broadcastId,friendId,input.lineAccountId,input.attemptNo,now,now,now,input.broadcastId,input.attemptNo));
    const guard = db.prepare(`SELECT CASE WHEN EXISTS
      (SELECT 1 FROM broadcasts WHERE id=? AND status='sending' AND stopped_at IS NULL AND send_attempt_no=?
       AND (? IS NULL OR lock_version=?)) AND NOT EXISTS (
        SELECT 1 FROM json_each(?) e JOIN broadcast_send_claims c
          ON c.broadcast_id=? AND c.friend_id=e.value
        WHERE NOT ((c.state='claimed' AND c.dispatched_at IS NULL)
          OR (c.attempt_no=? AND c.state='failed' AND c.error_code IN ('line_http_429','stopped_before_dispatch'))))
      THEN 1 ELSE json('STALE_DEDUP_ATTEMPT') END`)
      .bind(input.broadcastId,input.attemptNo,input.guardLockVersion ?? null,input.guardLockVersion ?? null,
        JSON.stringify(input.friendIds),input.broadcastId,input.attemptNo);
    try {
      const results = await db.batch([guard, ...statements]);
      return input.friendIds.filter((_,i)=>(results[i+1].meta.changes ?? 0)>0);
    } catch (error) {
      if (error instanceof Error && /malformed json/i.test(error.message)) return [];
      throw error;
    }
  }
  const statements = input.friendIds.map((friendId) =>
    db
      .prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'claimed', ?, ?, ?)
         ON CONFLICT (broadcast_id, friend_id) DO UPDATE SET
           line_account_id = excluded.line_account_id,
           attempt_no      = excluded.attempt_no,
           state           = 'claimed',
           dispatched_at   = excluded.dispatched_at,
           settled_at      = NULL,
           error_code      = NULL,
           updated_at      = excluded.updated_at
         WHERE broadcast_send_claims.state NOT IN ('sent', 'unknown')`,
      )
      .bind(
        input.broadcastId,
        friendId,
        input.lineAccountId,
        input.attemptNo,
        now,
        now,
        now,
      ),
  );
  await db.batch(statements);
  return input.friendIds;
}

export interface SettleInput {
  broadcastId: string;
  friendIds: string[];
  /**
   * 決着。`claimed` へは戻せない（押さえ直しは markBroadcastRecipientsDispatched）。
   * `unknown` は送信側が「外へ出たが結果が読めない」と判断したときに使う。
   */
  state: Extract<BroadcastSendClaimState, 'sent' | 'failed' | 'unknown'>;
  errorCode?: string | null;
  /**
   * LINE の要求 ID（応答ヘッダー）。`sent` のときだけ書き込む。
   * 応答に無いときは null のまま残し、代わりの値を作らない。
   */
  lineRequestId?: string | null;
  at?: string;
}

/**
 * 決着を書く文を組み立てて返す（実行はしない）。
 *
 * 呼び出し側が messages_log の追記と**同じ `batch`** に載せられるようにする
 * ため。別々に流すと、送達の記録だけ残って台帳が claimed のまま——つまり
 * 「届いたのに送達不明」——になる窓ができる。
 *
 * 決着の向きで条件を変えてある。
 *
 *   sent   … `claimed` に加えて `unknown` も上書きしてよい。外の口が「受け
 *            取った」と返したあとに書くので、送達不明だった行が確かに届いて
 *            いたと分かった、という向きの訂正になる。再送の対象から外れる点は
 *            どちらでも同じなので、二重送信は増えない
 *   failed … `claimed` だけ。unknown を failed へ落とすと**再送の対象に
 *            戻ってしまう**。外へ出たかもしれない相手を送り直す側へ倒すのは、
 *            この現場の既定（at-most-once）の逆
 */
export function buildBroadcastSettleStatements(
  db: D1Database,
  input: SettleInput,
): D1PreparedStatement[] {
  const now = input.at ?? jstNow();
  const allowed = input.state === 'sent' ? "'claimed', 'unknown'" : "'claimed'";
  // 要求 ID は「届いた」ときだけ残す。失敗・不明の行に要求 ID を書くと、
  // 「送った証拠があるのに失敗」と読めてしまう。
  const stampRequestId = input.state === 'sent' && input.lineRequestId != null;
  return input.friendIds.map((friendId) =>
    db
      .prepare(
        stampRequestId
          ? `UPDATE broadcast_send_claims
              SET state = ?, settled_at = ?, error_code = ?, line_request_id = ?, updated_at = ?
            WHERE broadcast_id = ? AND friend_id = ? AND state IN (${allowed})`
          : `UPDATE broadcast_send_claims
              SET state = ?, settled_at = ?, error_code = ?, updated_at = ?
            WHERE broadcast_id = ? AND friend_id = ? AND state IN (${allowed})`,
      )
      .bind(
        ...(stampRequestId
          ? [input.state, now, input.errorCode ?? null, input.lineRequestId, now, input.broadcastId, friendId]
          : [input.state, now, input.errorCode ?? null, now, input.broadcastId, friendId]),
      ),
  );
}

export async function settleBroadcastRecipients(
  db: D1Database,
  input: SettleInput,
): Promise<void> {
  if (input.friendIds.length === 0) return;
  await db.batch(buildBroadcastSettleStatements(db, input));
}

/**
 * 停止を受け付けたときの台帳の締め。
 *
 * - 外へ出したあとで決着していない行 → **unknown**。成功とも失敗とも
 *   断定しない。再送の対象にしない
 * - 外へ出す前に押さえただけの行 → **failed**。まだ誰にも届いていないので
 *   送り直してよい
 *
 * 返すのはそれぞれの件数。停止の応答と監査記録に載せる。
 */
export async function closeClaimsForStop(
  db: D1Database,
  broadcastId: string,
  at?: string,
): Promise<{ unknown: number; failed: number }> {
  const now = at ?? jstNow();
  const unknownResult = await db
    .prepare(
      `UPDATE broadcast_send_claims
          SET state = 'unknown', settled_at = ?, error_code = 'stopped_mid_dispatch', updated_at = ?
        WHERE broadcast_id = ? AND state = 'claimed' AND dispatched_at IS NOT NULL`,
    )
    .bind(now, now, broadcastId)
    .run();
  const failedResult = await db
    .prepare(
      `UPDATE broadcast_send_claims
          SET state = 'failed', settled_at = ?, error_code = 'stopped_before_dispatch', updated_at = ?
        WHERE broadcast_id = ? AND state = 'claimed' AND dispatched_at IS NULL`,
    )
    .bind(now, now, broadcastId)
    .run();
  return {
    unknown: unknownResult.meta.changes ?? 0,
    failed: failedResult.meta.changes ?? 0,
  };
}

/**
 * 再送の試行を開始する（一時的な失敗だけを新しい試行番号で押さえ直す）。
 *
 * `dispatched_at` を NULL に戻すのは、この行が**まだ外へ出ていない**から。
 * sent / unknown の行には触れない。恒常的な失敗（ブロックなど）も触れない——
 * 送り直しても通らない相手へ送らない。
 */
export async function reopenFailedClaims(
  db: D1Database,
  broadcastId: string,
  attemptNo: number,
  at?: string,
): Promise<number> {
  const now = at ?? jstNow();
  const result = await db
    .prepare(
      `UPDATE broadcast_send_claims
          SET state = 'claimed', attempt_no = ?, dispatched_at = NULL,
              settled_at = NULL, error_code = NULL, updated_at = ?
        WHERE broadcast_id = ? AND state = 'failed'
          AND (error_code IN ('line_http_429', 'stopped_before_dispatch', 'coupon_not_deliverable')
            OR (error_code='recipient_interpolation_unresolved' AND dispatched_at IS NULL))`,
    )
    .bind(attemptNo, now, broadcastId)
    .run();
  return result.meta.changes ?? 0;
}
