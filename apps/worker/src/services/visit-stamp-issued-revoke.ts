import {StampError,stampId} from './visit-stamp-rules.js';
import {stampIssueContext,assertNoStampOperation,memberGuard,type StampIssue} from './visit-stamp-issues.js';
import {latestStampCard} from './visit-stamp-definition-read.js';
import {stampCasGuard,stampWriteBatch} from './visit-stamp-members.js';
export interface StampRevokeInput {cardId:string;friendId:string;accountId:string;actorId:string;requestId:string;issuedCardId?:string}
/** 失効対象は1枚。台帳の獲得数や別の発行カードの押印を減らさない。 */
export async function revokeIssuedStamp(db:D1Database,input:StampRevokeInput){
 if(!input.issuedCardId)throw new StampError('画面を読み直して失効するカードを選んでください',409);
 stampId(input.requestId);const ctx=await stampIssueContext(db,input.cardId,input.friendId,input.accountId);await assertNoStampOperation(db,ctx);
 const issue=await db.prepare('SELECT * FROM visit_stamp_issued_cards WHERE id=? AND member_id=?').bind(stampId(input.issuedCardId),ctx.member.id).first<StampIssue>();
 if(!issue)throw new StampError('カードが見つかりません',404);
 const key='revoke:'+input.requestId,prior=await db.prepare('SELECT payload_json FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?').bind(ctx.member.program_id,ctx.member.holder_key,key).first<{payload_json:string}>();
 if(prior){const p=JSON.parse(prior.payload_json) as {issuedCardId:string;accountId:string;revoked:number};if(p.issuedCardId!==issue.id||p.accountId!==input.accountId)throw new StampError('同じ失効の依頼で対象が変わっています',409);return {cardId:ctx.member.series_id,friendId:ctx.member.friend_id!,revoked:p.revoked,issuedCardId:issue.id};}
 const entryId=crypto.randomUUID(),payload=JSON.stringify({issuedCardId:issue.id,accountId:input.accountId,revoked:issue.progress});
 if(issue.status==='revoked'||issue.status==='expired')throw new StampError('このカードは失効済みです',409);
 const live=await latestStampCard(db,issue.card_id),now=new Date().toISOString();
 await stampWriteBatch(db,[memberGuard(db,ctx,`NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND status='pending')`,[ctx.member.program_id,ctx.member.holder_key]),
 stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_issued_cards WHERE id=? AND revision=?) AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND is_current=1 AND version=?)',[issue.id,issue.revision,live.id,live.version]),
 db.prepare(`INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,actor_id,reason,idempotency_key,visit_key,occurred_at) VALUES(?,?,?,?,'expire',0,?,'店がこのカードを失効させました',?,?,?)`).bind(entryId,issue.card_id,ctx.member.friend_id,input.accountId,input.actorId,key,'issued:'+issue.id,now),
 db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,source_entry_id,status,total_delta,applied_delta,completed_at)
 VALUES(?,?,?,?,?,?,?,?,'completed',0,0,?)`).bind(crypto.randomUUID(),ctx.member.tenant_id,ctx.member.program_id,ctx.member.holder_key,key,payload,payload,entryId,now),
 db.prepare("UPDATE visit_stamp_issued_cards SET status='revoked',closed_at=COALESCE(closed_at,?),revision=revision+1 WHERE id=? AND revision=?").bind(now,issue.id,issue.revision),
 db.prepare("UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=? WHERE issued_card_id=? AND status='offered'").bind(now,issue.id),
 db.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=? AND revision=?').bind(ctx.member.id,ctx.member.revision)]);
 return {cardId:ctx.member.series_id,friendId:ctx.member.friend_id!,revoked:issue.progress,issuedCardId:issue.id};
}
