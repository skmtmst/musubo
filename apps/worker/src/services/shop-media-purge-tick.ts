import {logger} from '@line-crm/shared/server';
import type {Env} from '../worker-env.js';
import {purgeInvocationBudget} from './hq-media-invocation.js';
import {assertShopMediaCoverage} from './shop-media-coverage.js';
import {runShopMediaMaintenance} from './shop-media-maintenance.js';
import {reportHarnessErrorToSlack} from './codex-slack-relay.js';
export function shopMediaPurgeEnabled(env:Pick<Env['Bindings'],'SHOP_MEDIA_PURGE_ENABLED'|'SHOP_MEDIA_PURGE_D1_PLAN'>){
 return env.SHOP_MEDIA_PURGE_ENABLED==='true' && ['free','paid'].includes(env.SHOP_MEDIA_PURGE_D1_PLAN??'');
}
export async function runShopMediaPurgeTick(env:Env['Bindings']){
 if(!shopMediaPurgeEnabled(env))return;
 if(!env.IMAGES)return;
 const notifications=!!(env.SLACK_BOT_TOKEN && env.SLACK_ERROR_CHANNEL_ID && env.SLACK_TASK_CHANNEL_ID);
 const budget=purgeInvocationBudget(env.DB,env.SHOP_MEDIA_PURGE_D1_PLAN==='paid'?'paid':'free'),db=budget.db;
 try{
  await assertShopMediaCoverage(db);
  if(!notifications){
   const pending=await db.prepare("SELECT id FROM shop_media_cleanup_jobs WHERE state='deleting' ORDER BY next_attempt_at,id LIMIT 1").first<{id:string}>();
   if(pending){const {runShopMediaCleanup}=await import('./shop-media-cleanup.js');await runShopMediaCleanup(db,budget.bucket(env.IMAGES),pending.id,new Date(),budget);}
   return;
  }
  // 通知処理は削除処理の進捗を妨げない。
  await runShopMediaMaintenance(db,budget.bucket(env.IMAGES),budget);
  if(budget.remaining<3)return;
  const alert=await db.prepare('SELECT id,job_id,reason_code FROM shop_media_cleanup_alerts WHERE reported_at IS NULL ORDER BY created_at,id LIMIT 1').first<{id:string;job_id:string;reason_code:string}>();
  if(alert){
   let calls=0;
   const sent=await reportHarnessErrorToSlack(env,{source:'worker',path:'/api/media/cleanup',message:'shop_media_cleanup_review',incidentId:alert.id,cleanup:{reason:alert.reason_code,holds:0,failures:1}},async(...args)=>{if(calls++>=20)throw new Error('SHOP_MEDIA_NOTIFICATION_BUDGET');return fetch(...args);});
   if(sent)await db.prepare('UPDATE shop_media_cleanup_alerts SET reported_at=? WHERE id=?').bind(new Date().toISOString(),alert.id).run();
  }
 }catch{logger.error('SHOP_MEDIA_PURGE_HELD');}
 finally{logger.info('SHOP_MEDIA_PURGE_BUDGET',{count:budget.used});}
}
