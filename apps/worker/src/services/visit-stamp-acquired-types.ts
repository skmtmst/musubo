import type {VisitStampSettings} from '@line-crm/shared';
import type {StampIssueContext,StampIssue} from './visit-stamp-issue-types.js';
import {stampCasGuard,stampWriteBatch,stampMemberId,stampFriend,type StampMember} from './visit-stamp-members.js';
import {latestStampCard,rawStampCard,stampSeriesId,type CardRow} from './visit-stamp-definition-read.js';
import {StampError} from './visit-stamp-rules.js';
import {stampCardAtStore} from './visit-stamp-group-read.js';
/** 受領済みの上位財布は新しい受取ではない。ボーナス・押印を足さず今の種類として扱う。 */
export async function acquiredStampContext(db:D1Database,ctx:StampIssueContext,readOnly:boolean):Promise<StampIssueContext>{
 const members=(await db.prepare('SELECT * FROM visit_stamp_series_members WHERE program_id=? AND holder_key=? ORDER BY stage DESC,rowid DESC').bind(ctx.member.program_id,ctx.member.holder_key).all<StampMember>()).results;
 let cursor=members.find(m=>m.series_id===ctx.member.program_id)??ctx.member;
 const statements:D1PreparedStatement[]=[],seen=new Set<string>();
 for(let depth=0;depth<100;depth++){
  if(seen.has(cursor.series_id))throw new StampError('発行済みカードの種類が循環しています',409);seen.add(cursor.series_id);
  const card=await rawStampCard(db,cursor.current_card_id),settings=JSON.parse(card.settings_json) as VisitStampSettings;
  if(settings.completion!=='next_card'||!settings.nextCardId)break;
  const series=stampSeriesId(await latestStampCard(db,settings.nextCardId,ctx.member.tenant_id)),existing=members.find(m=>m.series_id===series);
  if(existing){
   const stage=cursor.stage+1;
   if(existing.stage<stage){
    if(!readOnly)statements.push(stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND revision=?)',[existing.id,existing.revision]),db.prepare('UPDATE visit_stamp_series_members SET stage=?,revision=revision+1 WHERE id=? AND revision=?').bind(stage,existing.id,existing.revision));
    existing.stage=stage;if(!readOnly)existing.revision++;
   }
   cursor=existing;continue;
  }
  const target=await latestStampCard(db,series,ctx.member.tenant_id);
  const legacyTarget=target.reward_rule==='balance'?target:await db.prepare("SELECT * FROM visit_stamp_cards WHERE id=? AND tenant_id=? AND reward_rule='balance'").bind(series,ctx.member.tenant_id).first<CardRow>();
  if(!legacyTarget)break;
  const wallets=(await db.prepare(`SELECT w.friend_id,w.version FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
   WHERE w.card_id=? AND a.tenant_id=? AND (f.id=? OR (? IS NOT NULL AND f.user_id=?) OR EXISTS(
    SELECT 1 FROM visit_stamp_holder_aliases x WHERE x.program_id=? AND x.holder_key=? AND x.alias_kind='friend' AND x.alias_id=f.id))`)
   .bind(legacyTarget.id,ctx.member.tenant_id,ctx.holder.friendId,ctx.holder.userId,ctx.holder.userId,ctx.member.program_id,ctx.member.holder_key).all<{friend_id:string;version:number}>()).results;
  if(!wallets.length)break;if(wallets.length>1)throw new StampError('別々の発行済みカードを管理者が確認してください',409);
  await stampFriend(db,target.id,ctx.holder.friendId,ctx.holder.accountId);
  const wallet=wallets[0],foreign=await db.prepare('SELECT 1 FROM visit_stamp_series_members WHERE series_id=? AND friend_id=? AND (program_id<>? OR holder_key<>?)').bind(series,wallet.friend_id,ctx.member.program_id,ctx.member.holder_key).first();
  if(foreign)throw new StampError('別々の発行済みカードを管理者が確認してください',409);
  const goal=Math.max(...(JSON.parse(legacyTarget.settings_json) as VisitStampSettings).rewards.map(r=>r.stamps)),goals=(await db.prepare("SELECT COUNT(*) n FROM visit_stamp_redemptions WHERE card_id=? AND friend_id=? AND status='used' AND stamps>=?").bind(legacyTarget.id,wallet.friend_id,goal).first<{n:number}>())!.n;
  const member:StampMember={...cursor,id:stampMemberId(series,ctx.member.holder_key),series_id:series,friend_id:wallet.friend_id,current_card_id:legacyTarget.id,current_issue_id:null,stage:cursor.stage+1,
   revision:0,program_revision:0,receipt_initialized:1,completed_goals:goals,legacy_closed_at:null,legacy_goal_baseline:goals,legacy_transfer_balance:0,legacy_adjustment_delta:0,erased_visit_proof:0,erased_friend_ids_json:'[]'};
  members.push(member);cursor=member;
  if(!readOnly)statements.push(stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND version=?) AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND version=?)',[legacyTarget.id,wallet.friend_id,wallet.version,legacyTarget.id,legacyTarget.version]),
   db.prepare(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage,receipt_initialized,completed_goals,legacy_goal_baseline) VALUES(?,?,?,?,?,?,?,?,1,?,?)`).bind(member.id,member.tenant_id,member.series_id,member.program_id,member.holder_key,member.friend_id,member.current_card_id,member.stage,goals,goals),
   db.prepare(`INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key) VALUES(?,?,'friend',?,?)`).bind(member.program_id,member.tenant_id,member.friend_id,member.holder_key),
   stampCasGuard(db,"EXISTS(SELECT 1 FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='friend' AND alias_id=? AND holder_key=?)",[member.program_id,member.friend_id,member.holder_key]));
 }
 if(statements.length){
  await stampWriteBatch(db,[stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND program_revision=?) AND EXISTS(SELECT 1 FROM friends WHERE id=? AND line_account_id=? AND user_id IS ?)
   AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')`,[ctx.programMember.id,ctx.programMember.program_revision,ctx.holder.friendId,ctx.holder.accountId,ctx.holder.userId,ctx.member.program_id,ctx.member.holder_key]),
   db.prepare('UPDATE visit_stamp_series_members SET program_revision=program_revision+1 WHERE id=?').bind(ctx.programMember.id),...statements]);
 }
 for(const member of members.sort((a,b)=>b.stage-a.stage)){
  const card=await rawStampCard(db,member.current_card_id);if(member.legacy_closed_at&&card.reward_rule!=='milestone')continue;
  if(member.series_id!==ctx.holder.requestedSeriesId)await stampFriend(db,card.id,ctx.holder.friendId,ctx.holder.accountId);
  const programMember=statements.length?(await db.prepare('SELECT id,program_revision FROM visit_stamp_series_members WHERE id=?').bind(ctx.programMember.id).first<{id:string;program_revision:number}>())!:ctx.programMember;
  return {...ctx,member,card:await stampCardAtStore(db,card,ctx.holder.accountId),programMember,issue:member.current_issue_id?await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=?').bind(member.current_issue_id).first<StampIssue>():null};
 }
 return ctx;
}
