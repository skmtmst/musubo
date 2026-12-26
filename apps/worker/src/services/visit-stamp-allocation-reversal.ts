import {legacyWalletUnavailableSql} from './visit-stamp-erased-friends.js';
import {stampCasGuard} from './visit-stamp-members.js';
/** 多数の配分も固定数の文で逆転する。取消量の合計は元の正配分を超えない。 */
export function reverseStampAllocations(db:D1Database,input:{operationId:string;sourceEntryId:string;originalEntryId:string|null;parts:Array<{id:string;amount:number;inverseId:string;partNo?:number}>;actorId:string;reason:string;at:string}){
 const {operationId,sourceEntryId,originalEntryId,parts,actorId,reason,at}=input;
 if(!parts.length)return [];
 // 再開単位の配分だけを渡し、監査の総数で1値が大きくならないようにする。
 const rows=JSON.stringify(parts.map((p,index)=>[p.id,p.inverseId,p.amount,crypto.randomUUID(),p.partNo??index]));
 const requested=`SELECT CAST(json_extract(j.value,'$[4]') AS INTEGER) part_no,json_extract(j.value,'$[0]') original_id,json_extract(j.value,'$[1]') inverse_id,
 CAST(json_extract(j.value,'$[2]') AS INTEGER) amount,json_extract(j.value,'$[3]') child_id FROM json_each(?) j`;
 const unavailable=legacyWalletUnavailableSql('m','e.card_id','e.friend_id');
 const unavailableExtra=legacyWalletUnavailableSql('m','debit.card_id','debit.friend_id');
 const grouped=`SELECT original.issued_card_id,SUM(r.amount) amount FROM (${requested}) r JOIN visit_stamp_issue_allocations original ON original.id=r.original_id WHERE original.issued_card_id IS NOT NULL AND original.delta>0 GROUP BY original.issued_card_id`;
 return [
 stampCasGuard(db,`NOT EXISTS(SELECT 1 FROM (${requested}) r LEFT JOIN visit_stamp_issue_allocations original ON original.id=r.original_id
 GROUP BY r.original_id HAVING original.id IS NULL OR MIN(r.amount)<=0 OR COALESCE(original.source_delta,original.delta)<SUM(r.amount)+COALESCE((SELECT SUM(-COALESCE(a.source_delta,a.delta)) FROM visit_stamp_issue_allocations a WHERE a.original_allocation_id=original.id AND a.kind='reverse'),0))`,[rows]),
 stampCasGuard(db,`NOT EXISTS(SELECT 1 FROM (${grouped}) planned LEFT JOIN visit_stamp_issued_cards i ON i.id=planned.issued_card_id WHERE i.id IS NULL OR i.progress<planned.amount)`,[rows]),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at)
 SELECT r.child_id,e.card_id,CASE WHEN ${unavailable} THEN e.friend_id ELSE m.friend_id END,e.line_account_id,'reverse',
 CASE WHEN ${unavailable} OR original.delta=0 THEN 0 ELSE -r.amount END,?,CASE WHEN ${unavailable} THEN '削除された旧財布のため残高に反映しません' ELSE ? END,'allocation-reverse:'||r.inverse_id,?
 FROM (${requested}) r JOIN visit_stamp_issue_allocations original ON original.id=r.original_id JOIN visit_stamp_entries e ON e.id=original.entry_id JOIN visit_stamp_series_members m ON m.id=original.legacy_member_id
 WHERE original.legacy_member_id IS NOT NULL AND original.entry_id IS NOT ?`).bind(actorId,reason,at,rows,originalEntryId),
 db.prepare(`INSERT INTO visit_stamp_issue_allocations(id,operation_id,issued_card_id,legacy_member_id,entry_id,delta,kind,part_no,original_allocation_id,occurred_at,legacy_extra_operation_id,source_delta,unavailable_reason)
 SELECT r.inverse_id,?,original.issued_card_id,original.legacy_member_id,
 CASE WHEN original.legacy_member_id IS NOT NULL AND original.entry_id IS NOT ? THEN r.child_id ELSE ? END,
 CASE WHEN original.delta=0 OR (original.legacy_member_id IS NOT NULL AND original.entry_id IS NOT ? AND ${unavailable}) THEN 0 ELSE -r.amount END,'reverse',r.part_no,original.id,original.occurred_at,original.legacy_extra_operation_id,-r.amount,original.unavailable_reason
 FROM (${requested}) r JOIN visit_stamp_issue_allocations original ON original.id=r.original_id
 LEFT JOIN visit_stamp_entries e ON e.id=original.entry_id LEFT JOIN visit_stamp_series_members m ON m.id=original.legacy_member_id`).bind(operationId,originalEntryId,sourceEntryId,originalEntryId,rows),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at)
 SELECT lower(hex(randomblob(16))),debit.card_id,CASE WHEN ${unavailableExtra} THEN debit.friend_id ELSE m.friend_id END,json_extract(extra.payload_json,'$.accountId'),'restore',
 CASE WHEN ${unavailableExtra} THEN 0 ELSE SUM(r.amount) END,?,CASE WHEN ${unavailableExtra} THEN '削除された旧財布のため残高に反映しません' ELSE ? END,'extra-refund:'||?||':'||extra.id,?
 FROM (${requested}) r JOIN visit_stamp_issue_allocations original ON original.id=r.original_id
 JOIN visit_stamp_award_operations extra ON extra.id=original.legacy_extra_operation_id JOIN visit_stamp_series_members m ON m.id=extra.legacy_source_member_id
 JOIN visit_stamp_entries debit ON debit.card_id=json_extract(extra.payload_json,'$.extra.legacyCardId') AND debit.idempotency_key='extra-debit:'||extra.legacy_refund_entry_id
 GROUP BY extra.id`).bind(actorId,'旧カード訂正分の移行を取り消しました',operationId+':'+(parts[0].partNo??0),at,rows),
 db.prepare(`WITH requested AS MATERIALIZED (${requested}), planned AS MATERIALIZED (
 SELECT original.issued_card_id,SUM(r.amount) amount FROM requested r JOIN visit_stamp_issue_allocations original ON original.id=r.original_id
 WHERE original.issued_card_id IS NOT NULL AND original.delta>0 GROUP BY original.issued_card_id)
 UPDATE visit_stamp_issued_cards AS i SET progress=i.progress-planned.amount,
 status=CASE WHEN i.status='full' AND i.goal_finalized_at IS NULL THEN 'open' ELSE i.status END,revision=i.revision+1
 FROM planned WHERE i.id=planned.issued_card_id`).bind(rows),
 db.prepare(`UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=? WHERE status='offered'
 AND issued_card_id IN(SELECT planned.issued_card_id FROM (${grouped}) planned)
 AND stamps>(SELECT progress FROM visit_stamp_issued_cards i WHERE i.id=visit_stamp_redemptions.issued_card_id)`).bind(at,rows),
 ];
}
