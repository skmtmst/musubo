import {correctGroupTransfersOf} from './visit-stamp-group-correction.js';
import {assertStampCorrectionAllowed,stampCorrectionAllowed} from './visit-stamp-erased-friends.js';
import {stampPlanJson} from './visit-stamp-plan-codec.js';
import {stampAwardDefinitions} from './visit-stamp-award-definitions.js';
import {legacyTransferRestoration,restoreLegacyVisit,transferredLegacyMember} from './visit-stamp-transfer-adjustments.js';
import {stampWriteBatch} from './visit-stamp-members.js';
import {applyAwardChunk,type AwardOperation,type AwardPlan} from './visit-stamp-awards.js';
import {StampError,pendingOperationError,stampId} from './visit-stamp-rules.js';
import {stampCasGuard} from './visit-stamp-members.js';
import {stampCorrectionContext,currentStampIssueContext,stampEntryCaller,assertNoStampOperation,memberGuard,readIssueWallet} from './visit-stamp-issues.js';
interface Source {id:string;card_id:string;friend_id:string;line_account_id:string;kind:string;delta:number;idempotency_key:string;visit_key:string|null;occurred_at:string;original_id:string|null}
export async function reverseMilestoneEntry(db:D1Database,id:string,tenantId:string,actorId:string,reason:string,guard?:{sql:string;args:unknown[]}){
 const e=await db.prepare(`SELECT e.* FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.id=? AND c.tenant_id=?`).bind(stampId(id),tenantId).first<Source>();
 if(!e)throw new StampError('記録が見つかりません',404);
 if(!['visit','manual','paper','restore','redeem'].includes(e.kind))throw new StampError('この記録は取り消せません',409);
 await assertStampCorrectionAllowed(db,e);
 if(e.kind!=='redeem'&&await transferredLegacyMember(db,e.card_id,e.friend_id))return null;
 const op=await db.prepare('SELECT id,payload_json FROM visit_stamp_award_operations WHERE source_entry_id=?').bind(id).first<{id:string;payload_json:string}>();
 const redeemed=e.kind==='redeem'?await db.prepare('SELECT id,issued_card_id FROM visit_stamp_redemptions WHERE id=?').bind(e.idempotency_key.slice(7)).first<{id:string;issued_card_id:string|null}>():null;
 if(!op&&!redeemed?.issued_card_id)return null;
 if(op&&JSON.parse(op.payload_json).legacyTransfer)throw new StampError('引継そのものは取り消せません。元の旧押印を選んでください',409);
 const target=await stampCorrectionContext(db,e),ctx=target?.ctx??await currentStampIssueContext(db,e.card_id,await stampEntryCaller(db,e.friend_id,e.line_account_id),e.line_account_id);
 const accepted=await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?').bind(ctx.member.program_id,ctx.member.holder_key,'reverse:'+id).first<AwardOperation>();
 if(accepted){const data=JSON.parse(accepted.payload_json);if(data.actorId!==actorId||data.reason!==reason.trim())throw new StampError('同じ取消の依頼で内容が変わっています',409);const next=await applyAwardChunk(db,accepted);if(next.status==='pending')throw pendingOperationError('取消を処理中です。同じ依頼で確認してください',next.parent_operation_id??next.id);await correctGroupTransfersOf(db,id);return readIssueWallet(db,await currentStampIssueContext(db,e.card_id,target?.callerId??await stampEntryCaller(db,e.friend_id,e.line_account_id),target?.accountId??e.line_account_id));}
 await assertNoStampOperation(db,ctx);
 if(await db.prepare('SELECT 1 FROM visit_stamp_entries WHERE original_id=?').bind(id).first())throw new StampError('すでに取り消しています',409);
 let correctionId:string|undefined;
 const allowed=stampCorrectionAllowed(e);
 const entry=crypto.randomUUID(),statements=[memberGuard(db,ctx,`(${guard?.sql??'1=1'}) AND ${allowed.sql}`,[...guard?.args??[],...allowed.args]),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,original_id,visit_key,occurred_at) VALUES(?,?,?,?,'reverse',?,?,?,?,?,?,datetime('now'))`)
 .bind(entry,e.card_id,target?.friendId??e.friend_id,e.line_account_id,-e.delta,actorId,reason.trim(),'reverse:'+id,id,e.visit_key)];
 if(redeemed?.issued_card_id){
  statements.push(db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=datetime('now') WHERE id=? AND status='used'").bind(redeemed.id),stampCasGuard(db,'changes()=1'));
 }else if(op){
  const correction=crypto.randomUUID(),payload=JSON.stringify({original:id,reason:reason.trim(),actorId});
  correctionId=correction;const plan:AwardPlan={memberId:ctx.member.id,cards:{},at:e.occurred_at,accountId:target?.accountId??e.line_account_id,receipt:false,legacyTransfer:false,part:0,reverseSourceOperationId:op.id,reverseAfterPart:-1,reverseActorId:actorId,reverseReason:reason.trim(),reverseOriginalEntryId:e.id};
  statements.push(db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,status,total_delta,applied_delta,original_operation_id,allocation_plan_json)
 VALUES(?,?,?,?,?,?,?,?,'pending',?,0,?,?)`).bind(correction,tenantId,ctx.member.program_id,ctx.member.holder_key,'reverse:'+id,payload,payload,entry,-e.delta,op.id,stampPlanJson(plan)));
 }
 statements.push(db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision));
 await stampWriteBatch(db,statements);
 if(correctionId){const accepted=(await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(correctionId).first<AwardOperation>())!,next=await applyAwardChunk(db,accepted);if(next.status==='pending')throw pendingOperationError('取消を処理中です。同じ依頼で確認してください',next.parent_operation_id??next.id);}
 await correctGroupTransfersOf(db,id);
 return readIssueWallet(db,await currentStampIssueContext(db,e.card_id,target?.callerId??await stampEntryCaller(db,e.friend_id,e.line_account_id),target?.accountId??e.line_account_id));
}
export async function restoreMilestoneEntry(db:D1Database,id:string,guard?:{sql:string;args:unknown[]}){
 const e=await db.prepare('SELECT * FROM visit_stamp_entries WHERE id=?').bind(id).first<Source>();if(!e||e.kind!=='reverse')throw new StampError('取消記録が見つかりません',404);
 const target=await stampCorrectionContext(db,e),ctx=target?.ctx??await currentStampIssueContext(db,e.card_id,await stampEntryCaller(db,e.friend_id,e.line_account_id),e.line_account_id),key='restore:'+id;
 const existing=await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?').bind(ctx.member.program_id,ctx.member.holder_key,key).first<AwardOperation>();
 if(existing){const result=await applyAwardChunk(db,existing);if(result.status==='pending')throw pendingOperationError('復元を処理中です。同じ来店をもう一度確認してください',result.parent_operation_id??result.id);await correctGroupTransfersOf(db,id);return result;}
 // 移している途中や別の押印の途中は、旧カードにも新カードにも書かずに止める（同じ来店の確認で後から1回だけ戻す）。
 await assertNoStampOperation(db,ctx);
 const original=await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE source_entry_id=?').bind(id).first<AwardOperation>();
 const legacy=await legacyTransferRestoration(db,e,-e.delta);
 // 引継の記録が無い取消は旧カードの台帳へ戻す。戻し先を確かめられない時は書かずに止め、来店の未処理を残す。
 if(!original&&!legacy){
  if(await restoreLegacyVisit(db,id,guard??{sql:'1=1',args:[]}))return null;
  throw new StampError('来店の戻し先のカードを確かめられません。同じ来店をもう一度確認してください',409,[],'restore_source_unknown');
 }

 const first=await db.prepare('SELECT occurred_at FROM visit_stamp_entries WHERE id=?').bind(e.original_id).first<{occurred_at:string}>();
 const ledgerAt=first?.occurred_at??e.occurred_at;
 const at=ledgerAt;
 // 閉じる前の取消を戻す分は案Aから減らした配分が無いので、引継の家族の新しい押印として届ける（上の plan で restoreFamilyRootId を付けない）。
 const total=legacy?.difference??(await db.prepare('SELECT COALESCE(SUM(-COALESCE(source_delta,delta)),0) n FROM visit_stamp_issue_allocations WHERE operation_id=? AND COALESCE(source_delta,delta)<0').bind(original!.id).first<{n:number}>())!.n,cards=await stampAwardDefinitions(db,ctx);
 const plan:AwardPlan={memberId:ctx.member.id,cards,at,accountId:target?.accountId??e.line_account_id,receipt:false,legacyTransfer:false,part:0,restoreAt:new Date().toISOString(),...(legacy?(legacy.capDelta?{}:{restoreFamilyRootId:legacy.root.id,units:[]}):{restoreSourceOperationId:original!.id,restoreAfterPart:-1,units:[]})};
 const entry=crypto.randomUUID(),operation=crypto.randomUUID(),payload=JSON.stringify({original:id,legacyTransferOperationId:legacy?.root.id??null});
 const allowed=stampCorrectionAllowed(e);
 const statements=[memberGuard(db,ctx,`(${guard?.sql??'1=1'}) AND ${allowed.sql}`,[...guard?.args??[],...allowed.args]),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,original_id,visit_key,occurred_at) VALUES(?,?,?,?,'restore',?,'来店記録の再確認',?,?,?,?)`).bind(entry,e.card_id,target?.friendId??e.friend_id,e.line_account_id,-e.delta,key,id,e.visit_key,ledgerAt),
 db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,total_delta,allocation_plan_json,original_operation_id,legacy_transfer_operation_id) VALUES(?,?,?,?,?,?,?,?,?,json_set(?,'$.restoreAt',strftime('%Y-%m-%dT%H:%M:%fZ','now')),?,?)`)
 .bind(operation,ctx.member.tenant_id,ctx.member.program_id,ctx.member.holder_key,key,payload,payload,entry,total,stampPlanJson(plan),original?.id??null,legacy?.root.id??original?.legacy_transfer_operation_id??null),
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision)];
 // 閉じる前の取消を戻す時は引継の数に足す（取り消していなければ引継に入っていた）。閉じた後の取消は調整を戻す。
 if(legacy)statements.push(legacy.capDelta
  ?db.prepare('UPDATE visit_stamp_series_members SET legacy_transfer_balance=legacy_transfer_balance+? WHERE id=?').bind(legacy.capDelta,legacy.old.id)
  :db.prepare('UPDATE visit_stamp_series_members SET legacy_adjustment_delta=legacy_adjustment_delta+? WHERE id=?').bind(-e.delta,legacy.old.id));
 await stampWriteBatch(db,statements);
 const result=await applyAwardChunk(db,(await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(operation).first<AwardOperation>())!);
 if(result.status==='pending')throw pendingOperationError('復元を処理中です。同じ来店をもう一度確認してください',result.parent_operation_id??result.id);await correctGroupTransfersOf(db,id);return result;
}
