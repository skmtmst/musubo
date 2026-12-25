import { formatYen as sharedFormatYen } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { LineClient } from '@line-crm/line-sdk';
import type { Env } from '../worker-env.js';
import { resolveFriendOfLoginChannel } from './affiliate-self-auth.js';
import { openOwnStatement } from './affiliate-statement-access.js';
import { customerLiffId } from './download-entrypoints.js';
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
  LINE_STATEMENT_RETRY_KEY_TTL_MS,
  STATEMENT_LINK_MARGIN_MS,
  STATEMENT_NOTICE_PENDING_CODE,
  STATEMENT_NOTICE_SKIPPED_CODE,
  getAffiliateById,
  getFriendById,
  getLineAccountById,
  getStatementExpiry,
  hasStatementNotice,
  isStatementExpired,
  statementLinkState,
  type AffiliateStatementLinkState,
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
  /** false の時だけ、送信の記録が無い。 */
  recorded?: boolean;
  /** 受取人がリンクを開けない（または期限が近い）ために送らなかった時の理由。 */
  link?: Exclude<AffiliateStatementLinkState, 'open'>;
}

/** 知らせの送信の鍵。発行の時は明細1枚につき1つ、期限を延ばした後は、延ばした期限ごとに1つに決まる。 */
export function affiliateStatementNoticeKey(statementId: string, extendedUntil: string | null = null): Promise<string> {
  return createOutboundRetryKey('affiliate-statement-notify', statementId, ...(extendedUntil ? [extendedUntil] : []));
}

/** 今の知らせ。延ばした時に一緒に作った知らせがあればそれ、無ければ発行の時の知らせ。 */
export async function currentStatementNotice(db: D1Database, statementId: string): Promise<{ key: string; extendedUntil: string | null }> {
  return statementNoticeFor(db, statementId, await getStatementExpiry(db, statementId));
}

/** 期限 expiresAt の時に使う知らせ。延ばした期限なら、その期限の知らせの記録がある。無ければ発行の時の知らせ。 */
export async function statementNoticeFor(db: D1Database, statementId: string, expiresAt: string | null): Promise<{ key: string; extendedUntil: string | null }> {
  if (expiresAt) {
    const key = await affiliateStatementNoticeKey(statementId, expiresAt);
    if (await hasStatementNotice(db, key)) return { key, extendedUntil: expiresAt };
  }
  return { key: await affiliateStatementNoticeKey(statementId), extendedUntil: null };
}

export async function buildAffiliateStatementOutboundMeta(
  statementId: string,
  text: string,
  extendedUntil: string | null = null,
): Promise<{ idempotencyKey: string; resourceId: string; payloadHash: string }> {
  const [idempotencyKey, payloadHash] = await Promise.all([
    affiliateStatementNoticeKey(statementId, extendedUntil),
    hashOutboundPayload(text),
  ]);
  return {
    idempotencyKey,
    resourceId: `affiliate-statement:${statementId}`,
    payloadHash,
  };
}

/**
 * 送る直前に、受取人が明細を本当に開けるか。リンクの入口・本人の確認・ダウンロードの口と同じ関数で確かめる。
 * LIFF ID の先頭は LINE ログインのチャネルなので、本人のトークンが解決される店も同じ関数で分かる。
 */
async function statementNoticeLink(
  input: { env: Env['Bindings']; lineAccountId: string; statementId: string },
  lineUserId: string,
  nowMs: number,
): Promise<AffiliateStatementLinkState> {
  const { env, lineAccountId, statementId } = input;
  const liffId = await customerLiffId(env.DB, lineAccountId);
  if (!liffId) return 'store_unready';
  const resolved = await resolveFriendOfLoginChannel(env, liffId.split('-')[0]!, lineUserId);
  if (!('lineAccountId' in resolved) || resolved.lineAccountId !== lineAccountId) return 'store_unready';
  if (resolved.status === 'no_friend') return 'unopenable';
  const opened = await openOwnStatement(env, resolved, statementId, { checkFile: true, now: new Date(nowMs).toISOString() });
  if (opened.status === 'ok') return statementLinkState(opened.file.statement.expiresAt, nowMs);
  if (opened.status !== 'not_found') return 'unopenable';
  return await isStatementExpired(env.DB, statementId, nowMs) ? 'expired' : 'unopenable';
}

/**
 * 期限を延ばす前に、期限のほかに知らせを送れない・開けない理由が無いかを確かめる。null なら延ばせる。
 * 期限が切れる前の時刻で、送る直前と同じ確かめをする。
 */
export async function statementExtensionProblem(input: {
  env: Env['Bindings']; lineAccountId: string; affiliateId: string; statementId: string; expiresAt: string;
}): Promise<'not_linked' | 'store_unready' | 'unopenable' | null> {
  const target = await resolveAffiliatePushTarget(input.env.DB, input.env, input.affiliateId);
  if (!target) return 'not_linked';
  const link = await statementNoticeLink(input, target.lineUserId, Date.parse(input.expiresAt) - 2 * STATEMENT_LINK_MARGIN_MS);
  if (link === 'open') return null;
  return link === 'store_unready' ? link : 'unopenable';
}

/**
 * 明細の知らせを送る、ただ1つの場所。発行・一括の発行・送り直しのどの口もここを通り、
 * 受取人がリンクを開けない時は、送信の記録を変えずに送らない。
 */
export async function deliverAffiliateStatementNotice(input: {
  db: D1Database;
  env: Env['Bindings'];
  lineAccountId: string;
  affiliateId: string;
  statementId: string;
  /** 知らせの文。期限を延ばした後の知らせには、延ばした期限が渡る。 */
  text: (extendedUntil: string | null) => string;
  mode: 'initial' | 'retry_failed_only';
  now?: string;
}): Promise<StatementNoticeDeliveryResult> {
  const now = input.now ?? new Date().toISOString();
  const { extendedUntil } = await currentStatementNotice(input.db, input.statementId);
  const text = input.text(extendedUntil);
  const { idempotencyKey: key, resourceId, payloadHash } =
    await buildAffiliateStatementOutboundMeta(input.statementId, text, extendedUntil);

  const existing = await input.db
    .prepare(
      `SELECT status, failure_code, retryable, next_retry_at, created_at
         FROM outbound_send_requests
        WHERE idempotency_key = ?`,
    )
    .bind(key)
    .first<{
      status: string;
      failure_code: string | null;
      retryable: number;
      next_retry_at: string | null;
      created_at: string;
    }>();

  if (!existing) {
    if (input.mode === 'retry_failed_only') {
      return { attempted: false, status: 'unknown', retryable: false, retried: false, recorded: false };
    }
  } else {
    if (existing.status === 'succeeded') {
      return { attempted: false, status: 'sent', retryable: false, retried: false };
    }
    if (existing.status === 'unknown' || existing.status === 'in_progress') {
      return { attempted: false, status: 'unknown', retryable: false, retried: false };
    }
    if (existing.status === 'failed') {
      if (existing.failure_code === STATEMENT_NOTICE_SKIPPED_CODE) {
        return { attempted: false, status: 'skipped', retryable: false, retried: false };
      }
      if (existing.failure_code === 'LINE_TEMPORARILY_UNAVAILABLE') {
        const createdMs = Date.parse(existing.created_at);
        const nowMs = Date.parse(now);
        if (!Number.isFinite(createdMs) || nowMs - createdMs >= LINE_STATEMENT_RETRY_KEY_TTL_MS) {
          await input.db
            .prepare(
              `UPDATE outbound_send_requests
                  SET status = 'unknown',
                      failure_code = 'LINE_RETRY_KEY_EXPIRED',
                      retryable = 0,
                      next_retry_at = NULL,
                      last_failed_at = ?,
                      updated_at = ?,
                      lease_token = NULL,
                      lease_expires_at = NULL
                WHERE idempotency_key = ?
                  AND status = 'failed'
                  AND failure_code = 'LINE_TEMPORARILY_UNAVAILABLE'`,
            )
            .bind(now, now, key)
            .run();
          return { attempted: false, status: 'unknown', retryable: false, retried: false };
        }
      }
      if (existing.retryable !== 1) {
        return { attempted: false, status: 'failed', retryable: false, retried: false };
      }
      if (
        input.mode === 'retry_failed_only'
        && existing.next_retry_at != null
        && existing.next_retry_at > now
      ) {
        return { attempted: false, status: 'failed', retryable: true, retried: false };
      }
    }
  }

  const target = await resolveAffiliatePushTarget(input.db, input.env, input.affiliateId);
  if (!target) {
    if (!existing || existing.failure_code === STATEMENT_NOTICE_PENDING_CODE) {
      const written = await input.db
        .prepare(
          `INSERT INTO outbound_send_requests
             (idempotency_key, channel, resource_id, payload_hash, line_account_id, status,
              failure_code, attempt_count, retryable, next_retry_at, last_failed_at,
              lease_token, lease_expires_at, created_at, updated_at)
           VALUES (?, 'line', ?, ?, ?, 'failed', ?, 1, 0, NULL, ?, NULL, NULL, ?, ?)
           ON CONFLICT(idempotency_key) DO UPDATE
              SET status = 'failed',
                  failure_code = excluded.failure_code,
                  retryable = 0,
                  next_retry_at = NULL,
                  last_failed_at = excluded.last_failed_at,
                  updated_at = excluded.updated_at,
                  lease_token = NULL,
                  lease_expires_at = NULL
            WHERE outbound_send_requests.status = 'failed'
              AND outbound_send_requests.failure_code = ?`,
        )
        .bind(
          key,
          resourceId,
          payloadHash,
          input.lineAccountId,
          STATEMENT_NOTICE_SKIPPED_CODE,
          now,
          now,
          now,
          STATEMENT_NOTICE_PENDING_CODE,
        )
        .run();
      if ((written.meta?.changes ?? 0) === 1) return { attempted: false, status: 'skipped', retryable: false, retried: false };
      // 読んだ後に、ほかの操作が送り終えたか、届いたか分からない状態にしていた。記録は変えず、今の状態を返す。
      return latestStatementNotice(input.db, key);
    }
    return { attempted: false, status: 'failed', retryable: false, retried: false };
  }

  let link: AffiliateStatementLinkState;
  try {
    link = await statementNoticeLink(input, target.lineUserId, Date.parse(now));
  } catch {
    // 確かめられない時は送らない。記録はそのままなので、後からもう一度送れる。
    logger.error('affiliate_notifier.statement_link_check_failed');
    return { attempted: false, status: 'failed', retryable: true, retried: false };
  }
  if (link !== 'open') {
    return { attempted: false, status: 'failed', retryable: false, retried: false, link };
  }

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

  const isFirstRealAttempt =
    reservation.kind === 'acquired'
    || reservation.previousFailureCode === STATEMENT_NOTICE_PENDING_CODE;
  if (reservation.kind === 'retry' && reservation.previousFailureCode === STATEMENT_NOTICE_PENDING_CODE) {
    await input.db
      .prepare(
        `UPDATE outbound_send_requests
            SET created_at = ?, attempt_count = 1
          WHERE idempotency_key = ? AND status = 'in_progress' AND lease_token = ?`,
      )
      .bind(now, key, reservation.leaseToken)
      .run();
  }

  const retried = !isFirstRealAttempt;
  const client = new LineClient(target.accessToken);
  let accepted = false;
  try {
    await client.pushMessage(target.lineUserId, [{ type: 'text', text }], key);
    accepted = true;
    const saved = await completeOutboundSendStatement(input.db, {
      key,
      responseId: key,
      leaseToken: reservation.leaseToken,
      now,
    }).run();
    if ((saved.meta?.changes ?? 0) !== 1) {
      throw new Error('statement_notice_completion_not_saved');
    }
    return { attempted: true, status: 'sent', retryable: false, retried };
  } catch (err) {
    logger.error('affiliate_notifier.notify_affiliate_failed');
    const classified = accepted
      ? {
          status: 'unknown' as const,
          code: 'LINE_DELIVERY_UNKNOWN',
          retryable: false,
          nextRetryAt: null,
        }
      : classifyLineOutboundFailure(err, now);
    const hasExplicitRetryAfter =
      !accepted && (err as { retryAfter?: unknown } | null)?.retryAfter != null;
    await failOutboundSend(input.db, {
      key,
      leaseToken: reservation.leaseToken,
      status: classified.status,
      code: classified.code,
      retryable: classified.retryable,
      nextRetryAt: hasExplicitRetryAfter ? classified.nextRetryAt : null,
      now,
    }).catch(() => undefined);
    return {
      attempted: true,
      status: classified.status,
      retryable: classified.retryable,
      retried,
    };
  }
}

/** 送信の記録の今の状態を、送らずに返す。送り直しはしない。 */
async function latestStatementNotice(db: D1Database, key: string): Promise<StatementNoticeDeliveryResult> {
  const row = await db.prepare(`SELECT status, failure_code, retryable FROM outbound_send_requests WHERE idempotency_key = ?`)
    .bind(key).first<{ status: string; failure_code: string | null; retryable: number }>();
  if (row?.status === 'succeeded') return { attempted: false, status: 'sent', retryable: false, retried: false };
  if (row?.status === 'failed' && row.failure_code === STATEMENT_NOTICE_SKIPPED_CODE) {
    return { attempted: false, status: 'skipped', retryable: false, retried: false };
  }
  if (row?.status === 'failed') return { attempted: false, status: 'failed', retryable: row.retryable === 1, retried: false };
  return { attempted: false, status: 'unknown', retryable: false, retried: false };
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
