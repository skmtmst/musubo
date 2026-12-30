import {getAffiliateByFriendId,getAffiliatePaymentSummaries,getAffiliateArchiveImpact} from '@line-crm/db';
/** 消去前の知らせ専用。報酬の計算や支払い状態は変更しない。 */
export async function customerDeletionPaymentWarning(db:D1Database,friendId:string,accountId:string){
 const affiliate=await getAffiliateByFriendId(db,friendId,accountId);
 if(!affiliate?.tenant_id)return {amount:0,pendingCount:0};
 const scope={affiliateId:affiliate.id,lineAccountId:accountId,tenantId:affiliate.tenant_id};
 const summaries=await getAffiliatePaymentSummaries(db,accountId,scope.tenantId);
 const summary=summaries.find(row=>row.affiliateId===affiliate.id);
 const impact=await getAffiliateArchiveImpact(db,scope);
 const settled=await db.prepare(`SELECT COALESCE(SUM(amount),0) AS amount FROM (
   SELECT MAX(0,SUM(sl.amount_minor)-COALESCE((SELECT SUM(r.paid_amount_minor) FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id
     WHERE b.settlement_id=s.id AND r.affiliate_id=?1 AND r.result='paid'),0)) AS amount
   FROM affiliate_settlement_lines sl JOIN affiliate_settlements s ON s.id=sl.settlement_id
   WHERE sl.affiliate_id=?1 AND s.organization_id=?2 AND s.line_account_id=?3 AND sl.status='included' AND s.state IN ('closed','partial') GROUP BY s.id
 )`).bind(affiliate.id,scope.tenantId,accountId).first<{amount:number}>();
 if(!summary || !impact || !settled)throw new Error('payment_warning_unavailable');
 return {amount:summary.unsettledReward+summary.heldReward+settled.amount,pendingCount:impact.pendingConversions};
}
