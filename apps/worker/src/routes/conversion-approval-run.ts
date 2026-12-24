import type { Context } from 'hono';
import { logger } from '@line-crm/shared/server';
import { decideConversionApproval, syncAffiliateConversionMileage } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { notifyApprovalOnce, type ApprovalNotice } from './conversion-approval-notice.js';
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
  /** 知らせだけが残った。refused は断られていて送り直せる。sending はほかの要求が送っている途中。 */
  | { kind: 'notice_left'; notice: 'refused' | 'sending' }
  /** 判断は保存済み。案件の動作だけが残った。 */
  | { kind: 'offer_actions_left'; failures: OfferActionFailures }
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

/** 承認は済み、知らせだけが済んでいない時の案内。 */
export const NOTICE_TEXT = {
  refused: '承認は保存しました。LINEの知らせは、まだ送れていません。もう一度送ると、知らせを送り直し、案件の動作（タグ・シナリオ）も確かめ直します。',
  sending: '承認は保存しました。LINEの知らせは、ほかの操作で送っている途中です。少し待ってからもう一度送ると、結果を確かめます。',
  unknown: 'LINEの知らせが届いたか分かりません。紹介者に届いたか確かめてください。二重に届かないよう、送り直しません。',
} as const;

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
    const decided = await decideConversionApproval(db, eventId, status, expectedStatus);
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
    // 前回落ちた分を直せるよう、already_set でも後の処理を走らせる。どれも同じ判断では1回分しか残らない。
    await syncAffiliateConversionMileage(db, eventId, status, decidedAt);
    const stillDecided = async () => {
      const now = await readDecision(db, eventId);
      return now?.status === status && now.decidedAt === decidedAt;
    };
    let notice: ApprovalNotice = 'none';
    let failures: OfferActionFailures = [];
    if (status === 'approved') {
      notice = await notifyApprovalOnce(db, c.env, eventId, decidedAt);
      failures = await runApprovedConversionOfferActions(db, eventId, stillDecided);
    }
    const last = await readDecision(db, eventId);
    if (last?.status !== status || last.decidedAt !== decidedAt) {
      return { kind: 'refused', outcome: 'conflict', currentStatus: last?.status ?? 'pending' };
    }
    if (failures.length > 0) return { kind: 'offer_actions_left', failures };
    if (notice === 'refused' || notice === 'sending') return { kind: 'notice_left', notice };
    return { kind: 'done', alreadySet: decided.outcome === 'already_set', noticeUnknown: notice === 'unknown' };
  } catch (cause) {
    const read = await readDecision(db, eventId).catch(() => null);
    if (!read) return { kind: 'unverified', cause };
    const current = read.status;
    // 判断を確かめた後に、ほかの人が別の判断へ変えていた。同じ判断に戻っていても、別の版として扱う。
    if (version && (current !== status || read.decidedAt !== version.decidedAt)) {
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
