import { logger } from '@line-crm/shared/server';
import {
  APPROVAL_NOTICE_WAITING_CODE, dropHeldApprovalNotice, getApprovalNotice, getApprovalNotificationState, getConversionApprovalNotifyInfo, holdApprovalNotice as holdNoticeRecord,
  markApprovalNotified, releaseApprovalNotification,
} from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createBroadcastRetryKey } from '../features/broadcasts/broadcast-retry-key/index.js';
import { notifyAffiliateApproval } from '../services/affiliate-notifier.js';
import { classifyLineOutboundFailure, completeOutboundSendStatement, failOutboundSend, hashOutboundPayload } from '../services/outbound-idempotency.js';

/**
 * 承認の知らせの結果。
 * none は送る相手や設定が無い。refused は LINE にはっきり断られ、もう一度送れる。
 * sending はほかの要求が送っている途中。unknown は届いたか分からず、二重に届くのを防ぐため送り直さない。
 */
export type ApprovalNotice = 'sent' | 'none' | 'refused' | 'sending' | 'unknown';

const SENDING_LEASE_MS = 60_000;

/** 届いていないと言い切れる失敗か。通信切れ・時間切れ・LINE 側の障害は、届いているかもしれない。 */
function refusedCode(error: unknown, now: string): string | null {
  if ((error as { notStarted?: unknown } | null)?.notStarted === true) return 'LINE_NOT_STARTED';
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status !== 'number' || status < 400 || status >= 500 || status === 408 || status === 409) return null;
  return classifyLineOutboundFailure(error, now).code;
}

/**
 * 承認の知らせを、同じ承認世代につき1回だけ送る。
 *
 * 順番は「送信権の確保→送信→結果の記録」。確保は、今も承認済みで版が同じ時だけ通り、送信中の記録も同じまとまりで残す。
 * 確保できなかった側は送らず、先に取った側の記録から今の状態を返す。
 * 例外は、送る前の読み書きで止まった時だけ投げる。
 */
export async function notifyApprovalOnce(
  db: D1Database,
  env: Env['Bindings'],
  eventId: string,
  approvedAt: string | null,
): Promise<ApprovalNotice> {
  if (!approvedAt) return 'none';
  const key = await createBroadcastRetryKey('affiliate-approval', eventId, approvedAt);
  const state = await getApprovalNotificationState(db, eventId);
  if (!state.send) return recordedNotice(db, key);
  const info = await getConversionApprovalNotifyInfo(db, eventId);
  // 紹介者が成果の通知を切っているときは送信処理に進まない。待たせていた記録も、送らないと決まったので消す。
  if (!info || !info.notifyOnConversion) {
    await dropHeldApprovalNotice(db, key);
    return 'none';
  }
  const now = new Date();
  const leaseToken = crypto.randomUUID();
  const claimed = await markApprovalNotified(db, eventId, approvedAt, {
    key, leaseToken, now: now.toISOString(), leaseExpiresAt: new Date(now.getTime() + SENDING_LEASE_MS).toISOString(),
    payloadHash: await hashOutboundPayload(JSON.stringify([info.affiliateId, info.offerName, info.rewardAmount])),
  });
  if (!claimed) return recordedNotice(db, key);
  let skipped = false;
  try {
    const pushed = await notifyAffiliateApproval(db, env, info.affiliateId, info.offerName, info.rewardAmount, key);
    // 今の店で送り先を確かめられなかった。送っていないが、どこへ送るべきかを人が確かめるまで送り直さない。
    if (pushed === 'recipient_unknown') return unknownNotice(db, key, leaseToken, 'AFFILIATE_RECIPIENT_UNKNOWN');
    skipped = pushed === 'skipped';
  } catch (error) {
    return failedNotice(db, eventId, approvedAt, key, leaseToken, error);
  }
  if (skipped) {
    // 1通も送っていない。送信の記録を消せない時は、断られた物として残し、届いたか分からない物にはしない。
    const at = new Date().toISOString();
    const removed = await db.prepare(`DELETE FROM outbound_send_requests WHERE idempotency_key = ? AND lease_token = ?`)
      .bind(key, leaseToken).run().then(() => true, () => false);
    if (!removed) await releaseApprovalNotification(db, eventId, approvedAt, { key, leaseToken, code: 'LINE_NOT_SENT', now: at }).catch(() => false);
    return 'none';
  }
  try {
    const saved = await completeOutboundSendStatement(db, { key, responseId: key, leaseToken, now: new Date().toISOString() }).run();
    if ((saved.meta?.changes ?? 0) === 1) return 'sent';
  } catch {
    // LINE は受け付けた後なので、届いたか分からない。
  }
  return unknownNotice(db, key, leaseToken);
}

/**
 * 承認を保存した直後に、その版の知らせを「後の処理が済むまで待っている」と残す。送るのは notifyApprovalOnce。
 * 戻り値は、今その版の知らせが待っている状態か。紹介者が知らせを受け取らない時は残さず false。
 */
export async function holdApprovalNotice(db: D1Database, eventId: string, approvedAt: string): Promise<boolean> {
  const key = await approvalNoticeKeyOf(eventId)(approvedAt);
  return holdNoticeRecord(db, eventId, approvedAt, { key, now: new Date().toISOString() });
}

/** その成果の承認の知らせの鍵を、承認の版から作る。 */
export function approvalNoticeKeyOf(eventId: string): (approvedAt: string) => Promise<string> {
  return (approvedAt) => createBroadcastRetryKey('affiliate-approval', eventId, approvedAt);
}

/** 判断が変わって使わなくなった版の、待っている記録を消す。 */
export async function dropHeldNoticeOf(db: D1Database, eventId: string, approvedAt: string): Promise<void> {
  await dropHeldApprovalNotice(db, await createBroadcastRetryKey('affiliate-approval', eventId, approvedAt));
}

/** 送る途中の失敗。はっきり断られて記録も戻せた時だけ refused、ほかは届いたか分からない。 */
async function failedNotice(db: D1Database, eventId: string, approvedAt: string, key: string, leaseToken: string, error: unknown): Promise<ApprovalNotice> {
  const at = new Date().toISOString();
  const code = refusedCode(error, at);
  if (code && await releaseApprovalNotification(db, eventId, approvedAt, { key, leaseToken, code, now: at }).catch(() => false)) {
    logger.error('conversions.approval_notice_refused');
    return 'refused';
  }
  return unknownNotice(db, key, leaseToken);
}

async function unknownNotice(db: D1Database, key: string, leaseToken: string, code = 'LINE_DELIVERY_UNKNOWN'): Promise<ApprovalNotice> {
  logger.error('conversions.approval_notice_unknown');
  await failOutboundSend(db, {
    key, leaseToken, status: 'unknown', code, retryable: false, nextRetryAt: null, now: new Date().toISOString(),
  }).catch(() => undefined);
  return 'unknown';
}

/**
 * 送信権を取れなかった時の、今の状態。印だけがあって記録の無い古い成果は、送ってある。
 * 待ちの行は、まだ1通も送っていない記録なので、断られた物とは読まない。
 */
async function recordedNotice(db: D1Database, key: string): Promise<ApprovalNotice> {
  const row = await db.prepare(`SELECT status, failure_code, lease_expires_at FROM outbound_send_requests WHERE idempotency_key = ?`)
    .bind(key).first<{ status: string; failure_code: string | null; lease_expires_at: string | null }>();
  if (!row || row.status === 'succeeded') return 'sent';
  if (row.status === 'failed' && row.failure_code === APPROVAL_NOTICE_WAITING_CODE) return 'none';
  if (row.status === 'failed') return 'refused';
  return row.status === 'in_progress' && (row.lease_expires_at ?? '') > new Date().toISOString() ? 'sending' : 'unknown';
}

/**
 * 知らせだけをもう一度送った結果。
 * missing は、この店に済んでいない知らせの記録が無い。waiting は、送る前から送っている途中か届いたか分からない物で、送っていない。
 * changed は、送る直前に判断が変わっていた。left は送ろうとして済まなかった。
 */
export type NoticeResend =
  | { kind: 'sent' }
  | { kind: 'missing' }
  | { kind: 'waiting'; notice: 'sending' | 'unknown' }
  | { kind: 'changed' }
  | { kind: 'left'; notice: 'refused' | 'sending' | 'unknown' | 'none' };

/**
 * 承認の後の処理（マイル・タグ・シナリオ・報酬の記録）は通さず、断られた知らせだけを送り直す。
 * 送り直すのは LINE にはっきり断られた物だけ。送っている途中・届いたか分からない物は、今の状態を返すだけにする。
 * 例外は、送る前の読み書きで止まった時だけ投げる。
 */
export async function resendApprovalNotice(
  db: D1Database,
  env: Env['Bindings'],
  input: { tenantId: string; lineAccountId: string; eventId: string },
): Promise<NoticeResend> {
  const notice = await getApprovalNotice(db, input);
  if (!notice) return { kind: 'missing' };
  if (notice.kind !== 'refused') return { kind: 'waiting', notice: notice.kind };
  const sent = await notifyApprovalOnce(db, env, input.eventId, notice.approvedAt);
  if (sent === 'sent') return { kind: 'sent' };
  // 送れなかったのは、送る直前に判断が変わっていたためかもしれない。新しい版の知らせが断られていても、別の知らせとして扱う。
  if (sent === 'refused' && (await getApprovalNotice(db, input))?.approvedAt !== notice.approvedAt) return { kind: 'changed' };
  return { kind: 'left', notice: sent };
}
