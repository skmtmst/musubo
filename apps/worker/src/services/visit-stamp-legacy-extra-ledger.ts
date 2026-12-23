import {stampCasGuard} from './visit-stamp-members.js';
/** 追加移行の取消で戻した旧財布分を、復元した配分と同じ取引で再び留保する。 */
export function legacyExtraRestoreDebit(db:D1Database,extraId:string,amount:number,operationId:string,part:number){
 return [db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
 SELECT ?,w.card_id,w.friend_id,json_extract(extra.payload_json,'$.accountId'),'redeem',-?,'訂正分の移行を復元しました',?,datetime('now')
 FROM visit_stamp_award_operations extra JOIN visit_stamp_series_members m ON m.id=extra.legacy_source_member_id
 JOIN visit_stamp_wallets w ON w.card_id=json_extract(extra.payload_json,'$.extra.legacyCardId') AND w.friend_id=m.friend_id
 WHERE extra.id=? AND w.balance>=?`).bind(crypto.randomUUID(),amount,'extra-debit:'+operationId+':'+part,extraId,amount),stampCasGuard(db,'changes()=1')];
}
