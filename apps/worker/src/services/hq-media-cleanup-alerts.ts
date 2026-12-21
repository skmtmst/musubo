import {reportHarnessErrorToSlack} from './codex-slack-relay.js';
import type {Env} from '../worker-env.js';
import type {HqCleanupJob} from './hq-media-cleanup-types.js';

/** 例外本文・顧客の本文・URLは通知台帳へ入れない。 */
export async function queueHqMediaCleanupAlert(db:D1Database,job:HqCleanupJob,reason:string,holds:number,failures:number){
  const code=/^[A-Z_]{1,64}$/.test(reason)?reason:'CLEANUP_UNKNOWN_ERROR';
  await db.prepare('INSERT INTO hq_media_cleanup_alerts(id,job_id,reason_code,hold_count,failure_count,incident_id) VALUES(?,?,?,?,?,?)')
    .bind(crypto.randomUUID(),job.id,code,holds,failures,crypto.randomUUID()).run();
  await db.prepare('UPDATE hq_media_cleanup_jobs SET alert_count=alert_count+1 WHERE id=?').bind(job.id).run();
}

/** 通知だけの起動で既存のエラー報告/要対応の経路へ流す。 */
export async function reportOneHqMediaCleanupAlert(env:Pick<Env['Bindings'],'DB'|'SLACK_BOT_TOKEN'|'SLACK_ERROR_CHANNEL_ID'|'SLACK_TASK_CHANNEL_ID'>){
  const row=await env.DB.prepare('SELECT id,incident_id,reason_code,failure_count,hold_count FROM hq_media_cleanup_alerts WHERE reported_at IS NULL ORDER BY created_at,id LIMIT 1')
    .first<{id:string;incident_id:string;reason_code:string;failure_count:number;hold_count:number}>();
  if(!row)return false;
  const message=row.failure_count>=3 || row.hold_count>=10?'hq_media_cleanup_manual_review':row.failure_count>0?'hq_media_cleanup_after_delete_failed':'hq_media_cleanup_held';
  let sent=false,requests=0;
  try{
    sent=await reportHarnessErrorToSlack(env,{source:'worker',path:'/api/hq/media/cleanup',message,incidentId:row.incident_id,cleanup:{reason:row.reason_code,holds:row.hold_count,failures:row.failure_count}},async(...args)=>{
      if(requests++>=20)throw new Error('HQ_MEDIA_NOTIFICATION_BUDGET');
      return fetch(...args);
    });
  }catch { /* 台帳を残し、次の専用tickで再送する。自由文は記録しない。 */ }
  if(sent)await env.DB.prepare('UPDATE hq_media_cleanup_alerts SET reported_at=? WHERE id=?').bind(new Date().toISOString(),row.id).run();
  return true;
}

export async function pruneHqMediaCleanupJobs(db:D1Database,now=new Date(),maximum=25){
  return db.prepare(`DELETE FROM hq_media_cleanup_jobs WHERE id IN(SELECT j.id FROM hq_media_cleanup_jobs j
    WHERE j.state IN('done','canceled') AND julianday(COALESCE(j.finished_at,j.created_at))<julianday(?)-30
    AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_alerts a WHERE a.job_id=j.id AND a.reported_at IS NULL)
    ORDER BY COALESCE(j.finished_at,j.created_at),j.id LIMIT ?)`).bind(now.toISOString(),Math.max(1,Math.min(25,maximum))).run();
}
