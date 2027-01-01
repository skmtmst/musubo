import {getAffiliateByFriendId,getAffiliatePaymentSummaries,getAffiliateArchiveImpact,payoutPossiblyReceivedSql} from '@line-crm/db';
/** 消去前の知らせ専用。報酬の計算や支払い状態は変更しない。 */
export async function customerDeletionPaymentWarning(db:D1Database,friendId:string,accountId:string){
 const affiliate=await getAffiliateByFriendId(db,friendId,accountId);
 if(!affiliate?.tenant_id)return {amount:0,pendingCount:0};
 const scope={affiliateId:affiliate.id,lineAccountId:accountId,tenantId:affiliate.tenant_id};
 const summaries=await getAffiliatePaymentSummaries(db,accountId,scope.tenantId);
 const summary=summaries.find(row=>row.affiliateId===affiliate.id);
 const impact=await getAffiliateArchiveImpact(db,scope);
 const paymentScope=`FROM affiliate_settlement_lines sl JOIN affiliate_settlements s ON s.id=sl.settlement_id WHERE sl.affiliate_id=?1 AND s.organization_id=?2 AND s.line_account_id=?3 AND sl.status='included'`;
 const failedCondition=`(EXISTS(SELECT 1 FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE b.settlement_id=s.id AND r.affiliate_id=?1 AND r.result IN ('failed','returned')) AND NOT EXISTS(SELECT 1 FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE b.settlement_id=s.id AND r.affiliate_id=?1 AND r.result='paid'))`;
 const received=await db.prepare(`SELECT COALESCE(SUM(amount),0) AS amount FROM (SELECT MAX(0,SUM(sl.amount_minor)-COALESCE((SELECT SUM(r.paid_amount_minor) FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE b.settlement_id=s.id AND r.affiliate_id=?1 AND r.result='paid'),0)) AS amount ${paymentScope} AND NOT ${failedCondition} AND EXISTS(SELECT 1 FROM affiliate_payout_batches b WHERE b.settlement_id=s.id AND ${payoutPossiblyReceivedSql('b')}) GROUP BY s.id)`).bind(affiliate.id,scope.tenantId,accountId).first<{amount:number}>();
 const failed=await db.prepare(`SELECT COALESCE(SUM(sl.amount_minor),0) AS amount ${paymentScope} AND ${failedCondition}`).bind(affiliate.id,scope.tenantId,accountId).first<{amount:number}>();
 const settled=await db.prepare(`SELECT COALESCE(SUM(amount),0) AS amount FROM (
   SELECT MAX(0,SUM(sl.amount_minor)-COALESCE((SELECT SUM(r.paid_amount_minor) FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id
     WHERE b.settlement_id=s.id AND r.affiliate_id=?1 AND r.result='paid'),0)) AS amount
   FROM affiliate_settlement_lines sl JOIN affiliate_settlements s ON s.id=sl.settlement_id
   WHERE sl.affiliate_id=?1 AND s.organization_id=?2 AND s.line_account_id=?3 AND sl.status='included' AND s.state IN ('closed','partial') AND NOT EXISTS(SELECT 1 FROM affiliate_payout_batches b WHERE b.settlement_id=s.id AND ${payoutPossiblyReceivedSql('b')}) GROUP BY s.id
 )`).bind(affiliate.id,scope.tenantId,accountId).first<{amount:number}>();
 if(!summary || !impact || !settled)throw new Error('payment_warning_unavailable');
 return {...(received?.amount ? {receivedAmount:received.amount}:{}),...(failed?.amount?{failedAmount:failed.amount}:{}),amount:summary.unsettledReward+summary.heldReward+settled.amount+(failed?.amount??0),pendingCount:impact.pendingConversions};
}
