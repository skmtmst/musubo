import { activeTenantLineAccountSql, accountFeatureOffExclusionSql } from '@line-crm/db';
import { featureJobCanRun } from '../../services/feature-enforcement.js';
import { queueBookingOperation } from './booking-operation-runs.js';
import { assertChanged } from './booking-series.js';
import { buildConfirmationReminderSchedule, getReminderTiming } from './booking-confirm.js';
import { runBookingGoogleSync, enqueueCalendarDeleteOperation, runCalendarDeleteOperation, removeBookingFromGoogle } from './booking-calendar-sync.js';
import { notifyForBooking } from './booking-notification.js';
import { reconcileV6ToStartsAt, rescheduleByTrigger, cancelByTrigger } from '../../services/reminder-trigger.js';
import type { GoogleServiceAccountCredentials } from '../../services/google-service-account.js';

/** 予約UPDATEの直後に置く。成功した回だけ後処理を永続化する。 */
export async function seriesChangeStatements(db:D1Database, bookingId:string, account:string, version:number, start:string, action:'changed'|'cancelled') {
  const row=await db.prepare('SELECT starts_at FROM bookings WHERE id=? AND line_account_id=?').bind(bookingId,account).first<{starts_at:string}>();
  const id=crypto.randomUUID();
  const out=[db.prepare(`INSERT INTO booking_operation_runs(id,booking_id,line_account_id,kind,status,idempotency_key,result_json)
    SELECT ?,?,?,'automation','queued',?,? WHERE changes()=1`)
    .bind(id,bookingId,account,bookingId+':series-effects:v'+version,JSON.stringify({workflow:'series',action,version,oldStartsAt:row?.starts_at}))];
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
export async function recoverSeriesBookingEffects(db:D1Database, credentials:GoogleServiceAccountCredentials={}, accountId?:string) {
  const jobs=await db.prepare(`SELECT op.id,op.booking_id,op.result_json,b.line_account_id,b.friend_id,b.starts_at,b.status,b.lock_version,b.notification_policy_snapshot
    FROM booking_operation_runs op JOIN bookings b ON b.id=op.booking_id
    WHERE op.status IN('queued','retry_wait') AND json_extract(op.result_json,'$.workflow')='series'
      AND op.line_account_id=b.line_account_id
      AND ${activeTenantLineAccountSql('b.line_account_id')}
      AND NOT ${accountFeatureOffExclusionSql('b.line_account_id','booking')}
      ${accountId ? 'AND b.line_account_id=?' : ''}
      AND (op.opened_at IS NULL OR op.opened_at<?)
      AND (op.scheduled_at IS NULL OR op.scheduled_at<=?)
      ORDER BY op.updated_at,op.id LIMIT 200`)
    .bind(...(accountId?[accountId]:[]),new Date(Date.now()-600000).toISOString(),new Date().toISOString())
    .all<{notification_policy_snapshot:string;id:string;booking_id:string;result_json:string;line_account_id:string;friend_id:string|null;starts_at:string;status:string;lock_version:number}>();
  for(const job of jobs.results){
    if(!await featureJobCanRun(db,{accountId:job.line_account_id,featureId:'booking',job:'series booking effects'}))continue;
    const now=new Date().toISOString();
    const claim=await db.prepare("UPDATE booking_operation_runs SET opened_at=? WHERE id=? AND status IN('queued','retry_wait') AND (opened_at IS NULL OR opened_at<?)")
      .bind(now,job.id,new Date(Date.now()-600000).toISOString()).run();
    if(!claim.meta.changes)continue;
    let notificationId:string|undefined;
    try {
      const {action,version,oldStartsAt}=JSON.parse(job.result_json);
      if(job.lock_version===version){
        if(action==='cancelled'){
          await cancelByTrigger(db,{triggerType:'booking',sourceId:job.booking_id,sourceEventId:job.booking_id,friendId:job.friend_id,startsAtIso:job.starts_at,lineAccountId:job.line_account_id,cancelReason:'series_cancelled'});
          await enqueueCalendarDeleteOperation(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id});
          const result=await runCalendarDeleteOperation(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id,remove:()=>removeBookingFromGoogle(db,credentials,job.booking_id)});
          if(result==='retry_wait')throw new Error('calendar_pending');
        }else{
          if(job.friend_id){
            const policy=JSON.parse(job.notification_policy_snapshot??'{}');
            if(policy.day_before!==false||policy.hours_before!==false){
              if(oldStartsAt && oldStartsAt!==job.starts_at)await rescheduleByTrigger(db,{triggerType:'booking',sourceId:job.booking_id,sourceEventId:job.booking_id,friendId:job.friend_id,oldStartsAtIso:oldStartsAt,newStartsAtIso:job.starts_at,lineAccountId:job.line_account_id});
              await reconcileV6ToStartsAt(db,{triggerType:'booking',sourceId:job.booking_id,sourceEventId:job.booking_id,friendId:job.friend_id,startsAtIso:job.starts_at});
            }
          }
          if(await runBookingGoogleSync(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id,credentials})==='retry_wait')throw new Error('calendar_pending');
          if(job.friend_id && job.status==='confirmed' && ![false,0].includes(JSON.parse(job.notification_policy_snapshot??'{}').send_line_change)){
            notificationId=await queueBookingOperation(db,{bookingId:job.booking_id,lineAccountId:job.line_account_id,kind:'confirmation_line',idempotencyKey:job.id+':line',result:{notificationKind:'changed'}});
            await notifyForBooking(db,job.booking_id,'changed',notificationId,notificationId);
          }
        }
      }
      await db.prepare("UPDATE booking_operation_runs SET status='succeeded',completed_at=?,opened_at=NULL WHERE id=?").bind(now,job.id).run();
    }catch(error){
      const notification=notificationId ? await db.prepare('SELECT status,error_code FROM booking_operation_runs WHERE id=?').bind(notificationId).first<{status:string;error_code:string|null}>() : null;
      const stopped=error instanceof Error && error.message==='notification_stopped';
      const unknown=error instanceof Error && error.message==='delivery_unknown';
      if(notificationId && stopped)await db.prepare("UPDATE booking_operation_runs SET status='skipped',error_code='notification_stopped',completed_at=? WHERE id=? AND status IN('queued','retry_wait')").bind(now,notificationId).run();
      const terminal=stopped || unknown || notification && (['permanent_failed','cancelled','skipped'].includes(notification.status)||notification.error_code==='delivery_unknown');
      await db.prepare("UPDATE booking_operation_runs SET status=?,opened_at=NULL,error_code='series_effect_failed',updated_at=?,scheduled_at=? WHERE id=?")
        .bind(terminal?'permanent_failed':'retry_wait',now,new Date(Date.now()+60000).toISOString(),job.id).run();
    }
  }
}
