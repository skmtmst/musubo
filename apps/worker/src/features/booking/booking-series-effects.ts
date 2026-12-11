import { assertChanged } from './booking-series.js';
import { buildConfirmationReminderSchedule, getReminderTiming } from './booking-confirm.js';
import { runBookingGoogleSync, enqueueCalendarDeleteOperation, runCalendarDeleteOperation, removeBookingFromGoogle } from './booking-calendar-sync.js';
import { notifyForBooking } from './booking-notification.js';
import { reconcileV6ToStartsAt, cancelByTrigger } from '../../services/reminder-trigger.js';
import type { GoogleServiceAccountCredentials } from '../../services/google-service-account.js';

/** 予約UPDATEの直後に置く。成功した回だけ後処理を永続化する。 */
export async function seriesChangeStatements(db:D1Database, bookingId:string, account:string, version:number, start:string, action:'changed'|'cancelled') {
  const id=crypto.randomUUID();
  const out=[db.prepare(`INSERT INTO booking_operation_runs(id,booking_id,line_account_id,kind,status,idempotency_key,result_json)
    SELECT ?,?,?,'automation','queued',?,? WHERE changes()=1`)
    .bind(id,bookingId,account,bookingId+':series-effects:v'+version,JSON.stringify({workflow:'series',action,version}))];
  if(action==='cancelled')out.push(assertChanged(db));
  const guard='EXISTS(SELECT 1 FROM booking_operation_runs WHERE id=?)';
  out.push(db.prepare(`UPDATE booking_reminders SET status='cancelled' WHERE booking_id=? AND status IN('pending','failed') AND ${guard}`).bind(bookingId,id));
  if(action==='changed'){
    const row=await db.prepare('SELECT friend_id,notification_policy_snapshot FROM bookings WHERE id=?').bind(bookingId).first<{friend_id:string|null;notification_policy_snapshot:string}>();
    const policy=JSON.parse(row?.notification_policy_snapshot??'{}');
    if(row?.friend_id){
      const timing=await getReminderTiming(db,account);
      for(const item of buildConfirmationReminderSchedule({startsAt:new Date(start),now:new Date(),...timing,kinds:{dayBefore:policy.day_before!==false,hoursBefore:policy.hours_before!==false}})){
        out.push(db.prepare(`INSERT INTO booking_reminders(id,booking_id,kind,scheduled_at) SELECT ?,?,?,? WHERE ${guard}`).bind(crypto.randomUUID(),bookingId,item.kind,item.scheduledAt,id));
      }
    }
  }
  return out;
}

/** 応答前に中断しても確定処理の定期回収から同じ台帳を拾う。 */
export async function recoverSeriesBookingEffects(db:D1Database, credentials:GoogleServiceAccountCredentials={}) {
  const jobs=await db.prepare(`SELECT op.id,op.booking_id,op.result_json,b.line_account_id,b.friend_id,b.starts_at,b.status,b.lock_version
    FROM booking_operation_runs op JOIN bookings b ON b.id=op.booking_id
    WHERE op.status IN('queued','retry_wait') AND json_extract(op.result_json,'$.workflow')='series' LIMIT 200`)
    .all<{id:string;booking_id:string;result_json:string;line_account_id:string;friend_id:string|null;starts_at:string;status:string;lock_version:number}>();
  for(const job of jobs.results){
    const now=new Date().toISOString();
    const claim=await db.prepare("UPDATE booking_operation_runs SET opened_at=? WHERE id=? AND status IN('queued','retry_wait') AND (opened_at IS NULL OR opened_at<?)")
      .bind(now,job.id,new Date(Date.now()-600000).toISOString()).run();
    if(!claim.meta.changes)continue;
    try {
      const {action,version}=JSON.parse(job.result_json);
      if(job.lock_version===version){
        if(action==='cancelled'){
          await cancelByTrigger(db,{triggerType:'booking',sourceId:job.booking_id,sourceEventId:job.booking_id,friendId:job.friend_id,startsAtIso:job.starts_at,lineAccountId:job.line_account_id,cancelReason:'series_cancelled'});
          await enqueueCalendarDeleteOperation(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id});
          const result=await runCalendarDeleteOperation(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id,remove:()=>removeBookingFromGoogle(db,credentials,job.booking_id)});
          if(result==='retry_wait')throw new Error('calendar_pending');
        }else{
          if(job.friend_id)await reconcileV6ToStartsAt(db,{triggerType:'booking',sourceId:job.booking_id,sourceEventId:job.booking_id,friendId:job.friend_id,startsAtIso:job.starts_at});
          if(await runBookingGoogleSync(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id,credentials})==='retry_wait')throw new Error('calendar_pending');
          if(job.friend_id)await notifyForBooking(db,job.booking_id,'changed',undefined,job.id);
        }
      }
      await db.prepare("UPDATE booking_operation_runs SET status='succeeded',completed_at=?,opened_at=NULL WHERE id=?").bind(now,job.id).run();
    }catch{
      await db.prepare("UPDATE booking_operation_runs SET status='retry_wait',opened_at=NULL,error_code='series_effect_failed' WHERE id=?").bind(job.id).run();
    }
  }
}
