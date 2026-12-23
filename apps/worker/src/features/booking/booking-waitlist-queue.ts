import {noticeQueueOrderSql} from '../../services/notice-queue-cursor.js';
/** 配席の対象ではない招待済みの行だけを記録し、フォローの送信用の借りは取らない。 */
export async function noteManagedWaitlistInspection(db:D1Database,id:string,now:string){
 await db.prepare(`UPDATE rt_seat_waitlist SET last_processed_at=? WHERE id=? AND status='invited' AND notified_at IS NULL AND julianday(hold_expires_at)>julianday(?)`).bind(now,id,now).run();
}
export function waitlistQueueOrderSql(partition:string,scoped:boolean){
 const progress="MAX(COALESCE(julianday(w.last_processed_at),0),COALESCE(julianday(w.notification_claim_until),0),COALESCE(julianday(w.created_at),0))";
 return noticeQueueOrderSql(partition,progress,'w.id',scoped);
}
