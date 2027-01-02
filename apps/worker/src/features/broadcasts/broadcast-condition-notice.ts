import type { D1Database } from '@cloudflare/workers-types';

/**
 * 条件を確かめられず止めた配信の、知らせとエラーの文。`cause` は「〜ので」「〜ため」で終わる理由。
 * 止めた後に送達の記録を読み、1件も出していない時だけ「送っていません」と言う。記録を読めない時は言い切らない。
 */
export async function broadcastConditionNotice(db: D1Database, broadcastId: string, cause: string): Promise<string> {
  const reach = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=? AND state='sent')
        OR EXISTS(SELECT 1 FROM broadcast_ab_live_recipients WHERE broadcast_id=? AND state='sent')
        OR EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND success_count>0) AS sent,
      EXISTS(SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=? AND (state='unknown' OR (state='claimed' AND dispatched_at IS NOT NULL)))
        OR EXISTS(SELECT 1 FROM broadcast_ab_live_recipients WHERE broadcast_id=? AND state='unknown') AS unknown`)
    .bind(broadcastId, broadcastId, broadcastId, broadcastId, broadcastId)
    .first<{ sent: number; unknown: number }>().catch(() => null);
  if (reach?.sent) return `${cause}残りの配信を止めました。すでに送った分があります。同じ配信を作り直すと、届いた人へ二重に届きます`;
  if (!reach || reach.unknown) return `${cause}配信を止めました。届いたかどうか確かめられない分があります。同じ配信を作り直すと、二重に届くことがあります`;
  return `${cause}送っていません。条件を選び直してください`;
}
