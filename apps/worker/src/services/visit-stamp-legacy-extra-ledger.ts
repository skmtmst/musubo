import {legacyWalletUnavailableSql} from './visit-stamp-erased-friends.js';
import {stampCasGuard} from './visit-stamp-members.js';
/** 追加移行の取消で戻した旧財布分を、復元した配分と同じ取引で再び留保する。 */
export function legacyExtraRestoreDebit(db:D1Database,extraId:string,amount:number,operationId:string,part:number){
 const unavailable=legacyWalletUnavailableSql('m','debit.card_id','debit.friend_id');
 return [db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
 SELECT ?,debit.card_id,CASE WHEN ${unavailable} THEN debit.friend_id ELSE m.friend_id END,json_extract(extra.payload_json,'$.accountId'),'redeem',
 CASE WHEN ${unavailable} THEN 0 ELSE -? END,CASE WHEN ${unavailable} THEN '削除された旧財布のため残高に反映しません' ELSE '訂正分の移行を復元しました' END,?,datetime('now')
 FROM visit_stamp_award_operations extra JOIN visit_stamp_series_members m ON m.id=extra.legacy_source_member_id
 JOIN visit_stamp_entries debit ON debit.card_id=json_extract(extra.payload_json,'$.extra.legacyCardId') AND debit.idempotency_key='extra-debit:'||extra.legacy_refund_entry_id
 LEFT JOIN visit_stamp_wallets w ON w.card_id=debit.card_id AND w.friend_id=m.friend_id
 WHERE extra.id=? AND (${unavailable} OR w.balance>=?)`).bind(crypto.randomUUID(),amount,'extra-debit:'+operationId+':'+part,extraId,amount),stampCasGuard(db,'changes()=1')];
}
