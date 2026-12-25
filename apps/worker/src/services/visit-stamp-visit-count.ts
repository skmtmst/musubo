/** 台帳の取消・再確認を反映した回数。紙移行の最低1来店という既存扱いを残す。 */
export function refreshStampVisitCount(db:D1Database,cardId:string,friendId:string):D1PreparedStatement {
 const active=`SELECT v.occurred_at,v.rowid FROM visit_stamp_entries v WHERE v.card_id=w.card_id AND v.friend_id=w.friend_id AND v.kind='visit' AND v.delta>0
 AND (NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=v.id AND r.kind='reverse')
 OR (v.visit_key IS NOT NULL AND EXISTS(SELECT 1 FROM visit_stamp_entries p WHERE p.card_id=v.card_id AND p.friend_id=v.friend_id AND p.visit_key=v.visit_key AND p.kind='restore' AND p.delta>0
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=p.id AND r.kind='reverse'))))`;
 const paper = `SELECT MIN(p.rowid) FROM visit_stamp_entries p WHERE p.card_id=w.card_id AND p.friend_id=w.friend_id AND p.kind='paper' AND p.delta>0 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=p.id AND r.kind='reverse')`;
 // 店のカードから移した人は、数が0でも前に来店している。初回ボーナスを付けない。
 const transferred = `EXISTS(SELECT 1 FROM visit_stamp_transfers t WHERE t.to_card_id=w.card_id AND t.to_friend_id=w.friend_id)`;
 // 紙移行はその時点までの来店が0なら1にする。移行後の実来店はさらに数える。
 return db.prepare(`UPDATE visit_stamp_wallets AS w SET visit_count=(SELECT COUNT(*) FROM (${active}))+
 CASE WHEN ${transferred} OR ((${paper}) IS NOT NULL AND NOT EXISTS(SELECT 1 FROM (${active}) WHERE rowid<(${paper}))) THEN 1 ELSE 0 END,
 last_visit_at=(SELECT occurred_at FROM (${active}) ORDER BY julianday(occurred_at) DESC,rowid DESC LIMIT 1) WHERE w.card_id=? AND w.friend_id=?`).bind(cardId,friendId);
}
