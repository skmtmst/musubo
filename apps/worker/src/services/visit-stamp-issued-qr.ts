import {stampCardViewAt} from './visit-stamp-group-read.js';
import {stampReadScope} from './visit-stamp-read-scope.js';
import {memberGuard} from './visit-stamp-issues.js';
import {stampWriteBatch,stampCasGuard} from './visit-stamp-members.js';
import type {VisitStampSettings,VisitStampQrResult} from '@line-crm/shared';
import {jstCalendar} from '@line-crm/shared';
import {getStampVisit} from './visit-stamps.js';
import {currentStampIssueContext,stampProgramEntryScope,type StampIssueContext} from './visit-stamp-issues.js';
import {latestStampCard,rawStampCard,readStampCard} from './visit-stamp-definition-read.js';
import {milestoneStampWallet,acceptStampAward,applyAwardChunk,type AwardOperation,type StampWriteGuard} from './visit-stamp-awards.js';
import {stampIntervalBefore,stampIntervalBeforeAt,stampIntervalStore,calculateVisitStamps,StampError,pendingOperationError} from './visit-stamp-rules.js';
export interface IssuedStampQr {id:string;card_id:string;line_account_id:string;kind:'storefront'|'staff';status:'active'|'used'|'revoked';expires_at:string|null;card_version:number;base_count:number;amount:number|null;issued_by:string;consumed_friend_id:string|null;consumed_at:string|null;consumed_entry_id:string|null}
interface Receipt {id:string;delta:number;occurred_at:string}
async function success(db:D1Database,row:IssuedStampQr,friendId:string,e:Receipt,already=false):Promise<VisitStampQrResult>{
 const operation=await db.prepare("SELECT * FROM visit_stamp_award_operations WHERE source_entry_id=? AND status='pending'").bind(e.id).first<AwardOperation>();
 if(operation){const result=await applyAwardChunk(db,operation);if(result.status==='pending')throw pendingOperationError('押印を処理中です。同じQRでもう一度確認してください',result.parent_operation_id??result.id);}
 const wallet=await milestoneStampWallet(db,row.card_id,friendId,row.line_account_id),ctx=await currentStampIssueContext(db,row.card_id,friendId,row.line_account_id);
 const card=await stampCardViewAt(db,await readStampCard(db,await rawStampCard(db,wallet.editionId??ctx.card.id),true),row.line_account_id);
 return {status:'success',...(already?{alreadyCounted:true}:{}),card,wallet,awarded:e.delta,at:e.occurred_at,entryId:e.id,nextReward:[...card.settings.rewards].sort((a,b)=>a.stamps-b.stamps).find(r=>r.stamps>wallet.balance)??null};
}
function interval(ctx:StampIssueContext,settings:VisitStampSettings,at:string,storefront:boolean){
 const mode=settings.stampInterval?.mode??'none',scope=stampProgramEntryScope(ctx);
 if(!storefront&&mode==='none')return {sql:'1=1',args:[] as unknown[]};
 const store=stampIntervalStore(settings,'e');
 const daily=storefront||mode==='same_day',hours=mode==='hours'?settings.stampInterval!.hours!:0;
 const before=stampIntervalBefore(settings,ctx.holder.friendId,at,storefront);
 return {sql:`${before.sql} AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries e WHERE ${scope.sql} AND ${store.sql} AND e.delta>0
 AND ${storefront?"e.kind IN('visit','restore') AND substr(e.visit_key,1,11)='storefront:'":"e.kind IN('visit','manual','restore') AND e.idempotency_key<>'@receipt-bonus'"}
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse')
 AND (${daily?"date(e.occurred_at,'+9 hours')>=date(?,'+9 hours')":'0'}${hours?' OR julianday(e.occurred_at)>julianday(?)-?/24.0':''}))`,args:[...before.args,...scope.args,...store.args,...daily?[at]:[],...hours?[at,hours]:[]]};
}
async function limited(db:D1Database,row:IssuedStampQr,friendId:string,ctx:StampIssueContext,s:VisitStampSettings,at:string,bound:boolean):Promise<VisitStampQrResult>{
 const scope=stampProgramEntryScope(ctx),store=stampIntervalStore(s,'e'),last=await db.prepare(`SELECT MAX(e.occurred_at) AS at FROM visit_stamp_entries e WHERE ${scope.sql} AND ${store.sql} AND e.delta>0
 AND ${bound?"e.kind IN('visit','manual','restore') AND e.idempotency_key<>'@receipt-bonus'":"e.kind IN('visit','restore') AND substr(e.visit_key,1,11)='storefront:'"}
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse')`).bind(...scope.args,...store.args).first<{at:string|null}>();
 const ms=Date.parse([last?.at,await stampIntervalBeforeAt(db,s,ctx.holder.friendId,!bound)].reduce<string|null>((a,b)=>b&&(!a||b>a)?b:a,null)??at),jst=jstCalendar(new Date(ms)),midnight=Date.UTC(jst.getUTCFullYear(),jst.getUTCMonth(),jst.getUTCDate()+1)-9*3600000;
 const daily=!bound||s.stampInterval?.mode==='same_day',hours=s.stampInterval?.mode==='hours'?s.stampInterval.hours!:0;
 return {status:'limited',dailyLimit:daily,retryAt:new Date(daily?Math.max(midnight,ms+hours*3600000):ms+hours*3600000).toISOString(),card:await stampCardViewAt(db,await readStampCard(db,ctx.card,true),row.line_account_id),wallet:await milestoneStampWallet(db,row.card_id,friendId,row.line_account_id)};
}
/** QRの消費と元台帳・操作の受理を同じ取引にする。受理済みの続行だけ期限後も許す。 */
export async function redeemIssuedStampQr(db:D1Database,row:IssuedStampQr,friendId:string,requestId:string,visitId?:string):Promise<VisitStampQrResult>{
  db=stampReadScope(db);
 const accountId=row.line_account_id,now=new Date().toISOString(),live=await latestStampCard(db,row.card_id);
 if(row.status==='used'){
  const same=await db.prepare(`SELECT 1 FROM friends owner JOIN friends caller ON caller.id=? JOIN line_accounts a ON a.id=owner.line_account_id
   WHERE owner.id=? AND a.tenant_id=? AND (owner.id=caller.id OR (owner.user_id IS NOT NULL AND owner.user_id=caller.user_id))`).bind(friendId,row.consumed_friend_id,live.tenant_id).first();
  if(!same)return {status:'invalid',reason:'used'};
  const e=await db.prepare('SELECT id,delta,occurred_at FROM visit_stamp_entries WHERE id=?').bind(row.consumed_entry_id).first<Receipt>();if(!e)return {status:'invalid',reason:'invalid'};
  return success(db,row,friendId,e,true);
 }
 if(row.status==='revoked'||!live.active||(row.kind==='staff'&&row.card_version!==live.version))return {status:'invalid',reason:'revoked'};
 if(row.expires_at&&Date.parse(row.expires_at)<=Date.now())return {status:'invalid',reason:'expired'};
 if(!await db.prepare('SELECT 1 FROM line_accounts WHERE id=? AND is_active=1 AND archived_at IS NULL').bind(accountId).first())return {status:'invalid',reason:'revoked'};
 if(!await db.prepare('SELECT 1 FROM friends WHERE id=? AND line_account_id=? AND is_following=1').bind(friendId,accountId).first())return {status:'friend_required'};
 const visit=visitId?await getStampVisit(db,'restaurant',visitId):null;
 if(visitId&&(!visit||visit.account_id!==accountId||visit.friend_id!==friendId||!visit.visited||!await db.prepare("SELECT 1 FROM rt_seat_visit_marks WHERE reservation_id=? AND kind='visited' AND undone_at IS NULL").bind(visitId).first()))throw new StampError('本人の来店済み予約を選んでください',409,['visitId']);
 if(!visitId){
  const visits=(await db.prepare(`SELECT r.id,s.name AS storeName,r.starts_at AS startsAt,(r.status IN('visited','seated') AND EXISTS(SELECT 1 FROM rt_seat_visit_marks m WHERE m.reservation_id=r.id AND m.kind='visited' AND m.undone_at IS NULL)) AS arrived
 FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id JOIN friends f ON f.line_account_id=s.line_account_id AND f.line_platform_user_id=r.line_uid
 WHERE f.id=? AND s.line_account_id=? AND r.status NOT IN('cancelled','no_show') AND r.hold_expires_at IS NULL
 AND (date(r.starts_at,'+9 hours')=date(?,'+9 hours') OR EXISTS(SELECT 1 FROM rt_seat_visit_marks m WHERE m.reservation_id=r.id AND m.kind='visited' AND m.undone_at IS NULL AND date(m.marked_at,'+9 hours')=date(?,'+9 hours')))
 ORDER BY r.starts_at,r.id`).bind(friendId,accountId,now,now).all<{id:string;storeName:string;startsAt:string;arrived:number}>()).results;
  if(visits.length)return {status:'visit_required',visits:visits.map(v=>({...v,arrived:!!v.arrived}))};
 }
 const early=await currentStampIssueContext(db,row.card_id,friendId,accountId),earlyScope=stampProgramEntryScope(early);
 const receipt=await db.prepare(`SELECT e.id,e.delta,e.occurred_at FROM visit_stamp_entries e WHERE ${earlyScope.sql} AND e.idempotency_key=? LIMIT 1`).bind(...earlyScope.args,'qr:'+row.id+':'+requestId).first<Receipt>();
 if(receipt)return success(db,row,friendId,receipt,true);
 await milestoneStampWallet(db,row.card_id,friendId,accountId);
 const ctx=await currentStampIssueContext(db,row.card_id,friendId,accountId),s=JSON.parse(ctx.card.settings_json) as VisitStampSettings,scope=stampProgramEntryScope(ctx);
 const key='qr:'+row.id+':'+requestId,visitKey=visit?'restaurant:'+visitId:(row.kind==='storefront'?'storefront:':'staff:')+row.id+':'+requestId;
 const at=visit?.occurred_at??now,period=interval(ctx,s,at,!visit&&row.kind==='storefront');
 const qrGuard={sql:`EXISTS(SELECT 1 FROM visit_stamp_qr_codes q JOIN line_accounts a ON a.id=q.line_account_id JOIN friends f ON f.id=? AND f.line_account_id=a.id
 JOIN visit_stamp_card_accounts allowed ON allowed.line_account_id=a.id AND allowed.card_id=? WHERE q.id=? AND q.status='active'
 AND (q.expires_at IS NULL OR julianday(q.expires_at)>julianday('now')) AND a.is_active=1 AND a.archived_at IS NULL AND f.is_following=1)
 ${visit?`AND EXISTS(SELECT 1 FROM rt_reservations r JOIN rt_stores store ON store.id=r.store_id JOIN friends f ON f.line_platform_user_id=r.line_uid AND f.line_account_id=store.line_account_id
 WHERE r.id=? AND r.customer_version=? AND r.updated_at=? AND f.id=? AND r.status IN('visited','seated') AND store.line_account_id=?
 AND EXISTS(SELECT 1 FROM rt_seat_visit_marks m WHERE m.reservation_id=r.id AND m.kind='visited' AND m.undone_at IS NULL))`:''}`,
 args:[friendId,live.id,row.id,...visit?[visit.id,visit.source_version,visit.source_updated_at,friendId,accountId]:[]]};
 const consume=(entry:string)=>db.prepare(`UPDATE visit_stamp_qr_codes SET status='used',consumed_friend_id=?,consumed_at=?,consumed_entry_id=? WHERE id=? AND kind='staff' AND status='active'`)
 .bind(friendId,now,entry,row.id);
 const prior=await db.prepare(`SELECT e.id,e.delta,e.occurred_at FROM visit_stamp_entries e WHERE ${scope.sql} AND (e.idempotency_key=? OR (? IS NOT NULL AND e.visit_key=? AND e.kind='visit')) ORDER BY e.rowid LIMIT 1`).bind(...scope.args,key,visitId??null,visitKey).first<Receipt>();
 if(prior){
  if(!await db.prepare(`SELECT 1 WHERE ${qrGuard.sql}`).bind(...qrGuard.args).first())throw new StampError('QRまたは来店が更新されました。読み直してください',409);
  if(row.kind==='staff'){
   const operation=await db.prepare("SELECT * FROM visit_stamp_award_operations WHERE source_entry_id=? AND status='pending'").bind(prior.id).first<AwardOperation>();
   if(operation){const result=await applyAwardChunk(db,operation);if(result.status==='pending')throw pendingOperationError('押印を処理中です。同じQRでもう一度確認してください',result.parent_operation_id??result.id);}
   const fresh=await currentStampIssueContext(db,row.card_id,friendId,accountId);
   await stampWriteBatch(db,[memberGuard(db,fresh,qrGuard.sql,qrGuard.args),consume(prior.id),stampCasGuard(db,'changes()=1')]);
  }
  return success(db,row,friendId,prior,true);
 }
 if(!await db.prepare(`SELECT 1 WHERE ${period.sql}`).bind(...period.args).first())return limited(db,row,friendId,ctx,s,at,!!visit);
 let amount=row.amount??0;
 if(visit&&s.mode==='amount'){const checkout=await db.prepare("SELECT amount FROM visit_stamp_checkouts WHERE kind='restaurant' AND visit_id=?").bind(visit.id).first<{amount:number}>();if(!checkout)throw new StampError('この来店は会計の記録待ちです',409);amount=checkout.amount;}
 else if(!visit&&s.mode==='amount'&&row.amount===null&&row.kind==='storefront')throw new StampError('金額型は会計の金額を指定した店員QRで押してください',409);
 const counted=await db.prepare(`SELECT 1 FROM visit_stamp_entries e WHERE ${scope.sql} AND (e.kind IN('visit','paper') OR (e.kind='restore' AND e.visit_key IS NOT NULL)) AND e.delta>0 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id) LIMIT 1`).bind(...scope.args).first();
 const tags=(await db.prepare('SELECT t.name FROM tags t JOIN friend_tags ft ON ft.tag_id=t.id WHERE ft.friend_id=?').bind(friendId).all<{name:string}>()).results.map(t=>t.name);
 const count=calculateVisitStamps(s,amount,at,!(counted||ctx.member.erased_visit_proof),tags,visit?undefined:row.base_count);
 const guard:StampWriteGuard={sql:`(${qrGuard.sql}) AND (${period.sql})`,args:[...qrGuard.args,...period.args],acceptedStatements:entry=>row.kind==='staff'?[consume(entry),stampCasGuard(db,'changes()=1')]:[]};
 const result=await acceptStampAward(db,ctx,{notify:true,cardId:row.card_id,friendId,accountId,count,reason:row.kind==='storefront'?'店頭のQR':'店員のQR',actorId:row.kind==='staff'?row.issued_by:null,requestId:key,kind:'visit',visitKey,at},guard);
 if(result.status==='pending')throw pendingOperationError('押印を処理中です。同じQRでもう一度確認してください',result.parent_operation_id??result.id);
 const e=await db.prepare('SELECT id,delta,occurred_at FROM visit_stamp_entries WHERE id=?').bind(result.source_entry_id).first<Receipt>();
 if(!e)throw new StampError('押印を確認できません。読み直してください',409);return success(db,row,friendId,e);
}
