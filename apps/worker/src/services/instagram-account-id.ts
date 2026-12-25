import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

/**
 * `/me` で頼む番号の欄。
 *
 * Instagram の番号は2つある。`id` はアプリごとの番号、`user_id` は Instagram アカウントそのものの番号で、
 * DMの会話と通知（Webhook）の店側に入るのは `user_id` のほう。`id` を覚えると、店の返信をお客さまの発言と取り違える。
 */
export const INSTAGRAM_ACCOUNT_ID_FIELDS = 'id,user_id';

/**
 * 会話と通知に使われる番号。丸められるおそれのある数値は使わない。
 * 取れない時は、保存済みの番号があればそれを保ち（正しい番号を逆戻りさせない）、無ければアプリごとの番号を使う。
 */
export function instagramAccountId(profile: { id?: unknown; user_id?: unknown }, saved = ''): string {
  for (const value of [profile.user_id, saved, profile.id])
    if (typeof value === 'string' && /^\d{1,24}$/.test(value)) return value;
  return '';
}

/**
 * アプリごとの番号で保存していた接続のDM・返信・既読・相手の名前を、正しい番号へ移す。
 * 店の返信をお客さまの発言として保存していた行は消す（次の読み込みで、店の返信として入り直す）。
 * 接続の番号が新しくなった時だけ動くよう、接続の保存と同じ batch の後ろに置く。
 */
export function moveInstagramAccountId(db: D1Database, target: { connectionId: string; lineAccountId: string; from: string; to: string }): D1PreparedStatement[] {
  const { connectionId, lineAccountId, from, to } = target;
  if (from === to) return [];
  const moved = 'EXISTS(SELECT 1 FROM instagram_connections WHERE id=? AND instagram_id=?)';
  return [
    db.prepare(`DELETE FROM instagram_messages WHERE line_account_id=? AND instagram_id=? AND sender_id=? AND ${moved}`)
      .bind(lineAccountId, from, to, connectionId, to),
    db.prepare(`UPDATE instagram_messages SET instagram_id=?,recipient_id=? WHERE line_account_id=? AND instagram_id=? AND ${moved}`)
      .bind(to, to, lineAccountId, from, connectionId, to),
    db.prepare(`UPDATE OR IGNORE instagram_outbound_messages SET instagram_id=? WHERE line_account_id=? AND instagram_id=? AND ${moved}`)
      .bind(to, lineAccountId, from, connectionId, to),
    db.prepare(`DELETE FROM instagram_sender_profiles WHERE line_account_id=? AND instagram_id=? AND sender_id=? AND ${moved}`)
      .bind(lineAccountId, from, to, connectionId, to),
    db.prepare(`UPDATE OR REPLACE instagram_sender_profiles SET instagram_id=? WHERE line_account_id=? AND instagram_id=? AND ${moved}`)
      .bind(to, lineAccountId, from, connectionId, to),
    db.prepare(`UPDATE OR REPLACE instagram_inbox_reads SET sender_id=json_array(?,json_extract(sender_id,'$[1]'))
      WHERE line_account_id=? AND CASE WHEN json_valid(sender_id) THEN json_extract(sender_id,'$[0]') END=? AND ${moved}`)
      .bind(to, lineAccountId, from, connectionId, to),
  ];
}
