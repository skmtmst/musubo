import { formatYen as sharedFormatYen } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { LineClient } from '@line-crm/line-sdk';
import { resolveLineToken } from './line-token.js';
import {
  classifyLineOutboundFailure,
  completeOutboundSendStatement,
  createOutboundRetryKey,
  failOutboundSend,
  hashOutboundPayload,
  reserveOutboundSend,
} from './outbound-idempotency.js';
import {
  getAffiliateById,
  getFriendById,
  getLineAccountById,
} from '@line-crm/db';

/** 友だち追加と成果承認は、成果を上げた友だちでなくリンク所有者へ通知する。本人の所属アカウントからトークンを解決する。友だち追加の失敗は帰属を止めず、承認通知の失敗は notifyApprovalOnce が実行権を解放し、承認を保ったまま再試行で補う。 */

/** 代替の送信トークン解決に必要な設定だけを受け取る。 */
export interface AffiliateNotifierEnv {
  LINE_CHANNEL_ACCESS_TOKEN: string;
}

async function resolveAffiliatePushTarget(
  db: D1Database,
  env: AffiliateNotifierEnv,
  affiliateId: string,
): Promise<{ lineUserId: string; accessToken: string; accountId: string | null } | null> {
  const affiliate = await getAffiliateById(db, affiliateId);
  if (!affiliate?.friend_id) return null;

  const friend = await getFriendById(db, affiliate.friend_id);
  if (!friend?.line_user_id) return null;

  let accountToken: string | null = null;
  let accountId: string | null = friend.line_account_id ?? null;
  if (friend.line_account_id) {
    const account = await getLineAccountById(db, friend.line_account_id);
    if (account && !account.is_active) return null;
    accountToken = account?.channel_access_token ?? null;
    accountId = account?.id ?? friend.line_account_id;
  }
  const accessToken = resolveLineToken({
    accountToken,
    defaultToken: env.LINE_CHANNEL_ACCESS_TOKEN,
    accountId,
    context: 'affiliate-notifier.push',
  });
  if (!accessToken) return null;
  return { lineUserId: friend.line_user_id, accessToken, accountId };
}

/** 参加者・結び付いた友だち・LINE ID・トークンがなければ送信しない。配送エラーは上へ渡し、公開の継続可能な入口で記録する。 */
async function pushAffiliate(
  db: D1Database,
  env: AffiliateNotifierEnv,
  affiliateId: string,
  text: string,
  retryKey?: string,
): Promise<void> {
  const target = await resolveAffiliatePushTarget(db, env, affiliateId);
  if (!target) return;
  const client = new LineClient(target.accessToken);
  if (retryKey) await client.pushMessage(target.lineUserId, [{ type: 'text', text }], retryKey);
  else await client.pushMessage(target.lineUserId, [{ type: 'text', text }]);
}

export type StatementNoticeStatus = 'sent' | 'failed' | 'unknown' | 'skipped';

export interface StatementNoticeDeliveryResult {
  attempted: boolean;
  status: StatementNoticeStatus;
  retryable: boolean;
  retried: boolean;
}

export async function deliverAffiliateStatementNotice(input: {
  db: D1Database;
  env: AffiliateNotifierEnv;
  lineAccountId: string;
  affiliateId: string;
  statementId: string;
  text: string;
  mode: 'initial' | 'retry_failed_only';
  now?: string;
}): Promise<StatementNoticeDeliveryResult> {
  const now = input.now ?? new Date().toISOString();
  const key = await createOutboundRetryKey('affiliate-statement-notify', input.statementId);
  const resourceId = `affiliate-statement:${input.statementId}`;

  if (input.mode === 'retry_failed_only') {
    const existing = await input.db
      .prepare(
        `SELECT status, retryable, next_retry_at
           FROM outbound_send_requests
          WHERE idempotency_key = ?`,
      )
      .bind(key)
      .first<{ status: string; retryable: number; next_retry_at: string | null }>();

    if (!existing || existing.status === 'succeeded') {
      return { attempted: false, status: 'sent', retryable: false, retried: false };
    }
    if (existing.status === 'unknown' || existing.status === 'in_progress') {
      return { attempted: false, status: 'unknown', retryable: false, retried: false };
    }
    if (
      existing.status !== 'failed'
      || existing.retryable !== 1
      || (existing.next_retry_at != null && existing.next_retry_at > now)
    ) {
      return {
        attempted: false,
        status: 'failed',
        retryable: existing.retryable === 1,
        retried: false,
      };
    }
  }

  const target = await resolveAffiliatePushTarget(input.db, input.env, input.affiliateId);
  if (!target) {
    return { attempted: false, status: 'skipped', retryable: false, retried: false };
  }

  const payloadHash = await hashOutboundPayload(input.text);
  const reservation = await reserveOutboundSend(input.db, {
    key,
    channel: 'line',
    resourceId,
    payloadHash,
    lineAccountId: input.lineAccountId,
    retryInProgress: false,
    now,
  });

  if (reservation.kind === 'replay') {
    return { attempted: false, status: 'sent', retryable: false, retried: false };
  }
  if (reservation.kind === 'unknown' || reservation.kind === 'in_progress') {
    return { attempted: false, status: 'unknown', retryable: false, retried: false };
  }
  if (reservation.kind === 'failed' || reservation.kind === 'conflict') {
    return {
      attempted: false,
      status: 'failed',
      retryable: reservation.kind === 'failed' ? reservation.retryable : false,
      retried: false,
    };
  }

  const retried = reservation.kind === 'retry';
  const client = new LineClient(target.accessToken);
  try {
    await client.pushMessage(target.lineUserId, [{ type: 'text', text: input.text }], key);
    await completeOutboundSendStatement(input.db, {
      key,
      responseId: key,
      leaseToken: reservation.leaseToken,
      now,
    }).run();
    return { attempted: true, status: 'sent', retryable: false, retried };
  } catch (err) {
    logger.error('affiliate_notifier.notify_affiliate_failed');
    const classified = classifyLineOutboundFailure(err, now);
    const hasExplicitRetryAfter =
      (err as { retryAfter?: unknown } | null)?.retryAfter != null;
    await failOutboundSend(input.db, {
      key,
      leaseToken: reservation.leaseToken,
      status: classified.status,
      code: classified.code,
      retryable: classified.retryable,
      nextRetryAt: hasExplicitRetryAfter ? classified.nextRetryAt : null,
      now,
    });
    return {
      attempted: true,
      status: classified.status,
      retryable: classified.retryable,
      retried,
    };
  }
}

/** 友だち追加など、従来の通知は主処理を止めない。 */
export async function notifyAffiliate(db: D1Database, env: AffiliateNotifierEnv, affiliateId: string, text: string): Promise<void> {
  try {
    await pushAffiliate(db, env, affiliateId, text);
  } catch (err) {
    logger.error("affiliate_notifier.notify_affiliate_failed");
  }
}


function formatYen(amount: number): string {
  return sharedFormatYen(amount).replace(/^¥/, '');
}

/**
 * A) 友だち追加通知 — a new friend was added through this affiliate's link.
 *
 * `offerName` is the offer (案件) name, or null for a 汎用リンク (generic link).
 */
export async function notifyAffiliateFriendAdd(
  db: D1Database,
  env: AffiliateNotifierEnv,
  affiliateId: string,
  offerName: string | null,
): Promise<void> {
  const offerLine = offerName && offerName.trim() ? offerName : '汎用リンク';
  const text =
    `🎉 あなたの紹介リンクから友だち追加がありました！\n` +
    `案件: ${offerLine}\n` +
    `『アフィリ』と送るとマイページで実績を確認できます`;
  await notifyAffiliate(db, env, affiliateId, text);
}

/** 案件名がある承認通知だけに固定報酬を含め、案件なしは一般的な承認文だけを送る。 */
export async function notifyAffiliateApproval(
  db: D1Database,
  env: AffiliateNotifierEnv,
  affiliateId: string,
  offerName: string | null,
  rewardAmount: number,
  retryKey?: string,
): Promise<void> {
  let text: string;
  if (offerName && offerName.trim()) {
    text =
      `✅ 成果が承認されました！\n` +
      `案件: ${offerName}\n` +
      `確定報酬: ¥${formatYen(rewardAmount)}\n` +
      `『アフィリ』と送るとマイページで確認できます`;
  } else {
    text =
      `✅ 成果が承認されました！\n` +
      `『アフィリ』と送るとマイページで確認できます`;
  }
  await pushAffiliate(db, env, affiliateId, text, retryKey);
}
