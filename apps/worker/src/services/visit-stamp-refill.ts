import type {VisitStampSettings} from '@line-crm/shared';
import {rawStampCard} from './visit-stamp-definition-read.js';
import type {StampIssue} from './visit-stamp-issues.js';

/**
 * 店の手入力の押印を先に入れる前のカード。同じ種類（ランク）で、ゴールを確定して閉じた後に
 * 押印の取消でマスが空いたものだけを古い順に返す。期限切れ・失効のカードは返さない。
 */
export async function stampRefillCandidates(db:D1Database,memberId:string,currentIssueId:string|null,now:number):Promise<string[]>{
 const rows=(await db.prepare(`SELECT i.id,i.expires_at FROM visit_stamp_issued_cards i WHERE i.member_id=? AND i.id IS NOT ? AND i.status='closed'
  AND i.goal_finalized_at IS NOT NULL AND i.progress<i.slot_count
  AND EXISTS(SELECT 1 FROM visit_stamp_issue_allocations r WHERE r.issued_card_id=i.id AND r.kind='reverse') ORDER BY i.ordinal LIMIT 8`)
  .bind(memberId,currentIssueId).all<{id:string;expires_at:string|null}>()).results;
 return rows.filter(r=>r.expires_at===null||Date.parse(r.expires_at)>now).map(r=>r.id);
}

/**
 * 前のカードへ入れてよい数。空いたマスのうち、まだ使っていない特典のマスまでに限る。
 * 使い終えた特典のマスだけを埋めてもお客さまに得が無いので、その分は今のカードへ回す。
 */
export async function stampRefillRoom(db:D1Database,issue:StampIssue,now:number):Promise<number>{
 if(issue.status!=='closed'||!issue.goal_finalized_at||issue.expires_at!==null&&Date.parse(issue.expires_at)<=now)return 0;
 const settings=JSON.parse((await rawStampCard(db,issue.card_id)).settings_json) as VisitStampSettings;
 const used=new Set((await db.prepare("SELECT stamps FROM visit_stamp_redemptions WHERE issued_card_id=? AND status='used'").bind(issue.id).all<{stamps:number}>()).results.map(r=>r.stamps));
 const open=settings.rewards.map(r=>r.stamps).filter(n=>n>issue.progress&&n<=issue.slot_count&&!used.has(n));
 return open.length?Math.max(...open)-issue.progress:0;
}
