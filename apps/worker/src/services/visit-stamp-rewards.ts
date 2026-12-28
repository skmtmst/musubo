import {milestoneStampWallet} from './visit-stamp-awards.js';
import {stampWriteBatch} from './visit-stamp-members.js';
import {stampSuccessorStatements} from './visit-stamp-successor.js';
import {stampRewardsAt} from './visit-stamp-group-read.js';
import type {VisitStampRedemption} from '@line-crm/shared';
import {getStaffById} from '@line-crm/db';
import {StampError,stampId} from './visit-stamp-rules.js';
import {stampIssueContext,pendingStampOperationId,assertStampRewardOperation,assertStampSourcesCurrent,stampRightsGuard,type StampIssue} from './visit-stamp-issues.js';
import {latestStampCard,rawStampCard,stampSeriesId} from './visit-stamp-definition-read.js';
import {verifyStampPin,identifyStampStaff} from './visit-stamp-pin.js';
import {stampCasGuard} from './visit-stamp-members.js';
interface Redemption {id:string;card_id:string;friend_id:string;line_account_id:string;reward_id:string;reward_name:string;stamps:number;request_id:string;status:'offered'|'used'|'cancelled';issued_card_id:string}
const view=(r:Redemption):VisitStampRedemption=>({id:r.id,cardId:r.card_id,rewardId:r.reward_id,rewardName:r.reward_name,stamps:r.stamps,status:r.status,issuedCardId:r.issued_card_id});
function usable(i:StampIssue){return i.status!=='expired'&&i.status!=='revoked'&&(!i.expires_at||Date.parse(i.expires_at)>Date.now());}
export async function offerMilestoneReward(db:D1Database,cardId:string,friendId:string,accountId:string,rewardId:string,requestId:string,issuedId?:string){
 stampId(requestId);if(!issuedId)throw new StampError('画面を読み直してカードを選んでください',409);
 const ctx=await stampIssueContext(db,cardId,friendId,accountId);await assertStampRewardOperation(db,ctx,issuedId);await assertStampSourcesCurrent(db,ctx);
 const issue=await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=? AND member_id=?').bind(stampId(issuedId),ctx.member.id).first<StampIssue>();
 if(!issue)throw new StampError('カードが見つかりません',404);
 const card=await rawStampCard(db,issue.card_id),live=await latestStampCard(db,card.id);if(!live.active)throw new StampError('カードは停止中です',409);
 const reward=(await stampRewardsAt(db,card,accountId)).find(r=>r.id===rewardId);if(!reward)throw new StampError('特典が見つかりません',404);
 const prior=await db.prepare('SELECT * FROM visit_stamp_redemptions WHERE card_id=? AND friend_id=? AND request_id=?').bind(card.id,ctx.member.friend_id,requestId).first<Redemption>();
 if(prior){if(prior.reward_id!==rewardId||prior.issued_card_id!==issuedId||prior.line_account_id!==accountId)throw new StampError('同じ使用依頼の内容が変わっています',409);return view(prior);}
 if(!usable(issue)||issue.progress<reward.stamps)throw new StampError('期限切れ、またはこのマスにまだ到達していません',409);
 if(await db.prepare("SELECT 1 FROM visit_stamp_redemptions WHERE issued_card_id=? AND stamps=? AND status='used'").bind(issue.id,reward.stamps).first())throw new StampError('このマスの特典は使用済みです',409);
 const id=crypto.randomUUID();
 await stampWriteBatch(db,[stampRightsGuard(db,ctx,issue.id),stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_issued_cards WHERE id=? AND revision=?) AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND active=1 AND version=?)',[issue.id,issue.revision,live.id,live.version]),
 db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=datetime('now') WHERE issued_card_id=? AND stamps=? AND status='offered'").bind(issue.id,reward.stamps),
 db.prepare(`INSERT INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,request_id,issued_card_id) VALUES(?,?,?,?,?,?,?,?,?)`).bind(id,card.id,ctx.member.friend_id,accountId,reward.id,reward.name,reward.stamps,requestId,issue.id),
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision)]);
 return {id,cardId:stampSeriesId(card),rewardId,rewardName:reward.name,stamps:reward.stamps,status:'offered' as const,issuedCardId:issue.id};
}
export async function useMilestoneReward(db:D1Database,id:string,friendId:string,accountId:string,staffId:string|null,pin:string){
 const r=await db.prepare('SELECT * FROM visit_stamp_redemptions WHERE id=?').bind(stampId(id)).first<Redemption>();
 if(!r)throw new StampError('特典が見つかりません',404);
 const ctx=await stampIssueContext(db,r.card_id,friendId,accountId);await assertStampRewardOperation(db,ctx,r.issued_card_id);await assertStampSourcesCurrent(db,ctx);
 if(r.friend_id!==ctx.member.friend_id||r.line_account_id!==accountId)throw new StampError('特典が見つかりません',404);
 const issue=await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=? AND member_id=?').bind(r.issued_card_id,ctx.member.id).first<StampIssue>();
 if(!issue||!usable(issue)||issue.progress<r.stamps||r.status!=='offered')throw new StampError('使用済み、期限切れ、またはスタンプ不足です',409);
 const live=await latestStampCard(db,r.card_id);if(!live.active)throw new StampError('カードは停止中です',409);
 if(staffId===null)staffId=(await identifyStampStaff(db,accountId,pin)).id;else await verifyStampPin(db,accountId,staffId,pin);
 const statements=[stampRightsGuard(db,ctx,issue.id),stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_issued_cards WHERE id=? AND revision=? AND progress>=? AND status NOT IN('expired','revoked') AND (expires_at IS NULL OR julianday(expires_at)>julianday('now')))
 AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND active=1 AND version=?)`,[issue.id,issue.revision,r.stamps,live.id,live.version]),
 db.prepare(`UPDATE visit_stamp_redemptions SET status='used',used_by=?,used_at=datetime('now') WHERE id=? AND status='offered'`).bind(staffId,id),
 stampCasGuard(db,'changes()=1'),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,'redeem',0,?,?,?,datetime('now'))`).bind(crypto.randomUUID(),r.card_id,r.friend_id,r.line_account_id,staffId,r.reward_name,'redeem:'+id),
 ];
 let nextCardId:string|undefined;
 if(issue.id===ctx.member.current_issue_id&&issue.progress===issue.slot_count&&r.stamps===issue.slot_count&&!issue.goal_finalized_at&&!await pendingStampOperationId(db,ctx)){
  const successor=await stampSuccessorStatements(db,ctx,issue,new Date().toISOString());
  statements.push(...successor.statements);nextCardId=successor.nextCardId;
 }else statements.push(db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision));
 await stampWriteBatch(db,statements);
 const staff=await getStaffById(db,staffId);
 return {id,status:'used' as const,staffId,staffName:staff?.name??'店員',wallet:await milestoneStampWallet(db,r.card_id,friendId,accountId,true),...(nextCardId?{nextCardId}:{})};
}
