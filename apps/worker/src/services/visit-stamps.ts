import {stampNotifyQueue} from './visit-stamp-notify-queue.js';
import {stampReadScope} from './visit-stamp-read-scope.js';
import {stampCorrectionAllowed} from './visit-stamp-erased-friends.js';
import {completeStampInverseEntry} from './visit-stamp-inverse-plan.js';
import {unmanagedStampWalletSql} from './visit-stamp-members.js';
import {stampFriend as currentStampFriend} from './visit-stamp-members.js';
import {stampCorrectionContext,stampProgramEntryScope} from './visit-stamp-issues.js';
import {stampCasGuard} from './visit-stamp-members.js';
import {acceptStampAward,applyAwardChunk,type AwardOperation,type StampWriteGuard} from './visit-stamp-awards.js';
import {revokeIssuedStamp,type StampRevokeInput} from './visit-stamp-issued-revoke.js';
import {legacyTransferAdjustment} from './visit-stamp-transfer-adjustments.js';
import {stampWriteBatch} from './visit-stamp-members.js';
import {reconcileMilestoneVisit} from './visit-stamp-auto-awards.js';
import {currentStampIssueContext,peekStampIssueContext,readIssueWallet,stampEntryCaller,memberGuard,assertNoStampOperation} from './visit-stamp-issues.js';
import {legacyStampBoundary} from './visit-stamp-legacy-transition.js';
import {reverseMilestoneEntry} from './visit-stamp-corrections.js';
import {latestStampCard,rawStampCard,stampSeriesId,stampProgramCards} from './visit-stamp-definition-read.js';
import {emptyMilestoneRewardGroups,projectLegacyMilestoneState} from './visit-stamp-legacy-projection.js';
import {ensureMilestoneSlotCount,switchStampProgramToMilestone,upgradeLegacyStampPrograms} from './visit-stamp-program-upgrade.js';
import {stampQueryBudgetLeft,withStampQueryBudget} from './visit-stamp-query-budget.js';
export {ensureMilestoneSlotCount,switchStampProgramToMilestone,upgradeLegacyStampPrograms,upstreamLegacySwitchStatements} from './visit-stamp-program-upgrade.js';
import {stampIssueContext} from './visit-stamp-issues.js';
import {processGroupStampTransfers} from './visit-stamp-group-transfer.js';
import {stampRewardsAt} from './visit-stamp-group-read.js';
import {correctGroupTransfersOf} from './visit-stamp-group-correction.js';
import { visitMarksStatement, type VisitMark } from './visit-stamp-group-holder.js';
import {stampCardsForVisit} from './visit-stamp-group-visit.js';
import {milestoneStampWallet,grantMilestoneStamps,stampTransferBusy,advanceStampTransfer} from './visit-stamp-awards.js';
import {offerMilestoneReward,useMilestoneReward} from './visit-stamp-rewards.js';
import {safeRestaurantHttpsUrl} from './restaurant-media-links.js';
import {stampCard,readStampCard,type CardRow} from './visit-stamp-definition-read.js';
export {stampCard,readStampCard} from './visit-stamp-definition-read.js';
export {saveStampCard} from './visit-stamp-definition-save.js';
import {StampError,pendingOperationError,stampId,validateStampSettings,calculateVisitStamps,stampExpiry,stampExpiryExpression,storefrontStampIntervalCondition,stampIntervalCondition,storedStampExpiry} from './visit-stamp-rules.js';
export {StampError,stampId,validateStampSettings,calculateVisitStamps,stampExpiry,stampExpiryExpression,storefrontStampIntervalCondition,stampIntervalCondition,storedStampExpiry} from './visit-stamp-rules.js';
import {verifyStampPin,identifyStampStaff} from './visit-stamp-pin.js';
export {stampPinHash,setStampPin,stampPinStatuses,verifyStampPin,identifyStampStaff} from './visit-stamp-pin.js';
import { refreshStampVisitCount } from './visit-stamp-visit-count.js';
import { accountCustomerStyle } from './customer-style.js';
import { logger } from '@line-crm/shared/server';
import type { VisitStampSettings, VisitStampCardInput, VisitStampCard, VisitStampWallet, VisitStampEntry, VisitStampRedemption, VisitStampPinStatus, VisitStampRevokeResult, VisitStampCurrentTier } from '@line-crm/shared';
import { VISIT_STAMP_TIERS } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { getStaffById, applyMileageRulesForEvent } from '@line-crm/db';
import { featureJobCanRun } from './feature-enforcement.js';
import { dbFor } from './db-router.js';

type StampManagementState={id:string;management:'managed'|'chain'|'legacy'};
// 単独の旧カードは会員・種類のつながりの有無まで同じ読取で確認する。
function stampManagementSql(card:string,callerId:string){
 return `CASE WHEN ${card}.reward_rule='milestone' OR EXISTS(
 SELECT 1 FROM visit_stamp_series_members m
 JOIN friends caller ON caller.id=${callerId} LEFT JOIN friends owner ON owner.id=m.friend_id
 WHERE m.series_id=COALESCE(${card}.series_id,${card}.id)
 AND (m.friend_id=caller.id OR (caller.user_id IS NOT NULL AND owner.user_id=caller.user_id)
 OR EXISTS(SELECT 1 FROM visit_stamp_holder_aliases a WHERE a.program_id=m.program_id AND a.holder_key=m.holder_key AND ((a.alias_kind='friend' AND a.alias_id=caller.id) OR (a.alias_kind='user' AND a.alias_id=caller.user_id))))) THEN 'managed'
 WHEN (json_extract(${card}.settings_json,'$.completion')='next_card' AND COALESCE(json_extract(${card}.settings_json,'$.nextCardId'),'')<>'')
 OR EXISTS(SELECT 1 FROM visit_stamp_cards parent WHERE parent.tenant_id=${card}.tenant_id AND parent.is_current=1
 AND json_extract(parent.settings_json,'$.completion')='next_card' AND json_extract(parent.settings_json,'$.nextCardId')=COALESCE(${card}.series_id,${card}.id))
 THEN 'chain' ELSE 'legacy' END`;
}
async function readStampManagementState(db:D1Database,cardId:string,friendId:string){
 const live=await db.prepare(`SELECT latest.*, ${stampManagementSql('latest','?2')} AS management FROM visit_stamp_cards original JOIN visit_stamp_cards latest
 ON COALESCE(latest.series_id,latest.id)=COALESCE(original.series_id,original.id) AND latest.is_current=1
 WHERE original.id=?1`).bind(stampId(cardId),friendId).first<CardRow&StampManagementState>();
 if(!live)throw new StampError('カードが見つかりません',404);
 return live;
}
async function isManagedStampState(db:D1Database,state:StampManagementState){
 if(state.management==='managed')return true;
 if(state.management==='legacy')return false;
 // 種類の連鎖は既存の検証を通して、循環・複数の前段も拒否する。
 return (await stampProgramCards(db,state.id)).some(card=>card.reward_rule==='milestone');
}
export async function usesManagedStamp(db:D1Database,cardId:string,friendId:string){
  db=stampReadScope(db);
 return isManagedStampState(db,await readStampManagementState(db,cardId,friendId));
}
async function usesMilestone(db:D1Database,cardId:string,friendId:string,accountId:string){
 if((await latestStampCard(db,cardId)).reward_rule!=='milestone')return false;
 const ctx=await currentStampIssueContext(db,cardId,friendId,accountId);
 if(ctx.card.reward_rule==='milestone')return true;
 await milestoneStampWallet(db,cardId,friendId,accountId);
 return (await currentStampIssueContext(db,cardId,friendId,accountId)).card.reward_rule==='milestone';
}
export async function stampFriend(db:D1Database,cardId:string,friendId:string,accountId:string) {
  db=stampReadScope(db);
  await currentStampFriend(db,cardId,friendId,accountId);
}
export async function canonicalStampFriend(db:D1Database,cardId:string,friendId:string):Promise<string> {
  db=stampReadScope(db);
  const f=await db.prepare('SELECT user_id FROM friends WHERE id=?').bind(friendId).first<{user_id:string|null}>();
  if(!f?.user_id)return friendId;
  const existing=await db.prepare(`SELECT w.friend_id FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id
    JOIN line_accounts owner ON owner.id=f.line_account_id JOIN visit_stamp_cards c ON c.id=w.card_id WHERE w.card_id=? AND f.user_id=? AND owner.tenant_id=c.tenant_id ORDER BY w.friend_id LIMIT 1`).bind(cardId,f.user_id).first<{friend_id:string}>();
  if(existing)return existing.friend_id;
  const first=await db.prepare(`SELECT f.id FROM friends f JOIN visit_stamp_card_accounts a ON a.line_account_id=f.line_account_id
    JOIN line_accounts owner ON owner.id=f.line_account_id JOIN visit_stamp_cards c ON c.id=a.card_id WHERE a.card_id=? AND f.user_id=? AND owner.tenant_id=c.tenant_id ORDER BY f.id LIMIT 1`).bind(cardId,f.user_id).first<{id:string}>();
  return first?.id??friendId;
}
/** 財布を初めて作る操作と受け取りボーナスを一つのトランザクションにする。 */
export function createStampWalletStatements(db:D1Database,cardId:string,friendId:string,accountId:string,bonus:number,guard='1=1',guardArgs:unknown[]=[]) {
  return [
    db.prepare(`INSERT OR IGNORE INTO visit_stamp_wallets(card_id,friend_id) SELECT ?,? WHERE (${guard}) AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1)`).bind(cardId,friendId,...guardArgs,cardId),
    db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
      SELECT ?,?,?,?,'manual',?,'受け取りボーナス','@receipt-bonus',datetime('now') WHERE changes()=1 AND ?>0`)
      .bind(crypto.randomUUID(),cardId,friendId,accountId,bonus,bonus),
  ];
}
export async function stampCardLocked(db:D1Database,cardId:string,friendId:string,accountId:string):Promise<boolean> {
  db=stampReadScope(db);
  const live=await latestStampCard(db,cardId);
  if(await usesManagedStamp(db,cardId,friendId)){
    const ctx=await peekStampIssueContext(db,cardId,friendId,accountId);
    if(ctx)return ctx.member.series_id!==stampSeriesId(live);
  }
  cardId=stampSeriesId(live);
  const canonical=await canonicalStampFriend(db,cardId,friendId);
  if(await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(cardId,canonical).first())return false;
  return !!await db.prepare(`SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id
    WHERE a.line_account_id=? AND c.is_current=1 AND c.active=1 AND json_extract(c.settings_json,'$.completion')='next_card'
    AND json_extract(c.settings_json,'$.nextCardId')=? LIMIT 1`).bind(accountId,cardId).first();
}
/** 種類のカード（ノーマル→シルバー→ゴールド）で、この友だちがもう次の種類へ上がっていれば true。上がった後は前の種類に押さず、お客さまにも出さない。 */
export async function stampTierPassed(db:D1Database,cardId:string,friendId:string):Promise<boolean> {
  db=stampReadScope(db);
  const row=await db.prepare('SELECT settings_json FROM visit_stamp_cards WHERE id=?').bind(cardId).first<{settings_json:string}>();if(!row)return false;
  const s=JSON.parse(row.settings_json) as VisitStampSettings;if(!s.tier||s.completion!=='next_card'||!s.nextCardId)return false;
  const subject=await canonicalStampFriend(db,s.nextCardId,friendId);
  return !!await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(s.nextCardId,subject).first();
}
/** 友だちが今使っている種類のカード。種類を使わないカードはそのまま。 */
export async function currentStampTierCardId(db:D1Database,cardId:string,friendId:string):Promise<string> {
  db=stampReadScope(db);
  const person=await db.prepare('SELECT line_account_id FROM friends WHERE id=?').bind(friendId).first<{line_account_id:string}>();
  if(person&&await usesManagedStamp(db,cardId,friendId)){
    const ctx=await peekStampIssueContext(db,cardId,friendId,person.line_account_id);if(ctx)return ctx.member.series_id;
  }
  let id=cardId;
  for(let i=0;i<VISIT_STAMP_TIERS.length&&await stampTierPassed(db,id,friendId);i++){
    const row=await db.prepare('SELECT settings_json FROM visit_stamp_cards WHERE id=?').bind(id).first<{settings_json:string}>();
    id=(JSON.parse(row!.settings_json) as VisitStampSettings).nextCardId!;
  }
  return id;
}
/** 店で手入力の「今のカード」。財布は作らない（まだ無ければ0個）。 */
export async function currentStampTier(db:D1Database,cardId:string,friendId:string):Promise<VisitStampCurrentTier> {
  db=stampReadScope(db);
  const person=await db.prepare('SELECT line_account_id FROM friends WHERE id=?').bind(friendId).first<{line_account_id:string}>();
  if(person&&await usesManagedStamp(db,cardId,friendId)){
    const ctx=await peekStampIssueContext(db,cardId,friendId,person.line_account_id);
    if(ctx){
      const w=await inspectStampWallet(db,ctx.card.id,friendId,person.line_account_id);
      const shownCard=w.editionId?await rawStampCard(db,w.editionId):ctx.card;
      const s=JSON.parse(shownCard.settings_json) as VisitStampSettings;
      const latest=shownCard.is_current?shownCard:await latestStampCard(db,shownCard.id,shownCard.tenant_id);
      return {cardId:w.cardId,cardName:latest.name,tier:s.tier??null,balance:w.balance,slots:w.slotCount??s.slotCount??null,hasWallet:!!ctx.issue||ctx.member.receipt_initialized===1};
    }
  }
  const id=await currentStampTierCardId(db,cardId,friendId),card=await stampCard(db,id),s=JSON.parse(card.settings_json) as VisitStampSettings;
  const subject=await canonicalStampFriend(db,id,friendId);
  const w=await db.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(id,subject).first<{balance:number}>();
  return {cardId:stampSeriesId(card),cardName:card.name,tier:s.tier??null,balance:w?.balance??0,slots:s.slotCount??null,hasWallet:!!w};
}
export async function stampWallet(db:D1Database,cardId:string,friendId:string,accountId:string,writeGuard?:{sql:string;args:unknown[]},allowPending=false):Promise<VisitStampWallet> {
  db=stampReadScope(db);
  // 所属・同じ人の財布・前段カードを同じ読取で照合し、同じ友だちを繰り返し読まない。
  const context=await db.prepare(`WITH subject AS (
    SELECT c.*,CASE WHEN COALESCE(f.user_id,'')='' THEN f.id ELSE COALESCE(
      (SELECT w.friend_id FROM visit_stamp_wallets w JOIN friends wf ON wf.id=w.friend_id JOIN line_accounts owner ON owner.id=wf.line_account_id WHERE w.card_id=c.id AND wf.user_id=f.user_id AND owner.tenant_id=c.tenant_id ORDER BY w.friend_id LIMIT 1),
      (SELECT cf.id FROM friends cf JOIN visit_stamp_card_accounts ca ON ca.line_account_id=cf.line_account_id JOIN line_accounts owner ON owner.id=cf.line_account_id WHERE ca.card_id=c.id AND cf.user_id=f.user_id AND owner.tenant_id=c.tenant_id ORDER BY cf.id LIMIT 1),f.id) END AS friend_id
    FROM friends f JOIN line_accounts a ON a.id=f.line_account_id JOIN visit_stamp_cards c ON c.tenant_id=a.tenant_id
    JOIN visit_stamp_card_accounts ca ON ca.card_id=c.id AND ca.line_account_id=a.id WHERE c.id=?1 AND f.id=?2 AND a.id=?3
  ) SELECT subject.*,
    ${stampManagementSql('latest','?2')} AS management,NOT EXISTS(SELECT 1 FROM visit_stamp_wallets w WHERE w.card_id=subject.id AND w.friend_id=subject.friend_id)
    AND EXISTS(SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id WHERE a.line_account_id=?3 AND c.is_current=1 AND c.active=1
      AND json_extract(c.settings_json,'$.completion')='next_card' AND json_extract(c.settings_json,'$.nextCardId')=subject.id) AS locked FROM subject
    JOIN visit_stamp_cards latest ON COALESCE(latest.series_id,latest.id)=COALESCE(subject.series_id,subject.id) AND latest.is_current=1`)
    .bind(stampId(cardId),friendId,accountId).first<CardRow&StampManagementState&{friend_id:string;locked:number}>();
  if(context?await isManagedStampState(db,context):await usesManagedStamp(db,cardId,friendId))return milestoneStampWallet(db,cardId,friendId,accountId,allowPending);
  if(!context)throw new StampError('カードとお客さまの店舗が一致しません',403);
  if(context.locked)throw new StampError('前のカードのゴール特典を使うと受け取れます',409);
  friendId=context.friend_id;
  const settings=JSON.parse(context.settings_json) as VisitStampSettings;
  // 期限切れは再読込でも一度だけ。残高はSQLの現在値を使う。
  const expire=db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at)
    SELECT ?,card_id,friend_id,?,'expire',-MAX(balance,0),'有効期限切れ','expire:'||expires_at||':'||version,datetime('now')
    FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND expires_at IS NOT NULL AND julianday(expires_at)<=julianday('now') AND balance>0 AND ${writeGuard?.sql??'1=1'}`)
    .bind(crypto.randomUUID(),accountId,cardId,friendId,...writeGuard?.args??[]);
  const results=await db.batch([
    ...createStampWalletStatements(db,cardId,friendId,accountId,settings.receiptBonus??0,writeGuard?.sql??'1=1',writeGuard?.args??[]),
    refreshStampVisitCount(db,cardId,friendId),expire,
    db.prepare('SELECT balance,earned_total,expires_at FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(cardId,friendId),
  ]);
  const r=results[results.length-1].results[0] as {balance:number;earned_total:number;expires_at:string|null}|undefined;
  if(!r)throw new StampError('来店の記録が更新されました',409);
  return {cardId,friendId,balance:r.balance,earnedTotal:r.earned_total,expiresAt:r.expires_at};
}
export async function readStampWallet(db:D1Database,cardId:string,friendId:string):Promise<VisitStampWallet> {
  db=stampReadScope(db);
 const r=await db.prepare('SELECT balance,earned_total,expires_at FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(cardId,friendId).first<{balance:number;earned_total:number;expires_at:string|null}>();
 if(!r)throw new StampError('カードが見つかりません',404);return {cardId,friendId,balance:r.balance,earnedTotal:r.earned_total,expiresAt:r.expires_at};
}
/** 管理画面の参照用。財布の作成・受け取りボーナス付与・期限失効の書き込みを行わない。 */
export async function inspectStampWallet(db:D1Database,cardId:string,friendId:string,accountId:string):Promise<VisitStampWallet> {
  db=stampReadScope(db);
  if(await usesManagedStamp(db,cardId,friendId)){
    const ctx=await peekStampIssueContext(db,cardId,friendId,accountId);
    if(ctx){
      const projected=await projectLegacyMilestoneState(db,ctx);
      if(projected)return projected.wallet;
      // 移している途中の数は本当の数ではないので見せず、［続ける］へ案内する（読むだけの口は進めない）。
      const busy=await stampTransferBusy(db,ctx);
      if(busy)throw pendingOperationError('前のカードからの引継を処理中です。［続ける］で進めてください',busy);
      if(ctx.issue||ctx.card.reward_rule==='balance')return readIssueWallet(db,ctx,true);
    }
    const live=await latestStampCard(db,cardId),settings=JSON.parse(live.settings_json) as VisitStampSettings;
    if(live.reward_rule==='milestone')return {cardId:live.series_id??live.id,friendId,balance:0,earnedTotal:0,expiresAt:null,rewardRule:'milestone',editionId:live.id,progress:0,slotCount:settings.slotCount,rewardGroups:emptyMilestoneRewardGroups({...settings,rewards:await stampRewardsAt(db,live,accountId)},0),previousCards:[],hasMorePreviousCards:false};
  }
  await stampFriend(db,cardId,friendId,accountId);
  const canonical=await canonicalStampFriend(db,cardId,friendId);
  const r=await db.prepare('SELECT balance,earned_total,expires_at FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(cardId,canonical).first<{balance:number;earned_total:number;expires_at:string|null}>();
  return r
    ? {cardId,friendId:canonical,balance:r.balance,earnedTotal:r.earned_total,expiresAt:r.expires_at}
    : {cardId,friendId:canonical,balance:0,earnedTotal:0,expiresAt:null};
}
type StampGrantInput={cardId:string;friendId:string;accountId:string;count:number;reason:string;actorId:string|null;requestId:string;kind:'manual'|'paper'|'visit';at?:string;visitKey?:string};
export async function grantStamps(db:D1Database,input:StampGrantInput,guard?:StampWriteGuard):Promise<VisitStampWallet> {
  db=stampReadScope(db);
  return grantStampsOnce(db,input,true,guard);
}
async function grantStampsOnce(db:D1Database,input:StampGrantInput,retryOnSwitch:boolean,guard?:StampWriteGuard):Promise<VisitStampWallet> {
  if(await usesManagedStamp(db,input.cardId,input.friendId))return grantMilestoneStamps(db,input,guard);
  const c=await stampCard(db,input.cardId);if(!c.active)throw new StampError('カードは停止中です',409);
  if(!Number.isSafeInteger(input.count)||input.count<1||input.count>10000||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)throw new StampError('押印数と理由を確認してください', 400, ["count","reason"]);
  stampId(input.requestId);const walletFriendId=(await stampWallet(db,input.cardId,input.friendId,input.accountId)).friendId;
  const at=input.at??new Date().toISOString(),settings=JSON.parse(c.settings_json) as VisitStampSettings;
  if(!Number.isFinite(Date.parse(at)))throw new StampError('押印日時を確認してください');
  const expiry=stampExpiryExpression(settings,at),interval=stampIntervalCondition(settings,at,input.kind==='paper');
  // 財布を解決した後に削除や会員の紐付け変更があっても、他の人の財布には押さない。
  const callerWalletSql=`EXISTS(SELECT 1 FROM friends caller JOIN line_accounts account ON account.id=caller.line_account_id
    JOIN visit_stamp_cards card ON card.id=w.card_id AND card.tenant_id=account.tenant_id
    JOIN visit_stamp_card_accounts ca ON ca.card_id=card.id AND ca.line_account_id=account.id
    JOIN friends owner ON owner.id=w.friend_id JOIN line_accounts owner_account ON owner_account.id=owner.line_account_id AND owner_account.tenant_id=card.tenant_id
    WHERE caller.id=? AND account.id=? AND (caller.id=owner.id OR (COALESCE(caller.user_id,'')<>'' AND caller.user_id=owner.user_id))
    AND NOT EXISTS(SELECT 1 FROM operation_audit d WHERE d.target_kind='customer_deletion' AND d.action<>'deleted' AND d.target_id IN(caller.id,owner.id)))`;
  const callerArgs=[input.friendId,input.accountId];
  const entryId=crypto.randomUUID();
  const extraAccepted=[...(guard?.acceptedStatements?.(entryId)??[]),stampNotifyQueue(db,entryId,input.friendId)];
  const batchResults=await db.batch([db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,visit_key,expires_at,occurred_at)
    SELECT ?,w.card_id,w.friend_id,?,?,?,?,?,?,?,${expiry.sql},? FROM visit_stamp_wallets w WHERE w.card_id=? AND w.friend_id=? AND EXISTS(SELECT 1 FROM visit_stamp_cards live WHERE live.id=w.card_id AND live.is_current=1 AND live.active=1 AND live.version=?) AND ${unmanagedStampWalletSql('w.card_id','w.friend_id')} AND ${callerWalletSql} AND ${interval.sql}`)
    .bind(entryId,input.accountId,input.kind,input.count,input.actorId,input.reason.trim(),input.requestId,input.visitKey??null,...expiry.args,at,input.cardId,walletFriendId,c.version,...callerArgs,...interval.args),
    ...extraAccepted,
    db.prepare(`SELECT 1 FROM visit_stamp_wallets w WHERE w.card_id=? AND w.friend_id=? AND ${callerWalletSql}`).bind(input.cardId,walletFriendId,...callerArgs),
    db.prepare('SELECT delta,reason,kind,line_account_id FROM visit_stamp_entries WHERE card_id=? AND friend_id=? AND idempotency_key=?').bind(input.cardId,walletFriendId,input.requestId)
  ]);
  const caller=batchResults[1+extraAccepted.length]!,receipts=batchResults[2+extraAccepted.length]!;
  if(!caller.results.length)throw new StampError('カードとお客さまの店舗が一致しません',403);
  const receipt=receipts.results[0] as {delta:number;reason:string;kind:string;line_account_id:string}|undefined;
  if(!receipt){
    // 押す直前に組が新ルールへ切り替わった時は、旧ルールでは何も書いていないので、読み直して新ルールで1回だけ押す。
    if(retryOnSwitch&&await usesManagedStamp(db,input.cardId,input.friendId))return grantStampsOnce(db,input,false,guard);
    const live=await stampCard(db,input.cardId);
    if(!live.active)throw new StampError('カードは停止中です',409);
    if(live.version!==c.version)throw new StampError('カードの設定が保存し直されました。もう一度押してください',409);
    throw new StampError(settings.stampInterval?.mode==='same_day'?'同じ日は1回までです。日本時間の0時以降に押せます':`前の押印から${settings.stampInterval?.hours??0}時間あけてください`,409);
  }
  if(receipt.delta!==input.count||receipt.reason!==input.reason.trim()||receipt.kind!==input.kind||receipt.line_account_id!==input.accountId)throw new StampError('同じ押印の依頼で内容が変わっています', 409, ["count","reason","kind","accountId"]);
  return readStampWallet(db,input.cardId,walletFriendId);
}
export async function stampEntries(db:D1Database,cardId:string,friendId:string,accountId:string,walletFriendId:string):Promise<VisitStampEntry[]> {
  db=stampReadScope(db);
  const ctx=await usesManagedStamp(db,cardId,friendId)?await peekStampIssueContext(db,cardId,friendId,accountId):null;
  const scope=ctx?stampProgramEntryScope(ctx):{sql:'e.card_id=? AND e.friend_id=?',args:[cardId,walletFriendId]};
  const rows=(await db.prepare(`SELECT id,card_id AS cardId,friend_id AS friendId,line_account_id AS accountId,kind,delta,actor_id AS actorId,reason,created_at AS createdAt,original_id AS originalId
    FROM visit_stamp_entries e WHERE ${scope.sql} ORDER BY created_at DESC,id LIMIT 200`).bind(...scope.args).all<VisitStampEntry>()).results;
  // 共通カードでは、ほかの店で押した分は数だけを出す。店の番号・店員・理由は渡さない。
  return ctx?.card.group_policy_json?rows.map(row=>row.accountId===accountId?row:{...row,accountId:'',actorId:null,reason:''}):rows;
}
export async function reverseStampEntry(db:D1Database,id:string,tenantId:string,actorId:string,reason:string) {
  db=stampReadScope(db);
  if(typeof reason!=='string'||!reason.trim()||reason.length>500)throw new StampError('取消理由を入力してください');
  const milestone=await reverseMilestoneEntry(db,id,tenantId,actorId,reason);if(milestone)return milestone;
  const entry=await db.prepare(`SELECT e.* FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.id=? AND c.tenant_id=?`).bind(stampId(id),tenantId).first<{card_id:string;friend_id:string;line_account_id:string;delta:number;kind:string;idempotency_key:string}>();
  if(!entry)throw new StampError('記録が見つかりません',404);if(!['visit','manual','paper','redeem'].includes(entry.kind))throw new StampError('この記録は取り消せません',409);
  if(entry.kind==='redeem'&&!await db.prepare("SELECT 1 FROM visit_stamp_redemptions WHERE 'redeem:'||id=? AND card_id=? AND friend_id=? AND line_account_id=?").bind(entry.idempotency_key,entry.card_id,entry.friend_id,entry.line_account_id).first())throw new StampError('内部の振替は元の押印の訂正から戻してください',409);
  let correction=await stampCorrectionContext(db,entry);
  const priorInverse=await db.prepare('SELECT id,actor_id,reason FROM visit_stamp_entries WHERE original_id=?').bind(id).first<{id:string;actor_id:string;reason:string}>();
  if(priorInverse){const pending=await db.prepare("SELECT 1 FROM visit_stamp_award_operations WHERE source_entry_id=? AND status='pending'").bind(priorInverse.id).first();if(pending){if(priorInverse.actor_id!==actorId||priorInverse.reason!==reason.trim())throw new StampError('同じ取消の依頼で内容が変わっています',409);await completeStampInverseEntry(db,priorInverse.id);return milestoneStampWallet(db,entry.card_id,correction?.friendId??await stampEntryCaller(db,entry.friend_id,entry.line_account_id),correction?.accountId??entry.line_account_id);}throw new StampError('すでに取り消しています',409);}
  if(correction&&!correction.ctx.member.legacy_closed_at&&correction.ctx.card.reward_rule==='balance'){
    const live=await latestStampCard(db,correction.ctx.card.id);
    if(live.reward_rule==='milestone'&&live.active){
      await milestoneStampWallet(db,correction.ctx.card.id,correction.callerId,correction.accountId);
      correction=await stampCorrectionContext(db,entry);
    }
  }
  const ledgerFriend=correction?.friendId??entry.friend_id;
  if(correction)await assertNoStampOperation(db,correction.ctx);
  const inverseId=crypto.randomUUID();
  const adjustments=await legacyTransferAdjustment(db,entry,inverseId,-entry.delta,actorId,reason.trim());
  const sourceCard=await stampCard(db,entry.card_id);
  const guards=correction&&!adjustments.length?[memberGuard(db,correction.ctx,'NOT EXISTS(SELECT 1 FROM visit_stamp_entries WHERE original_id=?)',[id])]:!correction?[stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=?1 AND is_current=1 AND version=?2) AND ${unmanagedStampWalletSql('(SELECT card_id FROM visit_stamp_entries WHERE id=?3)','(SELECT friend_id FROM visit_stamp_entries WHERE id=?3)')}`,[sourceCard.id,sourceCard.version,id])]:[];
  const correctionAllowed=stampCorrectionAllowed(entry);
  guards.push(stampCasGuard(db,correctionAllowed.sql,correctionAllowed.args));
  const correctionStatements:D1PreparedStatement[]=[];
  if(correction&&!adjustments.length){
    const settings=JSON.parse((await stampCard(db,entry.card_id)).settings_json) as VisitStampSettings,goal=Math.max(...settings.rewards.map(r=>r.stamps));
    correctionStatements.push(db.prepare(`UPDATE visit_stamp_series_members SET completed_goals=MAX(0,completed_goals-?),revision=revision+1 WHERE id=?`)
      .bind(entry.kind==='redeem'&&correction.sourceMember.id===correction.ctx.member.id&&!correction.sourceMember.legacy_closed_at&&-entry.delta>=goal?1:0,correction.sourceMember.id));
  }
  const result=await stampWriteBatch(db,[...guards,
    db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,original_id,occurred_at)
      VALUES(?,?,?,?,'reverse',?,?,?,?,?,datetime('now'))`).bind(inverseId,entry.card_id,ledgerFriend,entry.line_account_id,-entry.delta,actorId,reason.trim(),'reverse:'+id,id),
    db.prepare(`UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=datetime('now') WHERE id=(SELECT substr(e.idempotency_key,8) FROM visit_stamp_entries e WHERE e.id=? AND e.kind='redeem' AND e.card_id=visit_stamp_redemptions.card_id AND e.friend_id=visit_stamp_redemptions.friend_id AND e.line_account_id=visit_stamp_redemptions.line_account_id) AND status='used'`).bind(id),
    refreshStampVisitCount(db,entry.card_id,ledgerFriend),
    ...adjustments,...correctionStatements,
  ]);
  if(!result[guards.length].meta.changes)throw new StampError('すでに取り消しています',409);
  await completeStampInverseEntry(db,inverseId);
  await correctGroupTransfersOf(db,inverseId);
  if(correction)return milestoneStampWallet(db,entry.card_id,correction.callerId,correction.accountId);
  if(await usesManagedStamp(db,entry.card_id,entry.friend_id))return milestoneStampWallet(db,entry.card_id,await stampEntryCaller(db,entry.friend_id,entry.line_account_id),entry.line_account_id);
  return readStampWallet(db,entry.card_id,entry.friend_id);
}
/** 店がお客さまのカードを失効させる。残りのスタンプを0にし、まだ使っていない特典を取り消す。同じ依頼は1回だけ。 */
export async function revokeStampWallet(db:D1Database,input:StampRevokeInput):Promise<VisitStampRevokeResult> {
  db=stampReadScope(db);
  stampId(input.requestId);
  if(!input.issuedCardId&&await usesManagedStamp(db,input.cardId,input.friendId)){
    const ctx=await peekStampIssueContext(db,input.cardId,input.friendId,input.accountId);
    if(ctx){const scope=stampProgramEntryScope(ctx),prior=await db.prepare(`SELECT e.delta FROM visit_stamp_entries e WHERE ${scope.sql} AND e.idempotency_key=? AND e.kind='expire' AND e.visit_key IS NULL AND e.line_account_id=? AND e.card_id IN(SELECT id FROM visit_stamp_cards WHERE COALESCE(series_id,id)=?)`).bind(...scope.args,'revoke:'+input.requestId,input.accountId,stampSeriesId(await latestStampCard(db,input.cardId))).first<{delta:number}>();if(prior)return {cardId:input.cardId,friendId:ctx.member.friend_id!,revoked:-prior.delta};}
  }
  if(await usesMilestone(db,input.cardId,input.friendId,input.accountId)||input.issuedCardId)return revokeIssuedStamp(db,input);
  stampId(input.requestId);
  const friendId=(await stampWallet(db,input.cardId,input.friendId,input.accountId)).friendId,key='revoke:'+input.requestId;
  const ctx=await usesManagedStamp(db,input.cardId,input.friendId)?await stampIssueContext(db,input.cardId,input.friendId,input.accountId):null;
  if(ctx&&ctx.card.reward_rule!=='balance')throw new StampError('画面を読み直して失効するカードを選んでください',409);
  const boundary=ctx?await legacyStampBoundary(db,ctx,input.accountId,`EXISTS(SELECT 1 FROM visit_stamp_entries WHERE card_id=? AND friend_id=? AND idempotency_key=? AND line_account_id=?)`,[input.cardId,friendId,key,input.accountId]):[];
  await stampWriteBatch(db,[
    db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at)
      SELECT ?,card_id,friend_id,?,'expire',-MAX(balance,0),?,'店が失効させました',?,datetime('now') FROM visit_stamp_wallets w WHERE card_id=? AND friend_id=? AND (?=1 OR ${unmanagedStampWalletSql('w.card_id','w.friend_id')})`)
      .bind(crypto.randomUUID(),input.accountId,input.actorId,key,input.cardId,friendId,ctx?1:0),
    db.prepare(`UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=datetime('now') WHERE card_id=? AND friend_id=? AND status='offered'
      AND EXISTS(SELECT 1 FROM visit_stamp_entries WHERE card_id=? AND friend_id=? AND idempotency_key=?)`).bind(input.cardId,friendId,input.cardId,friendId,key),...boundary,
  ]);
  const entry=await db.prepare('SELECT delta,line_account_id FROM visit_stamp_entries WHERE card_id=? AND friend_id=? AND idempotency_key=?').bind(input.cardId,friendId,key).first<{delta:number;line_account_id:string}>();
  if(!entry)throw new StampError('カードを失効させられませんでした',409);
  if(entry.line_account_id!==input.accountId)throw new StampError('同じ依頼で店が変わっています',409);
  return {cardId:input.cardId,friendId,revoked:-entry.delta};
}
export async function offerStampReward(db:D1Database,cardId:string,friendId:string,accountId:string,rewardId:string,requestId:string,issuedCardId?:string):Promise<VisitStampRedemption> {
  db=stampReadScope(db);
  if(await usesMilestone(db,cardId,friendId,accountId)||issuedCardId)return offerMilestoneReward(db,cardId,friendId,accountId,rewardId,requestId,issuedCardId);
  stampId(requestId);const c=await stampCard(db,cardId);if(!c.active)throw new StampError('カードは停止中です',409);
  const reward=(JSON.parse(c.settings_json) as VisitStampSettings).rewards.find(x=>x.id===rewardId);if(!reward)throw new StampError('特典が見つかりません',404);
  const submitted=friendId,wallet=await stampWallet(db,cardId,friendId,accountId);friendId=wallet.friendId;
  if(wallet.cardId!==stampSeriesId(c)||wallet.rewardRule==='milestone')throw new StampError('今のカードを読み直して特典を選んでください',409);
  if(wallet.balance<reward.stamps)throw new StampError('スタンプが足りません',409);
  const ctx=await usesManagedStamp(db,cardId,submitted)?await stampIssueContext(db,cardId,submitted,accountId):null;
  if(ctx)await assertNoStampOperation(db,ctx);
  if(ctx?.member.legacy_closed_at)throw new StampError('この旧カードは終了しています',409);
  const live=await latestStampCard(db,cardId);
  const guards=ctx?[memberGuard(db,ctx,`NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending') AND EXISTS(SELECT 1 FROM visit_stamp_cards live JOIN visit_stamp_card_accounts a ON a.card_id=live.id WHERE live.id=? AND live.is_current=1 AND live.active=1 AND live.version=? AND a.line_account_id=?)`,[ctx.member.program_id,ctx.member.holder_key,live.id,live.version,accountId])]:[];
  await stampWriteBatch(db,[...guards,db.prepare(`INSERT OR IGNORE INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,request_id)
    SELECT ?,?,?,?,?,?,?,? FROM visit_stamp_cards c JOIN visit_stamp_wallets w ON w.card_id=c.id
    WHERE c.id=? AND c.version=? AND (?=1 OR (c.is_current=1 AND ${unmanagedStampWalletSql('c.id','w.friend_id')})) AND w.friend_id=? AND w.balance>=? AND (w.expires_at IS NULL OR julianday(w.expires_at)>julianday('now'))`)
    .bind(crypto.randomUUID(),cardId,friendId,accountId,rewardId,reward.name,reward.stamps,requestId,cardId,c.version,ctx?1:0,friendId,reward.stamps)]);
  const r=await db.prepare('SELECT id,card_id AS cardId,reward_id AS rewardId,reward_name AS rewardName,stamps,status FROM visit_stamp_redemptions WHERE card_id=? AND friend_id=? AND request_id=?').bind(cardId,friendId,requestId).first<VisitStampRedemption>();
  if(!r)throw new StampError('カードが更新されました。読み直してください',409);if(r.rewardId!==rewardId)throw new StampError('同じ使用依頼の内容が変わっています',409);return r!;
}
export async function useStampReward(db:D1Database,id:string,friendId:string,accountId:string,staffId:string|null,pin:string) {
  db=stampReadScope(db);
  const issued=await db.prepare('SELECT issued_card_id FROM visit_stamp_redemptions WHERE id=?').bind(id).first<{issued_card_id:string|null}>();
  if(issued?.issued_card_id)return useMilestoneReward(db,id,friendId,accountId,staffId,pin);
  const submittedFriendId=friendId;
  const selected=await db.prepare('SELECT card_id FROM visit_stamp_redemptions WHERE id=?').bind(stampId(id)).first<{card_id:string}>();
  if(!selected)throw new StampError('特典が見つかりません',404);
  const wallet=await stampWallet(db,selected.card_id,friendId,accountId);friendId=wallet.friendId;
  const canonical=await canonicalStampFriend(db,selected.card_id,submittedFriendId);
  const r=await db.prepare('SELECT * FROM visit_stamp_redemptions WHERE id=? AND (friend_id=? OR friend_id=?) AND line_account_id=?').bind(stampId(id),friendId,canonical,accountId).first<{card_id:string;status:string;stamps:number;reward_name:string}>();
  if(!r)throw new StampError('特典が見つかりません',404);
  if((await latestStampCard(db,selected.card_id)).reward_rule==='milestone'||wallet.rewardRule==='milestone')throw new StampError('カードの決まりが新しくなりました。画面を読み直して特典を選び直してください',409);
  if(r.status!=='offered')throw new StampError('この特典はすでに処理済みです',409);
  await readStampWallet(db,r.card_id,friendId);
  const card=await stampCard(db,r.card_id),settings=JSON.parse(card.settings_json) as VisitStampSettings;
  const goal=Math.max(...settings.rewards.map(reward=>reward.stamps));
  const legacyContext=await usesManagedStamp(db,r.card_id,submittedFriendId)?await stampIssueContext(db,r.card_id,submittedFriendId,accountId):null;
  const operational=legacyContext?await latestStampCard(db,r.card_id):null;
  if(legacyContext){
    await assertNoStampOperation(db,legacyContext);
    const current=await currentStampIssueContext(db,r.card_id,submittedFriendId,accountId);
    if(legacyContext.card.reward_rule!=='balance'||legacyContext.member.legacy_closed_at||current.member.id!==legacyContext.member.id)throw new StampError('このカードは終了しています。今のカードを読み直してください',409);
  }
  // 次のカードへは、このカードのゴールを決めた回数使い切ったときだけ上がる（今回の分を含める）。
  const goalsUsed=legacyContext?legacyContext.member.completed_goals:settings.completion==='next_card'&&r.stamps>=goal?(await db.prepare("SELECT COUNT(*) AS n FROM visit_stamp_redemptions WHERE card_id=? AND friend_id=? AND status='used' AND stamps>=?").bind(r.card_id,friendId,goal).first<{n:number}>())?.n??0:0;
  const next=settings.completion==='next_card'&&r.stamps>=goal&&goalsUsed+1>=(settings.upgradeAfterGoals??1)?await stampCard(db,settings.nextCardId!,card.tenant_id):null;
  let nextFriend:string|null=null;
  if(next){if(!next.active)throw new StampError('次のカードは停止中です',409);await stampFriend(db,next.id,submittedFriendId,accountId);nextFriend=await canonicalStampFriend(db,next.id,submittedFriendId);}
  if(staffId===null)staffId=(await identifyStampStaff(db,accountId,pin)).id;else await verifyStampPin(db,accountId,staffId,pin);
  const guards=legacyContext&&operational?[memberGuard(db,legacyContext,`EXISTS(SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id WHERE c.id=? AND c.is_current=1 AND c.active=1 AND c.version=? AND a.line_account_id=?)
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')`,[operational.id,operational.version,accountId,legacyContext.member.program_id,legacyContext.member.holder_key])]:[];
  const statements=[...guards,
    db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at)
      SELECT ?,r.card_id,r.friend_id,r.line_account_id,'redeem',-r.stamps,?,r.reward_name,'redeem:'||r.id,datetime('now') FROM visit_stamp_redemptions r
      JOIN visit_stamp_wallets w ON w.card_id=r.card_id AND w.friend_id=r.friend_id JOIN visit_stamp_cards c ON c.id=r.card_id
      WHERE r.id=? AND r.status='offered' AND w.balance>=r.stamps AND (w.expires_at IS NULL OR julianday(w.expires_at)>julianday('now')) AND c.active=1 AND c.version=? AND (?=1 OR (c.is_current=1 AND ${unmanagedStampWalletSql('c.id','w.friend_id')}))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM visit_stamp_cards nc JOIN visit_stamp_card_accounts na ON na.card_id=nc.id
        WHERE nc.id=? AND nc.active=1 AND nc.version=? AND (?=1 OR nc.is_current=1) AND na.line_account_id=r.line_account_id))`)
      .bind(crypto.randomUUID(),staffId,id,card.version,legacyContext?1:0,next?.id??null,next?.id??null,next?.version??null,legacyContext?1:0),
    db.prepare(`UPDATE visit_stamp_redemptions SET status='used',used_by=?,used_at=datetime('now') WHERE id=? AND status='offered'
      AND EXISTS(SELECT 1 FROM visit_stamp_entries WHERE idempotency_key='redeem:'||? AND card_id=? AND friend_id=?)`).bind(staffId,id,id,r.card_id,friendId),
  ];
  if(!legacyContext&&next&&nextFriend)statements.push(...createStampWalletStatements(db,next.id,nextFriend,accountId,(JSON.parse(next.settings_json) as VisitStampSettings).receiptBonus??0,
    `changes()=1 AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND active=1 AND version=?)`,[next.id,next.version]));
  if(r.stamps>=goal&&legacyContext){
    const ctx=legacyContext??await stampIssueContext(db,r.card_id,submittedFriendId,accountId);
    statements.push(...await legacyStampBoundary(db,ctx,accountId,`EXISTS(SELECT 1 FROM visit_stamp_entries WHERE card_id=? AND friend_id=? AND idempotency_key=?)`,[r.card_id,friendId,'redeem:'+id],true,guards.length>0));
  }
  const results=await stampWriteBatch(db,statements);
  if(!results[guards.length].meta.changes)throw new StampError('使用済み、期限切れ、またはスタンプ不足です',409);
  const member=await getStaffById(db,staffId);
  return {id,status:'used' as const,staffId,staffName:member?.name??'店員',...(next?{nextCardId:next.id}:{})};
}
export async function applyPaperStamps(db:D1Database,id:string,tenantId:string,actorId:string,approve:boolean,reason:string) {
  db=stampReadScope(db);
  if(typeof reason!=='string'||!reason.trim()||reason.length>500)throw new StampError('承認・却下の理由を入力してください');
  const r=await db.prepare(`SELECT p.* FROM visit_stamp_paper_requests p JOIN visit_stamp_cards c ON c.id=p.card_id WHERE p.id=? AND c.tenant_id=?`).bind(stampId(id),tenantId).first<{card_id:string;friend_id:string;line_account_id:string;stamps:number;status:string;reason:string|null;submitted_friend_id:string|null}>();
  if(!r)throw new StampError('申請が見つかりません',404);
  if(approve&&r.status==='approved'&&await usesManagedStamp(db,r.card_id,r.friend_id)){
    const accepted=await db.prepare(`SELECT o.* FROM visit_stamp_award_operations o JOIN visit_stamp_entries e ON e.id=o.source_entry_id WHERE e.card_id IN(SELECT id FROM visit_stamp_cards WHERE tenant_id=?) AND e.idempotency_key=? AND e.line_account_id=? AND e.kind='paper'`).bind(tenantId,'paper:'+id,r.line_account_id).first<AwardOperation>();
    if(accepted){if(r.reason!==reason.trim())throw new StampError('同じ承認で理由が変わっています',409);const resumed=await applyAwardChunk(db,accepted);if(resumed.status==='pending')throw pendingOperationError('紙のカードの押印を処理中です。同じ依頼でもう一度確認してください',resumed.parent_operation_id??resumed.id);return {id,status:'approved'};}
  }
  if(r.status!=='pending')throw new StampError('申請は処理済みです',409);
  if(approve&&await usesManagedStamp(db,r.card_id,r.friend_id)){
    await stampWallet(db,r.card_id,r.friend_id,r.line_account_id);
    const ctx=await currentStampIssueContext(db,r.card_id,r.friend_id,r.line_account_id);
    const operation=await acceptStampAward(db,ctx,{cardId:r.card_id,friendId:r.friend_id,accountId:r.line_account_id,count:r.stamps,reason:reason.trim(),actorId,requestId:'paper:'+id,kind:'paper',notify:true,notificationFriendId:r.submitted_friend_id??r.friend_id},
     {sql:`EXISTS(SELECT 1 FROM visit_stamp_paper_requests WHERE id=? AND status='pending' AND card_id=? AND friend_id=? AND line_account_id=? AND stamps=?)`,args:[id,r.card_id,r.friend_id,r.line_account_id,r.stamps],
      acceptedStatements:()=>[db.prepare("UPDATE visit_stamp_paper_requests SET status='approved',reason=?,reviewed_by=?,reviewed_at=? WHERE id=? AND status='pending'").bind(reason.trim(),actorId,new Date().toISOString(),id),stampCasGuard(db,'changes()=1')]});
    if(operation.status==='pending')throw pendingOperationError('紙のカードの押印を処理中です。同じ依頼でもう一度確認してください',operation.parent_operation_id??operation.id);
    return {id,status:'approved'};
  }
  if(!approve&&await usesManagedStamp(db,r.card_id,r.friend_id)){
    const live=await latestStampCard(db,r.card_id);
    if(live.reward_rule==='milestone'&&live.active)await milestoneStampWallet(db,r.card_id,r.friend_id,r.line_account_id);
  }
  await readStampWallet(db,r.card_id,r.friend_id);
  const card=await stampCard(db,r.card_id);if(!card.active)throw new StampError('カードは停止中です',409);
  const now=new Date().toISOString(),expiry=stampExpiryExpression(JSON.parse(card.settings_json) as VisitStampSettings,now);
  const sql=[db.prepare(`UPDATE visit_stamp_paper_requests SET status=?,reason=?,reviewed_by=?,reviewed_at=? WHERE id=? AND status='pending' AND (?=0 OR EXISTS(SELECT 1 FROM visit_stamp_wallets w JOIN visit_stamp_cards c ON c.id=w.card_id WHERE w.card_id=? AND w.friend_id=? AND c.is_current=1 AND c.version=? AND ${unmanagedStampWalletSql('w.card_id','w.friend_id')}))`)
    .bind(approve?'approved':'rejected',reason.trim(),actorId,now,id,approve?1:0,r.card_id,r.friend_id,card.version)];
  const paperEntryId=crypto.randomUUID();
  if(approve)sql.push(db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,expires_at,occurred_at)
    SELECT ?,p.card_id,p.friend_id,p.line_account_id,'paper',p.stamps,p.reviewed_by,p.reason,'paper:'||p.id,${expiry.sql},? FROM visit_stamp_paper_requests p JOIN visit_stamp_wallets w ON w.card_id=p.card_id AND w.friend_id=p.friend_id WHERE p.id=? AND changes()=1`).bind(paperEntryId,...expiry.args,now,id),stampNotifyQueue(db,paperEntryId,r.submitted_friend_id??r.friend_id));
  const result=await db.batch(sql);if(!result[0].meta.changes)throw new StampError('申請は処理済みです',409);return {id,status:approve?'approved':'rejected'};
}
export async function requestPaperStamps(db:D1Database,cardId:string,friendId:string,accountId:string,photo:unknown,count:number) {
  db=stampReadScope(db);
  const url=safeRestaurantHttpsUrl(photo);if(!url||!Number.isSafeInteger(count)||count<1||count>10000)throw new StampError('写真のHTTPS URLと押印数を確認してください');
  const submittedFriendId=friendId;friendId=(await stampWallet(db,cardId,friendId,accountId)).friendId;const id=crypto.randomUUID();
  const res=await db.prepare(`INSERT OR IGNORE INTO visit_stamp_paper_requests(id,card_id,friend_id,line_account_id,photo_url,stamps,submitted_friend_id) VALUES(?,?,?,?,?,?,?)`).bind(id,cardId,friendId,accountId,url,count,submittedFriendId).run();
  if(!res.meta.changes)throw new StampError('申請済みまたは移行済みです',409);return {id,status:'pending' as const};
}

export type StampVisitKind='restaurant'|'booking';
export async function getStampVisit(db:D1Database,kind:StampVisitKind,id:string) {
  db=stampReadScope(db);
  if(!['restaurant','booking'].includes(kind))throw new StampError('来店の種類を確認してください');
  if(kind==='restaurant')return db.prepare(`SELECT r.id,r.customer_version AS source_version,r.updated_at AS source_updated_at,
    COALESCE((SELECT generation FROM visit_stamp_visit_queue WHERE kind='restaurant' AND visit_id=r.id),0) AS queue_generation,
    s.line_account_id AS account_id,f.id AS friend_id,COALESCE((SELECT marked_at FROM rt_seat_visit_marks WHERE reservation_id=r.id AND kind='visited' AND undone_at IS NULL ORDER BY marked_at DESC LIMIT 1),r.starts_at) AS occurred_at,
    CASE WHEN r.status IN ('visited','seated') THEN 1 ELSE 0 END AS visited
    FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id LEFT JOIN friends f ON f.line_account_id=s.line_account_id AND f.line_platform_user_id=r.line_uid WHERE r.id=?`).bind(stampId(id)).first<StampVisit>();
  return db.prepare(`SELECT id,lock_version AS source_version,updated_at AS source_updated_at,
    COALESCE((SELECT generation FROM visit_stamp_visit_queue WHERE kind='booking' AND visit_id=bookings.id),0) AS queue_generation,
    line_account_id AS account_id,friend_id,COALESCE((SELECT marked_at FROM booking_visit_marks WHERE booking_id=bookings.id AND kind='visited' ORDER BY marked_at DESC LIMIT 1),decided_at,starts_at) AS occurred_at,CASE WHEN status='completed' THEN 1 ELSE 0 END AS visited FROM bookings WHERE id=?`).bind(stampId(id)).first<StampVisit>();
}
type StampVisit={id:string;account_id:string;friend_id:string|null;occurred_at:string;visited:number;source_version:number;source_updated_at:string;queue_generation:number};
/** 状態・版・時刻・queue世代を、押印のSQLが実行される時点で照合する。 */
function stampVisitWriteGuard(kind:StampVisitKind,visit:StampVisit):{sql:string;args:unknown[]} {
  const table=kind==='restaurant'?'rt_reservations':'bookings';
  const version=kind==='restaurant'?'customer_version':'lock_version';
  const visited=kind==='restaurant'?"status IN ('visited','seated')":"status='completed'";
  return {sql:`EXISTS(SELECT 1 FROM ${table} WHERE id=? AND ${version}=? AND updated_at=?
    AND CASE WHEN ${visited} THEN 1 ELSE 0 END=?)
    AND COALESCE((SELECT generation FROM visit_stamp_visit_queue WHERE kind=? AND visit_id=?),0)=?`,
    args:[visit.id,visit.source_version,visit.source_updated_at,visit.visited,kind,visit.id,visit.queue_generation]};
}
/** 来店1件のカードで共通に使う名寄せ、段階制限、既存押印を同じスナップショットから読む。 */
async function readStampVisitCardState(db:D1Database,cardId:string,friendId:string,accountId:string,key:string) {
  return db.prepare(`WITH owner AS (SELECT (SELECT user_id FROM friends WHERE id=?1) AS user_id), subject AS (
    SELECT CASE WHEN COALESCE(owner.user_id,'')='' THEN ?1 ELSE COALESCE(
      (SELECT w.friend_id FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id
        JOIN line_accounts account ON account.id=f.line_account_id JOIN visit_stamp_cards card ON card.id=w.card_id
        WHERE w.card_id=?2 AND f.user_id=owner.user_id AND account.tenant_id=card.tenant_id ORDER BY w.friend_id LIMIT 1),
      (SELECT f.id FROM friends f JOIN visit_stamp_card_accounts a ON a.line_account_id=f.line_account_id
        JOIN line_accounts account ON account.id=f.line_account_id JOIN visit_stamp_cards card ON card.id=a.card_id
        WHERE a.card_id=?2 AND f.user_id=owner.user_id AND account.tenant_id=card.tenant_id ORDER BY f.id LIMIT 1),?1) END AS friend_id FROM owner
  ) SELECT subject.friend_id,
    NOT EXISTS(SELECT 1 FROM visit_stamp_wallets w WHERE w.card_id=?2 AND w.friend_id=subject.friend_id)
    AND EXISTS(SELECT 1 FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id
      WHERE a.line_account_id=?3 AND c.is_current=1 AND c.active=1 AND json_extract(c.settings_json,'$.completion')='next_card'
        AND json_extract(c.settings_json,'$.nextCardId')=?2) AS locked,
    card.settings_json,live.id,
    ${stampManagementSql('live','?1')} AS management,e.id AS original_id
  FROM subject JOIN visit_stamp_cards card ON card.id=?2 JOIN visit_stamp_cards live
    ON COALESCE(live.series_id,live.id)=COALESCE(card.series_id,card.id) AND live.is_current=1
    LEFT JOIN visit_stamp_entries e ON e.card_id=?2 AND e.friend_id=subject.friend_id
    AND e.visit_key=?4 AND e.kind='visit' LIMIT 1`)
    .bind(friendId,cardId,accountId,key).first<StampManagementState&{friend_id:string;locked:number;settings_json:string|null;original_id:string|null}>();
}

async function assertUnmanagedVisitCard(db:D1Database,card:CardRow,friendId:string){
 const operational=await readStampManagementState(db,card.id,friendId);
 if(operational.id!==card.id||operational.version!==card.version||await isManagedStampState(db,operational))
  throw new StampError('カードの設定を更新しています。同じ来店を再確認してください',409);
}

/** 来店と会計から同じキーで押す。再送・同時処理では既存の押印を増やさない。 */
export async function reconcileStampVisit(db:D1Database,kind:StampVisitKind,id:string,expectedGeneration?:number) {
  db=stampReadScope(db);
  const visit=await getStampVisit(db,kind,id);if(!visit?.account_id||!visit.friend_id)return;
  if(expectedGeneration!==undefined&&visit.queue_generation!==expectedGeneration)return;
  const bookingStyle=kind==='booking'?await accountCustomerStyle(db,visit.account_id):null;
  // 業種の表示型にかかわらず、予約完了を有効な来店カードへつなぐ。
  const guard=stampVisitWriteGuard(kind,visit);
  const key=kind+':'+id;
  const [linked,marks]=await db.batch<Record<string,unknown>>([
    db.prepare(`SELECT c.* FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id WHERE a.line_account_id=? AND c.is_current=1`).bind(visit.account_id),
    visitMarksStatement(db,key,visit.account_id)]);
  const {cards,place}=await stampCardsForVisit(db,linked.results as unknown as CardRow[],visit.account_id,visit.friend_id,marks.results as unknown as VisitMark[],!!visit.visited);
  const handled=new Set<string>();
  for(const card of cards) {
    const cardState=card.reward_rule==='milestone'?null:await readStampVisitCardState(db,card.id,visit.friend_id,visit.account_id,key);
    if(card.reward_rule==='milestone'||cardState&&await isManagedStampState(db,cardState)){
      const program=(await stampProgramCards(db,card.id))[0],programId=stampSeriesId(program);
      if(handled.has(programId))continue;
      let existing;
      try{existing=await peekStampIssueContext(db,card.id,place.friendId,place.accountId);}catch(error){if(error instanceof StampError&&error.status===403)continue;throw error;}
      if(!existing&&(!program.active||!await db.prepare('SELECT 1 FROM visit_stamp_card_accounts WHERE card_id=? AND line_account_id=?').bind(program.id,visit.account_id).first()))continue;
      const ctx=await currentStampIssueContext(db,existing?.member.series_id??programId,place.friendId,place.accountId);
      if(handled.has(ctx.member.program_id))continue;handled.add(ctx.member.program_id);
      if(!visit.visited||await featureJobCanRun(db,{accountId:visit.account_id,featureId:'visit_stamps',job:'visit stamps'})){
        try{await reconcileMilestoneVisit(db,ctx.member.series_id,kind,{...visit,friend_id:place.friendId,account_id:place.accountId},guard);}
        catch(error){
          // 旧カードの余りを移している途中で待たされた時は、ここで続きを進めてから列に残す（次の回にまた進め、移し終わった後に1回だけ反映する）。
          if(error instanceof StampError&&error.code==='operation_pending')await advanceStampTransfer(db,ctx.member.series_id,place.friendId,place.accountId);
          throw error;
        }
      }
      continue;
    }
    if(!cardState)continue;
    if(visit.visited){
      if(cardState.locked)continue;
      const tier=cardState.settings_json?JSON.parse(cardState.settings_json) as VisitStampSettings:null;
      if(tier?.tier&&tier.completion==='next_card'&&tier.nextCardId){
        const nextSubject=await canonicalStampFriend(db,tier.nextCardId,visit.friend_id);
        if(await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(tier.nextCardId,nextSubject).first())continue;
      }
    }
    const subject=cardState.friend_id;
    const original=cardState.original_id!==null;
    if(!visit.visited) {
      if(original) {
        const positive=await db.prepare(`SELECT e.id,e.delta FROM visit_stamp_entries e WHERE e.card_id=? AND e.friend_id=? AND e.visit_key=? AND e.kind IN ('visit','restore') AND e.delta>0
          AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id) ORDER BY e.created_at DESC LIMIT 1`).bind(card.id,subject,key).first<{id:string;delta:number}>();
        if(positive)await db.batch([db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,original_id,visit_key,occurred_at)
          SELECT ?,?,?,?,'reverse',?,'来店記録の取消',?,?,?,datetime('now') FROM visit_stamp_entries original WHERE (${guard.sql}) AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND version=?) AND original.id=? AND ${unmanagedStampWalletSql('original.card_id','original.friend_id')}`).bind(crypto.randomUUID(),card.id,subject,visit.account_id,-positive.delta,'reverse:'+positive.id,positive.id,key,...guard.args,card.id,card.version,positive.id),refreshStampVisitCount(db,card.id,subject)]);
        await assertUnmanagedVisitCard(db,card,visit.friend_id);
      }
      continue;
    }
    if(original) {
      const cancelled=await db.prepare(`SELECT r.id,r.delta FROM visit_stamp_entries r WHERE r.card_id=? AND r.friend_id=? AND r.visit_key=? AND r.kind='reverse' AND r.reason='来店記録の取消'
        AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries e WHERE e.original_id=r.id) ORDER BY r.created_at DESC LIMIT 1`).bind(card.id,subject,key).first<{id:string;delta:number}>();
      if(cancelled&&card.active&&await featureJobCanRun(db,{accountId:visit.account_id,featureId:'visit_stamps',job:'visit stamps'}))await db.batch([db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,original_id,visit_key,occurred_at)
        SELECT ?,?,?,?,'restore',?,'来店記録の再確認',?,?,?,datetime('now') FROM visit_stamp_entries original WHERE EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND active=1 AND is_current=1 AND version=?) AND ${guard.sql} AND original.id=? AND ${unmanagedStampWalletSql('original.card_id','original.friend_id')}`).bind(crypto.randomUUID(),card.id,subject,visit.account_id,-cancelled.delta,'restore:'+cancelled.id,cancelled.id,key,card.id,card.version,...guard.args,cancelled.id),refreshStampVisitCount(db,card.id,subject)]);
      await assertUnmanagedVisitCard(db,card,visit.friend_id);
      continue;
    }
    if(!card.active||!await featureJobCanRun(db,{accountId:visit.account_id,featureId:'visit_stamps',job:'visit stamps'}))continue;
    const s=JSON.parse(card.settings_json) as VisitStampSettings;
    // 会計・版と世代・タグは互いに依存しない読み取り。財布を更新する前に全て確かめる。
    const [checkoutResult,guardResult,tagsResult]=await db.batch<Record<string,unknown>>([
      db.prepare('SELECT amount FROM visit_stamp_checkouts WHERE kind=? AND visit_id=?').bind(kind,id),
      db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.args),
      db.prepare('SELECT t.name FROM tags t JOIN friend_tags ft ON ft.tag_id=t.id WHERE ft.friend_id=?').bind(visit.friend_id),
    ]);
    const checkout=checkoutResult.results[0] as {amount:number}|undefined;
    if(kind==='restaurant'&&s.mode==='amount'&&!checkout)continue;
    if(!guardResult.results.length)continue;
    const tags=(tagsResult.results as {name:string}[]).map(x=>x.name);
    // SQLで初回かどうかを最後に判定し、別の来店との競合でも初回ボーナスは1度。
    // 通常予約の完了は1予約につき1個。金額換算・初回加算・倍率で自動分を増やさない。
    const regular=kind==='booking'?1:calculateVisitStamps(s,checkout?.amount??0,visit.occurred_at,false,tags),first=kind==='booking'?1:calculateVisitStamps(s,checkout?.amount??0,visit.occurred_at,true,tags);
    await stampWallet(db,card.id,visit.friend_id,visit.account_id,guard);
    if(!first&&!regular)continue;
    const expiry=stampExpiryExpression(s,visit.occurred_at),interval=stampIntervalCondition(s,visit.occurred_at);
    const visitEntryId=crypto.randomUUID();
    await db.batch([db.prepare(`INSERT OR IGNORE INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,visit_key,expires_at,occurred_at)
      SELECT ?,?,?,?,'visit',CASE WHEN w.visit_count=0 THEN ? ELSE ? END,'来店から自動押印',?,?,${expiry.sql},? FROM visit_stamp_wallets w
      WHERE w.card_id=? AND w.friend_id=? AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND active=1 AND is_current=1 AND version=?) AND ${unmanagedStampWalletSql('w.card_id','w.friend_id')}
      AND CASE WHEN w.visit_count=0 THEN ? ELSE ? END>0 AND ${interval.sql} AND ${guard.sql}`).bind(visitEntryId,card.id,subject,visit.account_id,first,regular,'auto:'+key,key,...expiry.args,visit.occurred_at,card.id,subject,card.id,card.version,first,regular,...interval.args,...guard.args),stampNotifyQueue(db,visitEntryId,visit.friend_id)]);
    await assertUnmanagedVisitCard(db,card,visit.friend_id);
  }
  // 既存の予約完了ルールだけを通常のマイルキューへ渡す。予約IDで再完了も一度だけ。
  // 失敗は呼出元へ返して来店キューを残し、cronで同じキーを再試行する。
  if(kind==='booking'&&visit.visited&&bookingStyle!==null
    && await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.args).first()
    && await db.prepare('SELECT 1 FROM friends WHERE id=? AND line_account_id=? AND is_following=1').bind(visit.friend_id,visit.account_id).first()
    && await featureJobCanRun(db,{accountId:visit.account_id,featureId:'mileage',job:'booking completed mileage'})) {
    await applyMileageRulesForEvent(db,{eventType:'booking_completed',source:'booking',sourceEventId:key,
      friendId:visit.friend_id,subjectKey:id,occurredAt:visit.occurred_at,metadata:{bookingId:id,bookingType:bookingStyle}});
  }

}
/**
 * 1回の起動で使う問い合わせ回数の区切り。ふつうの自動の来店は1件約200回、旧カードの残りが多い人の最初の来店は約400回。
 * 区切りに届いたら残りの来店は待ち行列に残し、次の回に回す（記録は消さず、同じ来店は世代と依頼の鍵で1回だけ付ける）。
 */
const PROGRAM_UPGRADE_QUERY_LIMIT=600,VISIT_QUEUE_QUERY_LIMIT=2000,VISIT_QUERY_RESERVE=450;
/**
 * 予約を更新した返事の後ろで流す時の区切り。来店1件分（ふつう約200回）だけ進め、残りと組の切り替えは定期処理に回す。
 * 区切りの残りが来店1件分を下回ると次の来店に入らないので、1回の返事で処理する来店は多くても1件。
 */
export const VISIT_STAMP_REPLY_QUERY_LIMIT=500;
export async function processVisitStampQueue(env:Env['Bindings'],scope?:{storeId?:string;visitId?:string;kind?:StampVisitKind;queryLimit?:number}) {
  if(!scope){
    try{await upgradeLegacyStampPrograms({...env,DB:withStampQueryBudget(env.DB,PROGRAM_UPGRADE_QUERY_LIMIT).db});}catch{logger.error('visit_stamps.program_upgrade_failed');}
  }
  if(!scope){try{await processGroupStampTransfers(dbFor(env));}catch{logger.error('visit_stamps.group_transfer_failed');}}
  const db=withStampQueryBudget(dbFor(env),scope?.queryLimit??VISIT_QUEUE_QUERY_LIMIT).db;let queue:Array<{kind:StampVisitKind;visit_id:string;generation:number}>;
  try {queue=(await db.prepare(`SELECT kind,visit_id,generation FROM visit_stamp_visit_queue q
    WHERE (? IS NULL OR (q.kind='restaurant' AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=q.visit_id AND r.store_id=?)))
    AND (? IS NULL OR (q.kind='restaurant' AND q.visit_id=?)) AND (? IS NULL OR q.kind=?) ORDER BY updated_at LIMIT 100`)
    .bind(scope?.storeId??null,scope?.storeId??null,scope?.visitId??null,scope?.visitId??null,scope?.kind??null,scope?.kind??null).all<{kind:StampVisitKind;visit_id:string;generation:number}>()).results;}
  catch {logger.error("visit_stamps.read_queue_failed");return;}
  for(const q of queue) {
    if(stampQueryBudgetLeft(db)<VISIT_QUERY_RESERVE)break;
    try {await reconcileStampVisit(db,q.kind,q.visit_id,q.generation);await db.prepare('DELETE FROM visit_stamp_visit_queue WHERE kind=? AND visit_id=? AND generation=?').bind(q.kind,q.visit_id,q.generation).run();}
    catch {
      // 失敗を先頭に固定しない。並走して積まれた新しい世代は触らない。
      await db.prepare("UPDATE visit_stamp_visit_queue SET updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE kind=? AND visit_id=? AND generation=?")
        .bind(q.kind,q.visit_id,q.generation).run().catch(()=>undefined);
      logger.error("visit_stamps.reconcile_failed");
    }
  }
}

/** 店舗全体にも5回/15分の制限を置き、店員IDを知らない試行でも制限を回避できない。 */
