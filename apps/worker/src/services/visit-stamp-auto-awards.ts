import {correctGroupTransfersOf} from './visit-stamp-group-correction.js';
import {latestStampCard} from './visit-stamp-definition-read.js';
import {reverseLegacyVisit} from './visit-stamp-transfer-adjustments.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {currentStampIssueContext,stampProgramEntryScope} from './visit-stamp-issues.js';
import {acceptStampAward,applyAwardChunk,type AwardOperation,milestoneStampWallet,type StampWriteGuard} from './visit-stamp-awards.js';
import {reverseMilestoneEntry,restoreMilestoneEntry} from './visit-stamp-corrections.js';
import {calculateVisitStamps,StampError,pendingOperationError} from './visit-stamp-rules.js';
interface Visit {id:string;account_id:string;friend_id:string|null;occurred_at:string;visited:number}
export async function reconcileMilestoneVisit(db:D1Database,cardId:string,kind:'restaurant'|'booking',visit:Visit,guard:StampWriteGuard){
 let ctx=await currentStampIssueContext(db,cardId,visit.friend_id!,visit.account_id);
 const scope=stampProgramEntryScope(ctx),key=kind+':'+visit.id;
 const original=await db.prepare(`SELECT e.id FROM visit_stamp_entries e WHERE ${scope.sql} AND e.visit_key=? AND e.kind='visit' ORDER BY e.rowid LIMIT 1`).bind(...scope.args,key).first<{id:string}>();
 {
  const operation=await db.prepare("SELECT o.* FROM visit_stamp_award_operations o JOIN visit_stamp_entries e ON e.id=o.source_entry_id WHERE o.program_id=? AND o.holder_key=? AND e.visit_key=? AND o.status='pending'").bind(ctx.member.program_id,ctx.member.holder_key,key).first<AwardOperation>();
  if(operation){const next=await applyAwardChunk(db,operation);if(next.status==='pending')throw pendingOperationError('押印を処理中です。同じ来店をもう一度確認してください',next.parent_operation_id??next.id);}
  ctx=await currentStampIssueContext(db,cardId,visit.friend_id!,visit.account_id);
 }
 if(!visit.visited){
  if(original){const positive=await db.prepare(`SELECT e.id FROM visit_stamp_entries e WHERE ${scope.sql} AND e.visit_key=? AND e.kind IN('visit','restore') AND e.delta>0 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id) ORDER BY e.rowid DESC LIMIT 1`).bind(...scope.args,key).first<{id:string}>();
   // 取り消しの後、共通カードへの反映だけが途中で止まっていた時は、続きを行う。
   if(!positive)await correctGroupTransfersOf(db,original.id);
   if(positive&&!await reverseMilestoneEntry(db,positive.id,ctx.member.tenant_id,'auto','来店記録の取消',guard))await reverseLegacyVisit(db,positive.id,guard);
  }
  return;
 }
 if(original){
  const reverse=await db.prepare(`SELECT e.id FROM visit_stamp_entries e WHERE ${scope.sql} AND e.visit_key=? AND e.kind='reverse' AND e.reason='来店記録の取消' AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries child WHERE child.original_id=e.id) ORDER BY e.rowid DESC LIMIT 1`).bind(...scope.args,key).first<{id:string}>();
  if(reverse)await restoreMilestoneEntry(db,reverse.id,guard);
  return;
 }
 if(!(await latestStampCard(db,ctx.card.id)).active)return;
 await milestoneStampWallet(db,cardId,visit.friend_id!,visit.account_id);ctx=await currentStampIssueContext(db,cardId,visit.friend_id!,visit.account_id);
 const s=JSON.parse(ctx.card.settings_json) as VisitStampSettings;
 const checkout=await db.prepare('SELECT amount FROM visit_stamp_checkouts WHERE kind=? AND visit_id=?').bind(kind,visit.id).first<{amount:number}>();if(kind==='restaurant'&&s.mode==='amount'&&!checkout)return;
 const tags=(await db.prepare('SELECT t.name FROM tags t JOIN friend_tags ft ON ft.tag_id=t.id WHERE ft.friend_id=?').bind(visit.friend_id).all<{name:string}>()).results.map(t=>t.name);
 const counted=await db.prepare(`SELECT 1 FROM visit_stamp_entries e WHERE ${scope.sql} AND (e.kind IN('visit','paper') OR (e.kind='restore' AND e.visit_key IS NOT NULL)) AND e.delta>0 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id) LIMIT 1`).bind(...scope.args).first();
 const count=kind==='booking'?1:calculateVisitStamps(s,checkout?.amount??0,visit.occurred_at,!(counted||ctx.member.erased_visit_proof),tags);if(!count)return;
 const operation=await acceptStampAward(db,ctx,{notify:true,cardId,friendId:visit.friend_id!,accountId:visit.account_id,count,requestId:'auto:'+key,visitKey:key,kind:'visit',reason:'来店から自動押印',actorId:null,at:visit.occurred_at},guard);
 if(operation.status==='pending')throw pendingOperationError('押印を処理中です。同じ来店をもう一度確認してください',operation.parent_operation_id??operation.id);
}
