import {readStampPlan,stampPlanJson} from './visit-stamp-plan-codec.js';
import {reverseStampAllocations} from './visit-stamp-allocation-reversal.js';
import {stampCasGuard,stampWriteBatch,type StampMember} from './visit-stamp-members.js';
import {StampError,pendingOperationError} from './visit-stamp-rules.js';
import type {AwardOperation,AwardPlan} from './visit-stamp-operation-types.js';
/** 取消も小分けで確定する。全配分がそろうまでは既存のpendingの守りで権利を公開しない。 */
export async function applyStampInversePage(db:D1Database,operation:AwardOperation,plan:AwardPlan){
 const member=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE id=?').bind(plan.memberId).first<StampMember>();
 if(!member?.friend_id)throw new StampError('お客さまの対応を確認してください',409);
 let rows=(await db.prepare(`SELECT id,part_no,COALESCE(source_delta,delta) quantity FROM visit_stamp_issue_allocations WHERE operation_id=? AND part_no>? ORDER BY part_no LIMIT 300`)
 .bind(plan.reverseSourceOperationId,plan.reverseAfterPart??-1).all<{id:string;part_no:number;quantity:number}>()).results;
 if(plan.reverseFamilyRootId){
  const available=(await db.prepare(`SELECT a.id,a.part_no,
  COALESCE(a.source_delta,a.delta)-COALESCE((SELECT SUM(-COALESCE(r.source_delta,r.delta)) FROM visit_stamp_issue_allocations r WHERE r.original_allocation_id=a.id AND r.kind='reverse'),0) quantity
  FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations o ON o.id=a.operation_id LEFT JOIN visit_stamp_issued_cards i ON i.id=a.issued_card_id LEFT JOIN visit_stamp_series_members legacy ON legacy.id=a.legacy_member_id
  WHERE (o.id=? OR o.legacy_transfer_operation_id=?) AND COALESCE(a.source_delta,a.delta)>0 AND quantity>0
  ORDER BY julianday(COALESCE(i.issued_at,legacy.created_at)) DESC,i.rowid DESC,a.rowid DESC LIMIT 300`).bind(plan.reverseFamilyRootId,plan.reverseFamilyRootId).all<{id:string;part_no:number;quantity:number}>()).results;
  let left=operation.applied_delta-operation.total_delta;rows=[];
  for(const r of available){const quantity=Math.min(left,r.quantity);if(quantity<=0)break;rows.push({...r,quantity,part_no:plan.part++});left-=quantity;}
 }
 const applied=-rows.reduce((n,r)=>n+r.quantity,0),done=operation.applied_delta+applied===operation.total_delta;
 if(!rows.length&&!done)throw new StampError('元の配分の数を確認してください',409);
 if(rows.length)plan.reverseAfterPart=rows.at(-1)!.part_no;
 await stampWriteBatch(db,[stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE id=? AND status='pending' AND applied_delta=?) AND EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND revision=? AND friend_id IS NOT NULL)`,[operation.id,operation.applied_delta,member.id,member.revision]),
 ...reverseStampAllocations(db,{operationId:operation.id,sourceEntryId:operation.source_entry_id!,originalEntryId:plan.reverseOriginalEntryId??null,parts:rows.map(r=>({id:r.id,amount:r.quantity,inverseId:crypto.randomUUID(),partNo:r.part_no})),actorId:plan.reverseActorId!,reason:plan.reverseReason!,at:plan.at}),
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(member.id,member.revision),
 db.prepare(`UPDATE visit_stamp_award_operations SET applied_delta=applied_delta+?,allocation_plan_json=?,status=?,completed_at=CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id=? AND applied_delta=?`).bind(applied,stampPlanJson(plan),done?'completed':'pending',done?1:0,operation.id,operation.applied_delta)]);
 return (await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(operation.id).first<AwardOperation>())!;
}

export async function completeStampInverseEntry(db:D1Database,entryId:string){
 const operation=await db.prepare("SELECT * FROM visit_stamp_award_operations WHERE source_entry_id=? AND status='pending'").bind(entryId).first<AwardOperation>();
 if(!operation)return;
 const result=await applyStampInversePage(db,operation,readStampPlan(operation.allocation_plan_json!));
 if(result.status==='pending')throw pendingOperationError('取消を処理中です。同じ依頼で確認してください',result.parent_operation_id??result.id);
}
