import { postMileageAdjustment } from './adjustments-post.js';
import type { MileageLedgerEntry, MileageRuleRow } from './types.js';
import { matchesCondition, parseCondition } from '../segment-conditions.js';
import { dbTableExists, jstNow } from '../utils.js';
import { MileageV6Error, type MileageEarningRuleDraft } from './admin-operations.js';
import {
  grantLotCreated, grantLotWrite, guardHeld, guardProbe, LOT_PLAN_TRIES, reversedGrantLotWrite, settleReversedGrantLot, type SqlPart,
} from './reversal-lots.js';
import { walletRowScopeSql } from './wallet.js';

/** 取消の逆向きの行の持ち主（identity）の本人と、本人がいない時だけの友だち。 */
const OWNER_USER = '(SELECT user_id FROM identity)';
const OWNER_FRIEND = '(SELECT CASE WHEN user_id IS NULL THEN id END FROM identity)';

/**
 * R: 確定待ちマイルの確定・取消と、高額調整の二者承認、
 * 付与の決めごとの事前テストをまとめる。
 *
 * 台帳(mileage_ledger)は追記専用。確定は status を pending→available に
 * 進めるだけで、取消は逆向きの行を足す。どちらも理由が必須で、再送しても
 * 二重には動かない。
 */

export interface MileageAdjustmentRequestRow {
  id: string;
  line_account_id: string;
  program_id: string;
  friend_id: string;
  direction: 'increase' | 'decrease';
  amount: number;
  reason_category: string;
  reason: string;
  source_reference_id: string | null;
  expires_at: string | null;
  notify_friend: number;
  idempotency_key: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requested_by_staff_id: string;
  requested_by_staff_name: string;
  decided_by_staff_id: string | null;
  decided_by_staff_name: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  ledger_entry_id: string | null;
  created_at: string;
  updated_at: string;
}

function requireReason(reason: unknown): string {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmed) {
    throw new MileageV6Error('reason_required', '理由を入力してください', 400, 'reason');
  }
  return trimmed;
}

async function getScopedLedgerEntry(
  db: D1Database,
  entryId: string,
  lineAccountId: string,
): Promise<MileageLedgerEntry | null> {
  return db
    .prepare(
      `SELECT ml.* FROM mileage_ledger ml
         JOIN friends f ON f.id = ml.beneficiary_friend_id
        WHERE ml.id = ? AND f.line_account_id = ?`,
    )
    .bind(entryId, lineAccountId)
    .first<MileageLedgerEntry>();
}

/**
 * 確定待ちの行を利用可能へ進める。確定済みへの再送はそのまま返す。
 *
 * 確定は UPDATE のため INSERT 時の trigger が発火しない。何もしないと
 * 財布の利用可能分も付与内訳も動かない（残高だけ増える）。
 * 台帳の確定・財布の移動・内訳の作成を同じ batch で書き、再送や同時操作の
 * 負け分は今回書いた確定印に合うときだけ動かす。
 */
export async function confirmPendingMileageEntry(
  db: D1Database,
  input: {
    entryId: string;
    lineAccountId: string;
    staffId: string;
    staffName: string;
    reason: string;
    occurredAt?: string;
  },
): Promise<{ entry: MileageLedgerEntry; alreadyConfirmed: boolean }> {
  const reason = requireReason(input.reason);
  const now = input.occurredAt ?? jstNow();
  const lotsTable = await dbTableExists(db, 'mileage_grant_lots');
  for (let attempt = 0; attempt < LOT_PLAN_TRIES; attempt += 1) {
    // 確定待ちの行は、やり直すたびに読み直す。読んだ後に本人統合で台帳の持ち主が変わっていたら、
    // 台帳の確定は書かれず（持ち主が読んだ時と同じことを条件にする）、次の回で新しく読んだ持ち主で山を作る。
    // 書けなかった理由が取消済み・確定済みかは、この読み直しで確かめてから返す。
    const pending = await getScopedLedgerEntry(db, input.entryId, input.lineAccountId);
    if (!pending) {
      throw new MileageV6Error('mileage_entry_not_found', 'マイルの記録が見つかりません', 404);
    }
    if (pending.status !== 'pending') {
      if (pending.status === 'available') return { entry: pending, alreadyConfirmed: true };
      throw new MileageV6Error(
        'mileage_entry_invalid_transition',
        '取り消された記録は確定できません',
        409,
      );
    }
    const makesLot = lotsTable && grantLotCreated(pending.entry_type, 'available', pending.amount);
    // 今回だけの確定印。呼び出しごとに違う合言葉（attemptId）を台帳へ刻み、
    // 財布・内訳の書き込みはその合言葉に合うときだけ通る（原子性は batch が守る）。
    // 同じ担当・同じ時刻の同時確定でも合言葉が違うため、負け分の batch は
    // 台帳の更新（0件）と財布・内訳の書き込み（合言葉不一致）を両方落とす。
    // 同じ印（担当・時刻）だけでは勝者と負け分を見分けられず、
    // 負け分も財布を動かして残高と内訳がずれていた。
    const attemptId = crypto.randomUUID();
    const confirmMarkerSql = `EXISTS (
      SELECT 1 FROM mileage_ledger
       WHERE id = ?
         AND status = 'available'
         AND json_extract(metadata, '$.confirmedByStaffId') = ?
         AND json_extract(metadata, '$.confirmedAt') = ?
         AND json_extract(metadata, '$.confirmedAttemptId') = ?
    )`;
    // 確定で作る付与の山は、その人に引けなかった分が残っていれば、その分を先に埋めた残りだけにする（付与の入口の共通の書き換え）。
    // 読んだ後に引けなかった分の行や友だちの結び付きが動いていたら、確定も書かずに読み直す。
    // 同じ確定待ちを同時に確定した時は山を共有するので、山と印の書き換えはこの呼び出しの確定印がある時だけ動かす。
    const lots = makesLot
      ? await grantLotWrite(db, {
        lotId: pending.id, programId: pending.program_id, amount: pending.amount,
        beneficiaryUserId: pending.beneficiary_user_id, beneficiaryFriendId: pending.beneficiary_friend_id,
        won: { sql: confirmMarkerSql, binds: [input.entryId, input.staffId, now, attemptId] },
      })
      : { guard: { sql: '1 = 1', binds: [] as unknown[] }, statements: [] as D1PreparedStatement[] };
    const statements: D1PreparedStatement[] = [
      db.prepare(
        `UPDATE mileage_ledger
            SET status = 'available',
                metadata = json_set(COALESCE(metadata, '{}'),
                  '$.confirmedByStaffId', ?,
                  '$.confirmedByStaffName', ?,
                  '$.confirmedReason', ?,
                  '$.confirmedAt', ?,
                  '$.confirmedAttemptId', ?)
          WHERE id = ? AND status = 'pending' AND beneficiary_user_id IS ? AND ${lots.guard.sql}`,
      ).bind(input.staffId, input.staffName, reason, now, attemptId, input.entryId, pending.beneficiary_user_id, ...lots.guard.binds),
    ];
    if (await dbTableExists(db, 'mileage_wallets')) {
      statements.push(
        db.prepare(
          `INSERT INTO mileage_wallets
             (program_id, beneficiary_key, beneficiary_user_id, beneficiary_friend_id,
              available, pending, version, updated_at)
           SELECT ?, CASE
                WHEN COALESCE(?, f.user_id) IS NOT NULL
                THEN 'user:' || COALESCE(?, f.user_id)
                ELSE 'friend:' || ?
              END,
              COALESCE(?, f.user_id),
              CASE WHEN COALESCE(?, f.user_id) IS NULL THEN ? ELSE NULL END,
              ?, ?, 1, ?
             FROM (SELECT 1) seed
             LEFT JOIN friends f ON f.id = ?
            WHERE ${confirmMarkerSql}
           ON CONFLICT(program_id, beneficiary_key) DO UPDATE SET
             available = mileage_wallets.available + excluded.available,
             pending = mileage_wallets.pending + excluded.pending,
             version = mileage_wallets.version + 1,
             updated_at = excluded.updated_at`,
        ).bind(
          pending.program_id,
          pending.beneficiary_user_id,
          pending.beneficiary_user_id,
          pending.beneficiary_friend_id,
          pending.beneficiary_user_id,
          pending.beneficiary_user_id,
          pending.beneficiary_friend_id,
          pending.amount,
          -pending.amount,
          now,
          pending.beneficiary_friend_id,
          input.entryId,
          input.staffId,
          now,
          attemptId,
        ),
      );
    }
    if (makesLot) {
      statements.push(
        db.prepare(
          `INSERT OR IGNORE INTO mileage_grant_lots
             (ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount,
              available_at, expires_at, status, created_at)
           SELECT ?, ?,
                  CASE
                    WHEN COALESCE(?, f.user_id) IS NOT NULL
                    THEN 'user:' || COALESCE(?, f.user_id)
                    ELSE 'friend:' || ?
                  END,
                  ?, ?, ?,
                  json_extract(?, '$.expiresAt'),
                  'available', ?
             FROM (SELECT 1) seed
             LEFT JOIN friends f ON f.id = ?
            WHERE ${confirmMarkerSql}`,
        ).bind(
          pending.id,
          pending.program_id,
          pending.beneficiary_user_id,
          pending.beneficiary_user_id,
          pending.beneficiary_friend_id,
          pending.amount,
          pending.amount,
          pending.occurred_at,
          pending.metadata,
          pending.created_at,
          pending.beneficiary_friend_id,
          input.entryId,
          input.staffId,
          now,
          attemptId,
        ),
      );
    }
    statements.push(...lots.statements);
    const batchResults = (await db.batch(statements)) as Array<{
      meta?: { changes?: unknown };
    }>;
    const ledgerChanges = Number(batchResults[0]?.meta?.changes ?? 0);
    if (ledgerChanges > 0) {
      const entry = await getScopedLedgerEntry(db, input.entryId, input.lineAccountId);
      if (!entry) {
        throw new MileageV6Error('mileage_entry_not_found', 'マイルの記録が見つかりません', 404);
      }
      return { entry, alreadyConfirmed: false };
    }
    // 書けなかった。取消済み・確定済みなら次の読み直しでその理由で返し、確定待ちのままならやり直す。
  }
  throw new MileageV6Error(
    'mileage_lots_busy',
    'マイルの残りが同時に動いたため確定できませんでした。もう一度お試しください',
    409,
  );
}

/**
 * 確定待ちの取消と、利用可能分の取消。
 *
 * - pending: 行自体を void にし、同じ額の逆向きの記録(status=void)を足す。
 *   利用可能分は動かさず、財布の確定待ちから同じ額を引く。
 * - available: 元の行は更新・削除せず、逆向きの記録(status=available)を足す。
 *   残高を下回る取消は受け付けない。
 * - void: 再送とみなして既存の逆向き行を返す。
 */
/**
 * 取消済みの付与の山を閉じ、使われていた分はほかの山から引き直す（紹介成果の却下と同じ）。
 * 交換の内訳は山から選ぶため、台帳の取消だけでは取消済みの山が使われてしまう。済んでいれば何もしない。
 */
async function voidGrantLotForEntry(db: D1Database, entryId: string): Promise<void> {
  await settleReversedGrantLot(db, entryId);
}

export async function voidMileageLedgerEntry(
  db: D1Database,
  input: {
    entryId: string;
    lineAccountId: string;
    staffId: string;
    staffName: string;
    reason: string;
    occurredAt?: string;
  },
): Promise<{ entry: MileageLedgerEntry; reversalEntryId: string; replayed: boolean }> {
  const reason = requireReason(input.reason);
  const now = input.occurredAt ?? jstNow();
  const entry = await getScopedLedgerEntry(db, input.entryId, input.lineAccountId);
  if (!entry) {
    throw new MileageV6Error('mileage_entry_not_found', 'マイルの記録が見つかりません', 404);
  }

  const idempotencyKey = `void:${entry.id}`;
  const existingReversal = await db
    .prepare(`SELECT id FROM mileage_ledger WHERE idempotency_key = ?`)
    .bind(idempotencyKey)
    .first<{ id: string }>();
  if (existingReversal) {
    // 再送時も内訳を無効化し直す（冪等で二重の影響なし）。
    // 初回が落ちた後に残った使用可能ロットをここで閉じる。
    await voidGrantLotForEntry(db, entry.id);
    return { entry, reversalEntryId: existingReversal.id, replayed: true };
  }

  const reversalMetadata = JSON.stringify({
    voidedByStaffId: input.staffId,
    voidedByStaffName: input.staffName,
    voidReason: reason,
    voidedAt: now,
  });
  const reversalId = crypto.randomUUID();

  if (entry.status === 'pending') {
    // 台帳・逆向きの履歴・財布を同じ batch で確定する。
    // 呼び出し固有の印で、同時取消の負け分が財布を動かすのを防ぐ。
    const attemptId = crypto.randomUUID();
    const markerSql = `EXISTS (
      SELECT 1 FROM mileage_ledger
       WHERE id = ? AND status = 'void'
         AND json_extract(metadata, '$.voidAttemptId') = ?
    )`;
    const statements = [
      db.prepare(
        `UPDATE mileage_ledger
            SET status = 'void',
                metadata = json_set(COALESCE(metadata, '{}'),
                  '$.voidedByStaffId', ?, '$.voidedByStaffName', ?,
                  '$.voidReason', ?, '$.voidedAt', ?, '$.voidAttemptId', ?)
          WHERE id = ? AND status = 'pending'`,
      ).bind(input.staffId, input.staffName, reason, now, attemptId, entry.id),
      db.prepare(
        `INSERT OR IGNORE INTO mileage_ledger
           (id, program_id, beneficiary_user_id, beneficiary_friend_id,
            engagement_event_id, mileage_rule_id, entry_type, status, amount, reason, source,
            source_event_id, idempotency_key, reverses_entry_id, metadata,
            occurred_at, created_at)
         SELECT ?, ?, ?, ?, ?, ?, 'reversal', 'void', ?, ?, 'admin_void',
                NULL, ?, ?, ?, ?, ? WHERE ${markerSql}`,
      ).bind(
        reversalId, entry.program_id, entry.beneficiary_user_id, entry.beneficiary_friend_id,
        entry.engagement_event_id, entry.mileage_rule_id, -entry.amount, `取消: ${reason}`,
        idempotencyKey, entry.id, reversalMetadata, now, now, entry.id, attemptId,
      ),
    ];
    if (await dbTableExists(db, 'mileage_wallets')) {
      statements.push(db.prepare(
        `UPDATE mileage_wallets
            SET pending = pending - ?, version = version + 1, updated_at = ?
          WHERE program_id = ?
            AND beneficiary_key = (
              SELECT CASE
                WHEN COALESCE(?, f.user_id) IS NOT NULL THEN 'user:' || COALESCE(?, f.user_id)
                ELSE 'friend:' || ? END
              FROM (SELECT 1) seed LEFT JOIN friends f ON f.id = ?
            )
            AND ${markerSql}`,
      ).bind(entry.amount, now, entry.program_id,
        entry.beneficiary_user_id, entry.beneficiary_user_id, entry.beneficiary_friend_id,
        entry.beneficiary_friend_id, entry.id, attemptId));
    }
    const results = await db.batch(statements);
    const reversal = await db.prepare(
      `SELECT id FROM mileage_ledger WHERE idempotency_key = ?`,
    ).bind(idempotencyKey).first<{ id: string }>();
    if (!reversal) {
      throw new MileageV6Error(
        'mileage_entry_invalid_transition',
        '記録の状態が変わりました。読み直してください',
        409,
      );
    }
    return {
      entry: { ...entry, status: 'void' },
      reversalEntryId: reversal.id,
      replayed: Number(results[0].meta.changes ?? 0) === 0,
    };
  }

  if (entry.status === 'available' && entry.amount > 0) {
    // 利用可能分の取消: 元の行は残し、逆向き行を残高を守りながら足す。
    // 付与の山を閉じて使われていた分を引き直す書き換えも同じ batch に入れ、読んだ後に山が動いていたら
    // 逆向きの行も山も書かずに読み直す。上限まで組み直しても書けなければ、何も書かずに失敗を返す。
    // 逆向きの行の持ち主は、閉じる山の持ち主（山が無ければ付与の行の持ち主、それも無ければ友だちのいまの結び付き）。
    // 結び直しの後も、付与と同じ人の台帳から引く。残高もその人の財布（財布の数え方と同じ式）だけで確かめ、
    // ほかの人の行を足さない。失効分を除いた残高が足りなければ断る。
    const insert = (lots: SqlPart | null, ownerUserId: string | null) => db
      .prepare(
        `WITH identity AS (
           SELECT id, COALESCE(?, user_id) AS user_id FROM friends WHERE id = ? AND line_account_id = ?
         ), wallet AS (
           SELECT COALESCE(SUM(CASE WHEN ml.status = 'available' THEN ml.amount ELSE 0 END), 0) - COALESCE((SELECT SUM(l.remaining_amount) FROM mileage_grant_lots l WHERE l.program_id = ? AND l.beneficiary_key = CASE WHEN ${OWNER_USER} IS NULL THEN 'friend:' || ${OWNER_FRIEND} ELSE 'user:' || ${OWNER_USER} END AND l.status = 'available' AND l.expires_at IS NOT NULL AND (julianday(l.expires_at) IS NULL OR julianday(l.expires_at) <= julianday(?))), 0) AS available
             FROM mileage_ledger ml
            WHERE ml.program_id = ?
              AND ${walletRowScopeSql('ml', OWNER_USER, OWNER_FRIEND)}
         )
         INSERT INTO mileage_ledger
           (id, program_id, beneficiary_user_id, beneficiary_friend_id,
            engagement_event_id, mileage_rule_id, entry_type, status, amount, reason, source,
            source_event_id, idempotency_key, reverses_entry_id, metadata,
            occurred_at, created_at)
         SELECT ?, ?, identity.user_id, identity.id,
                ?, ?, 'reversal', 'available', ?, ?, 'admin_void',
                NULL, ?, ?,
                json_set(?, '$.balanceBefore', wallet.available,
                            '$.balanceAfter', wallet.available - ( ? - COALESCE((SELECT remaining_amount FROM mileage_grant_lots WHERE ledger_entry_id = ? AND expires_at IS NOT NULL AND (julianday(expires_at) IS NULL OR julianday(expires_at) <= julianday(?))), 0))),
                ?, ?
           FROM identity CROSS JOIN wallet
          WHERE wallet.available - ( ? - COALESCE((SELECT remaining_amount FROM mileage_grant_lots WHERE ledger_entry_id = ? AND expires_at IS NOT NULL AND (julianday(expires_at) IS NULL OR julianday(expires_at) <= julianday(?))), 0)) >= 0
            AND NOT EXISTS (SELECT 1 FROM mileage_ledger WHERE idempotency_key = ?)
            ${lots ? `AND ${lots.sql}` : ''}`,
      )
      .bind(
        ownerUserId,
        entry.beneficiary_friend_id,
        input.lineAccountId,
        entry.program_id,
        now,
        entry.program_id,
        reversalId,
        entry.program_id,
        entry.engagement_event_id,
        entry.mileage_rule_id,
        -entry.amount,
        `取消: ${reason}`,
        idempotencyKey,
        entry.id,
        reversalMetadata,
        entry.amount,
        entry.id,
        now,
        now,
        now,
        entry.amount,
        entry.id,
        now,
        idempotencyKey,
        ...(lots?.binds ?? []),
      );
    for (let attempt = 0; attempt < LOT_PLAN_TRIES; attempt += 1) {
      const lots = await reversedGrantLotWrite(db, entry.id, { sql: 'idempotency_key = ?', binds: [idempotencyKey] });
      // 山の計画の guard は同じ batch の先頭で読み、書いた時に合っていたかを見分ける。
      const results = lots
        ? await db.batch([guardProbe(db, lots.guard), insert(lots.guard, lots.ownerUserId), ...lots.statements])
        : [null, await insert(null, entry.beneficiary_user_id ?? null).run()];
      if (Number(results[1]?.meta?.changes ?? 0) > 0) {
        return { entry, reversalEntryId: reversalId, replayed: false };
      }
      const raced = await db
        .prepare(`SELECT id FROM mileage_ledger WHERE idempotency_key = ?`)
        .bind(idempotencyKey)
        .first<{ id: string }>();
      if (raced) {
        await voidGrantLotForEntry(db, entry.id);
        return { entry, reversalEntryId: raced.id, replayed: true };
      }
      // 書いた時に山の計画が合っていたのに書けなかった時だけ、残高が足りなかったと決める。合っていなければやり直す。
      if (!lots || guardHeld(results[0])) {
        throw new MileageV6Error(
          'insufficient_balance',
          '利用可能な残高が足りないため取消できません',
          409,
        );
      }
    }
    throw new MileageV6Error(
      'mileage_lots_busy',
      'マイルの残りが同時に動いたため取り消せませんでした。もう一度お試しください',
      409,
    );
  }

  if (entry.status === 'void') {
    return { entry, reversalEntryId: '', replayed: true };
  }
  throw new MileageV6Error(
    'mileage_entry_invalid_transition',
    'この記録は取消できません',
    409,
  );
}

/* ───────── 高額調整の二者承認 ───────── */

export async function createMileageAdjustmentApprovalRequest(
  db: D1Database,
  input: {
    lineAccountId: string;
    friendId: string;
    direction: 'increase' | 'decrease';
    amount: number;
    reasonCategory: string;
    reason: string;
    sourceReferenceId?: string | null;
    expiresAt?: string | null;
    notifyFriend?: boolean;
    idempotencyKey: string;
    staffId: string;
    staffName: string;
  },
): Promise<{ request: MileageAdjustmentRequestRow; replayed: boolean }> {
  const now = jstNow();
  const id = crypto.randomUUID();
  const write = await db
    .prepare(
      `INSERT OR IGNORE INTO mileage_adjustment_approval_requests
         (id, line_account_id, friend_id, direction, amount, reason_category, reason,
          source_reference_id, expires_at, notify_friend, idempotency_key, status,
          requested_by_staff_id, requested_by_staff_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.lineAccountId,
      input.friendId,
      input.direction,
      input.amount,
      input.reasonCategory,
      input.reason,
      input.sourceReferenceId ?? null,
      input.expiresAt ?? null,
      input.notifyFriend ? 1 : 0,
      input.idempotencyKey,
      input.staffId,
      input.staffName,
      now,
      now,
    )
    .run();
  const request = write.meta.changes > 0
    ? await getMileageAdjustmentApprovalRequest(db, id)
    : await db
        .prepare(
          `SELECT * FROM mileage_adjustment_approval_requests
            WHERE line_account_id = ? AND idempotency_key = ?`,
        )
        .bind(input.lineAccountId, input.idempotencyKey)
        .first<MileageAdjustmentRequestRow>();
  if (!request) {
    throw new MileageV6Error('approval_request_failed', '承認の依頼に失敗しました', 500);
  }
  /*
   * 同じ Idempotency-Key で別の内容が来た場合は、古い依頼をそのまま
   * 返さず 409 にする。再送は内容が一致したときだけ同じ依頼を返す。
   */
  if (write.meta.changes === 0) {
    const sameRequest = request.friend_id === input.friendId
      && request.direction === input.direction
      && Number(request.amount) === input.amount
      && request.reason_category === input.reasonCategory
      && request.reason === input.reason
      && (request.source_reference_id ?? null) === (input.sourceReferenceId ?? null)
      && (request.expires_at ?? null) === (input.expiresAt ?? null)
      && (request.notify_friend === 1) === (input.notifyFriend === true);
    if (!sameRequest) {
      throw new MileageV6Error(
        'idempotency_conflict',
        '同じIdempotency-Keyが別の内容で使われています',
        409,
      );
    }
    return { request, replayed: true };
  }
  await appendApprovalEvent(db, request.id, input.staffId, 'requested', input.reason);
  return { request, replayed: false };
}

async function appendApprovalEvent(
  db: D1Database,
  requestId: string,
  actorStaffId: string,
  action: 'requested' | 'approved' | 'rejected' | 'cancelled',
  reason: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO mileage_adjustment_approval_events
         (id, request_id, actor_staff_id, action, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), requestId, actorStaffId, action, reason, jstNow())
    .run();
}

export async function getMileageAdjustmentApprovalRequest(
  db: D1Database,
  id: string,
): Promise<MileageAdjustmentRequestRow | null> {
  return db
    .prepare(`SELECT * FROM mileage_adjustment_approval_requests WHERE id = ?`)
    .bind(id)
    .first<MileageAdjustmentRequestRow>();
}

export async function listMileageAdjustmentApprovalRequests(
  db: D1Database,
  input: { lineAccountId: string; status?: 'pending' | 'approved' | 'rejected' | 'cancelled' },
): Promise<MileageAdjustmentRequestRow[]> {
  const statusFilter = input.status ? 'AND r.status = ?' : '';
  const params: (string | number)[] = input.status
    ? [input.lineAccountId, input.status]
    : [input.lineAccountId];
  const result = await db
    .prepare(
      `SELECT r.*, f.display_name AS friend_display_name
         FROM mileage_adjustment_approval_requests r
         LEFT JOIN friends f ON f.id = r.friend_id
        WHERE r.line_account_id = ? ${statusFilter}
        ORDER BY r.created_at DESC
        LIMIT 100`,
    )
    .bind(...params)
    .all<MileageAdjustmentRequestRow & { friend_display_name: string | null }>();
  return result.results;
}

async function decideMileageAdjustmentRequest(
  db: D1Database,
  input: {
    requestId: string;
    staffId: string;
    staffName: string;
    action: 'approved' | 'rejected' | 'cancelled';
    decisionReason: string | null;
    /** 承認実行時だけ渡す。台帳への記録ID。 */
    ledgerEntryId?: string | null;
  },
): Promise<MileageAdjustmentRequestRow> {
  const now = jstNow();
  const claimed = await db
    .prepare(
      `UPDATE mileage_adjustment_approval_requests
          SET status = ?, decided_by_staff_id = ?, decided_by_staff_name = ?,
              decided_at = ?, decision_reason = ?, ledger_entry_id = ?,
              updated_at = ?
        WHERE id = ? AND status = 'pending'`,
    )
    .bind(
      input.action,
      input.staffId,
      input.staffName,
      now,
      input.decisionReason,
      input.ledgerEntryId ?? null,
      now,
      input.requestId,
    )
    .run();
  const request = await getMileageAdjustmentApprovalRequest(db, input.requestId);
  if (!request) {
    throw new MileageV6Error('approval_request_not_found', '承認の依頼が見つかりません', 404);
  }
  if (claimed.meta.changes === 0) {
    throw new MileageV6Error(
      'approval_request_not_pending',
      'この依頼はすでに処理されています',
      409,
    );
  }
  return request;
}

function assertDifferentApprover(
  request: MileageAdjustmentRequestRow,
  staffId: string,
): void {
  if (request.requested_by_staff_id === staffId) {
    throw new MileageV6Error(
      'approval_self_not_allowed',
      '依頼した人とは別のオーナーが承認してください',
      403,
    );
  }
}

/** 承認して調整を実行する。台帳と依頼票の確定を同じ batch で書く。 */
export async function approveMileageAdjustmentRequest(
  db: D1Database,
  input: {
    requestId: string;
    lineAccountId: string;
    staffId: string;
    staffName: string;
    decisionReason?: string | null;
  },
): Promise<{ request: MileageAdjustmentRequestRow; entry: MileageLedgerEntry }> {
  const request = await getMileageAdjustmentApprovalRequest(db, input.requestId);
  if (!request || request.line_account_id !== input.lineAccountId) {
    throw new MileageV6Error('approval_request_not_found', '承認の依頼が見つかりません', 404);
  }
  if (request.status !== 'pending') {
    throw new MileageV6Error('approval_request_not_pending', 'この依頼はすでに処理されています', 409);
  }
  assertDifferentApprover(request, input.staffId);

  const approvalEventId = crypto.randomUUID();
  const signedAmount = request.direction === 'decrease' ? -request.amount : request.amount;
  const result = await postMileageAdjustment(db, {
    friendId: request.friend_id,
    amount: signedAmount,
    reason: request.reason,
    reasonCategory: request.reason_category,
    sourceReferenceId: request.source_reference_id,
    idempotencyKey: request.idempotency_key,
    executedByStaffId: input.staffId,
    executedByStaffName: input.staffName,
    lineAccountId: request.line_account_id,
    expiresAt: request.expires_at,
    notifyFriend: request.notify_friend === 1,
  }, {
    assertPending: async () => {
      const current = await getMileageAdjustmentApprovalRequest(db, request.id);
      if (!current || current.status !== 'pending') {
        throw new MileageV6Error('approval_request_not_pending', 'この依頼はすでに処理されています', 409);
      }
    },
    guard: { sql: "EXISTS (SELECT 1 FROM mileage_adjustment_approval_requests WHERE id = ? AND status = 'pending')", binds: [request.id] },
    afterWrite: (entryId) => [db.prepare(
      `INSERT INTO mileage_adjustment_approval_events(id,request_id,actor_staff_id,action,reason,created_at)
       SELECT ?,?,?,'approved',?,? WHERE EXISTS(SELECT 1 FROM mileage_adjustment_approval_requests WHERE id=? AND status='pending')
       AND EXISTS(SELECT 1 FROM mileage_ledger WHERE id=?)`,
    ).bind(approvalEventId,request.id,input.staffId,input.decisionReason ?? null,jstNow(),request.id,entryId), db.prepare(
      `UPDATE mileage_adjustment_approval_requests SET status = 'approved', decided_by_staff_id = ?, decided_by_staff_name = ?,
        decision_reason = ?, decided_at = ?, ledger_entry_id = ?, updated_at = ?
        WHERE id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM mileage_ledger WHERE id = ?)`,
    ).bind(input.staffId, input.staffName, input.decisionReason ?? null, jstNow(), entryId, jstNow(), request.id, entryId)],
  }).catch(async (error: unknown) => {
    // マイルの残りが同時に動き続けて書けなかった（何も書いていない）。確定・取消と同じ形で、もう一度の操作を案内する。
    if (error instanceof Error && error.message === 'MILEAGE_LOTS_BUSY') {
      const current = await getMileageAdjustmentApprovalRequest(db, request.id);
      if (!current || current.status !== 'pending') {
        throw new MileageV6Error('approval_request_not_pending', 'この依頼はすでに処理されています', 409);
      }
      throw new MileageV6Error('mileage_lots_busy', 'マイルの残りが同時に動いたため承認できませんでした。もう一度お試しください', 409);
    }
    throw error;
  });

  const won = await db.prepare('SELECT id FROM mileage_adjustment_approval_events WHERE id=?').bind(approvalEventId).first();
  const decided = await getMileageAdjustmentApprovalRequest(db, request.id);
  if (!won || !decided || decided.status !== 'approved' || decided.ledger_entry_id !== result.entry.id || decided.decided_by_staff_id !== input.staffId) {
    throw new MileageV6Error('approval_request_not_pending', 'この依頼はすでに処理されています', 409);
  }
  return { request: decided, entry: result.entry };
}

export async function rejectMileageAdjustmentRequest(
  db: D1Database,
  input: {
    requestId: string;
    lineAccountId: string;
    staffId: string;
    staffName: string;
    decisionReason?: string | null;
  },
): Promise<MileageAdjustmentRequestRow> {
  const request = await getMileageAdjustmentApprovalRequest(db, input.requestId);
  if (!request || request.line_account_id !== input.lineAccountId) {
    throw new MileageV6Error('approval_request_not_found', '承認の依頼が見つかりません', 404);
  }
  assertDifferentApprover(request, input.staffId);
  const decided = await decideMileageAdjustmentRequest(db, {
    requestId: request.id,
    staffId: input.staffId,
    staffName: input.staffName,
    action: 'rejected',
    decisionReason: input.decisionReason ?? null,
  });
  await appendApprovalEvent(db, request.id, input.staffId, 'rejected', input.decisionReason ?? null);
  return decided;
}

/** 依頼した本人が取り下げる。 */
export async function cancelMileageAdjustmentRequest(
  db: D1Database,
  input: { requestId: string; lineAccountId: string; staffId: string },
): Promise<MileageAdjustmentRequestRow> {
  const request = await getMileageAdjustmentApprovalRequest(db, input.requestId);
  if (!request || request.line_account_id !== input.lineAccountId) {
    throw new MileageV6Error('approval_request_not_found', '承認の依頼が見つかりません', 404);
  }
  if (request.requested_by_staff_id !== input.staffId) {
    throw new MileageV6Error(
      'approval_cancel_not_allowed',
      '依頼した人だけが取り下げられます',
      403,
    );
  }
  const decided = await decideMileageAdjustmentRequest(db, {
    requestId: request.id,
    staffId: input.staffId,
    staffName: request.requested_by_staff_name,
    action: 'cancelled',
    decisionReason: null,
  });
  await appendApprovalEvent(db, request.id, input.staffId, 'cancelled', null);
  return decided;
}

/* ───────── 付与の決めごとの事前テスト ───────── */

export interface MileageRuleTestResult {
  /** 直近30日で条件に合うイベントの件数 */
  matchedEvents: number;
  /** 対象になる友だちの人数（対象条件の絞り込み後） */
  matchedFriends: number;
  /** 付与見込みの合計（倍率は計算に入れず基礎値で見る） */
  estimatedTotalMiles: number;
  /** 1人あたりの最大付与見込み */
  maxPerFriend: number;
  /** 同じきっかけで動いている既存ルールの名前 */
  overlappingRuleNames: string[];
  /** 付与状態（すぐ使える or 確定待ち） */
  initialStatus: 'available' | 'pending';
  /** 失効がある場合の失効日の例 */
  expirationExampleAt: string | null;
}

/**
 * 決めごとの内容を実データに当てはめて見る。台帳・キューには何も書かない。
 * 直近30日のイベントを対象に、何人に・合計いくら付きそうかを返す。
 */
export async function testMileageEarningRuleDraft(
  db: D1Database,
  input: {
    lineAccountId: string;
    draft: MileageEarningRuleDraft;
    now?: string;
  },
): Promise<MileageRuleTestResult> {
  const { draft } = input;
  const now = input.now ?? new Date().toISOString();
  const since = new Date(Date.parse(now) - 30 * 24 * 60 * 60 * 1000).toISOString();

  const events = await db
    .prepare(
      `SELECT ee.actor_friend_id AS friend_id, COUNT(*) AS event_count
         FROM engagement_events ee
         JOIN friends f ON f.id = ee.actor_friend_id
        WHERE f.line_account_id = ?
          AND ee.event_type = ?
          AND (? IS NULL OR ee.source = ?)
          AND julianday(ee.occurred_at) >= julianday(?)
          AND julianday(ee.occurred_at) <= julianday(?)
          AND ee.actor_friend_id IS NOT NULL
        GROUP BY ee.actor_friend_id
        LIMIT 500`,
    )
    .bind(input.lineAccountId, draft.eventType, draft.source, draft.source ?? '', since, now)
    .all<{ friend_id: string; event_count: number }>();

  // 対象条件の絞り込みは1人ずつ評価する。上限500人で打ち切り、それを超える
  // 規模でも動作が重くならないようにしている。
  const parsedCondition = draft.targetConditions
    ? parseCondition(JSON.stringify(draft.targetConditions))
    : null;
  let matchedFriends = 0;
  let matchedEvents = 0;
  let maxCount = 0;
  for (const row of events.results) {
    if (parsedCondition) {
      let eligible = false;
      try {
        eligible = await matchesCondition(db, row.friend_id, parsedCondition);
      } catch {
        eligible = false;
      }
      if (!eligible) continue;
    }
    matchedFriends += 1;
    matchedEvents += row.event_count;
    if (row.event_count > maxCount) maxCount = row.event_count;
  }

  const overlapping = await db
    .prepare(
      `SELECT name FROM mileage_rules
        WHERE program_id = 'default'
          AND event_type = ?
          AND is_active = 1
          AND (line_account_id IS NULL OR line_account_id = ?)
        ORDER BY created_at ASC
        LIMIT 20`,
    )
    .bind(draft.eventType, input.lineAccountId)
    .all<{ name: string }>();

  return {
    matchedEvents,
    matchedFriends,
    estimatedTotalMiles: matchedEvents * draft.amount,
    maxPerFriend: maxCount * draft.amount,
    overlappingRuleNames: overlapping.results.map((row) => row.name),
    initialStatus: draft.initialStatus,
    expirationExampleAt: draft.expiresAfterDays
      ? new Date(Date.parse(now) + draft.expiresAfterDays * 24 * 60 * 60 * 1000).toISOString()
      : null,
  };
}
