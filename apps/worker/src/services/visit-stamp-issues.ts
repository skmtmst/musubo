import {assertStampCorrectionAllowed,erasedStampFriendIdSql,erasedStampFriendMatches} from './visit-stamp-erased-friends.js';
import {stampLegacyFunds} from './visit-stamp-legacy-funds.js';
import {acquiredStampContext} from './visit-stamp-acquired-types.js';
import {stampWriteBatch} from './visit-stamp-members.js';
import {holderPlaceInGroup} from './visit-stamp-group-holder.js';
import {stampCardAtStore,stampRewardsAt} from './visit-stamp-group-read.js';
import type {VisitStampIssuedCard,VisitStampRewardGroup,VisitStampSettings,VisitStampWallet} from '@line-crm/shared';
import {latestStampCard,rawStampCard,stampSeriesId,type CardRow} from './visit-stamp-definition-read.js';
import {resolveStampHolder,type StampHolderIdentity,stampCasGuard,stampMemberId,canonicalStampFriend,type StampMember} from './visit-stamp-members.js';
import {StampError,pendingOperationError} from './visit-stamp-rules.js';
import type {StampIssue,StampHolder,StampIssueContext} from './visit-stamp-issue-types.js';
export type {StampIssue,StampHolder,StampIssueContext} from './visit-stamp-issue-types.js';
export async function stampIssueContext(db:D1Database,cardId:string,friendId:string,accountId:string,create=true):Promise<StampIssueContext>{
 const holder=create?await resolveStampHolder(db,cardId,friendId,accountId):await resolveStampHolder(db,cardId,friendId,accountId,'read');if(!holder)throw new StampError('カードが見つかりません',404);
 const live=await latestStampCard(db,cardId),series=stampSeriesId(live);
 let member=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE series_id=? AND holder_key=?').bind(series,holder.holderKey).first<StampMember>();
 if(!member&&create&&series!==holder.programId){
  const received=await db.prepare(`SELECT 1 FROM visit_stamp_series_members WHERE series_id=? AND holder_key=? UNION ALL
   SELECT 1 FROM visit_stamp_wallets w JOIN visit_stamp_cards c ON c.id=w.card_id JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
   WHERE COALESCE(c.series_id,c.id)=? AND a.tenant_id=? AND (f.id=? OR (? IS NOT NULL AND f.user_id=?)) LIMIT 1`)
   .bind(holder.programId,holder.holderKey,holder.programId,holder.tenantId,holder.friendId,holder.userId,holder.userId).first();
  if(!received)throw new StampError('前のカードを終えると受け取れます',409);
  await currentStampIssueContext(db,holder.programId,friendId,accountId);
  member=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE series_id=? AND holder_key=?').bind(series,holder.holderKey).first<StampMember>();
  if(!member)throw new StampError('前のカードを終えると受け取れます',409);
 }
 if(!member&&create){
  // 新規受取と版の公開を直列化し、公開後に古い版を発行しない。
  const id=stampMemberId(series,holder.holderKey),canonical=live.reward_rule==='balance'?await canonicalStampFriend(db,live.id,friendId):friendId;
  const legacy=live.reward_rule==='balance'?await db.prepare('SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(live.id,canonical).first():null;
  const goal=Math.max(...(JSON.parse(live.settings_json) as VisitStampSettings).rewards.map(r=>r.stamps));
  const goals=legacy?(await db.prepare("SELECT COUNT(*) n FROM visit_stamp_redemptions WHERE card_id=? AND friend_id=? AND status='used' AND stamps>=?").bind(live.id,canonical,goal).first<{n:number}>())!.n:0;
  await stampWriteBatch(db,[stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND version=?)',[live.id,live.version]),
   db.prepare(`INSERT OR IGNORE INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,receipt_initialized,completed_goals)
    VALUES(?,?,?,?,?,?,?,?,?)`).bind(id,live.tenant_id,series,holder.programId,holder.holderKey,canonical,live.id,legacy?1:0,goals),
   db.prepare("INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key) VALUES(?,?,'friend',?,?)").bind(holder.programId,live.tenant_id,canonical,holder.holderKey)]);
  member=await db.prepare('SELECT * FROM visit_stamp_series_members WHERE id=?').bind(id).first<StampMember>();
 }
 if(!member)throw new StampError('カードが見つかりません',404);
 const card=await stampCardAtStore(db,await rawStampCard(db,member.current_card_id),accountId),issue=member.current_issue_id?await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=?').bind(member.current_issue_id).first<StampIssue>():null;
 let programMember=member.series_id===member.program_id?{id:member.id,program_revision:member.program_revision}:await db.prepare('SELECT id,program_revision FROM visit_stamp_series_members WHERE series_id=? AND holder_key=?').bind(member.program_id,member.holder_key).first<{id:string;program_revision:number}>();
 if(!programMember&&create){
  // 上位の既存カードの公開が先だった場合も、下位の受取をやり直さず本人CASの行だけを補う。
  const root=await latestStampCard(db,member.program_id,member.tenant_id),rootId=stampMemberId(member.program_id,member.holder_key);
  const wallet=(await db.prepare(`SELECT w.card_id,w.friend_id,w.version FROM visit_stamp_wallets w JOIN visit_stamp_cards c ON c.id=w.card_id
   WHERE COALESCE(c.series_id,c.id)=? AND w.friend_id IN(SELECT alias_id FROM visit_stamp_holder_aliases WHERE program_id=? AND holder_key=? AND alias_kind='friend') ORDER BY c.version DESC LIMIT 1`)
   .bind(member.program_id,member.program_id,member.holder_key).all<{card_id:string;friend_id:string;version:number}>()).results[0];
  await stampWriteBatch(db,[stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND revision=?)',[member.id,member.revision]),
   db.prepare(`INSERT OR IGNORE INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,receipt_initialized,legacy_closed_at)
   VALUES(?,?,?,?,?,?,?,1,?)`).bind(rootId,member.tenant_id,member.program_id,member.program_id,member.holder_key,wallet?.friend_id??member.friend_id,wallet?.card_id??root.id,new Date().toISOString())]);
  programMember=await db.prepare('SELECT id,program_revision FROM visit_stamp_series_members WHERE id=?').bind(rootId).first<{id:string;program_revision:number}>();
 }
 if(!programMember)throw new StampError('種類のつながりを確認してください',409);
 return {holder,member,card,issue,programMember};
}
export async function currentStampIssueContext(db:D1Database,cardId:string,friendId:string,accountId:string){
 const ctx=await stampIssueContext(db,cardId,friendId,accountId);
 return acquiredStampContext(db,ctx,false);
}
/** 旧カードの余りを分けて移している途中（引継・受け取りの親の操作が pending）の時に真になる条件。 */
export function stampTransferBusySql(programColumn:string,holderColumn:string){
 return `EXISTS(SELECT 1 FROM visit_stamp_award_operations busy WHERE busy.program_id=${programColumn} AND busy.holder_key=${holderColumn} AND busy.status='pending' AND busy.parent_operation_id IS NULL
 AND (substr(busy.operation_key,1,17)='@legacy-transfer:' OR substr(busy.operation_key,1,15)='@receipt-bonus:'))`;
}
/**
 * 同じ本人の書き込みを順番に確定する照合。旧カード・新カードへ書くまとまりは必ずこれを通す。
 * 移している途中は、移し終わるまで書かない（取消・訂正・特典・期限・削除の待ちは、移し終わった後に同じ依頼で反映する）。
 * 引継の後ろに押印を並べる時だけ duringTransfer を真にする。
 */
export function memberGuard(db:D1Database,ctx:StampIssueContext,extra='1=1',args:unknown[]=[],duringTransfer=false){
 // 種類が違う元カードの訂正と、新しいカードへの押印も同じ本人の順番で確定する。
 const idle=duringTransfer?'1=1':`NOT ${stampTransferBusySql('?','?')}`,idleArgs=duringTransfer?[]:[ctx.member.program_id,ctx.member.holder_key];
 return db.prepare(`UPDATE visit_stamp_series_members SET program_revision=CASE WHEN program_revision=? AND
 EXISTS(SELECT 1 FROM visit_stamp_series_members current WHERE current.id=? AND current.revision=?)
 AND EXISTS(SELECT 1 FROM friends f JOIN line_accounts a ON a.id=f.line_account_id WHERE f.id=? AND f.line_account_id=? AND f.user_id IS ? AND a.tenant_id=?) AND (${extra}) AND ${idle}
 THEN program_revision+1 ELSE -1 END WHERE id=?`).bind(ctx.programMember.program_revision,ctx.member.id,ctx.member.revision,ctx.holder.friendId,ctx.holder.accountId,ctx.holder.userId,ctx.member.tenant_id,...args,...idleArgs,ctx.programMember.id);
}
export function newStampIssue(memberId:string,card:CardRow,ordinal:number,at:string,predecessor:string|null):StampIssue{
 const settings=JSON.parse(card.settings_json) as VisitStampSettings;
 return {id:crypto.randomUUID(),member_id:memberId,card_id:card.id,ordinal,slot_count:settings.slotCount!,progress:0,status:'open',issued_at:at,first_awarded_at:null,last_awarded_at:null,full_at:null,goal_finalized_at:null,closed_at:null,expires_at:null,predecessor_id:predecessor,revision:0};
}
export function insertStampIssue(db:D1Database,i:StampIssue){return db.prepare(`INSERT INTO visit_stamp_issued_cards
 (id,member_id,card_id,ordinal,slot_count,progress,status,issued_at,first_awarded_at,last_awarded_at,full_at,goal_finalized_at,closed_at,expires_at,predecessor_id,revision)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(i.id,i.member_id,i.card_id,i.ordinal,i.slot_count,i.progress,i.status,i.issued_at,i.first_awarded_at,i.last_awarded_at,i.full_at,i.goal_finalized_at,i.closed_at,i.expires_at,i.predecessor_id,i.revision);}
export function updateStampIssue(db:D1Database,i:StampIssue,revision:number){return db.prepare(`UPDATE visit_stamp_issued_cards SET progress=?,status=?,first_awarded_at=?,last_awarded_at=?,full_at=?,goal_finalized_at=?,closed_at=?,expires_at=?,revision=revision+1 WHERE id=? AND revision=?`)
 .bind(i.progress,i.status,i.first_awarded_at,i.last_awarded_at,i.full_at,i.goal_finalized_at,i.closed_at,i.expires_at,i.id,revision);}
export async function pendingStampOperationId(db:D1Database,ctx:{member:Pick<StampMember,'tenant_id'|'program_id'|'holder_key'>}):Promise<string|null>{
 const row=await db.prepare(`SELECT COALESCE(parent_operation_id,id) AS id FROM visit_stamp_award_operations WHERE tenant_id=? AND program_id=? AND holder_key=? AND status='pending' ORDER BY CASE WHEN parent_operation_id IS NULL THEN 0 ELSE 1 END,rowid LIMIT 1`).bind(ctx.member.tenant_id,ctx.member.program_id,ctx.member.holder_key).first<{id:string}>();
 return row?.id??null;
}
export async function assertNoStampOperation(db:D1Database,ctx:StampIssueContext){
 const id=await pendingStampOperationId(db,ctx);if(id)throw pendingOperationError('押印を処理中です。同じ操作をもう一度確認してください',id);
}
/** 取消の逆仕訳がまだ回収中なら、完了した配分だけを使用可能として公開しない。削除済み来店は監査として保つ。 */
export function stampValidSourcesSql(ctx:{member:Pick<StampMember,'program_id'|'holder_key'|'tenant_id'|'friend_id'>}){
 const scope=stampProgramEntryScope(ctx);
 return {sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_entries e WHERE ${scope.sql} AND e.delta>0 AND e.kind IN('visit','restore')
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries inverse WHERE inverse.original_id=e.id)
 AND ((substr(e.visit_key,1,11)='restaurant:' AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=substr(e.visit_key,12) AND r.status NOT IN('visited','seated')))
 OR (substr(e.visit_key,1,8)='booking:' AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=substr(e.visit_key,9) AND b.status<>'completed'))))`,args:scope.args};
}
export async function assertStampSourcesCurrent(db:D1Database,ctx:StampIssueContext){
 const source=stampValidSourcesSql(ctx);if(!await db.prepare(`SELECT 1 WHERE ${source.sql}`).bind(...source.args).first())throw new StampError('来店の取消を反映しています。カードをもう一度確認してください',409);
}
export async function unsettledStampIssues(db:D1Database,ctx:StampIssueContext):Promise<{all:boolean;ids:Set<string>}>{
 const source=stampValidSourcesSql(ctx),current=!!await db.prepare(`SELECT 1 WHERE ${source.sql}`).bind(...source.args).first();
 if(!current)return {all:true,ids:new Set()};
 const negative=await db.prepare(`SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending' AND (total_delta<0 OR substr(operation_key,1,8)='reverse:' OR substr(operation_key,1,14)='legacy-adjust:')`).bind(ctx.member.program_id,ctx.member.holder_key).first();
 if(negative)return {all:true,ids:new Set()};
 const rows=(await db.prepare(`SELECT DISTINCT a.issued_card_id AS id FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations o ON o.id=a.operation_id LEFT JOIN visit_stamp_award_operations p ON p.id=o.parent_operation_id WHERE o.program_id=? AND o.holder_key=? AND a.issued_card_id IS NOT NULL AND (o.status='pending' OR p.status='pending')`).bind(ctx.member.program_id,ctx.member.holder_key).all<{id:string}>()).results;
 return {all:false,ids:new Set(rows.map(r=>r.id))};
}
function stampRewardPendingCondition(ctx:StampIssueContext,issueId?:string){
 const args:unknown[]=[ctx.member.program_id,ctx.member.holder_key];
 const blockedSuccessor=issueId?`AND NOT (
  o.parent_operation_id IS NULL AND o.total_delta>0
  AND COALESCE(json_extract(o.payload_json,'$.kind'),'') IN ('manual','visit','paper')
  AND COALESCE(json_extract(o.payload_json,'$.receipt'),0)=0
  AND COALESCE(json_extract(o.payload_json,'$.legacyTransfer'),0)=0
  AND o.legacy_transfer_operation_id IS NULL
  AND EXISTS(SELECT 1 FROM visit_stamp_cards c WHERE COALESCE(c.series_id,c.id)=json_extract(o.allocation_plan_json,'$.blockedNextSeriesId') AND c.is_current=1 AND c.active=0)
  AND NOT EXISTS(SELECT 1 FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations child ON child.id=a.operation_id
   WHERE (child.id=o.id OR child.parent_operation_id=o.id) AND a.issued_card_id=?)
 )`:'';
 if(issueId)args.push(issueId);
 return {sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations o WHERE o.program_id=? AND o.holder_key=? AND o.status='pending' ${blockedSuccessor})`,args};
}
export async function assertStampRewardOperation(db:D1Database,ctx:StampIssueContext,issueId:string){
 const condition=stampRewardPendingCondition(ctx,issueId);
 if(!await db.prepare(`SELECT 1 WHERE ${condition.sql}`).bind(...condition.args).first())await assertNoStampOperation(db,ctx);
}
export function stampRightsGuard(db:D1Database,ctx:StampIssueContext,issueId?:string){
 const source=stampValidSourcesSql(ctx),condition=stampRewardPendingCondition(ctx,issueId);
 return memberGuard(db,ctx,`${condition.sql} AND ${source.sql}`,[...condition.args,...source.args]);
}
export async function issueView(db:D1Database,i:StampIssue,accountId:string,rightsSettled=true):Promise<VisitStampIssuedCard>{
 const card=await rawStampCard(db,i.card_id),rewards=await stampRewardsAt(db,card,accountId);
 const redemptions=(await db.prepare("SELECT id,reward_id,stamps,status FROM visit_stamp_redemptions WHERE issued_card_id=? AND status IN('offered','used')").bind(i.id).all<{id:string;reward_id:string;stamps:number;status:'offered'|'used'}>()).results;
 const expired=i.status==='expired'||i.status==='revoked'||!!(i.expires_at&&Date.parse(i.expires_at)<=Date.now());
 const rewardGroups:VisitStampRewardGroup[]=[...new Set(rewards.map(r=>r.stamps))].sort((a,b)=>a-b).map(stamps=>{
  const selected=redemptions.find(r=>r.stamps===stamps),used=selected?.status==='used',status=used?'used':expired?'expired':!rightsSettled||i.progress<stamps?'unreached':selected?'selected':'available';
  return {stamps,rewards:rewards.filter(r=>r.stamps===stamps),status,selectedRewardId:rightsSettled||used?(selected?.reward_id??null):null,redemptionId:rightsSettled||used?(selected?.id??null):null};
 });
 return {cardId:stampSeriesId(card),editionId:card.id,issuedCardId:i.id,ordinal:i.ordinal,progress:i.progress,slotCount:i.slot_count,balance:i.progress,expiresAt:i.expires_at,issuedAt:i.issued_at,status:expired&&i.status!=='revoked'?'expired':i.status,revision:i.revision,rewardGroups};
}
export async function readIssueWallet(db:D1Database,ctx:StampIssueContext,allowPending=false):Promise<VisitStampWallet>{
 if(!allowPending){await assertNoStampOperation(db,ctx);await assertStampSourcesCurrent(db,ctx);}
 const legacyCorrectionBalance=(await stampLegacyFunds(db,ctx)).reduce((n,row)=>n+row.available,0);
 if(ctx.card.reward_rule==='balance'){
  const wallet=await db.prepare('SELECT balance,earned_total,expires_at FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(ctx.card.id,ctx.member.friend_id).first<{balance:number;earned_total:number;expires_at:string|null}>();
  if(!wallet)return {cardId:ctx.member.series_id,friendId:ctx.member.friend_id??ctx.holder.friendId,balance:0,earnedTotal:0,expiresAt:null,rewardRule:'balance',editionId:ctx.card.id,legacyCorrectionBalance};
  return {cardId:ctx.member.series_id,friendId:ctx.member.friend_id!,balance:wallet.balance,earnedTotal:wallet.earned_total,expiresAt:wallet.expires_at,rewardRule:'balance',editionId:ctx.card.id,legacyCorrectionBalance};
 }
 const unsettled=allowPending?await unsettledStampIssues(db,ctx):{all:false,ids:new Set<string>()};
 const settled=(id:string)=>!unsettled.all&&!unsettled.ids.has(id);
 const earned=await db.prepare(`SELECT COALESCE(SUM(e.delta),0) AS n FROM visit_stamp_entries e JOIN visit_stamp_award_operations o ON o.source_entry_id=e.id
 WHERE o.program_id=? AND o.holder_key=? AND e.kind IN('manual','visit','paper') AND e.delta>0`).bind(ctx.member.program_id,ctx.member.holder_key).first<{n:number}>();
 const legacyEarned=await db.prepare(`SELECT COALESCE(SUM(w.earned_total-COALESCE((SELECT SUM(e.delta) FROM visit_stamp_entries e JOIN visit_stamp_award_operations o ON o.source_entry_id=e.id
 WHERE e.card_id=w.card_id AND o.program_id=m.program_id AND o.holder_key=m.holder_key AND e.kind IN('manual','visit','paper') AND e.delta>0),0)),0) n
 FROM visit_stamp_series_members m JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=m.series_id AND c.reward_rule='balance'
 JOIN visit_stamp_wallets w ON w.card_id=c.id AND w.friend_id=m.friend_id WHERE m.program_id=? AND m.holder_key=?`).bind(ctx.member.program_id,ctx.member.holder_key).first<{n:number}>();
 const current=ctx.member.current_issue_id?await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=?').bind(ctx.member.current_issue_id).first<StampIssue>():null;
 if(!current){
  if(!allowPending)throw new StampError('カードを読み直してください',409);
  const s=JSON.parse(ctx.card.settings_json) as VisitStampSettings,rewards=await stampRewardsAt(db,ctx.card,ctx.holder.accountId);
  const rewardGroups:VisitStampRewardGroup[]=[...new Set(rewards.map(r=>r.stamps))].sort((a,b)=>a-b).map(stamps=>({stamps,rewards:rewards.filter(r=>r.stamps===stamps),status:'unreached',selectedRewardId:null,redemptionId:null}));
  return {cardId:stampSeriesId(ctx.card),friendId:ctx.member.friend_id??ctx.holder.friendId,balance:0,earnedTotal:(earned?.n??0)+(legacyEarned?.n??0),expiresAt:null,legacyCorrectionBalance,rewardRule:'milestone',editionId:ctx.card.id,progress:0,slotCount:s.slotCount,memberRevision:ctx.member.revision,rewardGroups,previousCards:[],hasMorePreviousCards:false};
 }
 const view=await issueView(db,current,ctx.holder.accountId,settled(current.id));
 const previous=(await db.prepare(`SELECT i.* FROM visit_stamp_issued_cards i JOIN visit_stamp_series_members m ON m.id=i.member_id WHERE m.program_id=? AND m.holder_key=? AND i.id<>? ORDER BY i.rowid DESC LIMIT 21`).bind(ctx.member.program_id,ctx.member.holder_key,current.id).all<StampIssue>()).results;
 return {cardId:view.cardId,friendId:ctx.member.friend_id??ctx.holder.friendId,balance:view.progress,earnedTotal:(earned?.n??0)+(legacyEarned?.n??0),expiresAt:view.expiresAt,
 legacyCorrectionBalance,rewardRule:'milestone',editionId:view.editionId,issuedCardId:view.issuedCardId,progress:view.progress,slotCount:view.slotCount,ordinal:view.ordinal,
 issuedStatus:view.status,memberRevision:ctx.member.revision,issueRevision:view.revision,rewardGroups:view.rewardGroups,
 previousCards:await Promise.all(previous.slice(0,20).map(i=>issueView(db,i,ctx.holder.accountId,settled(i.id)))),hasMorePreviousCards:previous.length>20};
}

/** 版と種類を跨いで同じ本人の来店を探す。表示名や電話番号は本人照合に使わない。 */
export function stampProgramEntryScope(ctx:{member:Pick<StampMember,'program_id'|'holder_key'|'tenant_id'|'friend_id'>}){
 return {sql:`(e.id IN(SELECT source_entry_id FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND source_entry_id IS NOT NULL)
 OR (e.card_id IN(SELECT c.id FROM visit_stamp_series_members m JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=m.series_id WHERE m.program_id=? AND m.holder_key=? AND c.tenant_id=?)
 AND e.friend_id IN(SELECT alias_id FROM visit_stamp_holder_aliases WHERE program_id=? AND holder_key=? AND alias_kind='friend'
 UNION SELECT friend_id FROM visit_stamp_series_members WHERE program_id=? AND holder_key=? AND friend_id IS NOT NULL
 UNION SELECT ${erasedStampFriendIdSql('j')} FROM visit_stamp_series_members m,json_each(m.erased_friend_ids_json) j WHERE m.program_id=? AND m.holder_key=?)))
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_series_members m WHERE m.program_id=? AND m.holder_key=? AND ${erasedStampFriendMatches('m.erased_friend_ids_json','e.friend_id','e.card_id','discarded')})`,
 args:[ctx.member.program_id,ctx.member.holder_key,ctx.member.program_id,ctx.member.holder_key,ctx.member.tenant_id,ctx.member.program_id,ctx.member.holder_key,ctx.member.program_id,ctx.member.holder_key,ctx.member.program_id,ctx.member.holder_key,ctx.member.program_id,ctx.member.holder_key]};
}
/** 台帳の代表IDと実際に押した店舗の友だちIDを区別する。名前や電話では結び付けない。 */
export async function stampEntryCaller(db:D1Database,friendId:string,accountId:string){
 const caller=await db.prepare(`SELECT f.id FROM friends canonical JOIN friends f
 ON f.id=canonical.id OR (canonical.user_id IS NOT NULL AND f.user_id=canonical.user_id)
 JOIN line_accounts a ON a.id=f.line_account_id JOIN line_accounts original ON original.id=canonical.line_account_id
 WHERE canonical.id=? AND f.line_account_id=? AND a.tenant_id=original.tenant_id ORDER BY CASE WHEN f.id=canonical.id THEN 0 ELSE 1 END,f.id LIMIT 1`).bind(friendId,accountId).first<{id:string}>();
 if(!caller)throw new StampError('記録のお客さまと店舗の対応を確認してください',403);return caller.id;
}

/** 訂正元の監査IDだけで、現在も残る同じ会員の財布へ到達する。新規登録の本人照合には使わない。 */
export async function stampCorrectionContext(db:D1Database,source:{card_id:string;friend_id:string;line_account_id:string}){
 await assertStampCorrectionAllowed(db,source);
 const card=await rawStampCard(db,source.card_id),members=(await db.prepare(`SELECT m.* FROM visit_stamp_series_members m WHERE m.series_id=? AND m.tenant_id=? AND m.friend_id IS NOT NULL
 AND (m.friend_id=? OR ${erasedStampFriendMatches('m.erased_friend_ids_json','?','?')})`).bind(stampSeriesId(card),card.tenant_id,source.friend_id,source.friend_id,source.card_id).all<StampMember>()).results;
 if(members.length>1)throw new StampError('元のカードの会員を管理者が確認してください',409);
 const member=members[0];if(!member)return null;
 const person=await db.prepare('SELECT line_account_id FROM friends WHERE id=?').bind(member.friend_id).first<{line_account_id:string}>();if(!person)throw new StampError('訂正元のお客さまが見つかりません',409);
 const place=await holderPlaceInGroup(db,card,member.holder_key,member.friend_id),callerId=place?.friendId??member.friend_id!,accountId=place?.accountId??person.line_account_id;
 return {ctx:await currentStampIssueContext(db,source.card_id,callerId,accountId),sourceMember:member,friendId:member.friend_id!,callerId,accountId};
}
/** 管理の参照では本人の別名・会員・財布を作らない。 */
export async function peekStampIssueContext(db:D1Database,cardId:string,friendId:string,accountId:string):Promise<StampIssueContext|null>{
 const holder=await resolveStampHolder(db,cardId,friendId,accountId,'read');if(!holder)return null;
 const member=await db.prepare(`SELECT m.* FROM visit_stamp_series_members m JOIN visit_stamp_cards c ON c.id=m.current_card_id
 WHERE m.program_id=? AND m.holder_key=? AND (m.legacy_closed_at IS NULL OR c.reward_rule='milestone') ORDER BY m.stage DESC,m.rowid DESC LIMIT 1`).bind(holder.programId,holder.holderKey).first<StampMember>();
 if(!member)return null;
 const programMember=await db.prepare('SELECT id,program_revision FROM visit_stamp_series_members WHERE series_id=? AND holder_key=?').bind(member.program_id,member.holder_key).first<{id:string;program_revision:number}>()??{id:stampMemberId(member.program_id,member.holder_key),program_revision:0};
 return acquiredStampContext(db,{holder,member,programMember,card:await rawStampCard(db,member.current_card_id),issue:member.current_issue_id?await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=?').bind(member.current_issue_id).first<StampIssue>():null},true);
}
