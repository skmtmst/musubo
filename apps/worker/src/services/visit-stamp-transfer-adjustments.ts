import {erasedStampFriendMatches,stampCorrectionAllowed} from './visit-stamp-erased-friends.js';
import {correctGroupTransfersOf} from './visit-stamp-group-correction.js';
import {stampPlanJson} from './visit-stamp-plan-codec.js';
import {completeStampInverseEntry} from './visit-stamp-inverse-plan.js';
import {stampCasGuard,stampWriteBatch} from './visit-stamp-members.js';
import {stampCorrectionContext,currentStampIssueContext,stampEntryCaller,memberGuard,assertNoStampOperation} from './visit-stamp-issues.js';
import {stampSeriesId,rawStampCard} from './visit-stamp-definition-read.js';
import {StampError,pendingOperationError} from './visit-stamp-rules.js';
interface LegacySource {card_id:string;friend_id:string;line_account_id:string;kind:string;delta:number}
async function legacyTransferState(db:D1Database,source:LegacySource,ledgerDelta:number,capDelta=0){
 if(source.kind==='redeem')return null;
 const card=await rawStampCard(db,source.card_id);if(card.reward_rule!=='balance')return null;
 const frozen=await db.prepare(`SELECT 1 FROM visit_stamp_series_members WHERE series_id=? AND (friend_id=? OR ${erasedStampFriendMatches('erased_friend_ids_json','?','?')}) AND legacy_closed_at IS NOT NULL`).bind(stampSeriesId(card),source.friend_id,source.friend_id,source.card_id).first();if(!frozen)return null;
 const targetContext=await stampCorrectionContext(db,source),ctx=targetContext?.ctx??await currentStampIssueContext(db,source.card_id,await stampEntryCaller(db,source.friend_id,source.line_account_id),source.line_account_id);
 const old=await db.prepare(`SELECT id,legacy_transfer_balance,legacy_adjustment_delta,legacy_closed_at FROM visit_stamp_series_members WHERE series_id=? AND holder_key=?`).bind(stampSeriesId(card),ctx.member.holder_key).first<{id:string;legacy_transfer_balance:number;legacy_adjustment_delta:number;legacy_closed_at:string|null}>();
 if(!old?.legacy_closed_at)return null;
 const root=await db.prepare(`SELECT id,status FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=? AND status IN('pending','completed')`).bind(ctx.member.program_id,ctx.member.holder_key,'@legacy-transfer:'+stampSeriesId(card)).first<{id:string;status:string}>();
 // 移している途中は、移す数がまだ決まっていない。旧カードにも書かず、移し終わった後の同じ依頼で調整する。
 if(root?.status==='pending')throw pendingOperationError('引継を処理中です。移し終わった後にもう一度確認してください',root.id);
 if(!root)return null;
 const net=await db.prepare(`SELECT COALESCE(SUM(COALESCE(a.source_delta,a.delta)),0) n FROM visit_stamp_issue_allocations a WHERE operation_id IN
 (SELECT id FROM visit_stamp_award_operations WHERE id=? UNION ALL SELECT id FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=?)`).bind(root.id,root.id).first<{n:number}>();
 const extras=await db.prepare(`SELECT COALESCE(SUM(json_extract(payload_json,'$.count')),0) n FROM visit_stamp_award_operations WHERE legacy_transfer_operation_id=? AND legacy_refund_entry_id IS NOT NULL AND status='completed'`).bind(root.id).first<{n:number}>();
 const cap=old.legacy_transfer_balance+(extras?.n??0)+capDelta;
 const target=Math.min(cap,Math.max(0,cap+old.legacy_adjustment_delta+ledgerDelta)),difference=target-(net?.n??0);
 return {card,ctx,old,root,difference,capDelta};
}
export async function legacyTransferAdjustment(db:D1Database,source:LegacySource,nextEntryId:string,ledgerDelta:number,actorId:string,reason:string){
 const state=await legacyTransferState(db,source,ledgerDelta);if(!state)return [];
 const {card,ctx,old,root,difference}=state;
 if(difference>0)throw new StampError('引継分の復元を確認してください',409);
 const operation=crypto.randomUUID(),payload=JSON.stringify({kind:'legacy_transfer_adjustment',legacyTransferOperationId:root.id,legacyCardId:source.card_id,reason}),at=new Date().toISOString();
 const plan={memberId:ctx.member.id,cards:{},at,accountId:source.line_account_id,receipt:false,legacyTransfer:false,part:0,reverseFamilyRootId:root.id,reverseActorId:actorId,reverseReason:reason};
 const statements:D1PreparedStatement[]=[memberGuard(db,ctx,`NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')`,[ctx.member.program_id,ctx.member.holder_key]),
 db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,status,total_delta,applied_delta,legacy_transfer_operation_id,allocation_plan_json)
 VALUES(?,?,?,?,?,?,?,?,?, ?,0,?,?)`).bind(operation,card.tenant_id,ctx.member.program_id,ctx.member.holder_key,'legacy-adjust:'+nextEntryId,payload,payload,nextEntryId,difference===0?'completed':'pending',difference,root.id,stampPlanJson(plan))];
 statements.push(db.prepare('UPDATE visit_stamp_series_members SET legacy_adjustment_delta=legacy_adjustment_delta+? WHERE id=?').bind(ledgerDelta,old.id),
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision));
 return statements;
}

/**
 * 引継が済んだ旧カードの取消を戻す時の、今のカードへ届ける差。
 * 旧カードを閉じる前の取消（引継の数に入っていない分）は、取り消していなければ引継で今のカードへ移っていたので、上限を戻す数だけ広げる（capDelta）。
 * 期限切れで閉じた旧カードは、取り消していなくても消えていた分なので広げない。閉じた後の取消は引継の調整で減らした分を上限まで戻す。
 */
export async function legacyTransferRestoration(db:D1Database,source:LegacySource&{id:string},ledgerDelta:number){
 // 閉じる前の取消は、調整（閉じた後の増減）には足さず上限だけを広げる。両方に足すと閉じた後の減りが消える。
 const beforeClose=await legacyReverseBeforeClose(db,source);
 const state=await legacyTransferState(db,source,beforeClose?0:ledgerDelta,beforeClose?ledgerDelta:0);if(!state)return null;
 if(state.difference<0)throw new StampError('引継分の訂正状態を確認してください',409);
 return state;
}

/** 取消の行が旧カードを閉じる前のもの（引継の調整を作っていない）で、期限切れで閉じたのではない時 true。 */
async function legacyReverseBeforeClose(db:D1Database,source:LegacySource&{id:string}){
 if(source.kind!=='reverse')return false;
 const card=await rawStampCard(db,source.card_id);if(card.reward_rule!=='balance')return false;
 if(await db.prepare('SELECT 1 FROM visit_stamp_award_operations WHERE operation_key=?').bind('legacy-adjust:'+source.id).first())return false;
 const expiredClose=await db.prepare(`SELECT 1 FROM visit_stamp_series_members m JOIN visit_stamp_wallets w ON w.card_id=? AND w.friend_id=m.friend_id
  WHERE m.series_id=? AND (m.friend_id=? OR ${erasedStampFriendMatches('m.erased_friend_ids_json','?','?')}) AND m.legacy_closed_at IS NOT NULL
  AND w.expires_at IS NOT NULL AND julianday(w.expires_at)<=julianday(m.legacy_closed_at)`).bind(source.card_id,stampSeriesId(card),source.friend_id,source.friend_id,source.card_id).first();
 return !expiredClose;
}

export async function transferredLegacyMember(db:D1Database,cardId:string,friendId:string){
 const card=await rawStampCard(db,cardId);return card.reward_rule==='balance'&&!!await db.prepare(`SELECT 1 FROM visit_stamp_series_members WHERE series_id=? AND (friend_id=? OR ${erasedStampFriendMatches('erased_friend_ids_json','?','?')}) AND legacy_closed_at IS NOT NULL`).bind(stampSeriesId(card),friendId,friendId,cardId).first();
}
/** 移行前の台帳も同じ来店キーで逆転し、移行した部分だけを併せて訂正する。 */
export async function reverseLegacyVisit(db:D1Database,id:string,guard:{sql:string;args:unknown[]}){
 const e=await db.prepare('SELECT * FROM visit_stamp_entries WHERE id=?').bind(id).first<LegacySource&{id:string;visit_key:string|null}>();
 if(!e||!['visit','restore'].includes(e.kind))return false;
 const card=await rawStampCard(db,e.card_id);if(card.reward_rule!=='balance')return false;
 if(await db.prepare('SELECT 1 FROM visit_stamp_entries WHERE original_id=?').bind(id).first())return true;
 const target=await stampCorrectionContext(db,e);
 const inverse=crypto.randomUUID(),ctx=target?.ctx??await currentStampIssueContext(db,e.card_id,await stampEntryCaller(db,e.friend_id,e.line_account_id),e.line_account_id);
 await assertNoStampOperation(db,ctx);
 const adjustments=await legacyTransferAdjustment(db,e,inverse,-e.delta,'auto','来店記録の取消');
 const allowed=stampCorrectionAllowed(e);
 const statements=[stampCasGuard(db,guard.sql,guard.args),stampCasGuard(db,allowed.sql,allowed.args),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,original_id,visit_key,occurred_at) VALUES(?,?,?,?,'reverse',?,'来店記録の取消',?,?,?,datetime('now'))`).bind(inverse,e.card_id,target?.friendId??e.friend_id,e.line_account_id,-e.delta,'reverse:'+id,id,e.visit_key),
 ...adjustments];
 if(!adjustments.length)statements.push(memberGuard(db,ctx),db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision));
 await stampWriteBatch(db,statements);await completeStampInverseEntry(db,inverse);await correctGroupTransfersOf(db,inverse);return true;
}
/**
 * reverseLegacyVisit と対になる戻し。引継の記録が無い旧カードの来店の取消を、旧カードの台帳へ1回だけ戻す。
 * 旧カード（残高の決まり）の来店・戻しの取消行だと確かめられた時だけ書き、書いた（またはすでに書いてある）なら true。
 * 確かめられない時は false を返し、呼ぶ側が理由つきで止める。期限は取消と同じく見ない。
 */
export async function restoreLegacyVisit(db:D1Database,id:string,guard:{sql:string;args:unknown[]}){
 const e=await db.prepare(`SELECT e.* FROM visit_stamp_entries e JOIN visit_stamp_entries original ON original.id=e.original_id AND original.card_id=e.card_id AND original.kind IN('visit','restore') AND original.delta>0
  WHERE e.id=? AND e.kind='reverse' AND e.delta<0`).bind(id).first<LegacySource&{id:string;visit_key:string|null}>();
 if(!e)return false;
 const card=await rawStampCard(db,e.card_id);if(card.reward_rule!=='balance')return false;
 if(await db.prepare('SELECT 1 FROM visit_stamp_entries WHERE original_id=?').bind(id).first())return true;
 const target=await stampCorrectionContext(db,e);
 const ctx=target?.ctx??await currentStampIssueContext(db,e.card_id,await stampEntryCaller(db,e.friend_id,e.line_account_id),e.line_account_id);
 await assertNoStampOperation(db,ctx);
 const allowed=stampCorrectionAllowed(e);
 await stampWriteBatch(db,[stampCasGuard(db,guard.sql,guard.args),stampCasGuard(db,allowed.sql,allowed.args),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,original_id,visit_key,occurred_at) VALUES(?,?,?,?,'restore',?,'来店記録の再確認',?,?,?,datetime('now'))`).bind(crypto.randomUUID(),e.card_id,target?.friendId??e.friend_id,e.line_account_id,-e.delta,'restore:'+id,id,e.visit_key),
 memberGuard(db,ctx),db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision)]);
 return true;
}
