import type { Broadcast } from '@line-crm/db';
import { limitedBroadcastReason, limitedDeliveryPlan, LimitedBroadcastError, storedDeliveryLimit } from './broadcast-delivery-limit.js';
import { evaluateQuota, fetchQuota, shortfallMessage } from './broadcast-quota-guard.js';
import { countScheduledRecipients } from './broadcast-recipient-count.js';

/**
 * 配信を送る直前に、残りの送信枠を確かめる。予約の時刻が来た配信と、すぐ送る配信で同じ物を使う。
 *
 * **止めるのは「足りないと分かったとき」だけ。** 枠が読めないときは通す
 * ——LINE の口が落ちているだけで予約を潰すと、送れるはずの配信が届かない。
 *
 * 止めたときは通知センターへ理由を残す。**運用者が結果画面で読める**
 * ようにするため（何通足りないか、次に何をすればよいか）。
 *
 * reserveBroadcastId を渡すと、枠内と分かった時点でその分を予約台帳に積む。
 * 別の配信と残枠を同時に読んでも、台帳の合計で残枠を超えない。
 */
export async function guardScheduledBroadcastQuota(
  db: D1Database,
  broadcast: Broadcast,
  accountId: string | null,
  opts?: { reserveBroadcastId?: string; confirmedRecipientCount?: number },
): Promise<{ blocked: boolean; message?: string; recipientLimitCount?: number }> {
  if (storedDeliveryLimit(broadcast)) {
    try {
      const plan = await limitedDeliveryPlan(db, broadcast, { requireConfirmation: opts?.confirmedRecipientCount === undefined });
      const count = Math.min(plan!.recipientCount, opts?.confirmedRecipientCount ?? plan!.recipientCount);
      if (count <= 0) throw new LimitedBroadcastError('送れる人数が0人です。対象と送信枠を確かめてください。');
      if (!plan!.quota.unlimited) {
        const { tryReserveQuotaSlot } = await import('./broadcast-quota-guard.js');
        if (!await tryReserveQuotaSlot(db, accountId!, opts?.reserveBroadcastId ?? broadcast.id, count, plan!.quota.used!, plan!.quota.limit!, {replaceOwn:true})) {
          throw new LimitedBroadcastError('ほかの送信が枠を使っています。少し待って確かめ直してください。');
        }
      }
      return { blocked: false, recipientLimitCount: count };
    } catch (error) {
      return { blocked: true, message: limitedBroadcastReason(error, '送る人数と送信枠を確かめ直してください。') };
    }
  }
  if (!accountId) return { blocked: false };

  const { getLineAccountById } = await import('@line-crm/db');
  const account = await getLineAccountById(db, accountId);
  if (!account) return { blocked: false };

  /*
    これから送る通数。**下書きに数えた `total_count` ではなく、いま数え直す。**
    予約してから友だちが増減するので、古い数で枠を見ても意味がない。
  */
  const planned = await countScheduledRecipients(db, broadcast, accountId);
  if (planned === null || planned === 0) return { blocked: false };

  const check = evaluateQuota(await fetchQuota(account.channel_access_token), planned);
  if (check.state !== 'short') {
    if (opts?.reserveBroadcastId && check.state === 'ok') {
      const { tryReserveQuotaSlot } = await import('./broadcast-quota-guard.js');
      const reserved = await tryReserveQuotaSlot(
        db, accountId, opts.reserveBroadcastId, planned, check.used, check.limit,
      );
      if (!reserved) {
        return { blocked: true, message: 'ほかの送信が枠を使っています。少し待って送り直してください' };
      }
    }
    return { blocked: false };
  }

  const shortfall = shortfallMessage(check, planned);
  const { createNotification } = await import('@line-crm/db');
  await createNotification(db, {
    eventType: 'broadcast.quota_short',
    title: `「${broadcast.title}」を送れませんでした`,
    body: shortfall,
    // 通知センターが読むのは 'dashboard' だけ。'center' にすると、どの画面にも出ない。
    channel: 'dashboard',
    category: 'error',
    lineAccountId: accountId,
    metadata: JSON.stringify({
      broadcastId: broadcast.id,
      planned,
      remaining: check.remaining,
      shortfall: check.shortfall,
    }),
  });
  return { blocked: true, message: shortfall };
}
