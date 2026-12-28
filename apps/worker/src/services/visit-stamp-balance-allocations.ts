import {stampExpiryExpression} from './visit-stamp-rules.js';
import {stampAllocationGuard} from './visit-stamp-allocation-guards.js';
import type {VisitStampSettings} from '@line-crm/shared';
import type {CardRow} from './visit-stamp-definition-read.js';
import type {StampMember} from './visit-stamp-members.js';
import {stampCasGuard} from './visit-stamp-members.js';
/** 従来方式の種類へ渡す分も元操作へ結び、獲得数を二重に増やさない。 */
export async function legacyStampAllocation(db:D1Database,input:{member:StampMember;card:CardRow;operationId:string;sourceEntryId:string|null;amount:number;part:number;accountId:string;at:string;originalId?:string;walletPrepared?:boolean;extraOperationId?:string;allocationKind?:'award'|'receipt'|'restore'|'legacy_transfer';source?:{card_id:string;friend_id:string;delta:number}}){
 const {member,card,operationId,sourceEntryId,amount,part,accountId,at,originalId}=input;
 const source=input.source??(sourceEntryId?await db.prepare('SELECT card_id,friend_id,delta FROM visit_stamp_entries WHERE id=?').bind(sourceEntryId).first<{card_id:string;friend_id:string;delta:number}>():null);
 const direct=source?.card_id===card.id&&source.friend_id===member.friend_id&&source.delta>=amount&&source.delta>0;
 const exists=input.walletPrepared?true:await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(card.id,member.friend_id).first();
 const statements:D1PreparedStatement[]=input.walletPrepared?[]:[stampCasGuard(db,`${exists?'':'NOT '}EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?)`,[card.id,member.friend_id]),
 db.prepare('INSERT OR IGNORE INTO visit_stamp_wallets(card_id,friend_id) VALUES(?,?)').bind(card.id,member.friend_id)];
 if(!exists&&!member.receipt_initialized){
  const bonus=(JSON.parse(card.settings_json) as VisitStampSettings).receiptBonus??0;
  if(bonus>0)statements.push(db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
   VALUES(?,?,?,?,'manual',?,'受け取りボーナス','@receipt-bonus',?)`).bind(crypto.randomUUID(),card.id,member.friend_id,accountId,bonus,at));
 }
 let entryId=sourceEntryId;
 if(!direct&&amount>0){
  entryId=crypto.randomUUID();statements.push(db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
 VALUES(?,?,?,?,'restore',?,'カードの種類切替で押印を引継',?,?)`).bind(entryId,card.id,member.friend_id,accountId,amount,'allocation:'+operationId+':'+part,at));
 }
 if(amount>0&&originalId)statements.push(stampAllocationGuard(db,originalId,amount,'restore'));
 if(amount>0)statements.push(db.prepare(`INSERT INTO visit_stamp_issue_allocations(id,operation_id,issued_card_id,legacy_member_id,entry_id,delta,kind,part_no,original_allocation_id,occurred_at,legacy_extra_operation_id)
 VALUES(?,?,NULL,?,?,?, ?,?,?,?,?)`).bind(crypto.randomUUID(),operationId,member.id,entryId,amount,input.allocationKind??(originalId?'restore':'award'),part,originalId??null,at,input.extraOperationId??null));
 if(!direct&&amount>0&&input.allocationKind!=='receipt'){
  const settings=JSON.parse(card.settings_json) as VisitStampSettings,expiry=stampExpiryExpression(settings,at);
  statements.push(db.prepare(`UPDATE visit_stamp_wallets AS w SET expires_at=CASE WHEN ?=1 AND w.expires_at IS NOT NULL THEN w.expires_at ELSE ${expiry.sql} END WHERE w.card_id=? AND w.friend_id=?`).bind(input.allocationKind==='restore'?1:0,...expiry.args,card.id,member.friend_id));
 }
 return statements;
}
