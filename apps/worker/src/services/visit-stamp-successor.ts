import {legacyStampAllocation} from './visit-stamp-balance-allocations.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {latestStampCard,rawStampCard,stampSeriesId} from './visit-stamp-definition-read.js';
import {stampCasGuard,stampMemberId,type StampMember} from './visit-stamp-members.js';
import {newStampIssue,insertStampIssue,updateStampIssue,type StampIssueContext,type StampIssue} from './visit-stamp-issues.js';
import {StampError} from './visit-stamp-rules.js';
/** ゴールの確定と後継発行を、特典の使用と同じ取引へ加える。 */
export async function stampSuccessorStatements(db:D1Database,ctx:StampIssueContext,issue:StampIssue,at:string){
 const settings=JSON.parse((await rawStampCard(db,issue.card_id)).settings_json) as VisitStampSettings;
 const goals=ctx.member.completed_goals+(issue.goal_finalized_at?0:1),target=settings.completion==='next_card'&&goals>=(settings.upgradeAfterGoals??1)?settings.nextCardId!:ctx.member.series_id;
 const card=await latestStampCard(db,target,ctx.member.tenant_id),series=stampSeriesId(card);
 if(!card.active&&series!==ctx.member.series_id)return {statements:[
  stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND active=0 AND version=?)',[card.id,card.version]),
  db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision),stampCasGuard(db,'changes()=1')
 ],nextCardId:undefined};
 if(!card.active)throw new StampError('次のカードは停止中です',409);
 if(!await db.prepare('SELECT 1 FROM visit_stamp_card_accounts a JOIN friends f ON f.line_account_id=a.line_account_id WHERE a.card_id=? AND f.id=?').bind(card.id,ctx.holder.friendId).first())throw new StampError('次のカードはこの店で使えません',403);
 let member=ctx.member;
 const statements:D1PreparedStatement[]=[stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND active=1 AND version=?)',[card.id,card.version])];
 issue.status='closed';issue.closed_at=at;issue.goal_finalized_at??=at;statements.push(updateStampIssue(db,issue,issue.revision));
 if(series!==member.series_id){
  const id=stampMemberId(series,member.holder_key),existing=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE id=?').bind(id).first<StampMember>();
  if(existing?.current_issue_id)throw new StampError('次の種類の発行済みカードを確認してください',409);
  statements.push(db.prepare('UPDATE visit_stamp_series_members SET completed_goals=?,revision=revision+1 WHERE id=? AND revision=?').bind(goals,member.id,member.revision),stampCasGuard(db,'changes()=1'));
  member=existing??{...member,id,series_id:series,completed_goals:0,receipt_initialized:0,current_issue_id:null,revision:0,stage:member.stage+1};
  if(!existing)statements.push(db.prepare(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage) VALUES(?,?,?,?,?,?,?,?)`).bind(id,member.tenant_id,series,member.program_id,member.holder_key,member.friend_id,card.id,member.stage));
 }else member={...member,completed_goals:goals};
 if(card.reward_rule==='balance'){
  statements.push(...await legacyStampAllocation(db,{member,card,operationId:crypto.randomUUID(),sourceEntryId:null,amount:0,part:0,accountId:(await db.prepare('SELECT line_account_id FROM friends WHERE id=?').bind(ctx.holder.friendId).first<{line_account_id:string}>())!.line_account_id,at}),
   db.prepare('UPDATE visit_stamp_series_members SET current_card_id=?,current_issue_id=NULL,receipt_initialized=1,completed_goals=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?').bind(card.id,member.completed_goals,at,member.id,member.revision),stampCasGuard(db,'changes()=1'));
  return {statements,nextCardId:series};
 }
 const next=newStampIssue(member.id,card,series===ctx.member.series_id?issue.ordinal+1:1,at,issue.id);
 statements.push(insertStampIssue(db,next),db.prepare('UPDATE visit_stamp_series_members SET current_card_id=?,current_issue_id=?,completed_goals=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?').bind(card.id,next.id,member.completed_goals,at,member.id,member.revision),stampCasGuard(db,'changes()=1'));
 return {statements,nextCardId:series};
}
