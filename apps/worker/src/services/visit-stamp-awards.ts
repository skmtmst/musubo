import {stampNotifyQueue} from './visit-stamp-notify-queue.js';
import {closeActiveLegacyStamp,closeExpiredLegacyStamp} from './visit-stamp-legacy-transition.js';
import {stampPlanJson,readStampPlan} from './visit-stamp-plan-codec.js';
import {stampAwardDefinitions} from './visit-stamp-award-definitions.js';
import {applyStampAwardPlan as applyAwardChunk} from './visit-stamp-award-plan.js';
import type {StampAwardInput,StampWriteGuard,AwardPlan,AwardOperation,LegacyStampSource,StampLegacyExtra} from './visit-stamp-operation-types.js';
import {replacedByGroupCard} from './visit-stamp-group-read.js';
import {stampWriteBatch} from './visit-stamp-members.js';
import {stampQueryBudgetLeft} from './visit-stamp-query-budget.js';
import type {VisitStampSettings,VisitStampWallet,VisitStampOperationStatus} from '@line-crm/shared';
import {StampError,pendingOperationError,stampId,stampExpiryExpression,stampIntervalBefore,stampIntervalCondition} from './visit-stamp-rules.js';
import {latestStampCard} from './visit-stamp-definition-read.js';
import {stampCasGuard,type StampMember} from './visit-stamp-members.js';
import {currentStampIssueContext,peekStampIssueContext,pendingStampOperationId,stampProgramEntryScope,stampValidSourcesSql,memberGuard,readIssueWallet,newStampIssue,insertStampIssue,type StampIssueContext} from './visit-stamp-issues.js';
export type {StampAwardInput,StampWriteGuard,StampRestorePart,AwardPlan,AwardOperation} from './visit-stamp-operation-types.js';
/** 1回の接触で引継・受け取りを進める書き込みの回数。1回は76文未満なので、接触1回の読み書きは約300回に収まる。 */
export const LEGACY_TRANSFER_PAGES_PER_TOUCH=16;
const QUEUED_GRANT_MESSAGE='押印を受け付けました。前のカードからの引継を処理中です。［続ける］で進めてください';
/** 自動処理の回数の区切りの中で、引継を1回進めて来店を書き終えるのに残しておく問い合わせ回数。 */
const TRANSFER_PAGE_QUERY_RESERVE=250;
export const stampOperationView=(o:AwardOperation):VisitStampOperationStatus=>{
 const info=JSON.parse(o.allocation_plan_json??'{}') as AwardPlan,unavailable=Object.entries(info.unavailable??{}).filter(([,quantity])=>quantity!>0).map(([code,quantity])=>({code:code as 'source_card_expired'|'source_card_revoked',quantity:quantity!}));
 return {id:o.id,status:o.status,total:o.total_delta,applied:o.applied_delta,...unavailable.length?{unavailable}:{},...info.blockedNextSeriesId?{blockedReason:'next_card_stopped' as const}:{}};
};
const operationRead=(db:D1Database,id:string)=>db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(id).first<AwardOperation>();
export {applyStampAwardPlan as applyAwardChunk} from './visit-stamp-award-plan.js';
export async function acceptStampAward(db:D1Database,ctx:StampIssueContext,input:StampAwardInput,guard?:StampWriteGuard,receipt=false,legacyTransfer=false,legacySource?:LegacyStampSource,extra?:StampLegacyExtra,queueAfter?:string){
 if(typeof input.requestId!=='string'||!/^[\w:@-]{1,512}$/.test(input.requestId))throw new StampError('識別番号を確認してください');
 const payload=JSON.stringify({count:input.count,reason:input.reason.trim(),kind:input.kind,accountId:input.accountId,visitKey:input.visitKey??null,at:input.at??null,receipt,legacyTransfer,...extra?{extra}: {}});
 const operationKey=extra?'@legacy-extra:'+extra.refundEntryId:receipt?'@receipt-bonus:'+ctx.member.series_id:legacyTransfer?'@legacy-transfer:'+(legacySource?.series_id??ctx.member.series_id):input.requestId;
 const existing=await db.prepare(`SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?`).bind(ctx.member.program_id,ctx.member.holder_key,operationKey).first<AwardOperation>();
 if(existing){if((extra||!receipt&&!legacyTransfer)&&existing.payload_hash!==payload)throw new StampError('同じ押印の依頼で内容が変わっています',409);return applyAwardChunk(db,existing);}

 const scope=stampProgramEntryScope(ctx);
 const prior=await db.prepare(`SELECT e.* FROM visit_stamp_entries e WHERE ${scope.sql} AND
 ((e.idempotency_key=? AND (?=0 OR e.card_id=?)) OR (? IS NOT NULL AND e.kind='visit' AND e.visit_key=?)) ORDER BY e.rowid LIMIT 1`)
 .bind(...scope.args,input.requestId,receipt||legacyTransfer?1:0,ctx.card.id,input.visitKey??null,input.visitKey??null).first<{id:string;idempotency_key:string;delta:number;reason:string;kind:string;line_account_id:string}>();
 if(prior){
  if(prior.idempotency_key===input.requestId&&(prior.delta!==input.count||prior.reason!==input.reason.trim()||prior.kind!==input.kind||prior.line_account_id!==input.accountId))throw new StampError('同じ押印の依頼で内容が変わっています',409);
  const accepted=await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE source_entry_id=?').bind(prior.id).first<AwardOperation>();if(accepted)return applyAwardChunk(db,accepted);
  return {id:prior.id,program_id:ctx.member.program_id,holder_key:ctx.member.holder_key,operation_key:operationKey,payload_hash:payload,payload_json:payload,source_entry_id:prior.id,status:'completed',total_delta:prior.delta,applied_delta:prior.delta,allocation_plan_json:'{}'} as AwardOperation;
 }
 const blocking=queueAfter?null:await pendingStampOperationId(db,ctx);if(blocking)throw pendingOperationError('前の押印を処理中です。同じ依頼で確認してください',blocking);
 const live=await latestStampCard(db,ctx.card.id,ctx.member.tenant_id);if(!live.active)throw new StampError('カードは停止中です',409);
 if(!receipt&&!legacyTransfer&&!extra&&await replacedByGroupCard(db,live,input.accountId))throw new StampError('この店は共通カードに替わりました。画面を読み直してください',409);
 const cards=await stampAwardDefinitions(db,ctx);
 const at=input.at??new Date().toISOString(),id=crypto.randomUUID(),entry=crypto.randomUUID(),plan:AwardPlan={memberId:ctx.member.id,cards,at,accountId:input.accountId,receipt,legacyTransfer,part:0};
 const interval=stampIntervalCondition(JSON.parse(ctx.card.settings_json),at,input.kind==='paper'||receipt||legacyTransfer),before=stampIntervalBefore(JSON.parse(ctx.card.settings_json),input.friendId,at,false,input.kind==='paper'||receipt||legacyTransfer);
 const expiry=ctx.card.reward_rule==='balance'&&!receipt?stampExpiryExpression(JSON.parse(ctx.card.settings_json),at):{sql:'NULL',args:[] as unknown[]};
 const validSources=stampValidSourcesSql(ctx);
 const statements=[memberGuard(db,ctx,`EXISTS(SELECT 1 FROM visit_stamp_cards live JOIN visit_stamp_card_accounts a ON a.card_id=live.id WHERE live.id=? AND live.is_current=1 AND live.active=1 AND live.version=? AND a.line_account_id=?) AND (${guard?.sql??'1=1'}) AND (${validSources.sql})`,[live.id,live.version,input.accountId,...guard?.args??[],...validSources.args],!!queueAfter),
 db.prepare('INSERT OR IGNORE INTO visit_stamp_wallets(card_id,friend_id) VALUES(?,?)').bind(ctx.card.id,ctx.member.friend_id),
 stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_wallets w WHERE w.card_id=? AND w.friend_id=? AND ${interval.sql}) AND ${before.sql}`,[ctx.card.id,ctx.member.friend_id,...interval.args,...before.args]),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,visit_key,occurred_at,expires_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,${expiry.sql} FROM visit_stamp_wallets w WHERE w.card_id=? AND w.friend_id=?`)
 .bind(entry,ctx.card.id,ctx.member.friend_id,input.accountId,input.kind,legacyTransfer?0:input.count,input.actorId,input.reason.trim(),input.requestId,input.visitKey??null,at,...expiry.args,ctx.card.id,ctx.member.friend_id),
 ...(guard?.acceptedStatements?.(entry)??[]),
 ...input.notify&&!receipt&&!legacyTransfer&&!extra?[stampNotifyQueue(db,entry,input.notificationFriendId??input.friendId)]:[],
 ...queueAfter?await queuedAwardStatements(db,queueAfter,{id,ctx,operationKey,payload,entry,count:input.count,at,plan}):[db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,total_delta,allocation_plan_json,legacy_transfer_operation_id,legacy_source_member_id,legacy_refund_entry_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
 .bind(id,ctx.member.tenant_id,ctx.member.program_id,ctx.member.holder_key,operationKey,payload,payload,entry,input.count,stampPlanJson(plan),extra?.rootId??null,extra?.sourceMemberId??legacySource?.id??null,extra?.refundEntryId??null)],
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision)];
 try{await stampWriteBatch(db,statements);}catch(e){
  if(e instanceof StampError&&e.status===409){
   const raced=await db.prepare('SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?').bind(ctx.member.program_id,ctx.member.holder_key,operationKey).first<AwardOperation>();
   if(raced){if((extra||!receipt&&!legacyTransfer)&&raced.payload_hash!==payload)throw new StampError('同じ押印の依頼で内容が変わっています',409);return applyAwardChunk(db,raced);}
   const racedBlocking=await pendingStampOperationId(db,ctx);if(racedBlocking)throw pendingOperationError('前の押印を処理中です。同じ依頼で確認してください',racedBlocking);
  }
  throw e;
 }
 return applyAwardChunk(db,(await operationRead(db,id))!);
}
/** 引継と受け取りの操作のうち、まだ終わっていない物（途中の操作は1人1件まで）。 */
const transferWorkSql=`status='pending' AND parent_operation_id IS NULL AND (substr(operation_key,1,15)='@receipt-bonus:' OR substr(operation_key,1,17)='@legacy-transfer:')`;
/**
 * 引継が1回の接触で終わらない時の押印は、引継の子の操作として受け、引継の残りの後ろに並べる。
 * 並べる時の引継の状態（進んだ量・計画）が変わっていたら、何も書かずに読み直す。
 */
async function queuedAwardStatements(db:D1Database,parentId:string,a:{id:string;ctx:StampIssueContext;operationKey:string;payload:string;entry:string;count:number;at:string;plan:AwardPlan}):Promise<D1PreparedStatement[]>{
 const parent=await operationRead(db,parentId);
 if(!parent||parent.status!=='pending'||parent.parent_operation_id||!parent.allocation_plan_json)throw new StampError('カードが更新されました。読み直してください',409);
 const parentPlan=readStampPlan(parent.allocation_plan_json);
 if(!parentPlan.units)throw new StampError('カードが更新されました。読み直してください',409);
 parentPlan.units.push({remaining:a.count,kind:'award',operationId:a.id,entryId:a.entry,at:a.at,...['manual','paper'].includes(JSON.parse(a.payload).kind)?{refill:true}:{}});
 return [
  db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,total_delta,allocation_plan_json,parent_operation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
   .bind(a.id,a.ctx.member.tenant_id,a.ctx.member.program_id,a.ctx.member.holder_key,a.operationKey,a.payload,a.payload,a.entry,a.count,stampPlanJson(a.plan),parent.id),
  db.prepare(`UPDATE visit_stamp_award_operations SET total_delta=total_delta+?,allocation_plan_json=? WHERE id=? AND status='pending' AND applied_delta=? AND total_delta=? AND allocation_plan_json=?`)
   .bind(a.count,stampPlanJson(parentPlan),parent.id,parent.applied_delta,parent.total_delta,parent.allocation_plan_json),
  stampCasGuard(db,'changes()=1'),
 ];
}
export async function stampTransferWorkTail(db:D1Database,ctx:StampIssueContext):Promise<string|null>{
 const row=await db.prepare(`SELECT id FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND ${transferWorkSql} ORDER BY rowid DESC LIMIT 1`).bind(ctx.member.program_id,ctx.member.holder_key).first<{id:string}>();
 return row?.id??null;
}
/** 決めた回数まで、引継と受け取りの操作を進める。まだ残っていればその id を返す。 */
async function advanceTransferWork(db:D1Database,ctx:StampIssueContext,budget:{pages:number}):Promise<string|null>{
 for(;;){
  const next=await db.prepare(`SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND ${transferWorkSql} ORDER BY rowid LIMIT 1`).bind(ctx.member.program_id,ctx.member.holder_key).first<AwardOperation>();
  if(!next)return null;
  if(budget.pages<=0||stampQueryBudgetLeft(db)<TRANSFER_PAGE_QUERY_RESERVE)return stampTransferWorkTail(db,ctx);
  budget.pages-=1;
  const after=await applyAwardChunk(db,next);
  if(after.status==='pending'&&after.applied_delta===next.applied_delta)return stampTransferWorkTail(db,ctx);
 }
}
interface MilestoneStampState {wallet:VisitStampWallet;transferTail:string|null}
async function initMilestoneStampWallet(db:D1Database,cardId:string,friendId:string,accountId:string,allowPending:boolean,queueable:boolean):Promise<MilestoneStampState>{
 await closeExpiredLegacyStamp(db,cardId,friendId,accountId);
 await closeActiveLegacyStamp(db,cardId,friendId,accountId);
 let ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 const budget={pages:LEGACY_TRANSFER_PAGES_PER_TOUCH};
 // 押印の口は引継の後ろに並べて受けられる。読むだけの口は、途中の権利を見せずに続きを次の接触へ回す。
 // 途中の数は本当の数として見せない。読む口（お客さまの画面を含む）は進めた上で「処理中」を返し、開き直すたびに続きを進める。
 const inProgress=async(tail:string)=>{
  if(!queueable){
   const receipt=(await operationRead(db,tail))?.operation_key.startsWith('@receipt-bonus:');
   throw pendingOperationError(receipt?'受け取りを処理中です。同じカードをもう一度確認してください':'引継を処理中です。同じカードをもう一度確認してください',tail);
  }
  return {wallet:await readIssueWallet(db,await currentStampIssueContext(db,cardId,friendId,accountId),true),transferTail:tail};
 };
 const blocking=await db.prepare("SELECT COALESCE(parent_operation_id,id) AS id,operation_key FROM visit_stamp_award_operations WHERE tenant_id=? AND program_id=? AND holder_key=? AND status='pending' ORDER BY CASE WHEN parent_operation_id IS NULL THEN 0 ELSE 1 END,rowid LIMIT 1").bind(ctx.member.tenant_id,ctx.member.program_id,ctx.member.holder_key).first<{id:string;operation_key:string}>();
 if(blocking&&!blocking.operation_key.startsWith('@receipt-bonus:')&&!blocking.operation_key.startsWith('@legacy-transfer:')){
  if(allowPending)return {wallet:await readIssueWallet(db,ctx,true),transferTail:null};
  throw pendingOperationError('押印を処理中です。同じ操作をもう一度確認してください',blocking.id);
 }
 if(allowPending&&!(await latestStampCard(db,ctx.card.id)).active)return {wallet:await readIssueWallet(db,ctx,true),transferTail:null};
 let tail=await advanceTransferWork(db,ctx,budget);
 if(tail)return inProgress(tail);
 ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 if(!ctx.member.receipt_initialized){
  const bonus=(JSON.parse(ctx.card.settings_json) as VisitStampSettings).receiptBonus??0;
  await acceptStampAward(db,ctx,{cardId,friendId,accountId,count:bonus,reason:'受け取りボーナス',actorId:null,requestId:'@receipt-bonus',kind:'manual'},undefined,true);
  budget.pages-=1;tail=await advanceTransferWork(db,ctx,budget);
  if(tail)return inProgress(tail);
  ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 }
 const old=(await db.prepare(`SELECT m.* FROM visit_stamp_series_members m WHERE m.program_id=? AND m.holder_key=? AND m.legacy_closed_at IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations o WHERE o.program_id=m.program_id AND o.holder_key=m.holder_key AND o.operation_key='@legacy-transfer:'||m.series_id) ORDER BY m.stage,m.rowid`).bind(ctx.member.program_id,ctx.member.holder_key).all<StampMember>()).results;
 for(const source of old){
  await acceptStampAward(db,ctx,{cardId,friendId,accountId,count:source.legacy_transfer_balance,reason:'旧カードの余りの引継',actorId:null,requestId:'@legacy-transfer:'+source.series_id,kind:'manual'},undefined,false,true,source);
  budget.pages-=1;tail=await advanceTransferWork(db,ctx,budget);
  if(tail)return inProgress(tail);
  ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 }
 // 削除時に余りの引継を完了した会員にも、通常の受取と同じ空の発行カードを用意する。
 if(!ctx.issue&&ctx.card.reward_rule==='milestone'&&await db.prepare(`SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='completed'
  AND legacy_source_member_id IS NOT NULL AND json_type(payload_json,'$.discardedCount')='integer'`).bind(ctx.member.program_id,ctx.member.holder_key).first()){
  const live=await latestStampCard(db,ctx.card.id);
  if(!live.active)throw new StampError('カードは停止中です',409);
  const ordinal=(await db.prepare('SELECT COALESCE(MAX(ordinal),0)+1 n FROM visit_stamp_issued_cards WHERE member_id=?').bind(ctx.member.id).first<{n:number}>())!.n;
  const issue=newStampIssue(ctx.member.id,ctx.card,ordinal,new Date().toISOString(),null);
  await stampWriteBatch(db,[memberGuard(db,ctx,`EXISTS(SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id
   WHERE c.id=? AND c.is_current=1 AND c.active=1 AND c.version=? AND a.line_account_id=?)
   AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')`,
   [live.id,live.version,accountId,ctx.member.program_id,ctx.member.holder_key]),insertStampIssue(db,issue),
   db.prepare('UPDATE visit_stamp_series_members SET current_issue_id=?,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND current_issue_id IS NULL').bind(issue.id,issue.issued_at,ctx.member.id,ctx.member.revision),stampCasGuard(db,'changes()=1')]);
  ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 }
 return {wallet:await readIssueWallet(db,ctx,allowPending),transferTail:null};
}
async function milestoneStampState(db:D1Database,cardId:string,friendId:string,accountId:string,allowPending=false,queueable=false):Promise<MilestoneStampState>{
 for(let attempt=0;;attempt++){
  try{return await initMilestoneStampWallet(db,cardId,friendId,accountId,allowPending,queueable);}
  catch(e){
   if(e instanceof StampError&&e.status===409){
    if(e.message.startsWith('カードが更新されました')&&attempt<4)continue;
    // 読む直前に同時の接触が引継を受けた時は、1回だけ読み直してその引継を進める（終わっていればそのまま読める）。
    if(e.message.startsWith('押印を処理中です')&&attempt<1)continue;
    if(allowPending){
     const ctx=await peekStampIssueContext(db,cardId,friendId,accountId);
     if(ctx&&!await stampTransferBusy(db,ctx)&&(e.code==='operation_pending'||await pendingStampOperationId(db,ctx)))return {wallet:await readIssueWallet(db,ctx,true),transferTail:null};
    }
   }
   throw e;
  }
 }
}
/** 旧カードの余りを移している途中なら、その親の操作の ID。 */
export async function stampTransferBusy(db:D1Database,ctx:Pick<StampIssueContext,'member'>){
 return (await db.prepare(`SELECT id FROM visit_stamp_award_operations busy WHERE busy.program_id=? AND busy.holder_key=? AND busy.status='pending' AND busy.parent_operation_id IS NULL
  AND (substr(busy.operation_key,1,17)='@legacy-transfer:' OR substr(busy.operation_key,1,15)='@receipt-bonus:') ORDER BY rowid LIMIT 1`).bind(ctx.member.program_id,ctx.member.holder_key).first<{id:string}>())?.id??null;
}
/** 1回の接触と同じ量だけ、移している途中の続きを進める。まだ残れば親の操作の ID を返す。 */
export async function advanceStampTransfer(db:D1Database,cardId:string,friendId:string,accountId:string){
 // 区切りの残りで1段も進められない時は、読み直しだけで回数を使わずに次の回へ回す。
 if(stampQueryBudgetLeft(db)<TRANSFER_PAGE_QUERY_RESERVE)return null;
 try{return (await milestoneStampState(db,cardId,friendId,accountId,false,true)).transferTail;}
 catch(e){if(e instanceof StampError&&e.status===409)return null;throw e;}
}
export async function milestoneStampWallet(db:D1Database,cardId:string,friendId:string,accountId:string,allowPending=false):Promise<VisitStampWallet>{
 return (await milestoneStampState(db,cardId,friendId,accountId,allowPending)).wallet;
}
export async function grantMilestoneStamps(db:D1Database,input:StampAwardInput,guard?:StampWriteGuard):Promise<VisitStampWallet>{
 stampId(input.requestId);
 if(!Number.isSafeInteger(input.count)||input.count<1||input.count>10000||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)throw new StampError('押印数と理由を確認してください');
 if(input.at&&!Number.isFinite(Date.parse(input.at)))throw new StampError('押印日時を確認してください');
 // pendingの同じ依頼はwalletを読まずに進める。途中の権利は公開しない。
 for(let attempt=0;;attempt++){
  try{
   let ctx=await currentStampIssueContext(db,input.cardId,input.friendId,input.accountId);
   const samePending=await db.prepare("SELECT * FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?").bind(ctx.member.program_id,ctx.member.holder_key,input.requestId).first<AwardOperation>();
   const queued=!!samePending?.parent_operation_id&&samePending.status==='pending';
   let tail:string|null=null;
   if((!samePending||queued)&&(!ctx.issue||!ctx.member.receipt_initialized||ctx.card.reward_rule==='balance'||await stampTransferWorkTail(db,ctx))){
    tail=(await milestoneStampState(db,input.cardId,input.friendId,input.accountId,false,true)).transferTail;
    ctx=await currentStampIssueContext(db,input.cardId,input.friendId,input.accountId);
   }
   // 引継が1回の接触で終わらない時は、押印を受けて引継の後ろに並べ、次の接触で続きから進める。
   // 受けた押印は消えないが、途中の数は返さない。［続ける］か次の接触で引継を進め、終わった時に並べた押印が1回だけ載る。
   if(queued){
    if((await operationRead(db,samePending!.id))!.status==='pending')throw pendingOperationError(QUEUED_GRANT_MESSAGE,samePending!.parent_operation_id!);
   }
   const operation=await acceptStampAward(db,ctx,{...input,notify:true},guard,false,false,undefined,undefined,tail??undefined);
   if(tail)throw pendingOperationError(QUEUED_GRANT_MESSAGE,tail);
   if(operation.status==='pending')throw pendingOperationError('押印を処理中です。同じ依頼でもう一度確認してください',operation.parent_operation_id??operation.id);
   const wallet=await readIssueWallet(db,await currentStampIssueContext(db,input.cardId,input.friendId,input.accountId));
   return {...wallet,grantedTo:await stampGrantPlacement(db,operation.id,wallet.issuedCardId??null)};
  }catch(e){
   if(e instanceof StampError&&e.status===409&&e.message.startsWith('カードが更新されました')&&attempt<3)continue;
   throw e;
  }
 }
}
/** 押した数がどのカードに何個付いたか。店の知らせで、取消で空いた前のカードに入った分を伝える。 */
async function stampGrantPlacement(db:D1Database,operationId:string,currentIssueId:string|null):Promise<NonNullable<VisitStampWallet['grantedTo']>>{
 const rows=(await db.prepare(`SELECT i.id,i.ordinal,c.name card_name,SUM(a.delta) count FROM visit_stamp_issue_allocations a JOIN visit_stamp_issued_cards i ON i.id=a.issued_card_id JOIN visit_stamp_cards c ON c.id=i.card_id
  WHERE a.operation_id=? AND a.kind='award' AND a.delta>0 GROUP BY i.id ORDER BY i.rowid`).bind(operationId).all<{id:string;ordinal:number;count:number;card_name:string}>()).results;
 return rows.map(r=>({ordinal:r.ordinal,count:r.count,current:r.id===currentIssueId,cardName:r.card_name}));
}
