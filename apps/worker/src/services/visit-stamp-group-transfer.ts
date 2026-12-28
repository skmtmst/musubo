import type { VisitStampSettings } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { acceptStampAward } from './visit-stamp-awards.js';
import { milestoneStampWallet } from './visit-stamp-awards.js';
import { rawStampCard, latestStampCard, stampProgramCards, stampSeriesId } from './visit-stamp-definition-read.js';
import { correctEarlierTransfers, correctGroupTransfer } from './visit-stamp-group-correction.js';
import { groupStoreAt, stampRewardsAt, type GroupStoreRow } from './visit-stamp-group-read.js';
import { assertNoStampOperation, currentStampIssueContext, insertStampIssue, memberGuard, newStampIssue, peekStampIssueContext, type StampIssue } from './visit-stamp-issues.js';
import { stampCasGuard, stampMemberId, stampWriteBatch } from './visit-stamp-members.js';
import { StampError, pendingOperationError } from './visit-stamp-rules.js';

interface TransferRow {
  id: string; to_card_id: string; line_account_id: string; amount: number; used_stamps_json: string; completed_goals: number; stage: number; carried: number;
  occasion: string; prepared_at: string | null; applied_at: string | null;
}
const usable = (issue: StampIssue) => (issue.status === 'open' || issue.status === 'full') && (!issue.expires_at || Date.parse(issue.expires_at) > Date.now());
const now = () => new Date().toISOString();

/**
 * 共通カードでは、同じプロバイダーの店どうしで同じになる LINE のユーザーID でも同じ人と見る。
 * すでにほかの店でカードを持つ人は、その人の番号へこの店の友だちを結ぶ。別々の番号が2つある時は触らず、今までの確かめに任せる。
 */
async function linkGroupHolder(db: D1Database, programId: string, friendId: string): Promise<void> {
  if (await db.prepare("SELECT 1 FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='friend' AND alias_id=?").bind(programId, friendId).first()) return;
  const person = await db.prepare(`SELECT f.user_id,f.line_platform_user_id AS uid,a.tenant_id FROM friends f JOIN line_accounts a ON a.id=f.line_account_id WHERE f.id=?`)
    .bind(friendId).first<{ user_id: string | null; uid: string | null; tenant_id: string }>();
  if (!person?.uid) return;
  // 探すのと書くのを1つの文で行う。2つの店を同時に開いても、後の方は先に付いた番号へ結ばれる。
  await db.batch([
    db.prepare(`WITH holders AS(SELECT x.holder_key FROM visit_stamp_holder_aliases x JOIN friends o ON x.alias_kind='friend' AND o.id=x.alias_id
      JOIN line_accounts a ON a.id=o.line_account_id WHERE x.program_id=?1 AND o.line_platform_user_id=?2 AND a.tenant_id=?3
      UNION SELECT holder_key FROM visit_stamp_holder_aliases WHERE program_id=?1 AND alias_kind='user' AND alias_id=?4)
      INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key)
      SELECT ?1,?3,'friend',?5,COALESCE((SELECT holder_key FROM holders),?6) WHERE (SELECT COUNT(*) FROM holders)<=1`)
      .bind(programId, person.uid, person.tenant_id, person.user_id, friendId, crypto.randomUUID()),
    ...(person.user_id ? [db.prepare(`INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key)
      SELECT program_id,tenant_id,'user',?,holder_key FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='friend' AND alias_id=?`).bind(person.user_id, programId, friendId)] : []),
  ]);
}

/** 店のカードの今の1枚を閉じ、移す中身（個数・使い終わった特典・ゴール回数・ランク）を同じ取引で書き留める。 */
async function closeStoreCard(db: D1Database, store: GroupStoreRow, friendId: string): Promise<void> {
  const previous = store.previous_card_id!, accountId = store.line_account_id;
  if (!await peekStampIssueContext(db, previous, friendId, accountId)) return;
  await milestoneStampWallet(db, previous, friendId, accountId);
  const ctx = await currentStampIssueContext(db, previous, friendId, accountId);
  await assertNoStampOperation(db, ctx);
  const issue = ctx.issue && usable(ctx.issue) ? ctx.issue : null, at = now();
  const used = issue ? (await db.prepare("SELECT DISTINCT stamps FROM visit_stamp_redemptions WHERE issued_card_id=? AND status='used' ORDER BY stamps").bind(issue.id).all<{ stamps: number }>()).results.map(row => row.stamps) : [];
  await stampWriteBatch(db, [
    memberGuard(db, ctx, `NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')
      AND EXISTS(SELECT 1 FROM visit_stamp_group_stores WHERE line_account_id=? AND card_id=? AND joined_at=?)`,
      [ctx.member.program_id, ctx.member.holder_key, accountId, store.card_id, store.joined_at]),
    ...(issue ? [
      stampCasGuard(db, 'EXISTS(SELECT 1 FROM visit_stamp_issued_cards WHERE id=? AND revision=?)', [issue.id, issue.revision]),
      db.prepare("UPDATE visit_stamp_issued_cards SET status='revoked',closed_at=COALESCE(closed_at,?),revision=revision+1 WHERE id=?").bind(at, issue.id),
      db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=? WHERE issued_card_id=? AND status='offered'").bind(at, issue.id),
      db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,visit_key,occurred_at) VALUES(?,?,?,?,'expire',0,'共通カードへ移しました',?,?,?)`)
        .bind(crypto.randomUUID(), issue.card_id, ctx.member.friend_id, accountId, `transfer-out:${store.joined_at}`, `issued:${issue.id}`, at),
    ] : []),
    db.prepare(`INSERT INTO visit_stamp_transfers(id,reason,from_card_id,from_friend_id,to_card_id,line_account_id,amount,occasion,used_stamps_json,completed_goals,stage,created_at,from_issue_id)
      VALUES(?,'store_card',?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), previous, friendId, store.card_id, accountId, issue?.progress ?? 0, store.joined_at,
      JSON.stringify(used), ctx.member.completed_goals, ctx.member.stage, at, issue?.id ?? null),
    // 回数も移す。店が外れてまた加わった時に、同じ回数を二度足さない。
    db.prepare('UPDATE visit_stamp_series_members SET completed_goals=0,revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id, ctx.member.revision),
    stampCasGuard(db, 'changes()=1'),
  ]);
}

/** 共通カードの側に、ランク・ゴール回数・使用済みの印を先に用意する。個数はこの後に1度だけ載せる。 */
async function prepareGroupCard(db: D1Database, row: TransferRow, friendId: string): Promise<void> {
  const accountId = row.line_account_id, ctx = await currentStampIssueContext(db, row.to_card_id, friendId, accountId);
  await assertNoStampOperation(db, ctx);
  const tiers = await stampProgramCards(db, row.to_card_id), rank = Math.min(row.stage, tiers.length - 1), at = now(), rise = rank > ctx.member.stage;
  const kept = ctx.issue && usable(ctx.issue) ? ctx.issue : null, carried = rise ? kept?.progress ?? 0 : 0;
  const statements: D1PreparedStatement[] = [memberGuard(db, ctx, `EXISTS(SELECT 1 FROM visit_stamp_transfers WHERE id=? AND prepared_at IS NULL)
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')`, [row.id, ctx.member.program_id, ctx.member.holder_key])];
  const card = rise ? tiers[rank] : await latestStampCard(db, ctx.card.id), memberId = rise ? stampMemberId(stampSeriesId(card), ctx.member.holder_key) : ctx.member.id;
  let issue = rise ? null : kept;
  if (rise) {
    if (kept) statements.push(
      db.prepare("UPDATE visit_stamp_issued_cards SET status='revoked',closed_at=COALESCE(closed_at,?),revision=revision+1 WHERE id=? AND revision=?").bind(at, kept.id, kept.revision),
      stampCasGuard(db, 'changes()=1'),
      db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=? WHERE issued_card_id=? AND status='offered'").bind(at, kept.id));
    // 上のランクで始まる人は、下のランクも受け取り済みにして、受け取りのボーナスを付けない。
    for (let stage = ctx.member.stage + 1; stage <= rank; stage++) statements.push(db.prepare(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage,receipt_initialized,completed_goals)
      VALUES(?,?,?,?,?,?,?,?,1,?)`).bind(stampMemberId(stampSeriesId(tiers[stage]), ctx.member.holder_key), ctx.member.tenant_id, stampSeriesId(tiers[stage]), ctx.member.program_id, ctx.member.holder_key,
      ctx.member.friend_id, tiers[stage].id, stage, stage === rank ? row.completed_goals : 0));
  }
  if (!issue) {
    const ordinal = (await db.prepare('SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM visit_stamp_issued_cards WHERE member_id=?').bind(memberId).first<{ n: number }>())!.n;
    issue = newStampIssue(memberId, card, ordinal, at, null);
    statements.push(insertStampIssue(db, issue), db.prepare('UPDATE visit_stamp_series_members SET current_card_id=?,current_issue_id=? WHERE id=?').bind(card.id, issue.id, memberId));
  }
  statements.push(db.prepare(`UPDATE visit_stamp_series_members SET receipt_initialized=1,completed_goals=completed_goals+?,revision=revision+1,updated_at=? WHERE id=? AND revision=?`)
    .bind(!rise && rank === ctx.member.stage ? row.completed_goals : 0, at, ctx.member.id, ctx.member.revision), stampCasGuard(db, 'changes()=1'));
  const edition = await rawStampCard(db, issue.card_id), rewards = await stampRewardsAt(db, edition, accountId), all = (JSON.parse(edition.settings_json) as VisitStampSettings).rewards;
  for (const stamps of JSON.parse(row.used_stamps_json) as number[]) {
    // 特典の名前が違っても、個数が同じなら使用済み。
    const reward = rewards.find(item => item.stamps === stamps) ?? all.find(item => item.stamps === stamps);
    if (!reward) continue;
    statements.push(
      db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=? WHERE issued_card_id=? AND stamps=? AND status='offered'").bind(at, issue.id, stamps),
      db.prepare(`INSERT INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,status,request_id,used_at,issued_card_id)
        SELECT ?,?,?,?,?,?,?,'used',?,?,? WHERE NOT EXISTS(SELECT 1 FROM visit_stamp_redemptions WHERE issued_card_id=? AND stamps=? AND status='used')`)
        .bind(crypto.randomUUID(), edition.id, ctx.member.friend_id, accountId, reward.id, reward.name, stamps, `transfer:${row.id}:${stamps}`, at, issue.id, issue.id, stamps));
  }
  statements.push(db.prepare('UPDATE visit_stamp_transfers SET prepared_at=?,carried=? WHERE id=?').bind(at, carried, row.id));
  await stampWriteBatch(db, statements);
}

async function transferOnce(db: D1Database, store: GroupStoreRow, friendId: string): Promise<void> {
  const accountId = store.line_account_id;
  const read = () => db.prepare('SELECT * FROM visit_stamp_transfers WHERE from_card_id=? AND from_friend_id=? AND occasion=?').bind(store.previous_card_id, friendId, store.joined_at).first<TransferRow>();
  let row = await read();
  if (row?.applied_at) return;
  if (!row) { await closeStoreCard(db, store, friendId); row = await read(); }
  if (!row) return;
  if (!row.prepared_at) { await prepareGroupCard(db, row, friendId); row = (await read())!; }
  const count = row.amount + row.carried;
  let operationId: string | null = null;
  if (count > 0) {
    const ctx = await currentStampIssueContext(db, row.to_card_id, friendId, accountId);
    const operation = await acceptStampAward(db, ctx, { cardId: row.to_card_id, friendId, accountId, count, reason: '店のカードから移した数', actorId: null, requestId: `transfer:${row.id}`, kind: 'paper', at: row.occasion });
    if (operation.status === 'pending') throw pendingOperationError('カードを移しています。もう一度開いてください', operation.parent_operation_id ?? operation.id);
    operationId = operation.id;
  }
  await db.prepare('UPDATE visit_stamp_transfers SET applied_at=?,operation_id=? WHERE id=? AND applied_at IS NULL').bind(now(), operationId, row.id).run();
  await correctGroupTransfer(db, row.id);
}

/** 共通カードを使う店で、お客さまのカードを読む・押す前に必ず通す。店のカードの数は、1回の参加につき1度だけ移す。 */
export async function prepareGroupStamp(db: D1Database, accountId: string, friendId: string): Promise<void> {
  const store = await groupStoreAt(db, accountId);
  if (!store || !await db.prepare('SELECT 1 FROM friends WHERE id=? AND line_account_id=?').bind(friendId, accountId).first()) return;
  await linkGroupHolder(db, store.card_id, friendId);
  // 統括が止めている間は移さない。再開した後に、同じ数を移す。
  if (!(await latestStampCard(db, store.card_id)).active) return;
  for (let attempt = 0; ; attempt++) {
    try {
      // 移す前の記録の訂正が共通カードへ届いていない時は、開いた時に続きを行う。
      await correctEarlierTransfers(db, friendId, accountId, store.card_id);
      return store.transfer_mode === 'move' && store.previous_card_id ? await transferOnce(db, store, friendId) : undefined;
    }
    catch (error) { if (!(error instanceof StampError) || error.status !== 409 || error.code || !error.message.startsWith('カードが更新されました') || attempt >= 3) throw error; }
  }
}

/** お客さまが開くのを待たず、残っている人の数を少しずつ移す。移せない人がいても、ほかの人を止めない。 */
export async function processGroupStampTransfers(db: D1Database, limit = 20): Promise<number> {
  const rows = (await db.prepare(`SELECT s.line_account_id AS account_id,f.id AS friend_id FROM visit_stamp_group_stores s JOIN friends f ON f.line_account_id=s.line_account_id
    WHERE s.transfer_mode='move' AND s.previous_card_id IS NOT NULL
    AND EXISTS(SELECT 1 FROM visit_stamp_cards c WHERE COALESCE(c.series_id,c.id)=s.card_id AND c.is_current=1 AND c.active=1)
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_transfers t WHERE t.from_card_id=s.previous_card_id AND t.from_friend_id=f.id AND t.occasion=s.joined_at AND t.applied_at IS NOT NULL)
    AND (EXISTS(SELECT 1 FROM visit_stamp_series_members m WHERE m.program_id=s.previous_card_id AND m.friend_id=f.id)
      OR EXISTS(SELECT 1 FROM json_each(s.previous_chain_json) link JOIN visit_stamp_wallets w ON w.card_id=link.value AND w.friend_id=f.id))
    ORDER BY random() LIMIT ?`).bind(limit).all<{ account_id: string; friend_id: string }>()).results;
  let moved = 0;
  for (const row of rows) {
    try { await prepareGroupStamp(db, row.account_id, row.friend_id); moved++; }
    catch { logger.error('visit_stamps.group_transfer_failed'); }
  }
  return moved;
}
