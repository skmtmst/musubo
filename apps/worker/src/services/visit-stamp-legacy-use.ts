import {erasedStampFriendMatches} from './visit-stamp-erased-friends.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {getStaffById} from '@line-crm/db';
import {StampError,stampId} from './visit-stamp-rules.js';
import {verifyStampPin} from './visit-stamp-pin.js';
import {stampLegacyFunds} from './visit-stamp-legacy-funds.js';
import {currentStampIssueContext,assertNoStampOperation,assertStampSourcesCurrent,stampRightsGuard} from './visit-stamp-issues.js';
import {rawStampCard,latestStampCard} from './visit-stamp-definition-read.js';
import {stampCasGuard,stampWriteBatch} from './visit-stamp-members.js';
import {milestoneStampWallet} from './visit-stamp-awards.js';
export interface LegacyStampUseInput {cardId:string;friendId:string;accountId:string;actorId:string;pin:string;rewardId:string;requestId:string;reason:string}
/** 店員が旧方式を選んだ時だけ訂正残高を消費する。今の発行カードの押印やゴールは変えない。 */
export async function useLegacyStampCorrection(db:D1Database,input:LegacyStampUseInput){
 stampId(input.requestId);stampId(input.rewardId);if(typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)throw new StampError('訂正分を使う理由を入力してください');
 let ctx=await currentStampIssueContext(db,input.cardId,input.friendId,input.accountId);
 if(ctx.card.reward_rule==='balance'&&!ctx.member.legacy_closed_at){
  const liveCheck=await latestStampCard(db,input.cardId);
  if(liveCheck.reward_rule==='milestone'&&liveCheck.active){await milestoneStampWallet(db,input.cardId,input.friendId,input.accountId);ctx=await currentStampIssueContext(db,input.cardId,input.friendId,input.accountId);}
 }
 await assertNoStampOperation(db,ctx);await assertStampSourcesCurrent(db,ctx);
 const card=await rawStampCard(db,input.cardId),source=(await stampLegacyFunds(db,ctx)).find(row=>row.card_id===card.id);if(!source)throw new StampError('終了した旧カードの訂正分が見つかりません',409);
 const request='legacy-correction:'+input.requestId,prior=await db.prepare(`SELECT r.id,r.reward_id,r.status,r.used_by,r.line_account_id,e.reason FROM visit_stamp_redemptions r
 JOIN visit_stamp_entries e ON e.card_id=r.card_id AND e.friend_id=r.friend_id AND e.idempotency_key='redeem:'||r.id
 WHERE r.card_id=? AND (r.friend_id=? OR ${erasedStampFriendMatches('?','r.friend_id','r.card_id')}) AND r.request_id=?`).bind(card.id,source.friend_id,source.erased_friend_ids_json,request).first<{id:string;reward_id:string;status:string;used_by:string;line_account_id:string;reason:string}>();
 const result=async(id:string,staffId:string)=>({id,status:'used' as const,staffId,staffName:(await getStaffById(db,staffId))?.name??'店員',wallet:await milestoneStampWallet(db,input.cardId,input.friendId,input.accountId)});
 if(prior){if(prior.reward_id!==input.rewardId||prior.used_by!==input.actorId||prior.line_account_id!==input.accountId||prior.reason!==input.reason.trim()||prior.status!=='used')throw new StampError('同じ使用依頼の内容が変わっているか、使用が取り消されています',409);return result(prior.id,prior.used_by);}
 const settings=JSON.parse(card.settings_json) as VisitStampSettings,reward=settings.rewards.find(r=>r.id===input.rewardId),live=await latestStampCard(db,card.id);
 if(!live.active||!reward||source.available<reward.stamps)throw new StampError('旧カードの訂正分が不足しているか、カードが停止中です',409);
 await verifyStampPin(db,input.accountId,input.actorId,input.pin);
 const id=crypto.randomUUID(),now=new Date().toISOString();
 await stampWriteBatch(db,[stampRightsGuard(db,ctx),
 stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id WHERE c.id=? AND c.is_current=1 AND c.active=1 AND c.version=? AND a.line_account_id=?)
 AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND version=? AND reward_rule='balance')
 AND EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND version=? AND balance-?>=? AND (expires_at IS NULL OR julianday(expires_at)>julianday('now')))`,[live.id,live.version,input.accountId,card.id,card.version,card.id,source.friend_id,source.version,source.reserved,reward.stamps]),
 db.prepare(`INSERT INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,request_id,status,used_by,used_at) VALUES(?,?,?,?,?,?,?,?,'used',?,?)`).bind(id,card.id,source.friend_id,input.accountId,reward.id,reward.name,reward.stamps,request,input.actorId,now),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,'redeem',?,?,?,?,?)`).bind(crypto.randomUUID(),card.id,source.friend_id,input.accountId,-reward.stamps,input.actorId,input.reason.trim(),'redeem:'+id,now),
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision)]);
 return result(id,input.actorId);
}
