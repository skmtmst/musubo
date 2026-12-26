import { CouponDeliveryBlockedError } from './coupon-delivery-error.js';
import { failOutboundSend } from './outbound-idempotency.js';
import { logger } from '@line-crm/shared/server';
import {
  claimDueScheduledChatSends,
  getFriendById,
  getLineAccountById,
  markScheduledChatSendFailed,
  markScheduledChatSendSent,
  jstNow,
  SCHEDULED_CHAT_SEND_MAX_ATTEMPTS,
  type ScheduledChatSendRow,
  activeTenantLineAccountSql,
  recordSkippedDelivery,
  wasBeforeRestore,
} from '@line-crm/db';

import { stoppedTenantLineAccountSql } from './tenant-runtime-status.js';
import { resolveLineToken } from './line-token.js';
import { reserveOutboundSend, hashOutboundPayload, completeOutboundSendStatement, classifyLineOutboundFailure } from './outbound-idempotency.js';
import { buildChatMessage, ChatAttachmentError } from './chat-attachments.js';
import type { Message } from '@line-crm/line-sdk';
import { renderChatMessageContent } from './manual-send-interpolation.js';

// 期限が来た送信予約をLINEへpushするcron側の処理。
// 二重送信防止は3層: claimのCAS(status) + lease_token照合 + LINEへ同じ
// idempotency_keyを渡す(retry-key)。送信結果がunknownのときは自動再送しない。

type ScheduleDispatchEnv = {
  API_KEY?: string;
  DB: D1Database;
  LINE_CHANNEL_ACCESS_TOKEN: string;
  IMAGES?: R2Bucket;
  WORKER_URL?: string;
};

const RETRY_BACKOFF_MS = 5 * 60_000;

async function resolveSendTarget(
  env: ScheduleDispatchEnv,
  row: ScheduledChatSendRow,
): Promise<{
  friend: NonNullable<Awaited<ReturnType<typeof getFriendById>>>;
  account: Awaited<ReturnType<typeof getLineAccountById>>;
  accessToken: string;
  liffId: string | null;
} | null> {
  const friend = await getFriendById(env.DB, row.friend_id);
  if (!friend) return null;
  const account = friend.line_account_id
    ? await getLineAccountById(env.DB, friend.line_account_id)
    : null;
  const accessToken = resolveLineToken({
    accountToken: account?.channel_access_token ?? null,
    defaultToken: env.LINE_CHANNEL_ACCESS_TOKEN,
    accountId: friend.line_account_id,
    context: 'scheduled-chat-send',
  });
  return { friend, account, accessToken, liffId: account?.liff_id ?? null };
}

/**
 * claim済みの1件を送る。引用元が送るまでに取消された場合は引用なしで送る
 * (引用できなくても予約そのものは届ける方針)。
 */
async function dispatchOne(
  env: ScheduleDispatchEnv,
  row: ScheduledChatSendRow,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const target = await resolveSendTarget(env, row);
  if (!target) {
    await markScheduledChatSendFailed(env.DB, {
      id: row.id,
      leaseToken: row.lease_token!,
      errorCode: 'friend_not_found',
      error: '送信対象の友だちが見つかりません',
      retryable: false,
      now: nowIso,
    });
    return;
  }

  if (target.friend.is_following !== 1 || await wasBeforeRestore(env.DB, target.friend.id, row.scheduled_at)) {
    await markScheduledChatSendFailed(env.DB, {
      id: row.id, leaseToken: row.lease_token!, errorCode: 'friend_not_following',
      error: 'ブロックまたは友だち解除された相手のため送信しませんでした', retryable: false, now: nowIso,
    });
    return;
  }

  /*
   * アカウント停止中（X-1、-33 §10-1）。既定アカウントのトークンへ
   * 逃がすと別名義で届いてしまうので、送らずに失敗行として残す。
   * 再開しても自動では送り直さない（retryable=false）。
   */
  if (target.account && !target.account.is_active) {
    await markScheduledChatSendFailed(env.DB, {
      id: row.id,
      leaseToken: row.lease_token!,
      errorCode: 'account_inactive',
      error: 'アカウントの送受信を止めている間に送信時刻を過ぎたため送信しませんでした',
      retryable: false,
      now: nowIso,
    });
    try {
      await recordSkippedDelivery(env.DB, {
        lineAccountId: target.account.id,
        kind: 'chat_send',
        refId: row.id,
        title: null,
      });
    } catch (skipError) {
      logger.error("scheduled_chat_sends.dispatch_one_failed");
    }
    return;
  }

  let quoteToken: string | null = null;
  if (row.quoted_message_id) {
    const quoted = await env.DB
      .prepare(
        `SELECT quote_token FROM messages_log
          WHERE id = ? AND friend_id = ? AND unsent_at IS NULL`,
      )
      .bind(row.quoted_message_id, row.friend_id)
      .first<{ quote_token: string | null }>();
    quoteToken = quoted?.quote_token ?? null;
  }

  // 差し込みは送信時の情報で解決する(予約時点と値が変わり得る)。
  // 解決しきれない `{{…}}` が残るなら LINE を呼ばず、行だけ失敗で残す。
  const rendered = await renderChatMessageContent(
    env.DB, target.friend, row.message_type, row.content, target.liffId,
    { kind: 'chat', id: row.id },
  );
  if (rendered.unresolved.length > 0) {
    // 消えた共通情報は運用者が定義を直せば送れる失敗。上限まで
    // バックオフで再試行し、冪等キーが変わらないので重複送信にならない。
    const retryable = row.attempt_count < SCHEDULED_CHAT_SEND_MAX_ATTEMPTS;
    await markScheduledChatSendFailed(env.DB, {
      id: row.id,
      leaseToken: row.lease_token!,
      errorCode: 'unresolved_template_variables',
      error: `差し込みを解決できません: ${rendered.unresolved.map((v) => `{{${v}}}`).join(', ')}`,
      retryable,
      nextScheduledAt: retryable
        ? new Date(Date.now() + RETRY_BACKOFF_MS * row.attempt_count).toISOString()
        : undefined,
      now: nowIso,
    });
    return;
  }

  let message: Message;
  let renewalMessage: Message | undefined;
  try {
    const built = await buildChatMessage({ messageType: row.message_type, content: rendered.content,
      bucket: env.IMAGES, signingSecret: env.API_KEY, origin: env.WORKER_URL ?? '',
      owner: { friendId: target.friend.id, lineAccountId: target.friend.line_account_id ?? null },
    });
    message = built.message;
    renewalMessage = built.renewalMessage;
    rendered.content = built.content;
  } catch (error) {
    if (!(error instanceof ChatAttachmentError)) throw error;
    await markScheduledChatSendFailed(env.DB, {
      id: row.id, leaseToken: row.lease_token!, errorCode: error.code,
      error: error.message, retryable: false, now: nowIso,
    });
    return;
  }
  if (quoteToken) message.quoteToken = quoteToken;
  const { LineClient } = await import('@line-crm/line-sdk');
  const lineClient = new LineClient(target.accessToken);
  const hasSignedAttachment = row.message_type === 'file' || row.message_type === 'video'
    || (row.message_type === 'image' && row.content.includes('/images/chat-attachments/'));

  const reservation = await reserveOutboundSend(env.DB, {
    key:row.idempotency_key,channel:'line',resourceId:`scheduled-chat:${row.id}`,
    // 署名 URL は再試行で変わるため、永続的な送信の意図を比較する。
    payloadHash:await hashOutboundPayload(JSON.stringify(hasSignedAttachment
      ? { messageType: row.message_type, content: row.content, quoteToken: quoteToken ?? null } : message)),lineAccountId:row.line_account_id,
    retryInProgress:true,now:nowIso,
  });
  if (reservation.kind !== 'acquired' && reservation.kind !== 'retry' && reservation.kind !== 'replay') {
    await markScheduledChatSendFailed(env.DB, {id:row.id,leaseToken:row.lease_token!,
      errorCode:reservation.kind === 'unknown' ? reservation.code : 'LINE_DELIVERY_UNKNOWN',
      error:'届いたか分からないため確認が必要です',retryable:false,now:nowIso});
    return;
  }
  try {
    if (reservation.kind !== 'replay') await lineClient.pushMessage(target.friend.line_user_id, [message, ...(renewalMessage ? [renewalMessage] : [])], row.idempotency_key);
  } catch (error) {
    const failure = classifyLineOutboundFailure(error, nowIso);
    if (error instanceof CouponDeliveryBlockedError && reservation.kind !== 'replay') await failOutboundSend(env.DB,{key:row.idempotency_key,leaseToken:reservation.leaseToken,...failure,now:nowIso});
    // unknown(送達可否が分からない)は自動再送すると二重送信になり得るため
    // retryable=false扱いでfailedへ確定し、台帳に残す。
    const retryable =
      failure.retryable &&
      failure.status !== 'unknown' &&
      row.attempt_count < SCHEDULED_CHAT_SEND_MAX_ATTEMPTS;
    await markScheduledChatSendFailed(env.DB, {
      id: row.id,
      leaseToken: row.lease_token!,
      errorCode: failure.code,
      error: error instanceof Error ? error.message : String(error),
      retryable,
      nextScheduledAt: retryable
        ? new Date(Date.now() + RETRY_BACKOFF_MS * row.attempt_count).toISOString()
        : undefined,
      now: nowIso,
    });
    return;
  }

  // LINE受理後: 送信履歴→予約確定の順で書く。履歴が書けなければ確定しない
  // (次のcronがclaimを回収してもLINE側のretry-keyが二重送信を止める)。
  const sentAt = jstNow();
  const messageId = `scheduled:${row.id}`;
  try {
    await env.DB
      .prepare(
        `INSERT OR IGNORE INTO messages_log
           (id, friend_id, direction, message_type, content, source,
            line_account_id, sent_by_staff_id, created_at, quoted_message_id)
         VALUES (?, ?, 'outgoing', ?, ?, 'scheduled', ?, ?, ?, ?)`,
      )
      .bind(
        messageId,
        row.friend_id,
        row.message_type,
        rendered.content,
        row.line_account_id,
        row.staff_id,
        sentAt,
        row.quoted_message_id,
      )
      .run();
  } catch (error) {
    await markScheduledChatSendFailed(env.DB, {
      id: row.id,
      leaseToken: row.lease_token!,
      errorCode: 'confirmation_failed',
      error: error instanceof Error ? error.message : String(error),
      retryable: false,
      now: nowIso,
    });
    return;
  }

  await env.DB.batch([completeOutboundSendStatement(env.DB, {
    key:row.idempotency_key,responseId:messageId,now:nowIso,
  })]);
  await markScheduledChatSendSent(env.DB, {
    id: row.id,
    leaseToken: row.lease_token!,
    messageId,
    now: nowIso,
  });
  await env.DB
    .prepare(`UPDATE chats SET last_message_at = ? WHERE friend_id = ?`)
    .bind(sentAt, row.friend_id)
    .run();
}

/**
 * cronから呼ばれる入口。期限到来分をclaimして順に送る。
 * 失敗した1件があっても他の予約は進める。
 */
export async function processDueScheduledChatSends(
  env: ScheduleDispatchEnv,
  options: { now?: string; limit?: number } = {},
): Promise<{ claimed: number; sent: number; failed: number }> {
  const now = options.now ?? new Date().toISOString();
  // 停止中の期限到達は終端の取消にし、未送信行を保って復旧後の一斉送信を防ぐ。
  await env.DB.prepare(
    `UPDATE scheduled_chat_sends
        SET status = 'cancelled', cancelled_at = ?, updated_at = ?,
            lease_token = NULL, lease_expires_at = NULL,
            last_error_code = 'tenant_suspended',
            last_error = '契約先の利用停止中に送信時刻を過ぎたため送信しませんでした'
      WHERE status = 'scheduled' AND scheduled_at <= ?
        AND line_account_id IS NOT NULL
        AND ${stoppedTenantLineAccountSql('scheduled_chat_sends.line_account_id')}`,
  ).bind(now, now, now).run();
  const claimed = await claimDueScheduledChatSends(env.DB, {
    now,
    leaseToken: crypto.randomUUID(),
    limit: options.limit ?? 20,
  });

  let sent = 0;
  let failed = 0;
  for (const row of claimed) {
    try {
      await dispatchOne(env, row);
    } catch (error) {
      logger.error("scheduled_chat_sends.dispatch_due_failed");
      failed += 1;
      continue;
    }
    const after = await env.DB
      .prepare(`SELECT status FROM scheduled_chat_sends WHERE id = ?`)
      .bind(row.id)
      .first<{ status: string }>();
    if (after?.status === 'sent') sent += 1;
    else if (after?.status === 'failed') failed += 1;
  }
  return { claimed: claimed.length, sent, failed };
}
