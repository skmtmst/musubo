import { rawStampCard, latestStampCard, stampSeriesId } from './visit-stamp-definition-read.js';
import { stampAwardDefinitions } from './visit-stamp-award-definitions.js';
import { acceptStampAward } from './visit-stamp-awards.js';
import { applyStampAwardPlan } from './visit-stamp-award-plan.js';
import { holderPlaceInGroup } from './visit-stamp-group-holder.js';
import { assertNoStampOperation, currentStampIssueContext, memberGuard } from './visit-stamp-issues.js';
import { stampWriteBatch } from './visit-stamp-members.js';
import type { AwardOperation, AwardPlan } from './visit-stamp-operation-types.js';
import { stampPlanJson } from './visit-stamp-plan-codec.js';
import { pendingOperationError } from './visit-stamp-rules.js';

interface AppliedTransfer { id: string; to_card_id: string; from_friend_id: string; line_account_id: string; amount: number; occasion: string; operation_id: string | null; from_issue_id: string }
const applied = (db: D1Database, id: string) => db.prepare('SELECT * FROM visit_stamp_transfers WHERE id=? AND applied_at IS NOT NULL AND from_issue_id IS NOT NULL').bind(id).first<AppliedTransfer>();
const REASON = '共通カードへ移す前の記録の訂正';

async function advance(db: D1Database, id: string): Promise<void> {
  const operation = (await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(id).first<AwardOperation>())!, next = await applyStampAwardPlan(db, operation);
  if (next.status === 'pending') throw pendingOperationError('共通カードの数を直しています。同じ操作をもう一度確認してください', next.id);
}

/**
 * 移した時が0個で、共通カードに何も載せていない物。元の記録が戻って数ができたら、その数を「移した分」として初めて載せる。
 * 先に個数を書き留めるので、途中で止まっても、同じ数を1度だけ載せる。
 */
async function landEmptyTransfer(db: D1Database, transferId: string): Promise<void> {
  await db.prepare(`UPDATE visit_stamp_transfers SET amount=(SELECT COALESCE(SUM(COALESCE(source_delta,delta)),0) FROM visit_stamp_issue_allocations WHERE issued_card_id=from_issue_id)
    WHERE id=? AND operation_id IS NULL AND amount=0 AND (SELECT COALESCE(SUM(COALESCE(source_delta,delta)),0) FROM visit_stamp_issue_allocations WHERE issued_card_id=from_issue_id)>0`).bind(transferId).run();
  const row = await applied(db, transferId);
  if (!row || row.operation_id || !row.amount) return;
  const holder = await db.prepare("SELECT holder_key FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='friend' AND alias_id=?").bind(row.to_card_id, row.from_friend_id).first<{ holder_key: string }>();
  if (!holder) return;
  const requestId = `transfer:${row.id}`;
  const started = await db.prepare('SELECT id FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?').bind(row.to_card_id, holder.holder_key, requestId).first<{ id: string }>();
  let operationId = started?.id;
  if (operationId) await advance(db, operationId);
  else {
    const live = await latestStampCard(db, row.to_card_id), place = live.active ? await holderPlaceInGroup(db, live, holder.holder_key, row.from_friend_id) : null;
    if (!place) return;
    const ctx = await currentStampIssueContext(db, row.to_card_id, place.friendId, place.accountId);
    const operation = await acceptStampAward(db, ctx, { cardId: row.to_card_id, friendId: place.friendId, accountId: place.accountId, count: row.amount, reason: '店のカードから移した数', actorId: null, requestId, kind: 'paper', at: row.occasion });
    if (operation.status === 'pending') throw pendingOperationError('共通カードの数を直しています。同じ操作をもう一度確認してください', operation.parent_operation_id ?? operation.id);
    operationId = operation.id;
  }
  await db.prepare('UPDATE visit_stamp_transfers SET operation_id=? WHERE id=? AND operation_id IS NULL').bind(operationId, row.id).run();
}

/**
 * 店のカードから移した後に、移す前の押印や来店を訂正した時、移した分だけを共通カードでも増減する。
 * 移した個数と、閉じた店のカードに今残る個数の差を、まだ反映していない分だけ1回書く。何度呼んでも同じ結果になる。
 */
export async function correctGroupTransfer(db: D1Database, transferId: string): Promise<void> {
  let row = await applied(db, transferId);
  if (row && !row.operation_id) { await landEmptyTransfer(db, transferId); row = await applied(db, transferId); }
  if (!row?.operation_id) return;
  const state = async () => (await db.prepare(`SELECT root.program_id,root.holder_key,
      EXISTS(SELECT 1 FROM visit_stamp_entries WHERE original_id=root.source_entry_id) AS cancelled,
      (SELECT COALESCE(SUM(COALESCE(source_delta,delta)),0) FROM visit_stamp_issue_allocations WHERE issued_card_id=?1) AS remains,
      (SELECT COALESCE(SUM(total_delta),0) FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=root.id) AS corrected,
      (SELECT COUNT(*) FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=root.id) AS times,
      (SELECT id FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=root.id AND status='pending') AS pending
    FROM visit_stamp_award_operations root WHERE root.id=?2`).bind(row.from_issue_id, row.operation_id)
    .first<{ program_id: string; holder_key: string; cancelled: number; remains: number; corrected: number; times: number; pending: string | null }>());
  let seen = await state();
  if (seen?.pending) { await advance(db, seen.pending); seen = await state(); }
  // 移した記録そのものを取り消してある時は、共通カードに残っている分が無い。
  if (!seen || seen.cancelled) return;
  const total = Math.max(0, seen.remains) - row.amount - seen.corrected;
  if (!total) return;
  // 共通カードから減らした分があれば、先にそれを戻す。それより多い分は、移す前に取り消してあった記録が戻った物なので、新しく載せる。
  const restore = total > 0 && seen.corrected < 0, difference = restore ? Math.min(total, -seen.corrected) : total;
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
    ...(difference < 0 ? { reverseFamilyRootId: row.operation_id, reverseActorId: 'auto', reverseReason: REASON } : !restore ? {} : { restoreFamilyRootId: row.operation_id, units: [], restoreAt: new Date().toISOString() }) };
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
  await advance(db, operation);
  if (difference !== total) await correctGroupTransfer(db, transferId);
}

/** 店が外れていた間に訂正されて、直せずに残っている分を、また加わった時に拾う。前の参加で移した分も見る。 */
export async function correctEarlierTransfers(db: D1Database, friendId: string, accountId: string, groupCardId: string): Promise<void> {
  const rows = (await db.prepare('SELECT id FROM visit_stamp_transfers WHERE from_friend_id=? AND line_account_id=? AND to_card_id=? AND applied_at IS NOT NULL AND from_issue_id IS NOT NULL ORDER BY rowid')
    .bind(friendId, accountId, groupCardId).all<{ id: string }>()).results;
  for (const row of rows) await correctGroupTransfer(db, row.id);
}

/** 訂正した記録（押印・来店・その取り消し）が、共通カードへ移したカードに載っていた時だけ、共通カードも直す。 */
export async function correctGroupTransfersOf(db: D1Database, entryId: string): Promise<void> {
  const rows = (await db.prepare(`SELECT DISTINCT t.id FROM visit_stamp_award_operations o JOIN visit_stamp_issue_allocations a ON a.operation_id=o.id
    JOIN visit_stamp_transfers t ON t.from_issue_id=a.issued_card_id WHERE o.source_entry_id=? AND t.applied_at IS NOT NULL`).bind(entryId).all<{ id: string }>()).results;
  for (const row of rows) await correctGroupTransfer(db, row.id);
}
