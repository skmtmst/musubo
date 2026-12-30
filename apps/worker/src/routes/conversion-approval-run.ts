import type { Context } from 'hono';
import { logger } from '@line-crm/shared/server';
import { conversionOfferActionsLeft, decideConversionApproval, readApprovalNoticeRecord, rewardOutOfSync, syncAffiliateConversionMileage } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { approvalNoticeKeyOf, dropHeldNoticeOf, holdApprovalNotice, notifyApprovalOnce, resendApprovalNotice, type ApprovalNotice } from './conversion-approval-notice.js';
import { runApprovedConversionOfferActions } from './conversions-definition.js';

type Decision = 'approved' | 'rejected';
type Decided = Awaited<ReturnType<typeof decideConversionApproval>>;
type SavedDecision = { status: Decided['currentStatus']; decidedAt: string | null };
type OfferActionFailures = Awaited<ReturnType<typeof runApprovedConversionOfferActions>>;

export type ApprovalRun =
  | { kind: 'refused'; outcome: 'not_found' | 'conflict' | 'unbillable'; currentStatus: Decided['currentStatus'] }
  /** 差し引いた分を一度返した成果。もう一度は返せないので、認め直しを断った。 */
  | { kind: 'return_limit'; amount: number; currentStatus: Decided['currentStatus'] }
  /** 報酬の記録・マイル・案件の動作は済んだ。noticeUnknown は、知らせが届いたかだけが分からない。 */
  | { kind: 'done'; alreadySet: boolean; noticeUnknown: boolean }
  /** 知らせだけが残った。refused は断られていて送り直せる。sending はほかの要求が送っている途中。approvedAt はその承認の版。 */
  | { kind: 'notice_left'; notice: 'refused' | 'sending'; approvedAt: string }
  /** 知らせを送る相手か設定が無く、1通も送っていない。 */
  | { kind: 'notice_none' }
  /**
   * 知らせだけの送り直しで、知らせのほかにも残りがあると分かったか、済んだと確かめられなかった。何も送っていない。
   * ledger は報酬の記録が判断と食い違っている。followup は、今の版で後の処理が済んだ記録が無い。
   */
  | { kind: 'rest_left'; rest: 'ledger' | 'followup' }
  /** 判断は保存済み。案件の動作が残った。noticeHeld は、LINE の知らせもそれが済むまで送らずに待っている。 */
  | { kind: 'offer_actions_left'; failures: OfferActionFailures; noticeHeld: boolean }
  /** 判断は保存済み。報酬の記録・マイル・案件の動作のどこかで止まった。 */
  | { kind: 'followup_left' }
  /** 途中で止まり、今の状態も読めない。保存できたとも、できていないとも言えない。 */
  | { kind: 'unverified'; cause: unknown };

/** 判断は保存済みで、後の処理が途中で止まった時の案内。同じ判断を送り直すと、残った分だけをやり直す。 */
export function followupLeftMessage(status: Decision): string {
  return status === 'approved'
    ? '承認は保存しました。後の処理（報酬の記録・マイル・案件の動作）が終わっていません。もう一度送ると、残った処理だけをやり直します。'
    : '却下は保存しました。後の処理（報酬とマイルの取り消し）が終わっていません。もう一度送ると、残った処理だけをやり直します。';
}

/** 承認は済み、知らせだけが済んでいない時の案内。none は支払いの画面の直す入口と同じ文。 */
export const NOTICE_TEXT = {
  none: '知らせを送る相手か設定が無いため、LINEの知らせは送っていません。',
  refused: '承認は保存しました。LINEの知らせは、まだ送れていません。［残りの処理をやり直す］を押すと、知らせだけを送り直します。',
  sending: '承認は保存しました。LINEの知らせは、ほかの操作で送っている途中です。少し待ってから［残りの処理をやり直す］を押すと、結果を確かめます。',
  unknown: 'LINEの知らせが届いたか分かりません。紹介者に届いたか確かめてください。二重に届かないよう、送り直しません。',
} as const;

/** 知らせだけの送り直しで、知らせのほかに残りがあった時の案内。次に押すと、いつもの送り直しで残りをやり直す。 */
export const REST_LEFT_TEXT = {
  ledger: '承認は保存しました。報酬の記録が承認と食い違っているため、知らせは送っていません。もう一度押すと、報酬の記録・マイル・案件の動作をやり直してから知らせます。',
  followup: '承認は保存しました。報酬の記録・マイル・案件の動作が済んだと確かめられないため、知らせは送っていません。もう一度押すと、残った処理をやり直してから知らせます。',
} as const;

/** 画面が見ていた承認の版と、今の版が違う時の案内。 */
export const VERSION_CHANGED_TEXT = '状態が変わりました。読み直してください。';

/** 認め直しを断った理由と、手で払う案内。1件でもまとめてでも同じ文を出す。 */
export function returnLimitMessage(amount: number): string {
  return `認め直せませんでした。差し引いた分を一度返しているため、もう一度は自動で返せません。¥${amount.toLocaleString('ja-JP')} は手で振り込んでください。`;
}

/**
 * 判断を保存し、続けて後の処理を走らせる。単体と一括で共用する。
 *
 * 判断の保存と後の処理は別々の書き込みなので、途中の例外だけでは保存の成否が決まらない。
 * 例外の時は今の状態を読み直し、求めた判断になっていれば「保存済み・後の処理が残った」と返す。
 * 状態を読めない時は「確認できない」と返す。例外を投げるのは、まだ保存されていないと読めた時だけ。
 * 確かめるのはここの1回だけにする。呼ぶ側で読み直すと、別の時点の状態で分類してしまう。
 *
 * 後の処理には、保存した直後の判断の版（判断した時刻）を渡す。マイルと知らせは、書く瞬間にその版のままの時だけ書かれる。
 * 途中で版が変わっていれば、済んだとは言わずに断る。
 * 知らせは、報酬の記録・マイル・案件の動作が全部済んでから送る。知らせの記録があれば、その版の後の処理は済んでいると言えるようにするため。
 */
export async function runConversionApproval(
  c: Context<Env>,
  eventId: string,
  status: Decision,
  expectedStatus: Parameters<typeof decideConversionApproval>[3],
): Promise<ApprovalRun> {
  const db = c.env.DB;
  const audit = () => auditLog(c, 'conversion.approval.update', { kind: 'conversion_event', id: eventId });
  let audited = false;
  let version: SavedDecision | null = null;
  try {
    // 承認では、知らせの待ちの行を承認と同じまとまりで書く。書けなければ承認も保存されない。
    const decided = await decideConversionApproval(db, eventId, status, expectedStatus, { noticeKeyOf: approvalNoticeKeyOf(eventId) });
    if (decided.outcome === 'return_limit') {
      return { kind: 'return_limit', amount: decided.amount ?? 0, currentStatus: decided.currentStatus };
    }
    if (decided.outcome !== 'updated' && decided.outcome !== 'already_set') {
      return { kind: 'refused', outcome: decided.outcome, currentStatus: decided.currentStatus };
    }
    // 送り直しで何も変わらなかった時は、判断を更新したとは残さない。
    if (decided.outcome === 'updated') audit();
    audited = true;
    version = await readDecision(db, eventId);
    if (version?.status !== status) return { kind: 'refused', outcome: 'conflict', currentStatus: version?.status ?? 'pending' };
    const { decidedAt } = version;
    // 後の処理のどこで止まっても知らせがまだだと分かるよう、「待っている」記録を確かめる。承認と同じまとまりで書けていれば、ここは読むだけになる。
    const noticeHeld = status === 'approved' && decidedAt !== null && await holdApprovalNotice(db, eventId, decidedAt);
    // 前回落ちた分を直せるよう、already_set でも後の処理を走らせる。どれも同じ判断では1回分しか残らない。
    await syncAffiliateConversionMileage(db, eventId, status, decidedAt);
    const stillDecided = async () => {
      const now = await readDecision(db, eventId);
      return now?.status === status && now.decidedAt === decidedAt;
    };
    let notice: ApprovalNotice = 'none';
    let failures: OfferActionFailures = [];
    if (status === 'approved') {
      failures = await runApprovedConversionOfferActions(db, eventId, stillDecided);
      if (failures.length === 0 && await stillDecided()) notice = await notifyApprovalOnce(db, c.env, eventId, decidedAt);
    }
    const last = await readDecision(db, eventId);
    if (last?.status !== status || last.decidedAt !== decidedAt) {
      if (noticeHeld && decidedAt) await dropHeldNoticeOf(db, eventId, decidedAt);
      return { kind: 'refused', outcome: 'conflict', currentStatus: last?.status ?? 'pending' };
    }
    if (failures.length > 0) return { kind: 'offer_actions_left', failures, noticeHeld };
    if ((notice === 'refused' || notice === 'sending') && decidedAt) return { kind: 'notice_left', notice, approvedAt: decidedAt };
    return { kind: 'done', alreadySet: decided.outcome === 'already_set', noticeUnknown: notice === 'unknown' };
  } catch (cause) {
    const read = await readDecision(db, eventId).catch(() => null);
    if (!read) return { kind: 'unverified', cause };
    const current = read.status;
    // 判断を確かめた後に、ほかの人が別の判断へ変えていた。同じ判断に戻っていても、別の版として扱う。
    if (version && (current !== status || read.decidedAt !== version.decidedAt)) {
      // 使わなくなった版の、待っている知らせの記録を片付ける。消せなくても、今の版でないので一覧にも送信にも出ない。
      if (status === 'approved' && version.decidedAt) await dropHeldNoticeOf(db, eventId, version.decidedAt).catch(() => undefined);
      return { kind: 'refused', outcome: 'conflict', currentStatus: current };
    }
    if (current === status) {
      logger.error('conversions.approval_followup_failed');
      if (!audited && expectedStatus !== status) audit();
      return { kind: 'followup_left' };
    }
    // 保存した後に、ほかの人が別の判断へ変えていた。
    if (current !== expectedStatus) {
      return { kind: 'refused', outcome: 'conflict', currentStatus: current };
    }
    throw cause;
  }
}

/** 今の判断と版。対象が無ければ null。 */
async function readDecision(db: D1Database, eventId: string): Promise<SavedDecision | null> {
  const row = await db
    .prepare(`SELECT approval_status, approved_at, 1 AS found FROM conversion_events WHERE id = ? AND affiliate_id IS NOT NULL`)
    .bind(eventId)
    .first<{ approval_status: string | null; approved_at: string | null; found: number }>();
  if (!row?.found) return null;
  return {
    status: row.approval_status === 'approved' || row.approval_status === 'rejected' ? row.approval_status : 'pending',
    decidedAt: row.approved_at,
  };
}

/**
 * 承認の後の処理が済み、知らせだけが残った成果の知らせを送り直す。マイル・タグ・シナリオ・報酬の記録は動かさない。
 * 人が取り除いたタグをもう一度付けないため、知らせだけの印が付いた送り直しはここを通す。
 *
 * 画面の印は目安で、送ってよいかはここで今の記録から決める。
 * seenApprovedAt は画面が見ていた承認の版。今の版と違えば何もせず断る。
 * 報酬の記録が食い違っている時と、今の版で後の処理が済んだ記録（知らせの段まで進んだ記録）が無い時は、送らずに残りを返す。
 */
export async function runApprovalNoticeOnly(c: Context<Env>, eventId: string, seenApprovedAt: string): Promise<ApprovalRun> {
  const db = c.env.DB;
  try {
    const decision = await readDecision(db, eventId);
    if (!decision) return { kind: 'refused', outcome: 'not_found', currentStatus: 'pending' };
    if (decision.status !== 'approved' || decision.decidedAt === null || decision.decidedAt !== seenApprovedAt) {
      return { kind: 'refused', outcome: 'conflict', currentStatus: decision.status };
    }
    const approvedAt = decision.decidedAt;
    if (await rewardOutOfSync(db, eventId)) return { kind: 'rest_left', rest: 'ledger' };
    const record = await readApprovalNoticeRecord(db, eventId, approvedAt);
    // 知らせが後の処理を待っている間は、後の処理が済んでいない。
    if (!record.marked && (record.status === null || record.waiting)) return { kind: 'rest_left', rest: 'followup' };
    // 知らせを先に送っていた古い順番の成果は、知らせの記録があっても案件の動作が残っていることがある。
    if (await conversionOfferActionsLeft(db, eventId)) return { kind: 'rest_left', rest: 'followup' };
    const owner = await db
      .prepare(`SELECT a.line_account_id FROM conversion_events ce JOIN affiliates a ON a.id = ce.affiliate_id WHERE ce.id = ?`)
      .bind(eventId)
      .first<{ line_account_id: string | null }>();
    // 店の無い古い紹介者の知らせは店ごとの一覧に無いので、今の記録から決める。送ってよいか・どこへ送るかは承認の時と同じ。
    if (!owner?.line_account_id) {
      if (record.status !== 'failed') return recordedNoticeRun(db, eventId, approvedAt);
      return noticeRun(await notifyApprovalOnce(db, c.env, eventId, approvedAt), approvedAt);
    }
    const tenantId = c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID;
    const resent = await resendApprovalNotice(db, c.env, { tenantId, lineAccountId: owner.line_account_id, eventId });
    if (resent.kind === 'sent') return done();
    if (resent.kind === 'changed') {
      const now = await readDecision(db, eventId);
      return { kind: 'refused', outcome: 'conflict', currentStatus: now?.status ?? 'pending' };
    }
    // この店に済んでいない知らせが無い。送ってあるか、送る相手か設定が無くて送らなかった。
    if (resent.kind === 'missing') return recordedNoticeRun(db, eventId, approvedAt);
    return noticeRun(resent.notice, approvedAt);
  } catch (cause) {
    return { kind: 'unverified', cause };
  }
}

/** 知らせを送ろうとした結果を、画面への返事にする。 */
function noticeRun(notice: ApprovalNotice, approvedAt: string): ApprovalRun {
  if (notice === 'none') return { kind: 'notice_none' };
  if (notice === 'refused' || notice === 'sending') return { kind: 'notice_left', notice, approvedAt };
  return done(notice === 'unknown');
}

/** 送り直す知らせが無い時に、今の記録から返事を決める。 */
async function recordedNoticeRun(db: D1Database, eventId: string, approvedAt: string): Promise<ApprovalRun> {
  const now = await readApprovalNoticeRecord(db, eventId, approvedAt);
  if (now.status === 'succeeded') return done();
  if (now.status === 'in_progress' && (now.leaseExpiresAt ?? '') > new Date().toISOString()) {
    return { kind: 'notice_left', notice: 'sending', approvedAt };
  }
  if (now.status === 'in_progress' || now.status === 'unknown') return done(true);
  return { kind: 'notice_none' };
}

const done = (noticeUnknown = false): ApprovalRun => ({ kind: 'done', alreadySet: true, noticeUnknown });
