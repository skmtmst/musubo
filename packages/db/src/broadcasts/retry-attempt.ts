import type { BroadcastRetryScope } from '@line-crm/shared';
import { bulkScopeMatches } from '../bulk-operation-scope.js';
import {
  ACTIVE_CLAIM_ACCOUNT_SQL,
  countOutOfScopeUnsentClaims,
  readBroadcastDbRetryCandidates,
  readBroadcastRetryCandidates,
  readInactiveBroadcastDbRetryCandidates,
  readUnclaimedDedupRecipients,
  RETRYABLE_CLAIM_CORE_SQL,
} from '../broadcast-send-claims.js';
import { jstNow } from '../utils.js';

export const ADVANCE_DELIVERY_CONFIRMATION_SQL = `message_options_json = CASE WHEN json_valid(message_options_json)
  THEN CASE WHEN json_extract(message_options_json, '$.deliveryLimitConfirmation.version') = lock_version
    AND json_extract(message_options_json, '$.deliveryLimitConfirmation.broadcastId') = id
    THEN json_set(message_options_json, '$.deliveryLimitConfirmation.version', lock_version + 1)
    ELSE message_options_json END ELSE message_options_json END`;

export interface BroadcastRetryAttemptInput {
  id: string;
  expectedVersion: number;
  /**
   * キューに載せるための絞り込み条件。tag 配信をキュー経路へ移すときだけ渡す。
   * 500人以下の tag 配信はその場で送り切る作りで、キューを通らないため、
   * 再送では条件の印を書いてキュー側へ寄せる。
   */
  segmentConditions?: string | null;
}

const RETRY_BATCH_CHUNK_SIZE = 400;
const DEDUP_PROGRESS_SLICE_CODEPOINTS = 24_000;

function chunkItems<T>(items: readonly T[], size = RETRY_BATCH_CHUNK_SIZE): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function sliceSqlCodepoints(text: string, maxCodepoints = DEDUP_PROGRESS_SLICE_CODEPOINTS): {
  totalCodepoints: number;
  slices: Array<{ start: number; length: number; value: string }>;
} {
  const slices: Array<{ start: number; length: number; value: string }> = [];
  let totalCodepoints = 0;
  let cursor = 0;
  while (cursor < text.length) {
    const sliceStart = cursor;
    const startCodepoint = totalCodepoints + 1;
    let count = 0;
    while (cursor < text.length && count < maxCodepoints) {
      const code = text.charCodeAt(cursor);
      cursor += code >= 0xd800 && code <= 0xdbff && cursor + 1 < text.length ? 2 : 1;
      count++;
    }
    totalCodepoints += count;
    slices.push({ start: startCodepoint, length: count, value: text.slice(sliceStart, cursor) });
  }
  return { totalCodepoints, slices };
}

function broadcastRetryAttemptQuery(
  input: BroadcastRetryAttemptInput,
  guardSql = '',
  guardValues: unknown[] = [],
) {
  const fields = [
    'send_attempt_no = send_attempt_no + 1',
    "status = 'sending'",
    'sent_at = NULL',
    'stopped_at = NULL',
    'stopped_by = NULL',
    'batch_offset = 0',
    'batch_lock_at = NULL',
    ADVANCE_DELIVERY_CONFIRMATION_SQL,
    'lock_version = lock_version + 1',
  ];
  const values: unknown[] = [];
  if (input.segmentConditions) {
    fields.push('segment_conditions = ?');
    values.push(input.segmentConditions);
  }
  values.push(input.id, input.expectedVersion);
  return {
    sql: `UPDATE broadcasts SET ${fields.join(', ')} WHERE id=? AND lock_version=?
      AND (status='sent' OR (status='sending' AND stopped_at IS NOT NULL)) ${guardSql}`,
    values: [...values, ...guardValues],
  };
}

export async function beginBroadcastRetryAttempt(
  db: D1Database,
  input: BroadcastRetryAttemptInput,
): Promise<{ changes: number; attemptNo: number | null }> {
  const [current, unclaimed] = await Promise.all([
    db.prepare(`SELECT COALESCE(send_attempt_no, 1) AS send_attempt_no FROM broadcasts WHERE id = ?`)
      .bind(input.id).first<{ send_attempt_no: number }>(),
    readUnclaimedDedupRecipients(db, input.id),
  ]);
  const query = broadcastRetryAttemptQuery(input);
  if (!current || (unclaimed.active.length === 0 && unclaimed.inactive.length === 0)) {
    const result = await db.prepare(query.sql).bind(...query.values).run();
    if ((result.meta.changes ?? 0) !== 1) return { changes: 0, attemptNo: null };
    const row = await db.prepare('SELECT send_attempt_no FROM broadcasts WHERE id=?').bind(input.id).first<{ send_attempt_no: number }>();
    return { changes: 1, attemptNo: Number(row?.send_attempt_no ?? 1) };
  }
  const prevAttemptNo = Number(current.send_attempt_no ?? 1) || 1;
  const nextAttemptNo = prevAttemptNo + 1;
  const nextLockVersion = input.expectedVersion + 1;
  const now = jstNow();
  const activeAttemptSql = `EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND lock_version=? AND send_attempt_no=? AND status='sending' AND stopped_at IS NULL)`;
  const activeAttemptArgs = [input.id, nextLockVersion, nextAttemptNo] as const;
  const statements: D1PreparedStatement[] = [
    db.prepare(`${query.sql} RETURNING send_attempt_no`).bind(...query.values),
  ];
  for (const chunk of chunkItems(unclaimed.active.map((row) => ({ id: row.friend_id, a: row.line_account_id })))) {
    statements.push(
      db.prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
         SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.a'), ?, 'claimed', NULL, NULL, NULL, ?, ?
           FROM json_each(?)
          WHERE ${activeAttemptSql}
          ON CONFLICT (broadcast_id, friend_id) DO NOTHING`,
      ).bind(input.id, nextAttemptNo, now, now, JSON.stringify(chunk), ...activeAttemptArgs),
    );
  }
  for (const chunk of chunkItems(unclaimed.inactive.map((row) => ({ id: row.friend_id, a: row.line_account_id })))) {
    statements.push(
      db.prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
         SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.a'), ?, 'failed', NULL, ?, 'stopped_before_dispatch', ?, ?
           FROM json_each(?)
          WHERE ${activeAttemptSql}
          ON CONFLICT (broadcast_id, friend_id) DO NOTHING`,
      ).bind(input.id, prevAttemptNo, now, now, now, JSON.stringify(chunk), ...activeAttemptArgs),
    );
  }
  const results = await db.batch(statements);
  const attemptNo = Number((results[0].results[0] as { send_attempt_no: number } | undefined)?.send_attempt_no ?? 0) || null;
  return { changes: attemptNo === null ? 0 : 1, attemptNo };
}

export type ScopedBroadcastRetryAttemptResult = {
  matched: boolean;
  conflictReason: 'scope_changed' | 'out_of_scope_unsent' | null;
  changes: number;
  attemptNo: number | null;
  reopened: number;
  skippedInactiveCount: number;
  currentCount: number;
  outOfScopeUnsentCount: number;
};

/** 版と確認した宛先の両方を小塊に分割して照合し、配信の世代と台帳を単一のbatch取引で更新する。 */
export async function beginScopedBroadcastRetryAttempt(
  db: D1Database,
  input: BroadcastRetryAttemptInput,
  scope: BroadcastRetryScope,
): Promise<ScopedBroadcastRetryAttemptResult> {
  const [currentBroadcast, outOfScopeUnsentCount, dbRows, inactiveDb, unclaimed] = await Promise.all([
    db.prepare(
      `SELECT COALESCE(lock_version, 1) AS lock_version, status, stopped_at, dedup_progress,
              COALESCE(send_attempt_no, 1) AS send_attempt_no
         FROM broadcasts WHERE id = ?`,
    ).bind(input.id).first<{
      lock_version: number;
      status: string;
      stopped_at: string | null;
      dedup_progress: string | null;
      send_attempt_no: number;
    }>(),
    countOutOfScopeUnsentClaims(db, input.id),
    readBroadcastDbRetryCandidates(db, input.id, scope.includeStopped),
    readInactiveBroadcastDbRetryCandidates(db, input.id),
    readUnclaimedDedupRecipients(db, input.id),
  ]);

  const candidates = scope.includeStopped ? [...dbRows, ...unclaimed.active] : dbRows;
  const skippedInactiveCount = inactiveDb.totalCount + unclaimed.inactive.length;

  const keys = candidates.map((row) => row.candidate_key);
  if (!await bulkScopeMatches(scope, keys)) {
    return {
      matched: false,
      conflictReason: 'scope_changed',
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: candidates.length,
      outOfScopeUnsentCount: 0,
    };
  }
  if (!currentBroadcast || candidates.length === 0) {
    return {
      matched: true,
      conflictReason: null,
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: 0,
      outOfScopeUnsentCount: 0,
    };
  }
  if (outOfScopeUnsentCount > 0) {
    return {
      matched: false,
      conflictReason: 'out_of_scope_unsent',
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: candidates.length,
      outOfScopeUnsentCount,
    };
  }
  const isRetryableState = currentBroadcast.status === 'sent'
    || (currentBroadcast.status === 'sending' && currentBroadcast.stopped_at != null);
  if (Number(currentBroadcast.lock_version) !== input.expectedVersion || !isRetryableState) {
    return {
      matched: true,
      conflictReason: null,
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: candidates.length,
      outOfScopeUnsentCount: 0,
    };
  }

  const prevAttemptNo = Number(currentBroadcast.send_attempt_no ?? 1) || 1;
  const nextAttemptNo = prevAttemptNo + 1;
  const nextLockVersion = input.expectedVersion + 1;
  const dedupProgress = currentBroadcast.dedup_progress ?? null;
  const unclaimedToClaim = scope.includeStopped
    ? unclaimed.active.map((row) => ({ id: row.friend_id, a: row.line_account_id }))
    : [];
  const unclaimedToStop = [
    ...(scope.includeStopped ? [] : unclaimed.active.map((row) => ({ id: row.friend_id, a: row.line_account_id }))),
    ...unclaimed.inactive.map((row) => ({ id: row.friend_id, a: row.line_account_id })),
  ];
  const stoppedFilterSql = scope.includeStopped ? '' : "AND (c.state='claimed' OR c.error_code<>'stopped_before_dispatch')";
  const update = broadcastRetryAttemptQuery(input);
  const now = jstNow();
  const activeAttemptSql = `EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND lock_version=? AND send_attempt_no=? AND status='sending' AND stopped_at IS NULL)`;
  const activeAttemptArgs = [input.id, nextLockVersion, nextAttemptNo] as const;

  const dedupCheck = dedupProgress === null ? null : sliceSqlCodepoints(dedupProgress);
  const statements: D1PreparedStatement[] = [
    db.prepare(`${update.sql} RETURNING send_attempt_no`).bind(...update.values),
    db.prepare(
      `SELECT CASE
         WHEN NOT (${activeAttemptSql}) THEN 1
         WHEN EXISTS (
           SELECT 1 FROM broadcasts
            WHERE id = ? AND send_attempt_no = ?
              AND ${dedupCheck === null ? 'dedup_progress IS NULL' : 'dedup_progress IS NOT NULL AND length(dedup_progress) = ?'}
         )
          AND NOT EXISTS (SELECT 1 FROM json_each(?) e WHERE NOT EXISTS (SELECT 1 FROM line_accounts la WHERE la.id = e.value AND COALESCE(la.is_active, 1) = 1))
          AND NOT EXISTS (SELECT 1 FROM json_each(?) e WHERE EXISTS (SELECT 1 FROM line_accounts la WHERE la.id = e.value AND COALESCE(la.is_active, 1) = 1))
         THEN 1
         ELSE json('BULK_SCOPE_CHANGED')
       END`,
    ).bind(
      ...activeAttemptArgs,
      input.id,
      nextAttemptNo,
      ...(dedupCheck === null ? [] : [dedupCheck.totalCodepoints]),
      JSON.stringify(unclaimed.activeAccountIds),
      JSON.stringify(unclaimed.inactiveAccountIds),
    ),
    db.prepare(
      `SELECT CASE
         WHEN NOT (${activeAttemptSql}) THEN 1
         WHEN (
           SELECT COUNT(*)
             FROM broadcast_send_claims c
            WHERE c.broadcast_id = ?
              AND ${RETRYABLE_CLAIM_CORE_SQL}
              AND ${ACTIVE_CLAIM_ACCOUNT_SQL}
              ${stoppedFilterSql}
         ) = ? THEN 1
         ELSE json('BULK_SCOPE_CHANGED')
       END`,
    ).bind(...activeAttemptArgs, input.id, dbRows.length),
  ];

  if (dedupCheck !== null) {
    for (const slice of dedupCheck.slices) {
      statements.push(
        db.prepare(
          `SELECT CASE
             WHEN NOT (${activeAttemptSql}) THEN 1
             WHEN EXISTS (
               SELECT 1 FROM broadcasts
                WHERE id = ? AND send_attempt_no = ? AND substr(dedup_progress, ?, ?) = ?
             ) THEN 1
             ELSE json('BULK_SCOPE_CHANGED')
           END`,
        ).bind(...activeAttemptArgs, input.id, nextAttemptNo, slice.start, slice.length, slice.value),
      );
    }
  }

  for (const chunk of chunkItems(dbRows)) {
    const chunkPairsJson = JSON.stringify(chunk.map((row) => ({ id: row.friend_id, k: row.candidate_key })));
    statements.push(
      db.prepare(
        `SELECT CASE
           WHEN NOT (${activeAttemptSql}) THEN 1
           WHEN (
             SELECT COUNT(*)
               FROM json_each(?) e
               CROSS JOIN broadcast_send_claims c
                 ON c.broadcast_id = ? AND c.friend_id = json_extract(e.value, '$.id')
              WHERE ${RETRYABLE_CLAIM_CORE_SQL}
                AND ${ACTIVE_CLAIM_ACCOUNT_SQL}
                ${stoppedFilterSql}
                AND json_array(c.friend_id, c.state, c.error_code, c.attempt_no, c.dispatched_at, c.updated_at, c.line_account_id) = json_extract(e.value, '$.k')
           ) = ? THEN 1
           ELSE json('BULK_SCOPE_CHANGED')
         END`,
      ).bind(...activeAttemptArgs, chunkPairsJson, input.id, chunk.length),
    );
  }

  for (const chunk of chunkItems(unclaimedToStop)) {
    const chunkStopIdsJson = JSON.stringify(chunk.map((item) => item.id));
    statements.push(
      db.prepare(
        `SELECT CASE
           WHEN NOT (${activeAttemptSql}) THEN 1
           WHEN NOT EXISTS (
             SELECT 1 FROM broadcast_send_claims
              WHERE broadcast_id = ? AND friend_id IN (SELECT value FROM json_each(?))
           ) THEN 1
           ELSE json('BULK_SCOPE_CHANGED')
         END`,
      ).bind(...activeAttemptArgs, input.id, chunkStopIdsJson),
    );
  }

  for (const chunk of chunkItems(unclaimedToClaim)) {
    const chunkJson = JSON.stringify(chunk);
    statements.push(
      db.prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
         SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.a'), ?, 'claimed', NULL, NULL, NULL, ?, ?
           FROM json_each(?)
          WHERE ${activeAttemptSql}
          ON CONFLICT (broadcast_id, friend_id) DO NOTHING`,
      ).bind(input.id, nextAttemptNo, now, now, chunkJson, ...activeAttemptArgs),
    );
  }

  for (const chunk of chunkItems(unclaimedToStop)) {
    const chunkJson = JSON.stringify(chunk);
    statements.push(
      db.prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
         SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.a'), ?, 'failed', NULL, ?, 'stopped_before_dispatch', ?, ?
           FROM json_each(?)
          WHERE ${activeAttemptSql}
          ON CONFLICT (broadcast_id, friend_id) DO NOTHING`,
      ).bind(input.id, prevAttemptNo, now, now, now, chunkJson, ...activeAttemptArgs),
    );
  }

  for (const chunk of chunkItems(inactiveDb.unsentFriendIds)) {
    const chunkIdsJson = JSON.stringify(chunk);
    statements.push(
      db.prepare(
        `UPDATE broadcast_send_claims
            SET state = 'failed', attempt_no = ?, settled_at = ?, error_code = 'stopped_before_dispatch', updated_at = ?
          WHERE broadcast_id = ? AND friend_id IN (SELECT value FROM json_each(?))
            AND state = 'claimed' AND dispatched_at IS NULL
            AND ${activeAttemptSql}`,
      ).bind(prevAttemptNo, now, now, input.id, chunkIdsJson, ...activeAttemptArgs),
    );
  }

  for (const chunk of chunkItems(dbRows)) {
    const chunkIdsJson = JSON.stringify(chunk.map((row) => row.friend_id));
    statements.push(
      db.prepare(
        `UPDATE broadcast_send_claims AS c
            SET state = 'claimed', attempt_no = ?, dispatched_at = NULL, settled_at = NULL, error_code = NULL, updated_at = ?
          WHERE broadcast_id = ? AND friend_id IN (SELECT value FROM json_each(?))
            AND ${RETRYABLE_CLAIM_CORE_SQL} AND ${ACTIVE_CLAIM_ACCOUNT_SQL}
            AND ${activeAttemptSql}`,
      ).bind(nextAttemptNo, now, input.id, chunkIdsJson, ...activeAttemptArgs),
    );
  }

  statements.push(
    db.prepare(
      `SELECT CASE
         WHEN NOT (${activeAttemptSql}) THEN 1
         WHEN EXISTS (
           SELECT 1 FROM broadcast_send_claims
            WHERE broadcast_id = ? AND state = 'claimed' AND dispatched_at IS NULL AND attempt_no <> ?
         ) THEN json('OUT_OF_SCOPE_UNSENT')
         ELSE 1
       END`,
    ).bind(...activeAttemptArgs, input.id, nextAttemptNo),
    db.prepare(
      `SELECT CASE
         WHEN NOT (${activeAttemptSql}) THEN 1
         WHEN (SELECT COUNT(*) FROM broadcast_send_claims WHERE broadcast_id=? AND state='claimed' AND dispatched_at IS NULL AND attempt_no=?)<>?
         THEN json('BULK_RETRY_COUNT_CHANGED') ELSE 1 END`,
    ).bind(...activeAttemptArgs, input.id, nextAttemptNo, scope.expectedCount),
  );

  try {
    const results = await db.batch(statements);
    const attemptResult = results[0];
    const attemptNo = Number((attemptResult.results[0] as { send_attempt_no: number } | undefined)?.send_attempt_no ?? 0) || null;
    return {
      matched: true,
      conflictReason: null,
      changes: attemptNo === null ? 0 : 1,
      attemptNo,
      reopened: attemptNo === null ? 0 : scope.expectedCount,
      skippedInactiveCount: attemptNo === null ? 0 : skippedInactiveCount,
      currentCount: scope.expectedCount,
      outOfScopeUnsentCount: 0,
    };
  } catch (error) {
    if (!(error instanceof Error) || !/malformed json/i.test(error.message)) throw error;
    const [current, latestOutOfScope] = await Promise.all([
      readBroadcastRetryCandidates(db, input.id, scope.includeStopped),
      countOutOfScopeUnsentClaims(db, input.id),
    ]);
    return {
      matched: false,
      conflictReason: latestOutOfScope > 0 ? 'out_of_scope_unsent' : 'scope_changed',
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount: 0,
      currentCount: current.length,
      outOfScopeUnsentCount: latestOutOfScope,
    };
  }
}

export type UnscopedBroadcastRetryAttemptResult = {
  noTarget: boolean;
  outOfScopeUnsentCount: number;
  changes: number;
  attemptNo: number | null;
  reopened: number;
  skippedInactiveCount: number;
  currentCount: number;
};

/** 範囲指定のない従来経路の再送でも、未登録宛先の振り分けと停止店舗除外を単一のbatch取引で適用する。 */
export async function beginUnscopedBroadcastRetryAttempt(
  db: D1Database,
  input: BroadcastRetryAttemptInput,
): Promise<UnscopedBroadcastRetryAttemptResult> {
  const [currentBroadcast, outOfScopeUnsentCount, dbRows, inactiveDb, unclaimed] = await Promise.all([
    db.prepare(
      `SELECT COALESCE(lock_version, 1) AS lock_version, status, stopped_at, dedup_progress,
              COALESCE(send_attempt_no, 1) AS send_attempt_no
         FROM broadcasts WHERE id = ?`,
    ).bind(input.id).first<{
      lock_version: number;
      status: string;
      stopped_at: string | null;
      dedup_progress: string | null;
      send_attempt_no: number;
    }>(),
    countOutOfScopeUnsentClaims(db, input.id),
    readBroadcastDbRetryCandidates(db, input.id, true),
    readInactiveBroadcastDbRetryCandidates(db, input.id),
    readUnclaimedDedupRecipients(db, input.id),
  ]);

  const activeTargetCount = dbRows.length + unclaimed.active.length;
  const skippedInactiveCount = inactiveDb.totalCount + unclaimed.inactive.length;

  if (activeTargetCount === 0) {
    return {
      noTarget: true,
      outOfScopeUnsentCount: 0,
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: 0,
    };
  }
  if (outOfScopeUnsentCount > 0) {
    return {
      noTarget: false,
      outOfScopeUnsentCount,
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: activeTargetCount,
    };
  }
  const isRetryableState = currentBroadcast != null && (
    currentBroadcast.status === 'sent'
    || (currentBroadcast.status === 'sending' && currentBroadcast.stopped_at != null)
  );
  if (!currentBroadcast || Number(currentBroadcast.lock_version) !== input.expectedVersion || !isRetryableState) {
    return {
      noTarget: false,
      outOfScopeUnsentCount: 0,
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount: 0,
      currentCount: activeTargetCount,
    };
  }

  const prevAttemptNo = Number(currentBroadcast.send_attempt_no ?? 1) || 1;
  const nextAttemptNo = prevAttemptNo + 1;
  const nextLockVersion = input.expectedVersion + 1;
  const update = broadcastRetryAttemptQuery(input);
  const now = jstNow();
  const activeAttemptSql = `EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND lock_version=? AND send_attempt_no=? AND status='sending' AND stopped_at IS NULL)`;
  const activeAttemptArgs = [input.id, nextLockVersion, nextAttemptNo] as const;

  const statements: D1PreparedStatement[] = [
    db.prepare(`${update.sql} RETURNING send_attempt_no`).bind(...update.values),
  ];

  for (const chunk of chunkItems(unclaimed.active.map((row) => ({ id: row.friend_id, a: row.line_account_id })))) {
    statements.push(
      db.prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
         SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.a'), ?, 'claimed', NULL, NULL, NULL, ?, ?
           FROM json_each(?)
          WHERE ${activeAttemptSql}
          ON CONFLICT (broadcast_id, friend_id) DO NOTHING`,
      ).bind(input.id, nextAttemptNo, now, now, JSON.stringify(chunk), ...activeAttemptArgs),
    );
  }

  for (const chunk of chunkItems(unclaimed.inactive.map((row) => ({ id: row.friend_id, a: row.line_account_id })))) {
    statements.push(
      db.prepare(
        `INSERT INTO broadcast_send_claims
           (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
         SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.a'), ?, 'failed', NULL, ?, 'stopped_before_dispatch', ?, ?
           FROM json_each(?)
          WHERE ${activeAttemptSql}
          ON CONFLICT (broadcast_id, friend_id) DO NOTHING`,
      ).bind(input.id, prevAttemptNo, now, now, now, JSON.stringify(chunk), ...activeAttemptArgs),
    );
  }

  for (const chunk of chunkItems(inactiveDb.unsentFriendIds)) {
    statements.push(
      db.prepare(
        `UPDATE broadcast_send_claims
            SET state = 'failed', attempt_no = ?, settled_at = ?, error_code = 'stopped_before_dispatch', updated_at = ?
          WHERE broadcast_id = ? AND friend_id IN (SELECT value FROM json_each(?))
            AND state = 'claimed' AND dispatched_at IS NULL
            AND ${activeAttemptSql}`,
      ).bind(prevAttemptNo, now, now, input.id, JSON.stringify(chunk), ...activeAttemptArgs),
    );
  }

  for (const chunk of chunkItems(dbRows)) {
    statements.push(
      db.prepare(
        `UPDATE broadcast_send_claims AS c
            SET state = 'claimed', attempt_no = ?, dispatched_at = NULL, settled_at = NULL, error_code = NULL, updated_at = ?
          WHERE broadcast_id = ? AND friend_id IN (SELECT value FROM json_each(?))
            AND ${RETRYABLE_CLAIM_CORE_SQL} AND ${ACTIVE_CLAIM_ACCOUNT_SQL}
            AND ${activeAttemptSql}`,
      ).bind(nextAttemptNo, now, input.id, JSON.stringify(chunk.map((row) => row.friend_id)), ...activeAttemptArgs),
    );
  }

  statements.push(
    db.prepare(
      `SELECT CASE
         WHEN NOT (${activeAttemptSql}) THEN 1
         WHEN EXISTS (
           SELECT 1 FROM broadcast_send_claims
            WHERE broadcast_id = ? AND state = 'claimed' AND dispatched_at IS NULL AND attempt_no <> ?
         ) THEN json('OUT_OF_SCOPE_UNSENT')
         ELSE 1
       END`,
    ).bind(...activeAttemptArgs, input.id, nextAttemptNo),
    db.prepare(
      `SELECT COUNT(*) AS n FROM broadcast_send_claims
        WHERE broadcast_id = ? AND state = 'claimed' AND dispatched_at IS NULL AND attempt_no = ?`,
    ).bind(input.id, nextAttemptNo),
  );

  try {
    const results = await db.batch(statements);
    const attemptNo = Number((results[0].results[0] as { send_attempt_no: number } | undefined)?.send_attempt_no ?? 0) || null;
    const countRow = results[results.length - 1].results[0] as { n: number } | undefined;
    const reopened = attemptNo === null ? 0 : Number(countRow?.n ?? 0);
    return {
      noTarget: false,
      outOfScopeUnsentCount: 0,
      changes: attemptNo === null ? 0 : 1,
      attemptNo,
      reopened,
      skippedInactiveCount: attemptNo === null ? 0 : skippedInactiveCount,
      currentCount: reopened,
    };
  } catch (error) {
    if (!(error instanceof Error) || !/malformed json/i.test(error.message)) throw error;
    const [current, latestOutOfScope] = await Promise.all([
      readBroadcastRetryCandidates(db, input.id, true),
      countOutOfScopeUnsentClaims(db, input.id),
    ]);
    return {
      noTarget: current.length === 0 && latestOutOfScope === 0,
      outOfScopeUnsentCount: latestOutOfScope,
      changes: 0,
      attemptNo: null,
      reopened: 0,
      skippedInactiveCount,
      currentCount: current.length,
    };
  }
}
