import { rawStampCard, latestStampCard, stampSeriesId } from './visit-stamp-definition-read.js';
import { stampAwardDefinitions } from './visit-stamp-award-definitions.js';
import { applyStampAwardPlan } from './visit-stamp-award-plan.js';
import { holderPlaceInGroup } from './visit-stamp-group-holder.js';
import { assertNoStampOperation, currentStampIssueContext, memberGuard } from './visit-stamp-issues.js';
import { stampWriteBatch } from './visit-stamp-members.js';
import type { AwardOperation, AwardPlan } from './visit-stamp-operation-types.js';
import { stampPlanJson } from './visit-stamp-plan-codec.js';
import { pendingOperationError } from './visit-stamp-rules.js';

interface AppliedTransfer { id: string; from_friend_id: string; line_account_id: string; amount: number; occasion: string; operation_id: string; from_issue_id: string }
const REASON = '共通カードへ移す前の記録の訂正';

/**
 * 店のカードから移した後に、移す前の押印や来店を訂正した時、移した分だけを共通カードでも増減する。
 * 移した個数と、閉じた店のカードに今残る個数の差を、まだ反映していない分だけ1回書く。何度呼んでも同じ結果になる。
 */
export async function correctGroupTransfer(db: D1Database, transferId: string): Promise<void> {
  const row = await db.prepare('SELECT * FROM visit_stamp_transfers WHERE id=? AND applied_at IS NOT NULL AND operation_id IS NOT NULL AND from_issue_id IS NOT NULL').bind(transferId).first<AppliedTransfer>();
  if (!row) return;
  const state = async () => (await db.prepare(`SELECT root.program_id,root.holder_key,
      EXISTS(SELECT 1 FROM visit_stamp_entries WHERE original_id=root.source_entry_id) AS cancelled,
      (SELECT COALESCE(SUM(COALESCE(source_delta,delta)),0) FROM visit_stamp_issue_allocations WHERE issued_card_id=?1) AS remains,
      (SELECT COALESCE(SUM(total_delta),0) FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=root.id) AS corrected,
      (SELECT COUNT(*) FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=root.id) AS times,
      (SELECT id FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=root.id AND status='pending') AS pending
    FROM visit_stamp_award_operations root WHERE root.id=?2`).bind(row.from_issue_id, row.operation_id)
    .first<{ program_id: string; holder_key: string; cancelled: number; remains: number; corrected: number; times: number; pending: string | null }>());
  const advance = async (id: string) => {
    const operation = (await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(id).first<AwardOperation>())!, next = await applyStampAwardPlan(db, operation);
    if (next.status === 'pending') throw pendingOperationError('共通カードの数を直しています。同じ操作をもう一度確認してください', next.id);
  };
  let seen = await state();
  if (seen?.pending) { await advance(seen.pending); seen = await state(); }
  // 移した記録そのものを取り消してある時は、共通カードに残っている分が無い。
  if (!seen || seen.cancelled) return;
  const difference = Math.min(row.amount, Math.max(0, seen.remains)) - row.amount - seen.corrected;
  if (!difference) return;
  const live = await latestStampCard(db, seen.program_id);
  if (difference > 0 && !live.active) return;
  // 今このカードを開ける店が無い人は、店が戻って開いた時に直す。
  const place = await holderPlaceInGroup(db, live, seen.holder_key, row.from_friend_id);
  if (!place) return;
  const top = await db.prepare('SELECT current_card_id FROM visit_stamp_series_members WHERE program_id=? AND holder_key=? AND friend_id IS NOT NULL ORDER BY stage DESC LIMIT 1').bind(seen.program_id, seen.holder_key).first<{ current_card_id: string }>();
  if (!top) return;
  const ctx = await currentStampIssueContext(db, stampSeriesId(await rawStampCard(db, top.current_card_id)), place.friendId, place.accountId);
  await assertNoStampOperation(db, ctx);
  const operation = crypto.randomUUID(), entry = crypto.randomUUID(), key = `transfer-adjust:${row.id}:${seen.times + 1}`, at = difference < 0 ? new Date().toISOString() : row.occasion;
  const plan: AwardPlan = { memberId: ctx.member.id, cards: difference < 0 ? {} : await stampAwardDefinitions(db, ctx), at, accountId: place.accountId, receipt: false, legacyTransfer: false, part: 0,
    ...(difference < 0 ? { reverseFamilyRootId: row.operation_id, reverseActorId: 'auto', reverseReason: REASON } : { restoreFamilyRootId: row.operation_id, units: [], restoreAt: new Date().toISOString() }) };
  const payload = JSON.stringify({ kind: 'group_transfer_adjustment', transferId: row.id, difference });
  await stampWriteBatch(db, [
    memberGuard(db, ctx),
    // 増やす側は、移した分と同じ「紙」の扱いにする。店の月の数や、押す間隔には数えない。
    db.prepare('INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(entry, ctx.card.id, ctx.member.friend_id, row.line_account_id, difference < 0 ? 'reverse' : 'paper', difference, REASON, key, at),
    db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,status,total_delta,applied_delta,legacy_transfer_operation_id,allocation_plan_json)
      VALUES(?,?,?,?,?,?,?,?,'pending',?,0,?,?)`).bind(operation, ctx.member.tenant_id, seen.program_id, seen.holder_key, key, payload, payload, entry, difference, row.operation_id, stampPlanJson(plan)),
    db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id, ctx.member.revision),
  ]);
  await advance(operation);
}

/** 訂正した記録（押印・来店・その取り消し）が、共通カードへ移したカードに載っていた時だけ、共通カードも直す。 */
export async function correctGroupTransfersOf(db: D1Database, entryId: string): Promise<void> {
  const rows = (await db.prepare(`SELECT DISTINCT t.id FROM visit_stamp_award_operations o JOIN visit_stamp_issue_allocations a ON a.operation_id=o.id
    JOIN visit_stamp_transfers t ON t.from_issue_id=a.issued_card_id WHERE o.source_entry_id=? AND t.applied_at IS NOT NULL`).bind(entryId).all<{ id: string }>()).results;
  for (const row of rows) await correctGroupTransfer(db, row.id);
}
