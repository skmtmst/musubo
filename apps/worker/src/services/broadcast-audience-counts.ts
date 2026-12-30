import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import { limitedDeliveryPlan } from '../features/broadcasts/broadcast-delivery-limit/index.js';
import { DELIVERY_CONSENT_ALLOWED_SQL } from '@line-crm/db/src/friend-delivery-consents.js';
import { buildSegmentWhere, type Broadcast, type SegmentCondition } from '@line-crm/db';

/** 人数だけをSQLで集計する。本文・全宛先はWorkerへ読み出さない。 */
export async function sendAudienceCounts(db: D1Database, accountId: string, condition?: SegmentCondition, correctionId?:string) {
  const where = condition ? buildSegmentWhere(condition) : { sql: '1=1', bindings: [] };
  const row = await db.prepare(`SELECT COUNT(*) matched,
    COALESCE(SUM(NOT f.is_following),0) blocked,
    COALESCE(SUM(f.is_following=1 AND COALESCE(f.is_hidden,0)=1),0) hidden,
    COALESCE(SUM(f.is_following=1 AND COALESCE(f.is_hidden,0)=0 AND (f.line_platform_user_id IS NULL OR trim(f.line_platform_user_id)='')),0) missing,
    COALESCE(SUM(f.is_following=1 AND COALESCE(f.is_hidden,0)=0 AND trim(COALESCE(f.line_platform_user_id,''))!='' AND NOT (${DELIVERY_CONSENT_ALLOWED_SQL})),0) optedOut,
    COALESCE(SUM(f.is_following=1 AND COALESCE(f.is_hidden,0)=0 AND trim(COALESCE(f.line_platform_user_id,''))!='' AND (${DELIVERY_CONSENT_ALLOWED_SQL})),0) recipients
    FROM friends f WHERE f.line_account_id=? AND ${liveCustomerCondition('f')} AND (${where.sql}) ${correctionId?'AND EXISTS(SELECT 1 FROM broadcast_correction_recipients cr WHERE cr.broadcast_id=? AND cr.friend_id=f.id)':''}`).bind(accountId, ...where.bindings,...(correctionId?[correctionId]:[]))
    .first<{matched:number;blocked:number;hidden:number;missing:number;optedOut:number;recipients:number}>();
  if (!row) throw new Error('send_preview_unavailable');
  return {recipients:row.recipients, excluded:{blocked:row.blocked, optedOut:row.optedOut, duplicate:0, hidden:row.hidden, missingDestination:row.missing}};
}
/** 下書き詳細と送信前確認の人数は同じ条件で、読む時点の目安を返す。 */
export async function broadcastAudienceCounts(db: D1Database, broadcast: Broadcast) {
  if (!broadcast.line_account_id || !['all','tag','segment'].includes(broadcast.target_type)) throw new Error('unsupported_preview_target');
  const condition: SegmentCondition | undefined = broadcast.correction_of_broadcast_id?undefined:broadcast.target_type==='tag'
    ? {operator:'AND',rules:[{type:'tag_exists',value:broadcast.target_tag_id!}]}
    : broadcast.target_type==='segment' ? JSON.parse(broadcast.segment_conditions!) : undefined;
  if (!broadcast.correction_of_broadcast_id && broadcast.target_type==='segment' && !condition?.rules) throw new Error('invalid_preview_conditions');
  const counts=await sendAudienceCounts(db,broadcast.line_account_id,condition,broadcast.correction_of_broadcast_id?broadcast.id:undefined);
  const limited=await limitedDeliveryPlan(db,broadcast,{requireConfirmation:false});
  const recipients=limited?.recipientCount??counts.recipients;
  return {...counts,recipients,...(limited?{deliveryLimit:{candidateCount:limited.candidateCount,recipientCount:recipients,random:true}}:{})};
}
