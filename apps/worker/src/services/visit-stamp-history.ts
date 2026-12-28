import type {VisitStampIssuedCardPage,VisitStampAllocation,VisitStampAllocationPage} from '@line-crm/shared';
import {StampError,pendingOperationError,stampId} from './visit-stamp-rules.js';
import {peekStampIssueContext,unsettledStampIssues,issueView,stampProgramEntryScope,type StampIssue} from './visit-stamp-issues.js';
import {stampOperationView,applyAwardChunk,stampTransferBusy,advanceStampTransfer,type AwardOperation} from './visit-stamp-awards.js';
import {projectLegacyMilestoneState} from './visit-stamp-legacy-projection.js';
async function owned(db:D1Database,cardId:string,friendId:string,accountId:string){const ctx=await peekStampIssueContext(db,cardId,friendId,accountId);if(!ctx)throw new StampError('カードが見つかりません',404);return ctx;}
export async function stampIssueHistory(db:D1Database,cardId:string,friendId:string,accountId:string,cursor?:string):Promise<VisitStampIssuedCardPage>{
 if(cursor&&!/^\d{1,16}$/.test(cursor))throw new StampError('続きの位置を確認してください');
 const ctx=await owned(db,cardId,friendId,accountId),unsettled=await unsettledStampIssues(db,ctx);
 // 移している途中は一部のカードしか無いので並べない。
 const busy=await stampTransferBusy(db,ctx);if(busy)throw pendingOperationError('前のカードからの引継を処理中です。［続ける］で進めてください',busy);
 const rows=(await db.prepare(`SELECT i.rowid cursor,i.* FROM visit_stamp_issued_cards i JOIN visit_stamp_series_members m ON m.id=i.member_id
 WHERE m.program_id=? AND m.holder_key=? AND (? IS NULL OR i.rowid<?) ORDER BY i.rowid DESC LIMIT 21`).bind(ctx.member.program_id,ctx.member.holder_key,cursor??null,cursor??null).all<StampIssue&{cursor:number}>()).results;
 if(!rows.length&&!cursor){
  const projected=await projectLegacyMilestoneState(db,ctx);
  if(projected)return {items:projected.issues,nextCursor:null};
 }
 return {items:await Promise.all(rows.slice(0,20).map(i=>issueView(db,i,accountId,!unsettled.all&&!unsettled.ids.has(i.id)))),nextCursor:rows.length>20?String(rows[19].cursor):null};
}
export async function stampOwnedOperation(db:D1Database,cardId:string,friendId:string,accountId:string,key:string,resume=false){
 stampId(key);const ctx=await owned(db,cardId,friendId,accountId),o=await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND (id=? OR operation_key=?)').bind(ctx.member.program_id,ctx.member.holder_key,key,key).first<AwardOperation>();
 if(!o)throw new StampError('押印の処理が見つかりません',404);
 if(!resume||o.status!=='pending')return stampOperationView(o);
 // 移している途中の続きは、1回の接触と同じ量だけ進める（1頁ずつ押させない）。
 if(await stampTransferBusy(db,ctx)){await advanceStampTransfer(db,cardId,friendId,accountId);return stampOperationView((await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(o.id).first<AwardOperation>())!);}
 return stampOperationView(await applyAwardChunk(db,o));
}
export async function stampEntryAllocations(db:D1Database,cardId:string,friendId:string,accountId:string,entryId:string,cursor?:string):Promise<VisitStampAllocationPage>{
 if(cursor&&!/^\d{1,16}$/.test(cursor))throw new StampError('続きの位置を確認してください');
 const ctx=await owned(db,cardId,friendId,accountId),scope=stampProgramEntryScope(ctx);
 if(!await db.prepare(`SELECT 1 FROM visit_stamp_entries e WHERE e.id=? AND ${scope.sql}`).bind(stampId(entryId),...scope.args).first())throw new StampError('記録が見つかりません',404);
 const rows=(await db.prepare(`SELECT a.rowid AS cursor,a.id,a.issued_card_id AS issuedCardId,a.legacy_member_id AS legacyMemberId,a.delta,COALESCE(a.source_delta,a.delta) AS sourceDelta,a.unavailable_reason AS unavailableReason,a.kind,a.original_allocation_id AS originalAllocationId,a.operation_id AS operationId,a.occurred_at AS occurredAt
 FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations o ON o.id=a.operation_id WHERE a.entry_id=? AND o.program_id=? AND o.holder_key=? AND (? IS NULL OR a.rowid>?) ORDER BY a.rowid LIMIT 101`).bind(entryId,ctx.member.program_id,ctx.member.holder_key,cursor??null,cursor??null).all<VisitStampAllocation&{cursor:number}>()).results;
 return {items:rows.slice(0,100).map(({cursor:_cursor,...row})=>row),nextCursor:rows.length>100?String(rows[99].cursor):null};
}
