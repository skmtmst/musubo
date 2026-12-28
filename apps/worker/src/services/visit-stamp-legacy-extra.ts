import {assertStampCorrectionAllowed,erasedStampFriendMatches,stampCorrectionAllowed} from './visit-stamp-erased-friends.js';
import {StampError,pendingOperationError,stampId} from './visit-stamp-rules.js';
import {stampIssueContext,currentStampIssueContext} from './visit-stamp-issues.js';
import {acceptStampAward,milestoneStampWallet} from './visit-stamp-awards.js';
import {stampCasGuard} from './visit-stamp-members.js';
import {latestStampCard} from './visit-stamp-definition-read.js';
export interface LegacyStampCorrectionInput {cardId:string;friendId:string;accountId:string;refundEntryId:string;count:number;reason:string;actorId:string}
/** 旧特典の使用取消で返った分だけ、元の返却1件につき明示した1回を移す。 */
export async function transferLegacyStampCorrection(db:D1Database,input:LegacyStampCorrectionInput){
 stampId(input.refundEntryId);if(!Number.isSafeInteger(input.count)||input.count<1||input.count>10000||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)throw new StampError('移す個数と理由を確認してください');
 let old=await stampIssueContext(db,input.cardId,input.friendId,input.accountId);
 if(!old.member.legacy_closed_at){
  const live=await latestStampCard(db,input.cardId);
  if(live.reward_rule==='milestone'&&live.active){await milestoneStampWallet(db,input.cardId,input.friendId,input.accountId);old=await stampIssueContext(db,input.cardId,input.friendId,input.accountId);}
 }
 const source=await db.prepare(`SELECT e.id,e.card_id,e.friend_id,e.delta,original.friend_id original_friend_id FROM visit_stamp_entries e JOIN visit_stamp_entries original ON original.id=e.original_id
 JOIN visit_stamp_redemptions r ON original.idempotency_key='redeem:'||r.id AND original.card_id=r.card_id AND original.friend_id=r.friend_id
 WHERE e.id=? AND e.card_id IN(SELECT id FROM visit_stamp_cards WHERE COALESCE(series_id,id)=?) AND (e.friend_id=? OR ${erasedStampFriendMatches('?','e.friend_id','e.card_id','any')}) AND e.kind='reverse' AND e.delta>0
 AND original.kind='redeem' AND r.issued_card_id IS NULL AND r.status='cancelled'`).bind(input.refundEntryId,old.member.series_id,old.member.friend_id,old.member.erased_friend_ids_json??'[]').first<{id:string;card_id:string;friend_id:string;delta:number;original_friend_id:string}>();
 if(!source)throw new StampError('旧特典の使用取消で返った個数を確認してください',409);
 await assertStampCorrectionAllowed(db,source);
 await assertStampCorrectionAllowed(db,{card_id:source.card_id,friend_id:source.original_friend_id});
 if(input.count>source.delta)throw new StampError('旧特典の使用取消で返った個数を確認してください',409);
 const accepted=()=>db.prepare('SELECT id FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND legacy_refund_entry_id=?').bind(old.member.program_id,old.member.holder_key,source.id).first<{id:string}>();
 const unexpired=async()=>{
  const wallet=await db.prepare('SELECT expires_at FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(source.card_id,old.member.friend_id).first<{expires_at:string|null}>();
  if(!wallet)throw new StampError('旧カードの状態が変わりました。読み直してください',409);
  if(wallet.expires_at!==null){
   if(!Number.isFinite(Date.parse(wallet.expires_at)))throw new StampError('旧カードの期限を確認できません',409,[],'legacy_correction_expiry_unknown');
   if(Date.parse(wallet.expires_at)<=Date.now())throw new StampError('期限が切れているため移せません',409,[],'legacy_correction_expired');
  }
 };
 if(!await accepted())await unexpired();
 if(!old.member.legacy_closed_at)throw new StampError('旧カードの終了後に訂正分を移せます',409);

 const root=await db.prepare(`SELECT id FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=? AND status='completed'`).bind(old.member.program_id,old.member.holder_key,'@legacy-transfer:'+old.member.series_id).first<{id:string}>();if(!root)throw new StampError('最初の引継を先に完了してください',409);
 const reserveSql=`COALESCE((SELECT SUM(COALESCE(a.source_delta,a.delta)) FROM visit_stamp_issue_allocations a JOIN visit_stamp_award_operations o ON o.id=a.operation_id WHERE (o.id=? OR o.legacy_transfer_operation_id=?) AND a.legacy_extra_operation_id IS NULL),0)`;
 const allowedRefund=stampCorrectionAllowed(source),allowedOriginal=stampCorrectionAllowed({card_id:source.card_id,friend_id:source.original_friend_id});
 const available=`EXISTS(SELECT 1 FROM visit_stamp_wallets w WHERE w.card_id=? AND w.friend_id=? AND w.balance-(${reserveSql})>=? AND (w.expires_at IS NULL OR julianday(w.expires_at)>julianday('now'))) AND ${allowedRefund.sql} AND ${allowedOriginal.sql}`;
 const args=[source.card_id,old.member.friend_id,root.id,root.id,input.count,...allowedRefund.args,...allowedOriginal.args];
 const ctx=await currentStampIssueContext(db,input.cardId,input.friendId,input.accountId);
 let operation:Awaited<ReturnType<typeof acceptStampAward>>;
 try{operation=await acceptStampAward(db,ctx,{cardId:input.cardId,friendId:input.friendId,accountId:input.accountId,count:input.count,reason:input.reason.trim(),actorId:input.actorId,requestId:'@legacy-extra:'+source.id,kind:'manual'},
 {sql:available,args,acceptedStatements:()=>[
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,occurred_at) VALUES(?,?,?,?,'redeem',-?,?,? ,?,datetime('now'))`).bind(crypto.randomUUID(),source.card_id,old.member.friend_id,input.accountId,input.count,input.actorId,'訂正分を今のカードへ移行','extra-debit:'+source.id),stampCasGuard(db,'changes()=1')]},false,true,undefined,{refundEntryId:source.id,rootId:root.id,sourceMemberId:old.member.id,legacyCardId:source.card_id});}catch(error){if(error instanceof StampError&&error.status===409&&!await accepted())await unexpired();throw error;}
 if(operation.status==='pending')throw pendingOperationError('訂正分を移しています。同じ依頼で確認してください',operation.parent_operation_id??operation.id);
 return milestoneStampWallet(db,input.cardId,input.friendId,input.accountId);
}
