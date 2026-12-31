import { dbTableExists, jstNow } from '../utils.js';
import { type MileageLedgerEntry, type MileageAdjustmentResult, type PostMileageAdjustmentInput, type AdjustmentLotConsumption } from './types.js';
import { DEFAULT_MILEAGE_PROGRAM_ID, ensureBuiltInProgram } from './program.js';
import { FRIEND_WALLET_SCOPE_SQL, friendWalletScopeBinds, mileageDisplayAvailableBinds, mileageDisplayAvailableSql } from './wallet.js';
import { grantLotWrite, LOT_PLAN_TRIES, writeWithLotPlan, type SqlPart } from './reversal-lots.js';
import { buildAdjustmentFingerprint, adjustmentResult, repairAdjustmentLotShortfall, MileageAdjustmentError, adjustmentLotSpendOrderSql } from './adjustments-lots.js';


export async function postMileageAdjustment(
  db: D1Database,
  input: PostMileageAdjustmentInput,
  approval?: { guard: SqlPart; afterWrite: (entryId: string) => D1PreparedStatement[]; assertPending: () => Promise<void> },
): Promise<MileageAdjustmentResult> {
  if (!Number.isInteger(input.amount) || input.amount === 0) {
    throw new Error('Mileage adjustment amount must be a non-zero integer');
  }
  const programId = input.programId ?? DEFAULT_MILEAGE_PROGRAM_ID;
  await ensureBuiltInProgram(db, programId);

  const fingerprint = buildAdjustmentFingerprint(input);
  const existing = await db
    .prepare(`SELECT * FROM mileage_ledger WHERE program_id = ? AND idempotency_key = ?`)
    .bind(programId, input.idempotencyKey)
    .first<MileageLedgerEntry>();
  if (existing) {
    const result = adjustmentResult(existing, fingerprint, true);
    if (approval) {
      await approval.assertPending();
      await db.batch(approval.afterWrite(existing.id));
    }
    // 初回の取り直し batch が落ちた再送は、ここで残りを取り直す。
    // 台帳・残高には触らない。印と残高超過の上限で二重消費しない。
    if (input.amount < 0) {
      await repairAdjustmentLotShortfall(db, existing, -input.amount);
    }
    return result;
  }

  const friend = await db
    .prepare(`SELECT id, user_id FROM friends WHERE id = ? AND line_account_id = ?`)
    .bind(input.friendId, input.lineAccountId)
    .first<{ id: string; user_id: string | null }>();
  if (!friend) throw new MileageAdjustmentError('friend_not_found');

  const id = crypto.randomUUID();
  const now = input.occurredAt ?? jstNow();
  const baseMetadata = JSON.stringify({
    adjustmentFingerprint: fingerprint,
    reasonCategory: input.reasonCategory,
    sourceReferenceId: input.sourceReferenceId ?? null,
    lineAccountId: input.lineAccountId,
    executedByStaffId: input.executedByStaffId,
    executedByStaffName: input.executedByStaffName,
    expiresAt: input.expiresAt ?? null,
    // 通知記録の作成自体が落ちたとき、あとから「通知だけ」を再送
    // できるよう、依頼されたかどうかを台帳へ残す。
    notifyFriend: input.notifyFriend === true,
  });

  // 調整の前後の残高は、画面に出す残高と同じ数え方（台帳の使える合計 − 期限切れ・期限が読めない山の残り）で残す。
  const lotsTable = await dbTableExists(db, 'mileage_grant_lots');
  const shownSql = lotsTable ? mileageDisplayAvailableSql() : '(SELECT available FROM wallet)';
  const shownBinds = lotsTable ? mileageDisplayAvailableBinds(input.friendId, programId, now) : [];
  const insertAdjustment = (also?: SqlPart, metadata = baseMetadata) => db.prepare(
      `WITH identity AS (
         SELECT id, user_id FROM friends WHERE id = ? AND line_account_id = ?
       ), wallet AS (
         SELECT COALESCE(SUM(CASE WHEN ml.status = 'available' THEN ml.amount ELSE 0 END), 0) AS available
           FROM mileage_ledger ml
          WHERE ml.program_id = ?
            AND ${FRIEND_WALLET_SCOPE_SQL}
       ), shown AS (
         SELECT ${shownSql} AS available
       )
       INSERT OR IGNORE INTO mileage_ledger
         (id, program_id, beneficiary_user_id, beneficiary_friend_id,
          engagement_event_id, mileage_rule_id, entry_type, status, amount, reason, source,
          source_event_id, idempotency_key, reverses_entry_id, metadata,
          occurred_at, created_at)
       SELECT ?, ?, identity.user_id, identity.id,
              NULL, NULL, 'adjustment', 'available', ?, ?, 'admin_adjustment',
              NULL, ?, NULL,
              json_set(?, '$.balanceBefore', shown.available,
                          '$.balanceAfter', shown.available + ?),
              ?, ?
         FROM identity CROSS JOIN wallet CROSS JOIN shown
        WHERE (? > 0 OR wallet.available + ? >= 0)${also ? ` AND ${also.sql}` : ''}${approval ? ` AND ${approval.guard.sql}` : ''}`,
    ).bind(
      input.friendId,
      input.lineAccountId,
      programId,
      ...friendWalletScopeBinds(input.friendId),
      ...shownBinds,
      id,
      programId,
      input.amount,
      input.reason,
      input.idempotencyKey,
      metadata,
      input.amount,
      now,
      now,
      input.amount,
      input.amount,
      ...(also?.binds ?? []),
      ...(approval?.guard.binds ?? []),
    );
  if (input.amount > 0) {
    // 足す調整の山は、その人に引けなかった分が残っていれば、その分を先に埋めた残りだけにする（付与の入口の共通の書き換え）。
    const findOwn = () => db.prepare(`SELECT id FROM mileage_ledger WHERE program_id = ? AND idempotency_key = ?`)
      .bind(programId, input.idempotencyKey).first<{ id: string }>();
    await writeWithLotPlan(db, async () => {
      // 持ち主（友だちのいまの結び付き）は、やり直しのたびに読み直す。
      const lots = await grantLotWrite(db, {
        lotId: id, programId, amount: input.amount, beneficiaryUserId: null, beneficiaryFriendId: friend.id,
        won: { sql: `EXISTS (SELECT 1 FROM mileage_ledger WHERE id = ?)`, binds: [id] },
      });
      return { guard: lots.guard, statements: [insertAdjustment(lots.guard), ...lots.statements, ...(approval ? approval.afterWrite(id) : [])] };
    }, async () => (await findOwn()) !== null);
    const own = await findOwn();
    if (own) {
      const inserted = await db.prepare(`SELECT * FROM mileage_ledger WHERE id = ?`).bind(own.id).first<MileageLedgerEntry>();
      if (inserted) return adjustmentResult(inserted, fingerprint, own.id !== id);
    }
    // 書いた時に山の計画は合っていたのに書けなかった。足す調整を止める業務の理由は、友だちがこの店にいないことだけ。
    const still = await db.prepare(`SELECT 1 AS found FROM friends WHERE id = ? AND line_account_id = ?`)
      .bind(input.friendId, input.lineAccountId).first();
    if (!still) throw new MileageAdjustmentError('friend_not_found');
    throw new Error('MILEAGE_LOTS_BUSY');
  }

  // 減らす調整は、画面の残高・交換と同じ「使える分」だけから減らす。台帳と付与の山を同じ batch で減らし、台帳だけが減る道を作らない。
  // - 使える分は、画面に出す残高（台帳の使える合計 − 期限切れ・期限が読めない山の残り）と、交換に選ばれる山（期限内）の残りの小さい方。
  //   これを超える減算は、台帳も山も減らさずに断る。
  // - 減らす山は期限の近い順に選び、台帳の書き込みは、書く時にも友だちの結び付きが読んだ時のままで（台帳の持ち主と山の持ち主が同じ人）、
  //   画面の残高が足り、選んだ山がどれもその人の物でまだ閉じておらず選んだ量以上残っている時だけ通す
  //   （期限は山を作った後に変わらず、比べる時刻もこの呼び出しで決まっているので、期限は読んだ時に確かめれば足りる）。
  //   読んだ後に交換や別の減算が山を使っていたら、台帳も山も書かれないので、読み直して組み直す。
  // - 読み直して使える分が足りなければ「残高が足りない」で断る。上限まで組み直しても書けなければ、何も書かずに失敗を返す。
  const spend = -input.amount;
  for (let attempt = 0; attempt < LOT_PLAN_TRIES; attempt += 1) {
    if (approval) await approval.assertPending();
    const current = await db
      .prepare(`SELECT id, user_id FROM friends WHERE id = ? AND line_account_id = ?`)
      .bind(input.friendId, input.lineAccountId)
      .first<{ id: string; user_id: string | null }>();
    if (!current) throw new MileageAdjustmentError('friend_not_found');
    if (!lotsTable) {
      const results = await db.batch([insertAdjustment(), ...(approval ? approval.afterWrite(id) : [])]);
      if (Number(results[0]?.meta?.changes ?? 0) > 0) break;
      const replay = await findAdjustment(db, programId, input.idempotencyKey);
      if (replay) return adjustmentResult(replay, fingerprint, true);
      if (approval) await approval.assertPending();
      throw new MileageAdjustmentError('insufficient_balance');
    }
    const beneficiaryKey = current.user_id ? `user:${current.user_id}` : `friend:${current.id}`;
    const shown = await db.prepare(`SELECT ${mileageDisplayAvailableSql()} AS available`)
      .bind(...mileageDisplayAvailableBinds(current.id, programId, now)).first<{ available: number }>();
    const usable = await db
      .prepare(
        `SELECT ledger_entry_id, remaining_amount FROM mileage_grant_lots
          WHERE program_id = ? AND beneficiary_key = ? AND status = 'available'
            AND remaining_amount > 0 AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
          ORDER BY ${adjustmentLotSpendOrderSql()}`,
      )
      .bind(programId, beneficiaryKey, now)
      .all<{ ledger_entry_id: string; remaining_amount: number }>();
    const planned: AdjustmentLotConsumption[] = [];
    let left = spend;
    for (const lot of usable.results) {
      if (left <= 0) break;
      const take = Math.min(left, lot.remaining_amount);
      planned.push({ lotId: lot.ledger_entry_id, amount: take });
      left -= take;
    }
    if (left > 0 || Number(shown?.available ?? 0) < spend) {
      if (approval) await approval.assertPending();
      throw new MileageAdjustmentError('insufficient_balance');
    }

    const plan = JSON.stringify(planned);
    const gate: SqlPart = {
      sql: `${mileageDisplayAvailableSql()} - ? >= 0
        AND identity.user_id IS ?
        AND (SELECT COUNT(*) FROM json_each(?) AS planned
               JOIN mileage_grant_lots AS lot ON lot.ledger_entry_id = json_extract(planned.value, '$.lotId')
              WHERE lot.program_id = ? AND lot.beneficiary_key = ?
                AND lot.status = 'available' AND lot.remaining_amount >= json_extract(planned.value, '$.amount')) = ?`,
      binds: [...mileageDisplayAvailableBinds(current.id, programId, now), spend, current.user_id, plan, programId, beneficiaryKey, planned.length],
    };
    // 減らした山を台帳の印に残す（再送の取り直しは、この印の残りだけを請求する）。
    const metadata = JSON.stringify({ ...JSON.parse(baseMetadata) as Record<string, unknown>, lotConsumed: planned });
    const takeOf = `(SELECT json_extract(planned.value, '$.amount') FROM json_each(?) AS planned
                      WHERE json_extract(planned.value, '$.lotId') = mileage_grant_lots.ledger_entry_id)`;
    const results = await db.batch([
      insertAdjustment(gate, metadata),
      db.prepare(
        `UPDATE mileage_grant_lots
            SET remaining_amount = remaining_amount - ${takeOf},
                status = CASE WHEN remaining_amount - ${takeOf} = 0 THEN 'exhausted' ELSE status END
          WHERE ledger_entry_id IN (SELECT json_extract(value, '$.lotId') FROM json_each(?))
            AND EXISTS (SELECT 1 FROM mileage_ledger WHERE id = ?)`,
      ).bind(plan, plan, plan, id),
      ...(approval ? approval.afterWrite(id) : []),
    ]);
    if (Number(results[0]?.meta?.changes ?? 0) > 0) break;
    const replay = await findAdjustment(db, programId, input.idempotencyKey);
    if (replay) {
      const result = adjustmentResult(replay, fingerprint, true);
      await repairAdjustmentLotShortfall(db, replay, spend);
      return result;
    }
    // 書けなかった。次の読み直しで使える分が足りなければ「残高が足りない」で断り、足りていれば組み直す。
    if (attempt === LOT_PLAN_TRIES - 1) throw new Error('MILEAGE_LOTS_BUSY');
  }

  const inserted = await findAdjustment(db, programId, input.idempotencyKey);
  if (inserted) return adjustmentResult(inserted, fingerprint, false);
  throw new MileageAdjustmentError('insufficient_balance');
}

function findAdjustment(db: D1Database, programId: string, idempotencyKey: string): Promise<MileageLedgerEntry | null> {
  return db.prepare(`SELECT * FROM mileage_ledger WHERE program_id = ? AND idempotency_key = ?`)
    .bind(programId, idempotencyKey).first<MileageLedgerEntry>();
}
