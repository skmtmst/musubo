import { tenantPurgePermissionCondition, musuboContractLiveCondition } from '@line-crm/db';
import type {Env} from '../worker-env.js';
import {enqueueHqMediaCleanup,runHqMediaCleanupJob,tenantPurgeDue,purgeDueParams} from './hq-media-cleanup.js';
import {purgeInvocationBudget,type HqMediaInvocation} from './hq-media-invocation.js';

/** 専用tickで1件だけ進める。新規発見と再試行を交互に優先する。 */
export async function runHqMediaMaintenance(env:Pick<Env['Bindings'],'DB'|'IMAGES'> & {TENANT_PERSONAL_DATA_PURGE_ENABLED?:string},options:{now?:Date;limit?:number;invocation?:HqMediaInvocation}={}){
  const now=options.now??new Date(),iso=now.toISOString();
  const budget=options.invocation??purgeInvocationBudget(env.DB,'paid'),db=budget.db;
  const bucket=options.invocation?env.IMAGES:budget.bucket(env.IMAGES);
  const due=()=>db.prepare(`SELECT id FROM hq_media_cleanup_jobs WHERE state IN('pending','scanning','deleting') AND julianday(next_attempt_at)<=julianday(?)
    AND(lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?))
    AND NOT(${tenantPurgeDue.replace('t.id=?','t.id=hq_media_cleanup_jobs.tenant_id')})
    AND EXISTS(SELECT 1 FROM tenants permission_t WHERE permission_t.id=hq_media_cleanup_jobs.tenant_id AND ${tenantPurgePermissionCondition('permission_t',env.TENANT_PERSONAL_DATA_PURGE_ENABLED==='true')} AND NOT (EXISTS(SELECT 1 FROM musubo_tenant_billing maintenance_ended WHERE maintenance_ended.tenant_id=permission_t.id AND maintenance_ended.status='ended') AND ${musuboContractLiveCondition('permission_t')}))
    ORDER BY CASE WHEN state='deleting' THEN 0 WHEN state='scanning' THEN 1 ELSE 2 END,next_attempt_at,created_at,id LIMIT 1`).bind(iso,new Date().toISOString(),...purgeDueParams(now)).first<{id:string}>();
  const missing=(kind:string,subject:string)=>`NOT EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE j.kind='${kind}' AND j.subject_id=${subject} AND j.state<>'canceled')`;
  const discover=async()=>{
    const row=await db.prepare(`SELECT * FROM(
      SELECT h.id,h.media_id,h.tenant_id,'media' AS kind,m.r2_key,t.deleted_at AS due FROM hq_media_trash t JOIN hq_media h ON h.id=t.hq_media_id JOIN media m ON m.id=h.media_id
      WHERE julianday(t.deleted_at)<=julianday(?)-30 AND instr(m.r2_key,'private/hq-media/'||h.tenant_id||'/')=1 AND ${missing('media','h.id')}
      UNION ALL SELECT v.id,v.media_id,h.tenant_id,'version',v.r2_key,v.created_at FROM media_versions v JOIN media m ON m.id=v.media_id JOIN hq_media h ON h.media_id=m.id
      WHERE v.r2_key<>m.r2_key AND julianday(v.created_at)<=julianday(?)-90 AND instr(v.r2_key,'private/hq-media/'||h.tenant_id||'/')=1 AND ${missing('version','v.id')}
      UNION ALL SELECT r.id,'reservation:'||r.id,r.tenant_id,'reservation',r.r2_key,r.expires_at FROM hq_media_storage_reservations r
      WHERE julianday(r.expires_at)<=julianday(?)-1 AND instr(r.r2_key,'private/hq-media/'||r.tenant_id||'/')=1
        AND (r.last_error IS NULL OR r.last_error='PURGE_DEFERRED') AND ${missing('reservation','r.id')}
    ) candidates WHERE NOT(${tenantPurgeDue.replace('t.id=?','t.id=candidates.tenant_id')})
      AND EXISTS(SELECT 1 FROM tenants permission_t WHERE permission_t.id=candidates.tenant_id AND ${tenantPurgePermissionCondition('permission_t',env.TENANT_PERSONAL_DATA_PURGE_ENABLED==='true')} AND NOT (EXISTS(SELECT 1 FROM musubo_tenant_billing maintenance_ended WHERE maintenance_ended.tenant_id=permission_t.id AND maintenance_ended.status='ended') AND ${musuboContractLiveCondition('permission_t')}))
    ORDER BY due,id LIMIT 1`).bind(iso,iso,iso,...purgeDueParams(now)).first<{id:string;media_id:string;tenant_id:string;kind:'media'|'version'|'reservation';r2_key:string}>();
    if(!row)return null;
    const id=await enqueueHqMediaCleanup(db,{tenantId:row.tenant_id,mediaId:row.media_id,kind:row.kind,subjectId:row.id,keys:[row.r2_key]});
    // 新しい予約ジョブは24h待つ。今回の実行枠は期限済みの仕事へ渡す。
    return row.kind==='reservation'?await due():{id};
  };
  const newFirst=Math.floor(now.getTime()/300_000)%2===0;
  const row=newFirst?await discover()??await due():await due()??await discover();
  const result={done:0,held:0,failed:0,continued:0};
  if(row && budget.remaining>12)result[await runHqMediaCleanupJob(db,bucket,row.id,now,budget,env.TENANT_PERSONAL_DATA_PURGE_ENABLED==='true')]++;
  return result;
}
