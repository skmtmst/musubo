import {legacyWalletUnavailableSql} from './visit-stamp-erased-friends.js';
import {applyStampInversePage} from './visit-stamp-inverse-plan.js';
import {stampPlanJson,readStampPlan} from './visit-stamp-plan-codec.js';
import {legacyExtraRestoreDebit} from './visit-stamp-legacy-extra-ledger.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {logger} from '@line-crm/shared/server';
import {StampError,pendingOperationError,stampExpiry} from './visit-stamp-rules.js';
import {latestStampCard,rawStampCard,stampSeriesId,type CardRow} from './visit-stamp-definition-read.js';
import {stampCasGuard,stampWriteBatch,stampMemberId,type StampMember} from './visit-stamp-members.js';
import {newStampIssue,insertStampIssue,updateStampIssue,type StampIssue} from './visit-stamp-issues.js';
import {stampAllocationGuard} from './visit-stamp-allocation-guards.js';
import {legacyStampAllocation} from './visit-stamp-balance-allocations.js';
import {stampCardAtStore} from './visit-stamp-group-read.js';
import {stampRefillCandidates,stampRefillRoom} from './visit-stamp-refill.js';
import type {AwardOperation,AwardPlan,StampWorkUnit} from './visit-stamp-operation-types.js';
interface IssueChange {issue:StampIssue;revision:number;created:boolean}
interface MemberChange {member:StampMember;revision:number;created:boolean}
interface LedgerSource {card_id:string;friend_id:string;delta:number}
const operationRead=(db:D1Database,id:string)=>db.prepare('SELECT * FROM visit_stamp_award_operations WHERE id=?').bind(id).first<AwardOperation>();
function updateDates(s:VisitStampSettings,i:StampIssue,at:string,restore:boolean){
 if(restore){
  if(s.expiryBasis==='none'||s.expiryMonths===null){i.expires_at=null;return;}
  if(i.first_awarded_at)return;
  i.first_awarded_at=at;i.last_awarded_at=at;i.expires_at=stampExpiry(at,s.expiryMonths,s.expiryBasis!==undefined);return;
 }
 if(!i.first_awarded_at||Date.parse(at)<Date.parse(i.first_awarded_at))i.first_awarded_at=at;
 if(!i.last_awarded_at||Date.parse(at)>Date.parse(i.last_awarded_at))i.last_awarded_at=at;
 i.expires_at=s.expiryBasis==='none'||s.expiryMonths===null?null:stampExpiry(s.expiryBasis==='first_visit'?i.first_awarded_at:i.last_awarded_at,s.expiryMonths,s.expiryBasis!==undefined);
}
/** 受取ボーナスは独立した獲得操作。元来店の取消で巻き戻さず、全配分の完了までは権利を公開しない。 */
export async function applyStampAwardPlan(db:D1Database,operation:AwardOperation):Promise<AwardOperation>{
 try{return await applyStampAwardPage(db,operation);}
 catch(error){
  if(operation.status==='pending'&&error instanceof StampError&&error.status===409&&!error.code){
   throw pendingOperationError(error.message,operation.parent_operation_id??operation.id);
  }
  throw error;
 }
}
async function applyStampAwardPage(db:D1Database,operation:AwardOperation):Promise<AwardOperation>{
 if(operation.status==='cancelled')throw new StampError('お客さまの情報が削除されたため、この押印は再開できません',409);
 if(operation.parent_operation_id){
  const parent=await operationRead(db,operation.parent_operation_id);if(!parent)throw new StampError('元の押印を確認してください',409);
  await applyStampAwardPlan(db,parent);return (await operationRead(db,operation.id))!;
 }
 if(operation.status==='completed')return operation;
 const plan=readStampPlan(operation.allocation_plan_json??'{}');
 delete plan.blockedNextSeriesId;
 if(plan.reverseSourceOperationId||plan.reverseFamilyRootId)return applyStampInversePage(db,operation,plan);
 if(plan.restoreSourceOperationId&&!(plan.units??[]).slice(plan.cursor??0).some(u=>u.remaining)){
  const rows=(await db.prepare(`SELECT a.id,a.issued_card_id,a.legacy_member_id,e.card_id legacy_card_id,a.legacy_extra_operation_id,a.occurred_at,a.part_no,-COALESCE(a.source_delta,a.delta) quantity FROM visit_stamp_issue_allocations a
  LEFT JOIN visit_stamp_issue_allocations positive ON positive.id=a.original_allocation_id LEFT JOIN visit_stamp_entries e ON e.id=positive.entry_id
  WHERE a.operation_id=? AND a.part_no>? AND COALESCE(a.source_delta,a.delta)<0 ORDER BY a.part_no LIMIT 300`).bind(plan.restoreSourceOperationId,plan.restoreAfterPart??-1).all<{id:string;issued_card_id:string|null;legacy_member_id:string|null;legacy_card_id:string|null;legacy_extra_operation_id:string|null;occurred_at:string;part_no:number;quantity:number}>()).results;
  plan.units=rows.map(a=>({remaining:a.quantity,kind:'restore',originalId:a.id,preferredIssueId:a.issued_card_id,legacyMemberId:a.legacy_member_id??undefined,legacyCardId:a.legacy_card_id??undefined,extraOperationId:a.legacy_extra_operation_id??undefined,at:a.occurred_at}));plan.cursor=0;if(rows.length)plan.restoreAfterPart=rows.at(-1)!.part_no;
 }
 if(plan.restoreFamilyRootId&&!(plan.units??[]).slice(plan.cursor??0).some(u=>u.remaining)){
  const rows=(await db.prepare(`SELECT a.id,a.issued_card_id,a.legacy_member_id,e.card_id legacy_card_id,a.legacy_extra_operation_id,a.occurred_at,
   -COALESCE(a.source_delta,a.delta)-COALESCE((SELECT SUM(COALESCE(r.source_delta,r.delta)) FROM visit_stamp_issue_allocations r WHERE r.original_allocation_id=a.id AND r.kind='restore'),0) quantity
   FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations o ON o.id=a.operation_id
   JOIN visit_stamp_issue_allocations positive ON positive.id=a.original_allocation_id LEFT JOIN visit_stamp_entries e ON e.id=positive.entry_id LEFT JOIN visit_stamp_issued_cards i ON i.id=a.issued_card_id
   WHERE o.legacy_transfer_operation_id=? AND COALESCE(a.source_delta,a.delta)<0 AND quantity>0 ORDER BY i.ordinal,a.part_no,a.rowid LIMIT 300`).bind(plan.restoreFamilyRootId).all<{id:string;issued_card_id:string|null;legacy_member_id:string|null;legacy_card_id:string|null;legacy_extra_operation_id:string|null;occurred_at:string;quantity:number}>()).results;
  let left=operation.total_delta-operation.applied_delta;plan.units=[];plan.cursor=0;
  for(const a of rows){const remaining=Math.min(left,a.quantity);if(remaining<=0)break;plan.units.push({remaining,kind:'restore',originalId:a.id,preferredIssueId:a.issued_card_id,legacyMemberId:a.legacy_member_id??undefined,legacyCardId:a.legacy_card_id??undefined,extraOperationId:a.legacy_extra_operation_id??undefined,at:a.occurred_at});left-=remaining;}
  if(!plan.units.length&&left>0)throw new StampError('元の引継取消の配分を確認してください',409);
 }
 plan.receiptMemberId??=plan.receipt?plan.memberId:undefined;plan.cursor??=0;
 plan.units??=plan.restoreParts?plan.restoreParts.map(a=>({remaining:a.delta,kind:'restore',originalId:a.originalId,preferredIssueId:a.issueId,legacyMemberId:a.legacyMemberId,legacyCardId:a.legacyCardId,preferredDone:a.preferredDone,extraOperationId:a.extraOperationId,at:a.at})):
 [{remaining:operation.total_delta,kind:plan.receipt?'receipt':plan.legacyTransfer?'legacy_transfer':'award',extraOperationId:JSON.parse(operation.payload_json).extra?operation.id:undefined,
 ...!plan.receipt&&!plan.legacyTransfer&&!JSON.parse(operation.payload_json).extra&&['manual','paper'].includes(JSON.parse(operation.payload_json).kind)?{refill:true}:{}}];
 delete plan.restoreParts;delete plan.restoreIndex;
 let member=(await db.prepare('SELECT * FROM visit_stamp_series_members WHERE id=?').bind(plan.memberId).first<StampMember>())!;
 if(!member?.friend_id)throw new StampError('お客さまのカードの対応を管理者が確認してください',409);
 let card=await rawStampCard(db,member.current_card_id),issue:StampIssue|null=null,applied=0;
 const members=new Map<string,MemberChange>([[member.id,{member,revision:member.revision,created:false}]]),issues=new Map<string,IssueChange>();
 const prelude:D1PreparedStatement[]=[stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE id=? AND status='pending' AND applied_delta=?) AND EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND revision=?)`,[operation.id,operation.applied_delta,member.id,member.revision])];
 const allocations:D1PreparedStatement[]=[],children=new Map<string,number>(),wallets=new Set<string>(),liveChecks=new Set<string>(),sources=new Map<string,LedgerSource>();
 if(operation.source_entry_id){const source=await db.prepare('SELECT card_id,friend_id,delta FROM visit_stamp_entries WHERE id=?').bind(operation.source_entry_id).first<LedgerSource>();if(source)sources.set(operation.source_entry_id,source);}
 async function loadIssue(id:string){
  const cached=issues.get(id);if(cached)return cached.issue;
  const stored=await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=?').bind(id).first<StampIssue>();if(!stored)throw new StampError('元のカードを確認してください',409);
  issues.set(id,{issue:stored,revision:stored.revision,created:false});return stored;
 }
 if(member.current_issue_id){issue=await loadIssue(member.current_issue_id);}
 async function live(c:CardRow){
  const series=stampSeriesId(c);if(liveChecks.has(series))return;
  const latest=await latestStampCard(db,c.id);if(!latest.active)throw new StampError('カードは停止中です。管理者へお知らせください',409);
  prelude.push(stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id WHERE c.id=? AND c.is_current=1 AND c.active=1 AND c.version=? AND a.line_account_id=?)`,[latest.id,latest.version,plan.accountId]));liveChecks.add(series);
 }
 function wallet(c:CardRow,m:StampMember){
  const key=c.id+':'+m.friend_id;if(wallets.has(key))return;
  prelude.push(db.prepare('INSERT OR IGNORE INTO visit_stamp_wallets(card_id,friend_id) VALUES(?,?)').bind(c.id,m.friend_id));wallets.add(key);
 }
 const rootSource=operation.source_entry_id?sources.get(operation.source_entry_id):undefined;
 const walletDestinations=new Map<string,{unavailable:number;source_alive:number;has_wallet:number}>();
 async function awardWalletDestination(target:CardRow=card,owner:StampMember=member){
  if(!rootSource)return null;
  const key=target.id+':'+owner.friend_id,cached=walletDestinations.get(key);if(cached)return cached;
  const from='FROM (SELECT ? program_id,? holder_key,? card_id,? friend_id,? source_friend_id) d';
  const sourceAlive='EXISTS(SELECT 1 FROM friends WHERE id=d.source_friend_id)';
  const hasWallet='EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=d.card_id AND friend_id=d.friend_id)';
  const unavailable=legacyWalletUnavailableSql('d','d.card_id','d.source_friend_id',true);
  const args=[owner.program_id,owner.holder_key,target.id,owner.friend_id,rootSource.friend_id];
  const state=(await db.prepare(`SELECT CASE WHEN ${unavailable} THEN 1 ELSE 0 END unavailable,${sourceAlive} source_alive,${hasWallet} has_wallet ${from}`).bind(...args).first<{unavailable:number;source_alive:number;has_wallet:number}>())!;
  prelude.push(stampCasGuard(db,`EXISTS(SELECT 1 ${from} WHERE (CASE WHEN ${unavailable} THEN 1 ELSE 0 END)=? AND ${sourceAlive}=? ${state.unavailable?`AND ${hasWallet}=?`:''})`,
   [...args,state.unavailable,state.source_alive,...state.unavailable?[state.has_wallet]:[]]));
  walletDestinations.set(key,state);return state;
 }
 async function receipt(){
  if(member.receipt_initialized)return;
  member.receipt_initialized=1;
  if(plan.receipt&&member.id===plan.receiptMemberId)return;
  // 上の種類のカードに最初に載る1つで決める。旧カードの余りを移す分なら来店ではないので付けず、
  // 引継の後ろに並んだ普通の押印なら、分けずに押した時と同じく付ける。
  const current=plan.units!.slice(plan.cursor!).find(u=>u.remaining>0);
  if(plan.legacyTransfer&&current?.kind!=='award')return;
  const bonus=(JSON.parse((await stampCardAtStore(db,card,plan.accountId)).settings_json) as VisitStampSettings).receiptBonus??0,id=crypto.randomUUID(),entry=crypto.randomUUID();
  wallet(card,member);
  prelude.push(db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,'manual',?,'受け取りボーナス','@receipt-bonus',?)`).bind(entry,card.id,member.friend_id,plan.accountId,bonus,plan.at),
   db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,status,total_delta,applied_delta,parent_operation_id,completed_at)
 VALUES(?,?,?,?,?,?,?, ?,?,?,0,?,CASE WHEN ?=0 THEN datetime('now') ELSE NULL END)`).bind(id,member.tenant_id,member.program_id,member.holder_key,'@receipt-bonus:'+member.series_id,JSON.stringify({receipt:true,count:bonus}),JSON.stringify({receipt:true,count:bonus}),entry,bonus?'pending':'completed',bonus,operation.id,bonus));
  sources.set(entry,{card_id:card.id,friend_id:member.friend_id!,delta:bonus});
  if(bonus){plan.units!.splice(plan.cursor!,0,{remaining:bonus,kind:'receipt',operationId:id,entryId:entry});operation.total_delta+=bonus;}
 }
 async function freshIssue(predecessor:StampIssue|null){
  const ordinal=predecessor?.member_id===member.id?predecessor.ordinal+1:(await db.prepare('SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM visit_stamp_issued_cards WHERE member_id=?').bind(member.id).first<{n:number}>())!.n;
  issue=newStampIssue(member.id,card,ordinal,plan.at,predecessor?.id??null);issues.set(issue.id,{issue,revision:0,created:true});member.current_issue_id=issue.id;member.current_card_id=card.id;
 }
 async function successor(){
  const previous=issue!,settings=JSON.parse(card.settings_json) as VisitStampSettings;
  const goals=member.completed_goals+(previous.progress===previous.slot_count&&!previous.goal_finalized_at?1:0);
  const target=settings.completion==='next_card'&&goals>=(settings.upgradeAfterGoals??1)?settings.nextCardId!:member.series_id;
  const definition=plan.cards[target];if(!definition)throw new StampError('次のカードの設定を確認してください',409);
  const nextCard=await rawStampCard(db,definition),latest=await latestStampCard(db,nextCard.id),series=stampSeriesId(nextCard);
  const existing=series!==member.series_id?await db.prepare('SELECT * FROM visit_stamp_series_members WHERE series_id=? AND holder_key=?').bind(series,member.holder_key).first<StampMember>():null;
  const destination=nextCard.reward_rule==='balance'?await awardWalletDestination(nextCard,existing??member):null;
  if(!destination?.unavailable){
   if(!latest.active&&target!==member.series_id){
    plan.blockedNextSeriesId=target;
    return false;
   }
   await live(nextCard);
  }
  if(goals!==member.completed_goals){previous.goal_finalized_at=plan.at;member.completed_goals=goals;}
  if(previous.status==='full')previous.status='closed';previous.closed_at??=plan.at;
  card=nextCard;
  if(stampSeriesId(card)!==member.series_id){
   const id=stampMemberId(series,member.holder_key);
   if(!destination?.unavailable&&(existing?.current_issue_id||existing?.receipt_initialized))throw new StampError('次の種類の発行済みカードを確認してください',409);
   const next=existing??{...member,id,series_id:series,current_card_id:card.id,current_issue_id:null,stage:member.stage+1,revision:0,program_revision:0,receipt_initialized:0,completed_goals:0,legacy_closed_at:null,legacy_goal_baseline:null,legacy_transfer_balance:0,legacy_adjustment_delta:0};
   members.set(next.id,{member:next,revision:next.revision,created:!existing});
   if(!existing)prelude.push(db.prepare(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage) VALUES(?,?,?,?,?,?,?,?)`).bind(next.id,next.tenant_id,series,next.program_id,next.holder_key,next.friend_id,card.id,next.stage));
   member=next;
  }
  if(!destination?.unavailable||!existing){member.current_card_id=card.id;
   if(card.reward_rule==='milestone')await freshIssue(previous);else{issue=null;member.current_issue_id=null;}
  }else issue=null;
  return true;
 }
 function cost(){return prelude.length+issues.size*2+allocations.length+members.size*2+children.size*2+4;}
 async function allocate(unit:StampWorkUnit,target:StampIssue,amount:number,projected=amount,unavailable?:'source_card_expired'|'source_card_revoked'){
  const source=unit.entryId??operation.source_entry_id,id=crypto.randomUUID(),op=unit.operationId??operation.id;
  if(unit.originalId)allocations.push(stampAllocationGuard(db,unit.originalId,amount,'restore'));
  allocations.push(db.prepare(`INSERT INTO visit_stamp_issue_allocations(id,operation_id,issued_card_id,entry_id,delta,kind,part_no,original_allocation_id,occurred_at,legacy_extra_operation_id,source_delta,unavailable_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,op,target.id,source,projected,unit.kind,plan.part++,unit.originalId??null,unit.at??plan.at,unit.extraOperationId??null,amount,unavailable??null));
  if(unavailable){plan.unavailable??={};plan.unavailable[unavailable]=(plan.unavailable[unavailable]??0)+amount;}
  if(unit.extraOperationId&&unit.kind==='restore')allocations.push(...legacyExtraRestoreDebit(db,unit.extraOperationId,amount,op,plan.part));
 }
 function account(unit:StampWorkUnit,amount:number){unit.remaining-=amount;applied+=amount;if(unit.operationId&&unit.operationId!==operation.id)children.set(unit.operationId,(children.get(unit.operationId)??0)+amount);if(!unit.remaining)plan.cursor!++;}
 for(let step=0;step<32&&cost()<76;step++){
  const destination=card.reward_rule==='balance'||(!member.receipt_initialized&&rootSource?.friend_id!==member.friend_id)?await awardWalletDestination():null;
  if(card.reward_rule!=='balance'||!destination?.unavailable)await live(card);
  if(destination?.unavailable){if(destination.has_wallet)member.receipt_initialized=1;}else await receipt();
  while(plan.cursor!<plan.units.length&&!plan.units[plan.cursor!].remaining)plan.cursor!++;
  if(plan.cursor!>=plan.units.length){if(!issue&&card.reward_rule==='milestone')await freshIssue(null);break;}
  const unit=plan.units[plan.cursor!],unitEntry=unit.entryId??operation.source_entry_id;
  if(unit.legacyMemberId){
   const legacy=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE id=?').bind(unit.legacyMemberId).first<StampMember>();
   if(!legacy?.friend_id||!unit.legacyCardId)throw new StampError('元の旧カードの配分を確認してください',409);
   const unavailable=legacyWalletUnavailableSql('m','e.card_id','e.friend_id');
   const originSql=`FROM visit_stamp_issue_allocations inverse JOIN visit_stamp_issue_allocations original ON original.id=inverse.original_allocation_id
    JOIN visit_stamp_entries e ON e.id=original.entry_id JOIN visit_stamp_series_members m ON m.id=original.legacy_member_id
    WHERE inverse.id=? AND m.id=? AND e.card_id=?`;
   const originArgs=[unit.originalId,legacy.id,unit.legacyCardId];
   const origin=await db.prepare(`SELECT e.friend_id,e.line_account_id,CASE WHEN ${unavailable} THEN 1 ELSE 0 END unavailable ${originSql}`).bind(...originArgs).first<{friend_id:string;line_account_id:string;unavailable:number}>();
   if(!origin)throw new StampError('元の旧カードの配分を確認してください',409);
   prelude.push(stampCasGuard(db,`EXISTS(SELECT 1 ${originSql} AND (CASE WHEN ${unavailable} THEN 1 ELSE 0 END)=?)`,[...originArgs,origin.unavailable]));
   if(origin.unavailable){
    const entryId=crypto.randomUUID(),op=unit.operationId??operation.id,part=plan.part++,amount=unit.remaining;
    allocations.push(stampAllocationGuard(db,unit.originalId!,amount,'restore'),
     db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,'restore',0,'削除された旧財布のため残高に反映しません',?,?)`).bind(entryId,unit.legacyCardId,origin.friend_id,origin.line_account_id,'allocation:'+op+':'+part,unit.at??plan.at),
     db.prepare(`INSERT INTO visit_stamp_issue_allocations(id,operation_id,legacy_member_id,entry_id,delta,source_delta,kind,part_no,original_allocation_id,occurred_at,legacy_extra_operation_id)
      VALUES(?,?,?,?,0,?,'restore',?,?,?,?)`).bind(crypto.randomUUID(),op,legacy.id,entryId,amount,part,unit.originalId,unit.at??plan.at,unit.extraOperationId??null));
    account(unit,amount);continue;
   }
   const target=await rawStampCard(db,unit.legacyCardId);await live(target);wallet(target,legacy);
   allocations.push(...await legacyStampAllocation(db,{member:legacy,card:target,operationId:unit.operationId??operation.id,sourceEntryId:unitEntry,amount:unit.remaining,part:plan.part++,accountId:plan.accountId,at:unit.at??plan.at,originalId:unit.originalId,walletPrepared:true,allocationKind:'restore',source:sources.get(unitEntry??''),extraOperationId:unit.extraOperationId}));
   if(unit.extraOperationId&&unit.kind==='restore')allocations.push(...legacyExtraRestoreDebit(db,unit.extraOperationId,unit.remaining,unit.operationId??operation.id,plan.part));
   account(unit,unit.remaining);continue;
  }
  if(unit.kind==='restore'&&unit.preferredIssueId){
   const origin=await loadIssue(unit.preferredIssueId),when=Date.parse(plan.restoreAt??new Date().toISOString());
   const reason=origin.status==='revoked'?'source_card_revoked':origin.status==='expired'||origin.expires_at!==null&&Date.parse(origin.expires_at)<=when?'source_card_expired':null;
   if(reason){unit.preferredDone=true;const amount=unit.remaining;await allocate(unit,origin,amount,0,reason);account(unit,amount);continue;}
  }
  if(unit.preferredIssueId&&!unit.preferredDone){
   const target=await loadIssue(unit.preferredIssueId),amount=Math.min(unit.remaining,target.slot_count-target.progress);unit.preferredDone=true;
   if(amount){
    target.progress+=amount;if(target.status==='open'&&target.progress===target.slot_count){target.status='full';target.full_at??=plan.at;}
    await allocate(unit,target,amount);account(unit,amount);continue;
   }
  }
  if(card.reward_rule==='balance'){
   if(destination?.unavailable){
    const entryId=crypto.randomUUID(),op=unit.operationId??operation.id,part=plan.part++,amount=unit.remaining;
    if(unit.originalId)allocations.push(stampAllocationGuard(db,unit.originalId,amount,'restore'));
    allocations.push(db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,'restore',0,'削除された旧財布のため残高に反映しません',?,?)`).bind(entryId,card.id,rootSource!.friend_id,plan.accountId,'allocation:'+op+':'+part,unit.at??plan.at),
     db.prepare(`INSERT INTO visit_stamp_issue_allocations(id,operation_id,legacy_member_id,entry_id,delta,source_delta,kind,part_no,original_allocation_id,occurred_at,legacy_extra_operation_id)
      VALUES(?,?,?,?,0,?,?,?,?,?,?)`).bind(crypto.randomUUID(),op,member.id,entryId,amount,unit.kind,part,unit.originalId??null,unit.at??plan.at,unit.extraOperationId??null));
    account(unit,amount);continue;
   }
   const source=sources.get(unitEntry??'');
   // 同じ旧財布が付け替えられた場合、受理時の台帳で既に加算した分をもう一度加算しない。
   const ledgerSource=source&&destination&&!destination.source_alive&&source.friend_id===rootSource?.friend_id&&source.card_id===card.id?{...source,friend_id:member.friend_id!}:source;
   wallet(card,member);allocations.push(...await legacyStampAllocation(db,{member,card,operationId:unit.operationId??operation.id,sourceEntryId:unitEntry,amount:unit.remaining,part:plan.part++,accountId:plan.accountId,at:unit.at??plan.at,originalId:unit.originalId,walletPrepared:true,allocationKind:unit.kind,source:ledgerSource,extraOperationId:unit.extraOperationId}));
   if(unit.extraOperationId&&unit.kind==='restore')allocations.push(...legacyExtraRestoreDebit(db,unit.extraOperationId,unit.remaining,unit.operationId??operation.id,plan.part));
   account(unit,unit.remaining);continue;
  }
  if(unit.refill&&unit.kind==='award'){
   // 店の手入力は、取消で空いた前のカードのマスから先に埋める。ゴール回数・ランクは確定済みなので変えない。
   const now=Date.now();let filled=false;
   for(const id of await stampRefillCandidates(db,member.id,member.current_issue_id,now)){
    const target=await loadIssue(id),amount=Math.min(unit.remaining,target.slot_count-target.progress,await stampRefillRoom(db,target,now));
    if(amount<=0)continue;
    target.progress+=amount;await allocate(unit,target,amount);account(unit,amount);filled=true;break;
   }
   if(filled)continue;
   unit.refill=false;
  }
  if(issue?.expires_at&&Date.parse(issue.expires_at)<=Date.now()&&['open','full'].includes(issue.status))issue.status='expired';
  if(issue&&issue.status!=='open'){if(!await successor())break;continue;}
  if(!issue)await freshIssue(null);
  const target=issue!,amount=Math.min(unit.remaining,target.slot_count-target.progress);target.progress+=amount;
  if(unit.kind!=='receipt')updateDates(JSON.parse(card.settings_json) as VisitStampSettings,target,unit.kind==='restore'?(plan.restoreAt??new Date().toISOString()):unit.at??plan.at,unit.kind==='restore');
  if(target.progress===target.slot_count){target.status='full';target.full_at??=plan.at;}
  await allocate(unit,target,amount);account(unit,amount);
 }
 if(plan.blockedNextSeriesId){
  const stored=readStampPlan(operation.allocation_plan_json??'{}'),blocked=await latestStampCard(db,plan.blockedNextSeriesId);
  const newlyBlocked=stored.blockedNextSeriesId!==plan.blockedNextSeriesId;
  stored.blockedNextSeriesId=plan.blockedNextSeriesId;
  await stampWriteBatch(db,[prelude[0],stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND active=0 AND version=?)',[blocked.id,blocked.version]),
   db.prepare("UPDATE visit_stamp_award_operations SET allocation_plan_json=? WHERE id=? AND status='pending' AND applied_delta=?").bind(stampPlanJson(stored),operation.id,operation.applied_delta),stampCasGuard(db,'changes()=1')]);
  if(newlyBlocked)logger.error('visit_stamps.next_card_stopped');
  return (await operationRead(db,operation.id))!;
 }
 const done=plan.cursor!>=plan.units.length&&(!(plan.restoreSourceOperationId||plan.restoreFamilyRootId)||operation.applied_delta+applied===operation.total_delta);
 for(const change of issues.values())if(!change.created)prelude.push(stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_issued_cards WHERE id=? AND revision=?)',[change.issue.id,change.revision]));
 for(const change of issues.values())if(!change.created)prelude.push(updateStampIssue(db,change.issue,change.revision));
 for(const change of issues.values())if(change.created)prelude.push(insertStampIssue(db,change.issue));
 prelude.push(...allocations);
 for(const change of members.values())prelude.push(db.prepare(`UPDATE visit_stamp_series_members SET current_card_id=?,current_issue_id=?,receipt_initialized=?,completed_goals=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?`).bind(change.member.current_card_id,change.member.current_issue_id,change.member.receipt_initialized,change.member.completed_goals,plan.at,change.member.id,change.revision),stampCasGuard(db,'changes()=1'));
 for(const [id,amount] of children)prelude.push(db.prepare(`UPDATE visit_stamp_award_operations SET applied_delta=applied_delta+?,status=CASE WHEN applied_delta+?=total_delta THEN 'completed' ELSE 'pending' END,completed_at=CASE WHEN applied_delta+?=total_delta THEN datetime('now') ELSE NULL END WHERE id=? AND applied_delta+?<=total_delta`).bind(amount,amount,amount,id,amount),stampCasGuard(db,'changes()=1'));
 plan.memberId=member.id;
 prelude.push(db.prepare(`UPDATE visit_stamp_award_operations SET total_delta=?,applied_delta=applied_delta+?,allocation_plan_json=?,status=?,completed_at=CASE WHEN ?=1 THEN datetime('now') ELSE NULL END WHERE id=? AND applied_delta=?`).bind(operation.total_delta,applied,stampPlanJson(plan),done?'completed':'pending',done?1:0,operation.id,operation.applied_delta));
 if(done)prelude.push(stampCasGuard(db,"NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE parent_operation_id=? AND status='pending')",[operation.id]));
 await stampWriteBatch(db,prelude);return (await operationRead(db,operation.id))!;
}
