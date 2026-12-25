import { DEFAULT_TENANT_ID, formatYen as sharedFormatYen } from '@line-crm/shared';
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
  STATEMENT_NOTICE_PENDING_CODE,
  STATEMENT_NOTICE_SKIPPED_CODE,
  getAffiliateById,
  getFriendById,
  getLineAccountById,
  isStatementExpired,
  statementLinkState,
  type AffiliateStatementLinkState,
} from '@line-crm/db';

/** 友だち追加と成果承認は、成果を上げた友だちでなくリンク所有者へ通知する。本人の所属アカウントからトークンを解決する。友だち追加の失敗は帰属を止めず、承認通知は notifyApprovalOnce が結果を記録し、はっきり断られた時だけ、承認を保ったまま再試行で補う。 */

/** 代替の送信トークン解決に必要な設定だけを受け取る。 */
export interface AffiliateNotifierEnv {
  LINE_CHANNEL_ACCESS_TOKEN: string;
}

type Recipient = { affiliateAccountId: string | null; friend: NonNullable<Awaited<ReturnType<typeof getFriendById>>> & { line_user_id: string } };

/** 紹介者と、結び付いた友だち。友だちか LINE ID が無ければ null。 */
async function readAffiliateRecipient(db: D1Database, affiliateId: string): Promise<Recipient | null> {
  const affiliate = await getAffiliateById(db, affiliateId);
  if (!affiliate?.friend_id) return null;
  const friend = await getFriendById(db, affiliate.friend_id);
  if (!friend?.line_user_id) return null;
  return { affiliateAccountId: affiliate.line_account_id ?? null, friend: friend as Recipient['friend'] };
}

/** 友だちの店のトークン。店が止まっているか、トークンが無ければ null。店の無い友だちは既定のトークンを使う。 */
async function pushTargetOf(
  db: D1Database,
  env: AffiliateNotifierEnv,
  friend: Recipient['friend'],
): Promise<{ lineUserId: string; accessToken: string; accountId: string | null } | null> {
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

async function resolveAffiliatePushTarget(db: D1Database, env: AffiliateNotifierEnv, affiliateId: string) {
  const recipient = await readAffiliateRecipient(db, affiliateId);
  return recipient ? pushTargetOf(db, env, recipient.friend) : null;
}

/**
 * 店の無い古い記録を読む時の既定の店。1店だけで使っていた頃の記録は、組織の既定の店の物として読む。
 * 稼働中の既定の店が無ければ null。
 */
async function legacyDefaultAccountId(db: D1Database): Promise<string | null> {
  const row = await db.prepare(`SELECT id FROM line_accounts WHERE is_default = 1
    AND COALESCE(tenant_id, ?) = ? AND is_active = 1 AND archived_at IS NULL LIMIT 1`)
    .bind(DEFAULT_TENANT_ID, DEFAULT_TENANT_ID).first<{ id: string }>();
  return row?.id ?? null;
}

/**
 * 紹介者の今の店と友だちの店が同じか。友だちの店の状態やトークンを見る前に決める。
 * 片方だけ店が無い時は、無い側を既定の店と読み、もう片方と同じだと確かめられた時だけ同じとする。両方無い古い組み合わせは同じとする。
 */
async function sameRecipientAccount(db: D1Database, recipient: Recipient): Promise<boolean> {
  const affiliateAccount = recipient.affiliateAccountId;
  const friendAccount = recipient.friend.line_account_id ?? null;
  if (affiliateAccount === friendAccount) return true;
  if (affiliateAccount && friendAccount) return false;
  return await legacyDefaultAccountId(db) === (affiliateAccount ?? friendAccount);
}

/** 参加者・結び付いた友だち・LINE ID・トークンがなければ送信しない。配送エラーは上へ渡し、公開の継続可能な入口で記録する。 */
async function pushAffiliate(
  db: D1Database,
  env: AffiliateNotifierEnv,
  affiliateId: string,
  text: string,
  retryKey?: string,
  options: { sameAccount?: boolean } = {},
): Promise<void | 'skipped' | 'recipient_unknown'> {
  const target = await (async () => {
    const recipient = await readAffiliateRecipient(db, affiliateId);
    if (!recipient) return null;
    // 紹介者の今の店と友だちの店が違えば、前の店の状態にかかわらず送らない。どこへ送るべきか分からないと返す。
    if (options.sameAccount && !await sameRecipientAccount(db, recipient)) return 'recipient_unknown' as const;
    return pushTargetOf(db, env, recipient.friend);
  })()
    // LINE へ送る前に止まった。送ったかもしれない失敗と分けられるよう、印を付ける。
    .catch((cause: unknown) => { throw Object.assign(new Error('affiliate_push_not_started', { cause }), { notStarted: true }); });
  if (!target) return 'skipped';
  if (target === 'recipient_unknown') return target;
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

/** 明細1枚につき1つに決まる、知らせの送信の鍵。 */
export function affiliateStatementNoticeKey(statementId: string): Promise<string> {
  return createOutboundRetryKey('affiliate-statement-notify', statementId);
}

export async function buildAffiliateStatementOutboundMeta(
  statementId: string,
  text: string,
): Promise<{ idempotencyKey: string; resourceId: string; payloadHash: string }> {
  const [idempotencyKey, payloadHash] = await Promise.all([
    affiliateStatementNoticeKey(statementId),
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
  const opened = await openOwnStatement(env, resolved, statementId, { checkFile: true });
  if (opened.status === 'ok') return statementLinkState(opened.file.statement.expiresAt, nowMs);
  if (opened.status !== 'not_found') return 'unopenable';
  return await isStatementExpired(env.DB, statementId, nowMs) ? 'expired' : 'unopenable';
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
  text: string;
  mode: 'initial' | 'retry_failed_only';
  now?: string;
}): Promise<StatementNoticeDeliveryResult> {
  const now = input.now ?? new Date().toISOString();
  const { idempotencyKey: key, resourceId, payloadHash } =
    await buildAffiliateStatementOutboundMeta(input.statementId, input.text);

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
      await input.db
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
      return { attempted: false, status: 'skipped', retryable: false, retried: false };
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
    await client.pushMessage(target.lineUserId, [{ type: 'text', text: input.text }], key);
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
): Promise<void | 'skipped' | 'recipient_unknown'> {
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
  // 承認の知らせは、紹介者の今の店から、その店の友だちへだけ送る。
  return pushAffiliate(db, env, affiliateId, text, retryKey, { sameAccount: true });
}
