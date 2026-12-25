import type { VisitStampSettings } from '@line-crm/shared';
import { canonicalStampFriend } from './visit-stamp-identity.js';
import { stampExpiryExpression } from './visit-stamp-expiry.js';

type Chain = { id: string; settings: VisitStampSettings }[];

/** 種類のカードを、ノーマルから順につなぐ。 */
export async function stampCardChain(db: D1Database, rootId: string): Promise<Chain> {
  const chain: Chain = [];
  let id: string | null | undefined = rootId;
  while (id && !chain.some(card => card.id === id)) {
    const row: { settings_json: string } | null = await db.prepare('SELECT settings_json FROM visit_stamp_cards WHERE id=?').bind(id).first<{ settings_json: string }>();
    if (!row) break;
    const settings = JSON.parse(row.settings_json) as VisitStampSettings;
    chain.push({ id, settings });
    id = settings.tier && settings.completion === 'next_card' ? settings.nextCardId : null;
  }
  return chain;
}

/**
 * 店のカードの数を、共通カードへ1度だけ移す（1個＝1個、元は0個）。ランクを引き継ぎ、期限は店が加わった日から数える。
 * お客さまが開いた時・押す時と、裏の処理の両方から呼ぶ。同時に呼んでも、記録の一意の決まりで1度だけになる。
 */
export async function ensureStampTransfer(db: D1Database, friendId: string, accountId: string): Promise<void> {
  const store = await db.prepare(`SELECT s.card_id,s.previous_card_id,s.joined_at FROM visit_stamp_group_stores s
    WHERE s.line_account_id=?1 AND s.transfer_mode='move' AND s.previous_card_id IS NOT NULL
    AND EXISTS(SELECT 1 FROM friends WHERE id=?2 AND line_account_id=?1)`).bind(accountId, friendId).first<{ card_id: string; previous_card_id: string; joined_at: string }>();
  if (!store) return;
  const from = await stampCardChain(db, store.previous_card_id);
  const owners = await Promise.all(from.map(card => canonicalStampFriend(db, card.id, friendId)));
  let at = -1;
  for (let i = 0; i < from.length; i++) if (await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(from[i].id, owners[i]).first()) at = i;
  if (at < 0) return;
  if (await db.prepare('SELECT 1 FROM visit_stamp_transfers WHERE from_card_id=? AND from_friend_id=? AND occasion=?').bind(from[at].id, owners[at], store.joined_at).first()) return;
  const to = await stampCardChain(db, store.card_id), rank = Math.min(at, to.length - 1);
  const target = to[rank], subjects = await Promise.all(to.slice(0, rank + 1).map(card => canonicalStampFriend(db, card.id, friendId)));
  const id = crypto.randomUUID(), subject = subjects[rank], expiry = stampExpiryExpression(target.settings, store.joined_at);
  const moved = 'EXISTS(SELECT 1 FROM visit_stamp_transfers WHERE id=?)';
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO visit_stamp_transfers(id,reason,from_card_id,from_friend_id,to_card_id,to_friend_id,line_account_id,amount,occasion,created_at)
      SELECT ?,'store_card',w.card_id,w.friend_id,?,?,?,CASE WHEN w.expires_at IS NOT NULL AND julianday(w.expires_at)<=julianday(?) THEN 0 ELSE MAX(w.balance,0) END,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM visit_stamp_wallets w WHERE w.card_id=? AND w.friend_id=?`).bind(id, target.id, subject, accountId, store.joined_at, store.joined_at, from[at].id, owners[at]),
    // 上のランクにいる人は、下のランクの財布も作り「もう上がった人」として扱う。ボーナスは付けない。
    ...subjects.map((friend, i) => db.prepare(`INSERT OR IGNORE INTO visit_stamp_wallets(card_id,friend_id) SELECT ?,? WHERE ${moved}`).bind(to[i].id, friend, id)),
    db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,expires_at,occurred_at)
      SELECT ?,t.to_card_id,t.to_friend_id,t.line_account_id,'paper',t.amount,'店のカードから移した数','transfer:'||t.id,${expiry.sql},?
      FROM visit_stamp_transfers t JOIN visit_stamp_wallets w ON w.card_id=t.to_card_id AND w.friend_id=t.to_friend_id WHERE t.id=? AND t.amount>0`)
      .bind(crypto.randomUUID(), ...expiry.args, store.joined_at, id),
    db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
      SELECT ?,t.from_card_id,t.from_friend_id,t.line_account_id,'expire',-w.balance,'共通カードへ移した数','transfer-out:'||t.id,?
      FROM visit_stamp_transfers t JOIN visit_stamp_wallets w ON w.card_id=t.from_card_id AND w.friend_id=t.from_friend_id WHERE t.id=? AND w.balance>0`)
      .bind(crypto.randomUUID(), store.joined_at, id),
    db.prepare(`UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=datetime('now') WHERE card_id=? AND friend_id=? AND status='offered' AND ${moved}`).bind(from[at].id, owners[at], id),
  ]);
}

/** お客さまが開くのを待たず、残っている人の数を移す。続きは次の回で移す。 */
export async function processStampTransfers(db: D1Database, limit = 50): Promise<number> {
  const rows = (await db.prepare(`SELECT DISTINCT f.id AS friend_id,f.line_account_id AS account_id FROM visit_stamp_group_stores s
    JOIN json_each(s.previous_links_json,'$.chain') link JOIN visit_stamp_wallets w ON w.card_id=link.value JOIN friends f ON f.id=w.friend_id AND f.line_account_id=s.line_account_id
    WHERE s.transfer_mode='move' AND s.previous_card_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_transfers t WHERE t.from_friend_id=f.id AND t.occasion=s.joined_at AND t.line_account_id=s.line_account_id)
    ORDER BY f.id LIMIT ?`).bind(limit).all<{ friend_id: string; account_id: string }>()).results;
  for (const row of rows) await ensureStampTransfer(db, row.friend_id, row.account_id);
  return rows.length;
}
