import {stampWriteBatch,stampCasGuard,stampMemberId,type StampMember} from './visit-stamp-members.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {latestStampCard,stampSeriesId} from './visit-stamp-definition-read.js';
import {stampIssueContext,currentStampIssueContext,memberGuard,type StampIssueContext} from './visit-stamp-issues.js';
import {StampError} from './visit-stamp-rules.js';
/** 旧財布の終了と次の種類を同じ取引で確定し、余りは別の一意な引継操作へ固定する。 */
export async function legacyStampBoundary(db:D1Database,ctx:StampIssueContext,accountId:string,guard='1=1',args:unknown[]=[],completedGoal=false,claimed=false){
 if(ctx.card.reward_rule!=='balance'||ctx.member.legacy_closed_at)return [];
 const live=await latestStampCard(db,ctx.card.id),settings=JSON.parse(ctx.card.settings_json) as VisitStampSettings;
 const goals=ctx.member.completed_goals+(completedGoal?1:0),upgrade=completedGoal&&settings.completion==='next_card'&&goals>=(settings.upgradeAfterGoals??1);
 const target=upgrade?await latestStampCard(db,settings.nextCardId!,ctx.member.tenant_id):live;
 const now=new Date().toISOString(),statements:D1PreparedStatement[]=[...claimed?[]:[memberGuard(db,ctx)]];
 // 未保存の種類でも、次が案Aなら旧会員の終了を共通の会員状態へ記録する。
 const close=live.reward_rule==='milestone'||upgrade;
 if(!close){
  if(!completedGoal)return [];
  statements.push(db.prepare(`UPDATE visit_stamp_series_members SET completed_goals=?,revision=revision+1 WHERE id=? AND ${guard}`).bind(goals,ctx.member.id,...args));return statements;
 }
 if(!target.active)throw new StampError('次のカードは停止中です',409);
 if(!await db.prepare('SELECT 1 FROM visit_stamp_card_accounts WHERE card_id=? AND line_account_id=?').bind(target.id,accountId).first())throw new StampError('次のカードはこの店で使えません',403);
 statements.push(stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND active=1 AND version=?)',[target.id,target.version]));
 const series=stampSeriesId(target);
 statements.push(db.prepare(`UPDATE visit_stamp_series_members SET legacy_closed_at=?,legacy_transfer_balance=MAX(0,COALESCE((SELECT balance FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?),0)),
 current_card_id=CASE WHEN series_id=? THEN ? ELSE current_card_id END,completed_goals=?,revision=revision+1,updated_at=? WHERE id=? AND legacy_closed_at IS NULL AND ${guard}`)
 .bind(now,ctx.card.id,ctx.member.friend_id,series,target.id,goals,now,ctx.member.id,...args));
 statements.push(stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND legacy_closed_at=?)',[ctx.member.id,now]));
 if(series!==ctx.member.series_id){
  const id=stampMemberId(series,ctx.member.holder_key),existing=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE id=?').bind(id).first<StampMember>();
  if(existing)throw new StampError('次の種類の発行済みカードを管理者が確認してください',409);
  statements.push(db.prepare(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage)
  VALUES(?,?,?,?,?,?,?,?)`).bind(id,ctx.member.tenant_id,series,ctx.member.program_id,ctx.member.holder_key,ctx.member.friend_id,target.id,ctx.member.stage+1));
 }
 statements.push(db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=? WHERE card_id=? AND friend_id=? AND status='offered' AND EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND legacy_closed_at=?)").bind(now,ctx.card.id,ctx.member.friend_id,ctx.member.id,now));
 return statements;
}
export async function closeExpiredLegacyStamp(db:D1Database,cardId:string,friendId:string,accountId:string){
 const ctx=await currentStampIssueContext(db,cardId,friendId,accountId);if(ctx.card.reward_rule!=='balance'||ctx.member.legacy_closed_at)return false;
 if(await db.prepare("SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending'").bind(ctx.member.program_id,ctx.member.holder_key).first())return false;
 const expired=await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND expires_at IS NOT NULL AND julianday(expires_at)<=julianday(\'now\')').bind(ctx.card.id,ctx.member.friend_id).first();
 if(!expired)return false;
 const statements=await legacyStampBoundary(db,ctx,accountId);
 if(!statements.length)statements.push(memberGuard(db,ctx));
 statements.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
 SELECT ?,card_id,friend_id,?,'expire',-MAX(balance,0),'有効期限切れ','expire:'||expires_at||':'||version,datetime('now') FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND balance>0 AND expires_at IS NOT NULL AND julianday(expires_at)<=julianday('now')`).bind(crypto.randomUUID(),accountId,ctx.card.id,ctx.member.friend_id),db.prepare('UPDATE visit_stamp_series_members SET legacy_transfer_balance=0 WHERE id=?').bind(ctx.member.id));await stampWriteBatch(db,statements);return true;
}
export async function closeActiveLegacyStamp(db:D1Database,cardId:string,friendId:string,accountId:string){
 const ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 if(ctx.card.reward_rule!=='balance'||ctx.member.legacy_closed_at)return false;
 const live=await latestStampCard(db,ctx.card.id);
 if(live.reward_rule!=='milestone'||!live.active)return false;
 if(await db.prepare("SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending'").bind(ctx.member.program_id,ctx.member.holder_key).first())return false;
 const expired=await db.prepare("SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND expires_at IS NOT NULL AND julianday(expires_at)<=julianday('now')").bind(ctx.card.id,ctx.member.friend_id).first();
 if(expired)return closeExpiredLegacyStamp(db,cardId,friendId,accountId);
 const statements=await legacyStampBoundary(db,ctx,accountId,`(NOT EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?) OR EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))`,[ctx.card.id,ctx.member.friend_id,ctx.card.id,ctx.member.friend_id]);
 if(!statements.length)return false;
 await stampWriteBatch(db,statements);
 return true;
}
