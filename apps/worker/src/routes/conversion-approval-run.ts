import type { Context } from 'hono';
import { logger } from '@line-crm/shared/server';
import { decideConversionApproval, syncAffiliateConversionMileage } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { notifyApprovalOnce, runApprovedConversionOfferActions } from './conversions-definition.js';

type Decision = 'approved' | 'rejected';
type Decided = Awaited<ReturnType<typeof decideConversionApproval>>;
type OfferActionFailures = Awaited<ReturnType<typeof runApprovedConversionOfferActions>>;

export type ApprovalRun =
  | { kind: 'refused'; outcome: 'not_found' | 'conflict' | 'unbillable'; currentStatus: Decided['currentStatus'] }
  /** 差し引いた分を一度返した成果。もう一度は返せないので、認め直しを断った。 */
  | { kind: 'return_limit'; amount: number; currentStatus: Decided['currentStatus'] }
  | { kind: 'done'; alreadySet: boolean }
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

/** 認め直しを断った理由と、手で払う案内。1件でもまとめてでも同じ文を出す。 */
export function returnLimitMessage(amount: number): string {
  return `認め直せませんでした。この成果は、差し引いた分を一度返しているため、もう一度は自動で返せません。払う場合は、¥${amount.toLocaleString('ja-JP')} を手で振り込んでください。`;
}

/**
 * 判断を保存し、続けて後の処理を走らせる。単体と一括で共用する。
 *
 * 判断の保存と後の処理は別々の書き込みなので、途中の例外だけでは保存の成否が決まらない。
 * 例外の時は今の状態を読み直し、求めた判断になっていれば「保存済み・後の処理が残った」と返す。
 * 状態を読めない時は「確認できない」と返す。例外を投げるのは、まだ保存されていないと読めた時だけ。
 * 確かめるのはここの1回だけにする。呼ぶ側で読み直すと、別の時点の状態で分類してしまう。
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
  try {
    const decided = await decideConversionApproval(db, eventId, status, expectedStatus);
    if (decided.outcome === 'return_limit') {
      return { kind: 'return_limit', amount: decided.amount ?? 0, currentStatus: decided.currentStatus };
    }
    if (decided.outcome !== 'updated' && decided.outcome !== 'already_set') {
      return { kind: 'refused', outcome: decided.outcome, currentStatus: decided.currentStatus };
    }
    audit();
    audited = true;
    // 前回落ちた分を直せるよう、already_set でも後の処理を走らせる。どれも同じ判断では1回分しか残らない。
    await syncAffiliateConversionMileage(db, eventId, status);
    if (status === 'approved') {
      await notifyApprovalOnce(db, c.env, eventId);
      const failures = await runApprovedConversionOfferActions(db, eventId);
      if (failures.length > 0) return { kind: 'offer_actions_left', failures };
    }
    return { kind: 'done', alreadySet: decided.outcome === 'already_set' };
  } catch (cause) {
    const current = await readApprovalStatus(db, eventId);
    if (current === null) return { kind: 'unverified', cause };
    if (current === status) {
      logger.error('conversions.approval_followup_failed');
      if (!audited) audit();
      return { kind: 'followup_left' };
    }
    // 保存した後に、ほかの人が別の判断へ変えていた。
    if (current !== expectedStatus) {
      return { kind: 'refused', outcome: 'conflict', currentStatus: current };
    }
    throw cause;
  }
}

/** 今の判断。読めない時は null で、保存できたとも、できていないとも言わない。 */
async function readApprovalStatus(db: D1Database, eventId: string): Promise<Decided['currentStatus'] | null> {
  try {
    const row = await db
      .prepare(`SELECT approval_status, 1 AS found FROM conversion_events WHERE id = ? AND affiliate_id IS NOT NULL`)
      .bind(eventId)
      .first<{ approval_status: string | null; found: number }>();
    if (!row?.found) return null;
    return row.approval_status === 'approved' || row.approval_status === 'rejected' ? row.approval_status : 'pending';
  } catch {
    return null;
  }
}
